import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { loadRigMaterials, parseKraCatalog } from '../shared/deformer/materials.ts';
import { resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import { openSnapshotStage, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import type { Bbox, DeformerTreeDocument, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { assertFacialContract } from '../shared/facial-rig.ts';
import { seedExpressionParameters } from '../shared/expressions.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readFacialSnapshot } from '../facial-rig/preparation.ts';
import { archiveDocument, archiveShadows, readArchiveImport, verifyArchiveImport } from './archive.ts';
import { expressionModels, facialPredecessorStage } from './chain.ts';
import { validateFacialUpstream, type AcceptedFacial } from './upstream.ts';

/** 上游工程记录，写入 step01 的 source.json。 */
export type ExpressionsSource = {
  version: 1;
  kind: 'expressions-source';
  step: string;
  document: string;
  canvas: [number, number];
  preparedAt: string;
};

/** 差分素材候选，供 agent 核对 UUID、遮挡与左右侧别。 */
export type ExpressionLayerCandidate = {
  uuid: string;
  name: string;
  path: string;
  side?: 'left' | 'right';
  bbox?: Bbox;
  parentDeformer?: string;
  clipBy?: string[];
  mesh?: [number, number];
};

/** step01 输出的素材清单。 */
export type ExpressionsPartsManifest = {
  version: 1;
  step: string;
  canvas: [number, number];
  groups: {
    face: ExpressionLayerCandidate[];
    eye: ExpressionLayerCandidate[];
  };
};

/** 由图层父子关系还原可读路径。 */
function pathMap(layers: readonly KraLayerSnapshot[]): Map<string, string> {
  const byId = new Map(layers.map(layer => [layer.uuid, layer])), paths = new Map<string, string>();
  const resolve = (uuid: string): string => {
    const cached = paths.get(uuid);
    if (cached) return cached;
    const layer = byId.get(uuid)!;
    const value = layer.parentUuid && byId.has(layer.parentUuid)
      ? resolve(layer.parentUuid) + '/' + layer.name : layer.name;
    paths.set(uuid, value);
    return value;
  };
  for (const layer of layers) resolve(layer.uuid);
  return paths;
}

/** 按路径判断左右；无法判断时保持未指定。 */
function sideOf(path: string): ExpressionLayerCandidate['side'] {
  if (/(^|[^a-z])left([^a-z]|$)|左/i.test(path)) return 'left';
  if (/(^|[^a-z])right([^a-z]|$)|右/i.test(path)) return 'right';
  return undefined;
}

const patterns = {
  face: /cheek|blush|腮红|脸红|tear|泪|tongue|舌|sweat|汗|question|问号|dark|黑脸|shadow|阴影|star|星|anger|怒|生气|mouth|口腔|嘴/i,
  eye: /(?:^|[^a-z])(?:eyes?|eyelids?|eyelash(?:es)?|iris|sclera|pupil)(?=$|[^a-z])|眼|睫毛|虹膜|瞳孔/i,
};

/**
 * 从 KRA 图层名和路径提取表情素材候选。
 * 只作为索引，仍需 agent 核对透明像素、遮挡和左右侧别。
 * @param layers 原生图层目录
 * @param tree 变形器树；提供时补充父级、裁切与网格摘要
 * @returns 分组后的候选清单
 */
export function expressionCandidates(layers: readonly KraLayerSnapshot[],
  tree?: DeformerTreeDocument): ExpressionsPartsManifest['groups'] {
  const paths = pathMap(layers), groups: ExpressionsPartsManifest['groups'] = { face: [], eye: [] };
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer' || !layer.bbox) continue;
    const path = paths.get(layer.uuid) ?? layer.name;
    if (/^\s*(?:\d+\s+)?投影\s*\/.*→/.test(layer.name)) continue;
    const override = tree?.layerOverrides?.[layer.uuid];
    const candidate: ExpressionLayerCandidate = {
      uuid: layer.uuid, name: layer.name, path, side: sideOf(path), bbox: layer.bbox,
      parentDeformer: tree?.parents?.[layer.uuid],
      ...(override?.clip?.by?.length ? { clipBy: override.clip.by } : layer.alphaInheritedFrom?.length ? { clipBy: layer.alphaInheritedFrom } : {}),
      mesh: override?.mesh ?? [2, 2],
    };
    if (patterns.face.test(path)) groups.face.push(candidate);
    else if (patterns.eye.test(path)) groups.eye.push(candidate);
  }
  return groups;
}

/**
 * 查找可用于表情制作的上游快照。
 * 只接受新版八步五官链中已验收且结构有效的 step95_legacy-verify；旧六步只能通过显式兼容入口读取。
 * @param taskRoot 任务根目录
 * @returns `facial-rig/step95_legacy-verify`
 */
export async function discoverExpressionsUpstream(taskRoot: string): Promise<string> {
  // 演示包归档走独立导入路径：记录来源、原生画稿结构与物理依赖，
  // 不补写缺失的步骤完成标记，也不影响普通任务的五官链校验。
  const archive = await readArchiveImport(taskRoot);
  if (archive) return verifyArchiveImport(taskRoot, archive);
  return (await validateFacialUpstream(taskRoot)).step;
}

/** 读取本 section 记录的来源；缺失或损坏时返回 undefined。 */
export async function expressionsSource(taskRoot: string): Promise<ExpressionsSource | undefined> {
  try {
    const source = JSON.parse(await readFile(join(taskRoot, 'expressions/step01_preparation/source.json'), 'utf8'));
    if (source?.version === 1 && source?.kind === 'expressions-source'
      && typeof source.step === 'string' && typeof source.document === 'string') return source;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/** 读取表情步骤使用的画稿；优先返回 step02 复制的 KRA。 */
export async function expressionsDocument(taskRoot: string): Promise<string | undefined> {
  const copied = 'expressions/step02_artwork/character.kra';
  if (await hasFile(join(taskRoot, copied))) return copied;
  return (await expressionsSource(taskRoot))?.document;
}

/**
 * 读取表情步骤的累计快照。
 * @param taskRoot 任务根目录
 * @param step 相对任务根目录的步骤路径
 * @param documentOverride 画稿路径；省略时按来源记录解析
 */
export async function readExpressionsSnapshot(taskRoot: string, step: string, documentOverride?: string) {
  const document = documentOverride ?? toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, step));
  const { canvas, layers } = parseKraCatalog(await readFile(fromTaskPath(taskRoot, document)));
  const snapshot = await loadStepSnapshot(taskRoot, step, layers, { canvas, includeLocalForms: true });
  return { snapshot, document };
}

/**
 * 准备 step01：继承已验收五官快照，只登记表情参数、来源与素材候选。
 * 表情绑定与可编辑关键形由 step03_binding 创建并拥有；重复执行保留已有参数契约。
 * @param taskRoot 任务根目录
 * @param stepDir 本步骤相对任务根目录的路径
 * @param upstreamStep 上游步骤路径
 */
export async function prepareExpressions(taskRoot: string, stepDir: string, upstreamStep: string,
  options: { krita?: string; materialBounds?: boolean; facial?: AcceptedFacial } = {}): Promise<StepSnapshot> {
  const archived = await archiveDocument(taskRoot);
  let facial: AcceptedFacial;
  if (options.facial) {
    facial = options.facial;
  } else if (archived) {
    const { snapshot, document } = await readFacialSnapshot(taskRoot, upstreamStep, archived);
    assertFacialContract(snapshot);
    facial = { step: upstreamStep, snapshot, document };
  } else {
    facial = await validateFacialUpstream(taskRoot);
  }
  if (facial.step !== upstreamStep) throw Error(`表情上游与当前五官验收不一致：${upstreamStep}`);
  const { canvas, layers } = parseKraCatalog(await readFile(fromTaskPath(taskRoot, facial.document)));
  const stage = expressionModels(facialPredecessorStage(facial.snapshot, facial.document, facial.step)).stage('step01_preparation');
  const opened = await openSnapshotStage(taskRoot, stage, { canvas, layers }, snapshot => assertFacialContract(snapshot));
  const seeded = seedExpressionParameters(opened.base);
  const saved = await opened.seed(seeded);
  const bounds = options.materialBounds
    ? (await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath: facial.document, krita: options.krita })).layers
    : saved.layers;
  const groups = expressionCandidates(bounds, saved.deformers);
  const previous = await expressionsSource(taskRoot);
  const source: ExpressionsSource = {
    version: 1, kind: 'expressions-source', step: facial.step, document: facial.document,
    canvas: [...saved.canvas] as [number, number],
    preparedAt: previous?.step === facial.step && previous?.document === facial.document && previous.preparedAt
      ? previous.preparedAt : new Date().toISOString(),
  };
  const manifest: ExpressionsPartsManifest = {
    version: 1, step: facial.step, canvas: [...saved.canvas] as [number, number],
    groups,
  };
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await writeAtomic(join(taskRoot, stepDir, 'expressions_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await snapshotFiles(taskRoot, stage, true);
  return saved;
}

/** 读取归档导入显式绑定的阴影表；普通任务返回 undefined，由调用方回退原阴影配置。 */
export async function expressionsShadowBindings(taskRoot: string): Promise<unknown | undefined> {
  return archiveShadows(taskRoot);
}

/** step02 复制的画稿相对路径。 */
export const copiedArtwork = 'expressions/step02_artwork/character.kra';

/**
 * 复制上游 KRA，建立本 section 的画稿所有者。
 * 默认不覆盖已存在的副本，避免重复执行时丢失已补绘的差分素材。
 * @param taskRoot 任务根目录
 * @param sourceDocument 上游画稿
 * @param stepDir 本步骤相对任务根目录的路径
 * @param options overwrite 为真时重新复制，供上游画稿变化后的重建使用
 */
export async function copyArtwork(taskRoot: string, sourceDocument: string, stepDir: string,
  options: { overwrite?: boolean } = {}): Promise<string> {
  const destination = join(taskRoot, stepDir, 'character.kra');
  const relative = posix.join(stepDir, 'character.kra');
  if (!options.overwrite && await hasFile(destination)) return relative;
  await mkdir(join(taskRoot, stepDir), { recursive: true });
  await copyFile(fromTaskPath(taskRoot, sourceDocument), destination);
  return relative;
}
