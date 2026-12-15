import { facialDeliveryStep } from '../facial-rig/delivery.ts';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { evaluateRig } from '../shared/deformer/evaluate.js';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import type { EvaluatedDrawable, EvaluatedRigFrame, StepSnapshot } from '../shared/deformer/types.js';
import { readStep } from '../shared/step-chain.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

/** 归档导入记录相对任务根目录的位置。 */
export const archiveImportPath = 'expressions/step01_preparation/archive-import.json';

/** 一个被拒绝的旧画稿回退目标。 */
export type ArchiveFallbackRecord = {
  document: string;
  layers: number;
  missingTargets: number;
};

/** 主动参数的最小可测量响应。 */
export type ArchiveDriveRecord = {
  parameterId: string;
  value: number;
  geometryDelta: number;
  appearanceChanged: boolean;
};

/** 归档导入的来源、快照、画稿和中性外观证据。 */
export type ArchiveImportRecord = {
  version: 1;
  kind: 'expressions-archive-import';
  importedAt: string;
  /** 来源归档目录与提交，用于追溯演示包。 */
  source: { archive: string; commit: string };
  facial: { step: string };
  document: { path: string; canvas: [number, number]; layers: number };
  shadows: { path: string };
  body: { step: string; physicsGroups: number };
  neutral: {
    comparedTo: string;
    drawables: number;
    geometryEqual: boolean;
    appearanceEqual: boolean;
    maxGeometryDelta: number;
    /** 五官绑定加密了网格的图层数；这些图层按包围盒比较，最终仍需像素对照。 */
    meshDensityChanged: number;
  };
  driven: ArchiveDriveRecord[];
  fallbacks: ArchiveFallbackRecord[];
};

/** 导入所需的任务内画稿与来源说明。 */
export type ArchiveImportOptions = {
  /** 演示包目录，仅用于记录来源。 */
  archive: string;
  /** 导入时的仓库提交。 */
  commit: string;
  /** 任务内的 207 层画稿，例如 body-nine-axis/step04_body-shading/character-nine-axis.kra。 */
  document: string;
  /** 任务内与画稿配套的 shadows.json。 */
  shadows: string;
  /** 身体物理步骤，默认 body-nine-axis/step06_body-distance。 */
  bodyStep?: string;
  /** 五官验收步骤，默认最近已完成的五官步骤；旧六步工程须显式指定旧步骤。 */
  facialStep?: string;
  /** 期望的原生节点数，黑粉人偶归档为 207。 */
  expectedLayers: number;
  /** 任务内或绝对路径的旧画稿，用于记录 12 个挂载目标缺失的证据。 */
  fallbacks?: readonly string[];
  runPath?: string;
  manifestPath?: string;
};

/** 读取相对任务根目录或绝对路径的文件。 */
function resolvePath(taskRoot: string, path: string): string {
  return /^(?:[A-Za-z]:[\\/]|\/)/.test(path) ? path : join(taskRoot, path);
}

/** 读取 JSON；文件缺失时返回 undefined。 */
async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 用指定画稿读取步骤累计快照。 */
async function loadSnapshotAt(taskRoot: string, step: string,
  document: { canvas: [number, number]; layers: StepSnapshot['layers'] }): Promise<StepSnapshot> {
  return loadStepSnapshot(taskRoot, step, document.layers, { canvas: document.canvas, includeLocalForms: true });
}

/** 计算顶点位置的包围盒，用于网格密度不同但中性外形相同的图层。 */
function positionBounds(positions: Float32Array): [number, number, number, number] {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let index = 0; index < positions.length; index += 2) {
    left = Math.min(left, positions[index]); right = Math.max(right, positions[index]);
    top = Math.min(top, positions[index + 1]); bottom = Math.max(bottom, positions[index + 1]);
  }
  return [left, top, right, bottom];
}

