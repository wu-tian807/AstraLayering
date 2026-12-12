import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { loadRigMaterials, parseKraCatalog, resolveStepKraPath, sha256 } from '../shared/deformer/materials.ts';
import { discoverRigSteps, isOfficialNineAxisStep } from '../shared/deformer/kra-catalog.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { Bbox, DeformerTreeDocument, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { seedFacialRig } from '../shared/facial-rig.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath, safeTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

/** 上游工程记录，写入 step01 的 source.json。 */
export type FacialSource = {
  version: 1;
  step: string;
  document: string;
  /** 上游步骤文件的内容版本，用于判断下游继承是否过期。 */
  inputVersion?: string;
  artworkVersion?: string;
  mouthRest?: number;
  canvas: [number, number];
  preparedAt: string;
};

/** 按名称归类后的五官候选图层，供 agent 确认实际 UUID。 */
export type FacialLayerCandidate = {
  uuid: string;
  name: string;
  path: string;
  side?: 'left' | 'right';
  /** 图层绘制范围，省去 agent 反复扫描大量 JSON。 */
  bbox?: Bbox;
  /** 最近的父级变形器，用于确认承载节点。 */
  parentDeformer?: string;
  /** 上游裁切来源图层，用于核对眼白/虹膜与口内遮挡。 */
  clipBy?: string[];
  /** 当前 ArtMesh 网格密度；未覆盖时为默认 2×2。 */
  mesh?: [number, number];
};

