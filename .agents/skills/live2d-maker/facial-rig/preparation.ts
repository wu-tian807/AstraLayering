import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { parseKraCatalog, resolveStepKraPath } from '../shared/deformer/materials.ts';
import { isCubismStep } from '../shared/deformer/kra-catalog.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { seedFacialRig } from '../shared/facial-rig.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

/** 上游工程记录，写入 step01 的 source.json。 */
export type FacialSource = {
  version: 1;
  step: string;
  document: string;
  canvas: [number, number];
  preparedAt: string;
};

/** 按名称归类后的五官候选图层，供 agent 确认实际 UUID。 */
export type FacialLayerCandidate = {
  uuid: string;
  name: string;
  path: string;
  side?: 'left' | 'right';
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

const exists = (path: string) => lstat(path).then(info => info.isFile() && info.size > 0, () => false);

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
 * @returns 分组后的候选清单
 */
export function facialCandidates(layers: readonly KraLayerSnapshot[]): FacialPartsManifest['groups'] {
  const paths = pathMap(layers), groups: FacialPartsManifest['groups'] = { eye: [], brow: [], mouth: [] };
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer' || !layer.bbox) continue;
    const path = paths.get(layer.uuid) ?? layer.name;
    const candidate = { uuid: layer.uuid, name: layer.name, path, side: sideOf(path) };
    // 先判断眉毛：eyebrow 同时包含 eye 与 brow，必须避免归入眼部。
    if (/brow|眉/i.test(path)) groups.brow.push(candidate);
    else if (/eye|眼|eyelash|睫毛/i.test(path)) groups.eye.push(candidate);
    else if (/mouth|lip|嘴|唇|口|牙|teeth|tongue|舌/i.test(path)) groups.mouth.push(candidate);
  }
  return groups;
}

/**
 * 查找已完成且包含 Cubism v3 快照的上游九轴步骤。
 * 优先使用带完成标记的步骤，其次使用目录名最新的有效快照。
 * @param taskRoot 任务根目录
 * @returns 相对任务根目录的步骤路径
 */
export async function discoverFacialUpstream(taskRoot: string): Promise<string> {
  const candidates: { step: string; completed: boolean }[] = [];
  const scan = async (directory: string, relative: string) => {
    let entries;
    try { entries = await readdir(join(directory, relative), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const step = posix.join(relative, entry.name);
      if (await isCubismStep(taskRoot, step)) {
        candidates.push({ step, completed: await exists(join(taskRoot, posix.join(step, '.completed'))) });
      }
      // nine-axis 的模型位于 <step>/<branch>，继续向下扫描一层。
      if (relative === 'nine-axis') await scan(directory, step);
    }
  };
  await scan(taskRoot, 'nine-axis');
  if (!candidates.length && await isCubismStep(taskRoot, '.')) return '.';
  candidates.sort((a, b) => Number(b.completed) - Number(a.completed) || b.step.localeCompare(a.step));
  if (!candidates.length) {
    throw Error('未找到可用的上游九轴模型。请先完成头部九轴的单轴模型，或在工作台确认模型步骤已保存。');
  }
  return candidates[0].step;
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
  try {
    const source = JSON.parse(await readFile(join(taskRoot, 'facial-rig/step01_preparation/source.json'), 'utf8'));
    if (typeof source?.document === 'string') return source.document;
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
export async function prepareFacialRig(taskRoot: string, stepDir: string, upstreamStep: string): Promise<StepSnapshot> {
  // 续跑时沿用本步骤已保存的累计快照，避免覆盖已经制作的关键形。
  if (await hasFile(join(taskRoot, stepDir, 'parameters.json')) && await hasFile(join(taskRoot, stepDir, 'deformers.json'))) {
    return (await readFacialSnapshot(taskRoot, stepDir, await facialDocument(taskRoot))).snapshot;
  }
  const { snapshot: upstream, document } = await readFacialSnapshot(taskRoot, upstreamStep);
  const seeded = seedFacialRig(upstream);
  // 全量复制到本步骤，后续 agent 只读写本步骤的累计快照。
  await saveStepSnapshot(taskRoot, stepDir, seeded, { writableForms: [...seeded.forms.keys()] });
  const source: FacialSource = {
    version: 1, step: upstreamStep, document, canvas: [...seeded.canvas] as [number, number],
    preparedAt: new Date().toISOString(),
  };
  const manifest: FacialPartsManifest = {
    version: 1, step: upstreamStep, canvas: [...seeded.canvas] as [number, number],
    groups: facialCandidates(seeded.layers),
  };
  await writeAtomic(join(taskRoot, stepDir, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  await writeAtomic(join(taskRoot, stepDir, 'facial_parts_manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return seeded;
}