/** 比较两个求值帧的显隐、透明度、绘制顺序和顶点；网格密度不同时比较包围盒。 */
function compareFrames(expected: EvaluatedRigFrame, actual: EvaluatedRigFrame) {
  const right = new Map(actual.drawables.map(drawable => [drawable.id, drawable]));
  let appearanceEqual = expected.drawables.length === actual.drawables.length;
  let maxGeometryDelta = 0;
  let meshDensityChanged = 0;
  for (const left of expected.drawables) {
    const counterpart = right.get(left.id);
    if (!counterpart || counterpart.enabled !== left.enabled || counterpart.visible !== left.visible
      || Math.abs(counterpart.opacity - left.opacity) > 1e-9 || counterpart.drawOrder !== left.drawOrder
      || counterpart.blendMode !== left.blendMode) {
      appearanceEqual = false;
      continue;
    }
    if (counterpart.positions.length !== left.positions.length) {
      // 五官绑定会加密眼、嘴等图层网格；中性帧的外形仍应由同一包围盒描述。
      meshDensityChanged++;
      const a = positionBounds(left.positions), b = positionBounds(counterpart.positions);
      for (let index = 0; index < 4; index++) maxGeometryDelta = Math.max(maxGeometryDelta, Math.abs(a[index] - b[index]));
      continue;
    }
    for (let index = 0; index < left.positions.length; index++) {
      maxGeometryDelta = Math.max(maxGeometryDelta, Math.abs(left.positions[index] - counterpart.positions[index]));
    }
  }
  return { drawables: expected.drawables.length, appearanceEqual, maxGeometryDelta, meshDensityChanged };
}

/** 统计缺少的挂载目标；旧画稿只有 193/197 层，会缺 12 个。 */
function missingTargets(tree: StepSnapshot['deformers'], layerIds: ReadonlySet<string>): number {
  const targets = new Set([...Object.keys(tree.parents ?? {}), ...Object.keys(tree.layerOverrides ?? {})]);
  let missing = 0;
  for (const id of targets) if (!layerIds.has(id)) missing++;
  return missing;
}

/** 读取当前任务是否标记为归档。 */
async function isArchiveTask(taskRoot: string): Promise<boolean> {
  const run = await readJson(join(taskRoot, 'run.json')) as { archive?: unknown } | undefined;
  return run?.archive === true;
}

/** 读取已写入的归档导入记录。 */
export async function readArchiveImport(taskRoot: string): Promise<ArchiveImportRecord | undefined> {
  const value = await readJson(join(taskRoot, archiveImportPath)) as Partial<ArchiveImportRecord> | undefined;
  if (!value || value.version !== 1 || value.kind !== 'expressions-archive-import'
    || typeof value.facial?.step !== 'string' || typeof value.document?.path !== 'string'
    || typeof value.shadows?.path !== 'string' || typeof value.body?.step !== 'string') return undefined;
  return value as ArchiveImportRecord;
}

/**
 * 校验归档导入记录仍然对应当前画稿、快照和物理。
 * 只核对结构、完成状态与可读引用；旧记录中的哈希字段忽略，保持旧任务可读。
 * @param taskRoot 任务根目录
 * @param record 归档导入记录
 * @returns 可用的五官验收步骤
 */
export async function verifyArchiveImport(taskRoot: string, record: ArchiveImportRecord): Promise<string> {
  if (!await isArchiveTask(taskRoot)) throw Error('归档导入记录只能用于 archive 任务');
  if ((await readStep(join(taskRoot, record.facial.step))).status !== 'completed') {
    throw Error(`归档导入的五官步骤未完成：${record.facial.step}`);
  }
  if ((await readStep(join(taskRoot, record.body.step))).status !== 'completed') {
    throw Error(`归档导入的身体步骤未完成：${record.body.step}`);
  }
  const documentPath = resolvePath(taskRoot, record.document.path);
  const info = await stat(documentPath).catch(() => undefined);
  if (!info?.isFile() || info.size <= 0) throw Error('归档导入画稿不存在或被删除：' + record.document.path);
  let parsed;
  try {
    parsed = parseKraCatalog(await readFile(documentPath));
  } catch (error) {
    throw Error('归档导入画稿在导入后被修改或无法读取：' + (error as Error).message);
  }
  const { canvas, layers } = parsed;
  if (layers.length !== record.document.layers || canvas[0] !== record.document.canvas[0] || canvas[1] !== record.document.canvas[1]) {
    throw Error(`归档画稿结构已变化：期望 ${record.document.layers} 层 ${record.document.canvas.join('×')}，`
      + `实际 ${layers.length} 层 ${canvas.join('×')}`);
  }
  const shadowsPath = resolvePath(taskRoot, record.shadows.path);
  if (!await stat(shadowsPath).then(value => value.isFile(), () => false)) {
    throw Error('归档导入的 shadows.json 已缺失');
  }
  try {
    const shadows = JSON.parse(await readFile(shadowsPath, 'utf8'));
    if (!shadows || typeof shadows !== 'object') throw Error('格式无效');
  } catch (error) {
    throw Error('归档导入的 shadows.json 无法读取：' + (error as Error).message);
  }
  try {
    const facial = await loadStepSnapshot(taskRoot, record.facial.step, layers,
      { canvas, includeLocalForms: true });
    if (record.body.physicsGroups > 0 && !Array.isArray((facial.physics as { groups?: unknown[] } | undefined)?.groups)) {
      throw Error('缺少继承的物理表');
    }
    await loadStepSnapshot(taskRoot, record.body.step, layers, { canvas, includeLocalForms: true });
  } catch (error) {
    throw Error('归档导入的累计快照无法读取：' + (error as Error).message);
  }
  return record.facial.step;
}