/** step01 输出的候选清单。 */
export type FacialPartsManifest = {
  version: 1;
  step: string;
  canvas: [number, number];
  groups: {
    eye: FacialLayerCandidate[];
    brow: FacialLayerCandidate[];
    mouth: FacialLayerCandidate[];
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

/** 开口拟合与网格压缩检查使用相同的图层名称。 */
export const openingLayers = {
  sclera: /(?:^|\/)\s*(?:sclera|eye[ _-]?white|眼白)\s*$/i,
  interior: /(?:^|\/)\s*(?:mouth[ _-]?interior|oral[ _-]?cavity|口腔)\s*$/i,
};

/** 按路径判断左右；无法判断时保持未指定，由 agent 结合原画确认。 */
function sideOf(path: string): FacialLayerCandidate['side'] {
  if (/(^|[^a-z])left([^a-z]|$)|左/i.test(path)) return 'left';
  if (/(^|[^a-z])right([^a-z]|$)|右/i.test(path)) return 'right';
  return undefined;
}

/**
 * 从 KRA 图层名和路径提取眼、眉、嘴候选。
 * 只作为索引，仍需 agent 核对透明像素与遮挡关系。
 * @param layers 原生图层目录
 * @param tree 变形器树；提供时补充父级、裁切与网格摘要
 * @returns 分组后的候选清单
 */
export function facialCandidates(layers: readonly KraLayerSnapshot[],
  tree?: DeformerTreeDocument): FacialPartsManifest['groups'] {
  const paths = pathMap(layers), groups: FacialPartsManifest['groups'] = { eye: [], brow: [], mouth: [] };
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer' || !layer.bbox) continue;
    const path = paths.get(layer.uuid) ?? layer.name;
    // A cast shadow belongs to its caster. Its receiver name can contain 眉心 or 眼白.
    if (/^\s*(?:\d+\s+)?投影\s*\/.*→/.test(layer.name)) continue;
    const override = tree?.layerOverrides?.[layer.uuid];
    const candidate: FacialLayerCandidate = {
      uuid: layer.uuid, name: layer.name, path, side: sideOf(path), bbox: layer.bbox,
      parentDeformer: tree?.parents?.[layer.uuid],
      ...(override?.clip?.by?.length ? { clipBy: override.clip.by } : layer.alphaInheritedFrom?.length ? { clipBy: layer.alphaInheritedFrom } : {}),
      mesh: override?.mesh ?? [2, 2],
    };
    // 先判断眉毛：eyebrow 同时包含 eye 与 brow，必须避免归入眼部。
    if (/brow|眉/i.test(path)) groups.brow.push(candidate);
    else if (openingLayers.sclera.test(layer.name)
      || /(?:^|[^a-z])(?:eyes?|eyelids?|eyelash(?:es)?|iris|sclera|pupil)(?=$|[^a-z])|眼|睫毛/i.test(path)) groups.eye.push(candidate);
    else if (openingLayers.interior.test(layer.name)
      || /(?:^|[^a-z])(?:mouth|lips?|teeth|tongue|oral)(?=$|[^a-z])|嘴|唇|口腔|口型|牙|舌/i.test(path)) groups.mouth.push(candidate);
  }
  return groups;
}

/** 读取 run.json 的分节完成状态；缺失或损坏时返回空对象。 */
async function sectionStatus(taskRoot: string): Promise<Record<string, { status?: string }>> {
  try {
    const run = JSON.parse(await readFile(join(taskRoot, 'run.json'), 'utf8'));
    return run?.sections ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return {};
  }
}

export async function stepContentVersion(taskRoot: string, step: string, artwork?: string): Promise<string> {
  const directory = join(taskRoot, step), parts: [string, string][] = [];
  const entries = await readdir(join(directory, 'forms'), { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = ['deformers.json', 'parameters.json', 'physics.json', 'vtube.json',
    ...entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => join('forms', entry.name)).sort()];
  for (const file of files) {
    const bytes = await readFile(join(directory, file)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (bytes) parts.push([file, sha256(bytes)]);
    if (file === 'parameters.json' && bytes) {
      const { bindings } = JSON.parse(bytes.toString('utf8')) as StepSnapshot['parameters'];
      const shared = new Set(bindings.map(binding => binding.source).filter(source => source.split('/').length > 2));
      for (const source of [...shared].sort()) {
        parts.push([posix.normalize(source), sha256(await readFile(await safeTaskPath(taskRoot, source)))]);
      }
    }
  }
  if (artwork) parts.push([artwork, await artworkVersion(taskRoot, artwork)]);
  return sha256(JSON.stringify(parts));
}

export async function currentFacialVerification(taskRoot: string, step: string): Promise<boolean> {
  try {
    const report = JSON.parse(await readFile(await safeTaskPath(taskRoot, posix.join(step, 'validation.json')), 'utf8'));
    return report?.stage === 'all' && typeof report.outputVersion === 'string'
      && report.outputVersion === await stepContentVersion(taskRoot, step);
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function artworkVersion(taskRoot: string, document: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(await safeTaskPath(taskRoot, document))) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * 查找已完成且包含 Cubism v3 快照的上游九轴步骤。
 * 步骤自身的完成标记，或所在 section 的完成状态，视为正式交付；
 * 身体九轴快照包含头部，优先于纯头部九轴。
 * @param taskRoot 任务根目录
 * @returns 相对任务根目录的步骤路径
 */
export async function discoverFacialUpstream(taskRoot: string): Promise<string> {
  const status = await sectionStatus(taskRoot);
  const candidates = (await discoverRigSteps(taskRoot)).filter(step => !step.startsWith('facial-rig/'));
  for (const step of candidates) {
    if (step === '.' || await isOfficialNineAxisStep(taskRoot, step, status)) return step;
  }
  throw Error(`未找到正式九轴快照${candidates.length ? '，尚未完成：' + candidates.join('、') : ''}。请先完成九轴。`);
}

/**
 * 读取指定步骤的完整快照，包括本地 form 文件。
 * @param taskRoot 任务根目录
 * @param step 相对任务根目录的步骤路径
 */
export async function readFacialSnapshot(taskRoot: string, step: string,
  documentOverride?: string): Promise<{ snapshot: StepSnapshot; document: string }> {
  const document = documentOverride ?? toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, step));
  const { canvas, layers } = parseKraCatalog(await readFile(fromTaskPath(taskRoot, document)));
  const snapshot = await loadStepSnapshot(taskRoot, step, layers, { canvas, includeLocalForms: true });
  return { snapshot, document };
}

/** 读取 step01 记录的上游 KRA；没有来源记录时回退到常规解析。 */
export async function facialDocument(taskRoot: string): Promise<string | undefined> {
  return (await facialSource(taskRoot))?.document;
}

export async function facialSource(taskRoot: string): Promise<FacialSource | undefined> {
  try {
    const source = JSON.parse(await readFile(join(taskRoot, 'facial-rig/step01_preparation/source.json'), 'utf8'));
    if (source?.version === 1 && typeof source.step === 'string' && typeof source.document === 'string') return source;
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * 准备 step01：复制上游累计快照并补齐五官契约。
 * 重复执行时保留已制作的姿势，只补缺失参数与绑定。
 * @param taskRoot 任务根目录
 * @param stepDir 本步骤相对任务根目录的路径
 * @param upstreamStep 上游步骤路径
 */
export async function prepareFacialRig(taskRoot: string, stepDir: string, upstreamStep: string,
  options: { mouthRest?: number; krita?: string; materialBounds?: boolean } = {}): Promise<StepSnapshot> {
  const { snapshot: upstream, document } = await readFacialSnapshot(taskRoot, upstreamStep);
  const saved = await facialSource(taskRoot);
  const mouthRest = options.mouthRest ?? saved?.mouthRest ?? 0;
  // Root-local forms have no task-relative step owner. Keep those embedded.
  const inherited = upstreamStep === '.' ? upstream : await inheritStepSnapshot(taskRoot, upstreamStep, upstream);
  const seeded = seedFacialRig(inherited, mouthRest);
  const inputVersion = await stepContentVersion(taskRoot, upstreamStep, document);
  if (!saved && await hasFile(join(taskRoot, stepDir, 'parameters.json')) && await hasFile(join(taskRoot, stepDir, 'deformers.json'))) {
    const { snapshot } = await readFacialSnapshot(taskRoot, stepDir, document);
    const comparable = (value: StepSnapshot) => ({ ...value, forms: Object.fromEntries(value.forms) });
    if (!equalJson(comparable(snapshot), comparable(seeded))) {
      throw Error('现有五官准备快照缺少来源记录，且与当前九轴输入不一致。请恢复原 source.json 或重试准备步骤。');
    }
  }
  const source: FacialSource = {
    version: 1, step: upstreamStep, document, inputVersion, artworkVersion: await artworkVersion(taskRoot, document),
    mouthRest, canvas: [...seeded.canvas] as [number, number],
    preparedAt: saved?.inputVersion === inputVersion ? saved.preparedAt : new Date().toISOString(),
  };
  const layers = options.materialBounds
    ? (await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath: document, krita: options.krita })).layers
    : seeded.layers;
  const manifest: FacialPartsManifest = {
    version: 1, step: upstreamStep, canvas: [...seeded.canvas] as [number, number],
    groups: facialCandidates(layers, seeded.deformers),
  };
  // Persist provenance first so a partial snapshot can be reconstructed on restart.
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await saveStepSnapshot(taskRoot, stepDir, seeded, { writableForms: [...seeded.forms.keys()] });
  await writeAtomic(join(taskRoot, stepDir, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return seeded;
}
