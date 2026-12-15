import { lstat, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { resolveStepKraPath } from '../shared/deformer/kra-catalog.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, stepFormSource } from '../shared/deformer/snapshot.js';
import { snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import {
  assertExpressionsContract, expressionBindingPlans, expressionParameterSpecs,
  validateExpressionCatalog, type ExpressionCatalog,
} from '../shared/expressions.ts';
import { assertFacialContract, facialRigSteps } from '../shared/facial-rig.ts';
import { facialSource, readFacialSnapshot } from '../facial-rig/preparation.ts';
import { readStep } from '../shared/step-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { expressionModels, facialPredecessorStage } from './chain.ts';
import { verifyBindingStep } from './verify.ts';
import { readArchiveImport, verifyArchiveImport } from './archive.ts';
import { expressionsSteps, type ExpressionsStep } from '../shared/expressions.ts';

const facialStep = 'facial-rig/step95_legacy-verify';
const expressionParameterIds = new Set(expressionParameterSpecs.map(spec => spec.id));

/** 读取可读的非空 UTF-8/JSON 文件；失败时抛出带路径的错误。 */
async function readJsonFile<T>(taskRoot: string, path: string, label: string): Promise<T> {
  let bytes: Buffer;
  try {
    bytes = await readFile(fromTaskPath(taskRoot, path));
  } catch {
    throw Error(`${label}不存在或无法读取：${path}`);
  }
  if (!bytes.byteLength) throw Error(`${label}为空：${path}`);
  try {
    return JSON.parse(bytes.toString('utf8')) as T;
  } catch (error) {
    throw Error(`${label}无法解析：${path}（${(error as Error).message}）`);
  }
}

/** 校验步骤记录文件非空可读。 */
async function requireFile(taskRoot: string, path: string, label: string): Promise<void> {
  const info = await lstat(fromTaskPath(taskRoot, path)).catch(() => undefined);
  if (!info?.isFile() || info.size <= 0) throw Error(`${label}缺失或为空：${path}`);
}

/** 读取并校验 KRA 画稿目录。 */
async function readCatalog(taskRoot: string, document: string, label: string) {
  let bytes: Buffer;
  try {
    bytes = await readFile(fromTaskPath(taskRoot, document));
  } catch {
    throw Error(`${label}画稿不存在或无法读取：${document}`);
  }
  if (!bytes.byteLength) throw Error(`${label}画稿为空：${document}`);
  try {
    return parseKraCatalog(bytes);
  } catch (error) {
    throw Error(`${label}画稿无法解析：${document}（${(error as Error).message}）`);
  }
}

/** 读取快照并保留原始异常信息，指出具体步骤。 */
async function loadStageSnapshot(taskRoot: string, step: string, catalog: { canvas: [number, number]; layers: any[] }) {
  try {
    return await loadStepSnapshot(taskRoot, step, catalog.layers, { canvas: catalog.canvas, includeLocalForms: true });
  } catch (error) {
    throw Error(`${step} 的累计快照无法读取：${(error as Error).message}`);
  }
}

export type AcceptedFacial = {
  step: string;
  snapshot: StepSnapshot;
  document: string;
};

/**
 * 校验已验收的八步五官上游。
 * 检查全部步骤完成状态、来源与前驱、快照引用可读，以及 KRA 原生图层与当前绑定的结构一致性。
 * @param taskRoot 任务根目录
 * @returns 五官末步、已加载快照与继承画稿
 */
export async function validateFacialUpstream(taskRoot: string): Promise<AcceptedFacial> {
  const finalStatus = (await readStep(join(taskRoot, facialStep))).status;
  if (finalStatus !== 'completed') {
    const legacy = (await readStep(join(taskRoot, 'facial-rig/step06_verify'))).status === 'completed';
    throw Error(`未找到已完成的 facial-rig/step95_legacy-verify。${legacy
      ? '检测到旧六步五官工程，请通过显式兼容入口迁移已验收画稿，不能直接补写新完成标记。'
      : '请先完成新版八步五官流程与验收，再制作表情差分。'}`);
  }
  const source = await facialSource(taskRoot);
  if (!source) throw Error('五官步骤缺少 step91_legacy-preparation/source.json，无法确认表情继承来源');
  if (source.step.startsWith('facial-rig/') || source.step.startsWith('expressions/')) {
    throw Error('五官来源记录不是正式九轴上游：' + source.step);
  }
  const sourceStep = fromTaskPath(taskRoot, source.step);
  const sourceInfo = await lstat(sourceStep).catch(() => undefined);
  if (!sourceInfo?.isDirectory()) throw Error('五官上游步骤不存在：' + source.step);

  // 逐项核对三步画稿准备记录与前驱关系。
  const artworkSource = await readJsonFile<{ version?: number; step?: string; document?: string; upstreamDocument?: string }>(
    taskRoot, 'facial-rig/step01_artwork/source.json', '五官画稿来源记录');
  const cleanSource = await readJsonFile<{ version?: number; step?: string; document?: string; upstreamDocument?: string }>(
    taskRoot, 'facial-rig/step02_clean-overlays/source.json', '五官清理来源记录');
  for (const [label, record] of [['step01_artwork', artworkSource], ['step02_clean-overlays', cleanSource]] as const) {
    if (record.version !== 1 || typeof record.step !== 'string' || typeof record.document !== 'string') {
      throw Error(`五官 ${label} 的来源记录无效`);
    }
    if (record.step !== source.step) throw Error(`五官 ${label} 的来源与前驱不一致：${record.step}`);
    await requireFile(taskRoot, record.document, `五官 ${label} 画稿`);
  }
  if (artworkSource.upstreamDocument && !await hasFile(fromTaskPath(taskRoot, artworkSource.upstreamDocument))) {
    throw Error('五官上游画稿不存在：' + artworkSource.upstreamDocument);
  }
  if (cleanSource.upstreamDocument && !await hasFile(fromTaskPath(taskRoot, cleanSource.upstreamDocument))) {
    throw Error('五官清理记录的上游画稿不存在：' + cleanSource.upstreamDocument);
  }
  if (source.document !== cleanSource.document && posix.normalize(source.document) !== posix.normalize(cleanSource.document!)) {
    throw Error(`五官准备画稿与上一步不一致：${source.document}`);
  }
  const activeDocument = await resolveStepKraPath(taskRoot, facialStep);
  if (posix.normalize(activeDocument) !== posix.normalize(source.document)) {
    throw Error(`五官当前画稿与来源记录不一致：${activeDocument}`);
  }

  const catalogCache = new Map<string, ReturnType<typeof parseKraCatalog>>();
  const catalogOf = async (document: string, label: string) => {
    let value = catalogCache.get(document);
    if (!value) {
      value = await readCatalog(taskRoot, document, label);
      catalogCache.set(document, value);
    }
    return value;
  };
  let previousDocument: string | undefined;
  let finalSnapshot: StepSnapshot | undefined;
  for (const id of facialRigSteps) {
    const step = 'facial-rig/' + id;
    const directory = join(taskRoot, step);
    const { status } = await readStep(directory);
    if (status !== 'completed') throw Error(`五官步骤 ${step} 尚未完成，不能开始表情制作`);
    await requireFile(taskRoot, posix.join(step, 'deformers.json'), `五官步骤 ${step} 模型`);
    await requireFile(taskRoot, posix.join(step, 'parameters.json'), `五官步骤 ${step} 参数`);
    if (id === 'step01_artwork' || id === 'step02_clean-overlays' || id === 'step91_legacy-preparation') {
      await requireFile(taskRoot, posix.join(step, 'source.json'), `五官步骤 ${step} 来源`);
    } else if (step === facialStep) {
      const report = await readJsonFile<{ stage?: string; diagnostics?: { severity?: string }[] }>(
        taskRoot, posix.join(step, 'validation.json'), `五官步骤 ${step} 验收记录`);
      if (report.stage !== 'all') throw Error('五官验收记录阶段无效：' + step);
      if (Array.isArray(report.diagnostics) && report.diagnostics.some(item => item.severity === 'error')) {
        throw Error('五官验收记录仍包含错误，请重新验收：' + step);
      }
    }
    const document = await resolveStepKraPath(taskRoot, step);
    if (previousDocument && document !== previousDocument && id !== 'step01_artwork' && id !== 'step02_clean-overlays') {
      // 清理步骤复制新画稿后，后续步骤沿用同一份成品画稿。
      if (document !== source.document) throw Error(`五官步骤 ${step} 的画稿前驱不一致：${document}`);
    }
    const catalog = await catalogOf(document, `五官 ${id} `);
    const snapshot = await loadStageSnapshot(taskRoot, step, catalog);
    if (snapshot.canvas[0] !== catalog.canvas[0] || snapshot.canvas[1] !== catalog.canvas[1]) {
      throw Error(`五官步骤 ${step} 的画布与 KRA 不一致`);
    }
    if (id === 'step95_legacy-verify') finalSnapshot = snapshot;
    previousDocument = document;
  }
  if (!finalSnapshot) throw Error('缺少五官验收累计快照');
  try {
    assertFacialContract(finalSnapshot);
  } catch (error) {
    throw Error(`五官验收契约无效：${(error as Error).message}`);
  }
  return { step: facialStep, snapshot: finalSnapshot, document: source.document };
}

/** 获取表达式链阶段声明；前驱使用已验收五官快照的真实归属。 */
export function expressionStageFor(facial: AcceptedFacial) {
  const models = expressionModels(facialPredecessorStage(facial.snapshot, facial.document, facial.step));
  return { models, stage: (id: ExpressionsStep) => models.stage(id) };
}

/** 判断表达式快照是否按新链拥有者路径引用绑定关键形。 */
export function expressionLayoutIsChained(stagePath: string, snapshot: StepSnapshot, facial: AcceptedFacial): boolean {
  const models = expressionStageFor(facial);
  const stage = models.models.stage(stagePath.split('/')[1] as ExpressionsStep);
  for (const plan of expressionBindingPlans) {
    const binding = snapshot.parameters.bindings.find(entry => entry.id === plan.id);
    if (!binding) continue;
    if (stepFormSource(stage.path, binding.source) !== stage.sources.get(plan.id)) return false;
  }
  return true;
}

/** 校验五官来源和表情准备步骤的继承内容一致。 */
async function checkExpressionInheritance(
  taskRoot: string, facial: AcceptedFacial, step01: StepSnapshot,
): Promise<void> {
  const inherited = await inheritStepSnapshot(taskRoot, facial.step, facial.snapshot);
  if (!equalJson(step01.deformers, inherited.deformers)) {
    throw Error('表情准备快照的变形器与当前五官不一致，请从 step01_preparation 继续');
  }
  if (!equalJson(step01.physics, inherited.physics) || !equalJson(step01.vtube, inherited.vtube)) {
    throw Error('表情准备快照的物理或 VTube 表与当前五官不一致，请从 step01_preparation 继续');
  }
  const stepParams = new Map(step01.parameters.parameters.map(spec => [spec.id, spec]));
  for (const spec of facial.snapshot.parameters.parameters) {
    const current = stepParams.get(spec.id);
    if (!current || !equalJson(current, spec)) {
      throw Error('表情准备快照的上游参数与当前五官不一致：' + spec.id);
    }
  }
  const stepBindings = new Map(step01.parameters.bindings.map(binding => [binding.id, binding]));
  for (const binding of inherited.parameters.bindings) {
    const current = stepBindings.get(binding.id);
    if (!current) throw Error('表情准备快照缺少上游绑定：' + binding.id);
    if (!equalJson({ ...current, source: stepFormSource('expressions/step01_preparation', current.source) },
      { ...binding, source: stepFormSource('expressions/step01_preparation', binding.source) })) {
      throw Error('表情准备快照的上游绑定已变化：' + binding.id);
    }
  }
  const expressionParams = step01.parameters.parameters.filter(spec => expressionParameterIds.has(spec.id));
  for (const expected of expressionParameterSpecs) {
    const current = expressionParams.find(spec => spec.id === expected.id);
    if (!current) throw Error(`表情参数缺少 ${expected.id}，请从 step01_preparation 继续`);
    if (current.min !== expected.min || current.max !== expected.max || current.default !== expected.default) {
      throw Error(`表情参数 ${expected.id} 的范围或默认值被改写`);
    }
  }
}

export type ValidatedExpressions = {
  facial: AcceptedFacial;
  snapshot: StepSnapshot;
  document: string;
  catalog?: ExpressionCatalog;
};

/**
 * 校验表情阶段及上游有效性；生产准备与 Cubism 导出共用同一判定。
 * @param taskRoot 任务根目录
 * @param options through 需要核对的最后一步，默认 step04_verify
 */
export async function validateExpressionsUpstream(taskRoot: string,
  options: { through?: ExpressionsStep; facial?: AcceptedFacial } = {}): Promise<ValidatedExpressions> {
  let facial = options.facial;
  const archive = facial ? undefined : await readArchiveImport(taskRoot);
  if (!facial && archive) {
    const step = await verifyArchiveImport(taskRoot, archive);
    const { snapshot } = await readFacialSnapshot(taskRoot, step, archive.document.path);
    assertFacialContract(snapshot);
    facial = { step, snapshot, document: archive.document.path };
  }
  facial ??= await validateFacialUpstream(taskRoot);
  const through = options.through ?? 'step04_verify';
  const lastIndex = expressionsSteps.indexOf(through);
  if (lastIndex < 0) throw Error('未知的表情步骤：' + through);

  const source = await readJsonFile<{
    version?: number; kind?: string; step?: string; document?: string; canvas?: number[];
  }>(taskRoot, 'expressions/step01_preparation/source.json', '表情来源记录');
  if (source.version !== 1 || source.kind !== 'expressions-source'
    || typeof source.step !== 'string' || typeof source.document !== 'string') {
    throw Error('表情来源记录无效');
  }
  if (source.step !== facial.step) throw Error(`表情来源与当前五官上游不一致：${source.step}`);
  if (posix.normalize(source.document) !== posix.normalize(facial.document)) {
    throw Error(`表情来源画稿与当前五官不一致：${source.document}`);
  }
  await readCatalog(taskRoot, source.document, '表情继承');

  let snapshot = facial.snapshot;
  let document = source.document;
  let catalog: ExpressionCatalog | undefined;
  let previousStepSnapshot: StepSnapshot | undefined;
  for (let index = 0; index <= lastIndex; index++) {
    const id = expressionsSteps[index];
    const stepPath = 'expressions/' + id;
    const directory = join(taskRoot, stepPath);
    const { status } = await readStep(directory);
    if (status !== 'completed') throw Error(`表情步骤 ${stepPath} 尚未完成`);
    await requireFile(taskRoot, posix.join(stepPath, 'deformers.json'), `表情步骤 ${stepPath} 模型`);
    await requireFile(taskRoot, posix.join(stepPath, 'parameters.json'), `表情步骤 ${stepPath} 参数`);
    if (id === 'step02_artwork') {
      const copied = 'expressions/step02_artwork/character.kra';
      const artworkCatalog = await readCatalog(taskRoot, copied, '表情差分');
      await requireFile(taskRoot, posix.join(stepPath, 'artwork.json'), '表情差分验收报告');
      await readJsonFile(taskRoot, posix.join(stepPath, 'artwork.json'), '表情差分验收报告');
      await requireFile(taskRoot, posix.join(stepPath, 'expressions_parts_manifest.json'), '表情素材候选清单');
      await requireFile(taskRoot, posix.join(stepPath, 'notes.md'), '表情画稿记录');
      document = copied;
      const stage = expressionStageFor(facial).stage(id);
      const staged = await loadStageSnapshot(taskRoot, stepPath, artworkCatalog);
      const chained = expressionLayoutIsChained(stepPath, staged, facial);
      if (chained) await snapshotFiles(taskRoot, stage, true);
      snapshot = staged;
      previousStepSnapshot = previousStepSnapshot ?? snapshot;
      continue;
    }
    const stepCatalog = id === 'step03_binding' || id === 'step04_verify'
      ? await readCatalog(taskRoot, document, '表情差分')
      : await readCatalog(taskRoot, source.document, '表情继承');
    const loaded = await loadStageSnapshot(taskRoot, stepPath, stepCatalog);
    if (id === 'step01_preparation') {
      await checkExpressionInheritance(taskRoot, facial, loaded);
      if (expressionLayoutIsChained(stepPath, loaded, facial)) {
        await snapshotFiles(taskRoot, expressionStageFor(facial).stage(id), true);
      }
    } else {
      const stage = expressionStageFor(facial).stage(id);
      if (expressionLayoutIsChained(stepPath, loaded, facial)) {
        await snapshotFiles(taskRoot, stage, true);
      }
      if (id === 'step03_binding') {
        try {
          assertExpressionsContract(loaded);
        } catch (error) {
          throw Error(`表情绑定契约无效：${(error as Error).message}`);
        }
        const report = verifyBindingStep(loaded);
        const errors = report.diagnostics.filter(item => item.severity === 'error');
        if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
        await requireFile(taskRoot, posix.join(stepPath, 'notes.md'), '表情绑定记录');
        await requireFile(taskRoot, posix.join(stepPath, 'validation.json'), '表情绑定验收记录');
        await readJsonFile(taskRoot, posix.join(stepPath, 'validation.json'), '表情绑定验收记录');
      }
      if (id === 'step04_verify') {
        try {
          assertExpressionsContract(loaded);
        } catch (error) {
          throw Error(`表情验收契约无效：${(error as Error).message}`);
        }
        catalog = await readJsonFile<ExpressionCatalog>(taskRoot,
          posix.join(stepPath, 'expressions.json'), '表情目录');
        if (catalog?.version !== 1 || catalog?.kind !== 'expressions') throw Error('表情目录格式无效');
        const diagnostics = validateExpressionCatalog(loaded, catalog);
        const errors = diagnostics.filter(item => item.severity === 'error');
        if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
        const validation = await readJsonFile<{ stage?: string; diagnostics?: { severity?: string }[] }>(
          taskRoot, posix.join(stepPath, 'validation.json'), '表情验收记录');
        if (validation.stage !== 'all') throw Error('表情验收记录阶段无效');
        if (Array.isArray(validation.diagnostics) && validation.diagnostics.some(item => item.severity === 'error')) {
          throw Error('表情验收记录仍包含错误');
        }
        for (const file of ['expressions-overview.svg', 'expressions-overview.png', 'expressions-checks.png', 'gallery.json']) {
          await requireFile(taskRoot, posix.join(stepPath, file), '表情验收产物');
        }
      }
    }
    snapshot = loaded;
    previousStepSnapshot = loaded;
  }
  return { facial, snapshot, document, catalog };
}

/** 返回校验是否通过；供工作台与导出在诊断中报告具体原因。 */
export async function checkExpressionsUpstream(taskRoot: string,
  options: { through?: ExpressionsStep; facial?: AcceptedFacial } = {}): Promise<{ ok: true; result: ValidatedExpressions } | { ok: false; error: string }> {
  try {
    return { ok: true, result: await validateExpressionsUpstream(taskRoot, options) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