/**
 * 把演示包中的身体画稿、五官验收快照与身体物理登记为新任务的底模。
 * 只接受 archive 任务，不写任何中间步骤完成标记，也不放宽普通任务的五官链校验。
 * @param taskRoot 任务根目录
 * @param options 来源、画稿、阴影、物理步骤和期望层数
 * @returns 写入的归档导入记录
 */
export async function importArchiveBaseModel(taskRoot: string, options: ArchiveImportOptions): Promise<ArchiveImportRecord> {
  if (!await isArchiveTask(taskRoot)) {
    throw Error('归档导入需要任务 run.json 标记 archive: true；普通任务请先完成五官制作链');
  }
  const facialStep = options.facialStep ?? await facialDeliveryStep(taskRoot);
  const bodyStep = options.bodyStep ?? 'body-nine-axis/step06_body-distance';
  if ((await readStep(join(taskRoot, facialStep))).status !== 'completed') {
    throw Error(`归档缺少已完成的 ${facialStep}`);
  }
  if ((await readStep(join(taskRoot, bodyStep))).status !== 'completed') {
    throw Error(`归档缺少已完成的 ${bodyStep}`);
  }

  const documentPath = resolvePath(taskRoot, options.document);
  const { canvas, layers } = parseKraCatalog(await readFile(documentPath));
  if (layers.length !== options.expectedLayers) {
    throw Error(`归档底模应为 ${options.expectedLayers} 层，实际 ${layers.length} 层；请勿回退旧阴影画稿`);
  }
  const layerIds = new Set(layers.map(layer => layer.uuid));
  const document = { canvas, layers };

  const bodySnapshot = await loadSnapshotAt(taskRoot, bodyStep, document);
  const facialSnapshot = await loadSnapshotAt(taskRoot, facialStep, document);
  const missing = missingTargets(facialSnapshot.deformers, layerIds);
  if (missing) throw Error(`归档底模缺少 ${missing} 个挂载目标`);

  const neutralOptions = { applyPhysics: false, includeHiddenGeometry: true } as const;
  const bodyNeutral = evaluateRig(bodySnapshot, {}, neutralOptions);
  const facialNeutral = evaluateRig(facialSnapshot, {}, neutralOptions);
  const neutral = compareFrames(bodyNeutral, facialNeutral);
  if (!neutral.appearanceEqual || neutral.maxGeometryDelta > 1e-4) {
    throw Error(`归档五官快照在默认姿势改变了身体外观（几何差 ${neutral.maxGeometryDelta.toFixed(6)}）`);
  }

  // 单独驱动身体轴、前倾、眼开合、嘴型与吐舌，确认快照不是只有参数而没有网格响应。
  const driveSpecs: { id: string; value: number }[] = [
    { id: 'ParamBodyDistance', value: 10 },
    { id: 'ParamBodyAngleX', value: 10 },
    { id: 'ParamBodyAngleY', value: 10 },
    { id: 'ParamBodyAngleZ', value: 10 },
    { id: 'ParamEyeLOpen', value: 0 },
    { id: 'ParamEyeROpen', value: 0 },
    { id: 'ParamMouthOpenY', value: 1 },
    ...(facialSnapshot.parameters.parameters.some(parameter => parameter.id === 'ParamTongue')
      ? [{ id: 'ParamTongue', value: 1 }] : []),
  ];
  const driven: ArchiveDriveRecord[] = [];
  for (const spec of driveSpecs) {
    if (!facialSnapshot.parameters.parameters.some(parameter => parameter.id === spec.id)) {
      throw Error(`归档五官快照缺少参数 ${spec.id}`);
    }
    const frame = evaluateRig(facialSnapshot, { [spec.id]: spec.value }, neutralOptions);
    const byId = new Map(frame.drawables.map(drawable => [drawable.id, drawable]));
    let geometryDelta = 0;
    let appearanceChanged = false;
    for (const left of facialNeutral.drawables) {
      const right = byId.get(left.id);
      if (!right) { appearanceChanged = true; continue; }
      if (right.visible !== left.visible || Math.abs(right.opacity - left.opacity) > 1e-9) appearanceChanged = true;
      if (right.positions.length !== left.positions.length) continue;
      for (let index = 0; index < left.positions.length; index++) {
        geometryDelta = Math.max(geometryDelta, Math.abs(left.positions[index] - right.positions[index]));
      }
    }
    if (geometryDelta <= 1e-4 && !appearanceChanged) {
      throw Error(`归档五官快照的 ${spec.id} 没有可测量的网格或外观响应`);
    }
    driven.push({ parameterId: spec.id, value: spec.value, geometryDelta, appearanceChanged });
  }

  const bodyPhysics = JSON.parse(await readFile(join(fromTaskPath(taskRoot, bodyStep), 'physics.json'), 'utf8')) as {
    groups: { id: string }[];
  };
  const facialPhysics = facialSnapshot.physics as { groups: { id: string }[] } | undefined;
  if (!facialPhysics) throw Error('归档五官快照缺少 physics.json');
  const facialGroups = new Set(facialPhysics.groups.map(group => group.id));
  const missingPhysics = bodyPhysics.groups.filter(group => !facialGroups.has(group.id));
  if (missingPhysics.length) {
    throw Error(`归档五官快照未继承身体物理组：${missingPhysics.map(group => group.id).join('、')}`);
  }

  const fallbacks: ArchiveFallbackRecord[] = [];
  for (const candidate of options.fallbacks ?? []) {
    const path = resolvePath(taskRoot, candidate);
    const present = await stat(path).then(value => value.isFile(), () => false);
    if (!present) continue;
    const parsed = parseKraCatalog(await readFile(path));
    fallbacks.push({
      document: candidate,
      layers: parsed.layers.length,
      missingTargets: missingTargets(facialSnapshot.deformers, new Set(parsed.layers.map(layer => layer.uuid))),
    });
  }

  const shadowsPath = resolvePath(taskRoot, options.shadows);
  if (!await stat(shadowsPath).then(value => value.isFile(), () => false)) {
    throw Error('归档 shadows.json 不存在：' + options.shadows);
  }
  JSON.parse(await readFile(shadowsPath, 'utf8'));
  const record: ArchiveImportRecord = {
    version: 1,
    kind: 'expressions-archive-import',
    importedAt: new Date().toISOString(),
    source: { archive: options.archive, commit: options.commit },
    facial: { step: facialStep },
    document: {
      path: options.document,
      canvas: [canvas[0], canvas[1]],
      layers: layers.length,
    },
    shadows: { path: options.shadows },
    body: { step: bodyStep, physicsGroups: bodyPhysics.groups.length },
    neutral: {
      comparedTo: bodyStep,
      drawables: neutral.drawables,
      geometryEqual: neutral.maxGeometryDelta <= 1e-4,
      appearanceEqual: neutral.appearanceEqual,
      maxGeometryDelta: neutral.maxGeometryDelta,
      meshDensityChanged: neutral.meshDensityChanged,
    },
    driven,
    fallbacks,
  };
  await writeAtomic(join(taskRoot, archiveImportPath), JSON.stringify(record, null, 2) + '\n');
  return record;
}

/** 读取归档导入记录中的画稿；没有记录时返回 undefined。 */
export async function archiveDocument(taskRoot: string): Promise<string | undefined> {
  return (await readArchiveImport(taskRoot))?.document.path;
}

/** 读取归档导入记录中的 shadows.json；没有记录时返回 undefined。 */
export async function archiveShadows(taskRoot: string): Promise<unknown | undefined> {
  const record = await readArchiveImport(taskRoot);
  if (!record) return undefined;
  return JSON.parse(await readFile(resolvePath(taskRoot, record.shadows.path), 'utf8'));
}

/** 把归档记录展示为可读摘要，写入准备步骤说明。 */
export function archiveSummary(record: ArchiveImportRecord): string {
  return [`来源 ${record.source.archive} @ ${record.source.commit}`,
    `画稿 ${record.document.path}（${record.document.layers} 层，${record.document.canvas.join('×')}）`,
    `五官 ${record.facial.step}，身体物理 ${record.body.step}（${record.body.physicsGroups} 组）`,
    `中性几何差 ${record.neutral.maxGeometryDelta.toFixed(6)}（${record.neutral.meshDensityChanged} 个加密网格按包围盒比较），主动参数 ${record.driven.length} 项有响应`,
    ...record.fallbacks.map(item => `拒绝回退 ${item.document}：${item.layers} 层，缺 ${item.missingTargets} 个挂载目标`)].join('\n');
}
