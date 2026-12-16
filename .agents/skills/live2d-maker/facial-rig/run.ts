import { mkdir, readFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadRigMaterials, resolveStepKraPath } from '../shared/deformer/materials.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { clearStepSession, readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { stepKnowledge, selectKnowledge } from '../shared/knowledge.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { createUpscaleImageTool } from '../shared/tools/upscale_image/index.ts';
import {
  createInspectRigTool, createEditDeformerTool, createEditParameterTool, createEditFormTool, createInspectParametersTool, createViewRigTool, createEditVTubeTool, createEditExpressionTool, type RigToolContext,
} from '../shared/tools/rig.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { prepareEyePhysics } from './eye-physics.ts';
import { prepareFacialVtube } from './facial-vtube.ts';
import { prepareFacialExpressions } from './expressions.ts';
import { loadStepSnapshot, readStepTable, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { FACE_PARAM_GROUPS } from '../shared/deformer/parameter-catalog.js';
import {
  facialBindingsForStage, facialEyeRounds, facialFormGroups, facialMouthRest, facialRigSection, facialRigSteps,
  seedFacialBrows, seedFacialEyes, seedFacialMouth, type FacialRigStage,
} from '../shared/facial-rig.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { hasFile } from '../shared/step-section.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { readStep } from '../shared/step-chain.ts';
import { continuationPrefix, runContinuation } from '../shared/step-continuation.ts';
import { acquireTaskLock } from '../workflow/state.ts';
import { equalExpressions, equalJson, equalMotions } from '../shared/deformer/mutate.js';
import { createKritaTool } from '../shared/krita/tool.ts';
import { withArtwork } from '../nine-axis/finishing-step.ts';
import {
  currentFacialVerification, discoverFacialUpstream, facialArtworkKraName, facialArtworkSource,
  facialCleanOverlaysSource, facialDocument, facialEyeDetailSource, facialSource, finalizeFacialArtwork, prepareFacialArtwork,
  prepareFacialCleanOverlays, prepareFacialEyeDetail, prepareFacialRig, readFacialSnapshot, stepContentVersion,
  type FacialPartsManifest, type FacialRepairCallback,
} from './preparation.ts';
import { inheritFacialSnapshot, readInheritance } from './inheritance.ts';
import { facialEditScope } from './scope.ts';
import { facialTracking, verifyFacialRig } from './verify.ts';
import { checkHighlights, createFacialReview, expressionReview, facialMeasurements, rejectContactRegression } from './visual-review.ts';
import { readRig } from '../shared/tools/rig-context.ts';

export const help = `facial-rig — 五官绑定
pnpm facial-rig --name <任务名> [--dir <绝对运行根目录>] [--krita <可执行文件>] [--knowledge <先验知识目录>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--resume | --retry] [--to-eye-round <initial|right|gaze>] [--dry-run]
step01_artwork：继承上游九轴轻量表，复制上游最新 KRA 与 shadows.json，由 Krita agent 审计眼/眉/嘴基础部件、嘴唇内部构型与睫毛投影，并按需补绘（不新增五官参数）。
step02_clean-overlays：继承 step01_artwork 轻量表与画稿，由 Krita agent 关掉非基础特殊表情图案（星星眼、流汗、脸红等）的默认显隐开关（不新增五官参数）。
step03_mouth：继承 step02_clean-overlays 画稿与累计模型，制作 4×4 精细二维嘴形（ParamMouthForm × ParamMouthOpenY，不写 vtube.json）。
step04_brows：继承 step03_mouth 累计模型，制作左右眉六轴（ParamBrowLY/RY、Angle、Form，不写 vtube.json）。
step05_eye-detail：继承 step04_brows 累计模型，对眼珠按角色画风做晶体精修与细节分层（不新增参数）。
step06_eyes：继承 step05_eye-detail 画稿与累计模型，3 轮制作左右眼睁闭弧线、笑眼二维与视线二维（不写 vtube.json）。
step07_eye-physics：继承 step06_eyes 累计模型，制作上眼睑/真睫毛与眼内光影的果冻与晶体液体物理（支持 opacity 明灭，不改上游物理与几何）。
step08_facial-vtube：继承 step07_eye-physics 累计模型与上游头身映射，为可控五官参数校准 VTube Studio 面捕映射（vtube.json）。
step09_expressions：继承 step08_facial-vtube 累计模型，基于可控五官参数制作 12 项基础 Cubism 表情预设（expressions.json 与 expressions/*.exp3.json）。
step91_legacy-preparation（旧版占位）：补齐旧版眼/笑眼参数与空绑定。
step92_legacy-eyes（旧版占位）：旧版眼部绑定。
step94_legacy-smile（旧版占位）：旧版笑眼绑定。
step95_legacy-verify（旧版占位）：旧版五官总验收。
`;

/** 每个步骤的交付文件；用于完成标记与重试前的完整性检查。 */
const deliveries: Record<string, readonly string[]> = {
  step01_artwork: [facialArtworkKraName, 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  'step02_clean-overlays': [facialArtworkKraName, 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  step03_mouth: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step04_brows: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  'step05_eye-detail': [facialArtworkKraName, 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  step06_eyes: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  'step07_eye-physics': ['deformers.json', 'parameters.json', 'physics.json', 'notes.md'],
  'step08_facial-vtube': ['deformers.json', 'parameters.json', 'vtube.json', 'notes.md'],
  'step09_expressions': ['deformers.json', 'parameters.json', 'expressions.json', 'notes.md'],
  'step91_legacy-preparation': ['deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  'step92_legacy-eyes': ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  'step94_legacy-smile': ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  'step95_legacy-verify': ['deformers.json', 'parameters.json', 'validation.json'],
};

const stepSpecs = [
  { number: 1, note: 'artwork', requiredFiles: deliveries.step01_artwork, needs: [] },
  { number: 2, note: 'clean-overlays', requiredFiles: deliveries['step02_clean-overlays'], needs: [1] },
  { number: 3, note: 'mouth', requiredFiles: deliveries.step03_mouth, needs: [2] },
  { number: 4, note: 'brows', requiredFiles: deliveries.step04_brows, needs: [3] },
  { number: 5, note: 'eye-detail', requiredFiles: deliveries['step05_eye-detail'], needs: [4] },
  { number: 6, note: 'eyes', requiredFiles: deliveries.step06_eyes, needs: [5] },
  { number: 7, note: 'eye-physics', requiredFiles: deliveries['step07_eye-physics'], needs: [6] },
  { number: 8, note: 'facial-vtube', requiredFiles: deliveries['step08_facial-vtube'], needs: [7] },
  { number: 9, note: 'expressions', requiredFiles: deliveries['step09_expressions'], needs: [8] },
  { number: 91, note: 'legacy-preparation', requiredFiles: deliveries['step91_legacy-preparation'], needs: [4] },
  { number: 92, note: 'legacy-eyes', requiredFiles: deliveries['step92_legacy-eyes'], needs: [91] },
  { number: 94, note: 'legacy-smile', requiredFiles: deliveries['step94_legacy-smile'], needs: [92] },
  { number: 95, note: 'legacy-verify', requiredFiles: deliveries['step95_legacy-verify'], needs: [94] },
] as const;

const agentSteps: Partial<Record<string, { agent: AgentStep; stage: FacialRigStage; title: string }>> = {
  step03_mouth: { agent: 'facial_rig_mouth', stage: 'mouth', title: '嘴部绑定' },
  step04_brows: { agent: 'facial_rig_brows', stage: 'brows', title: '眉毛绑定' },
  step06_eyes: { agent: 'facial_rig_eyes', stage: 'eyes', title: '眼部绑定' },
  'step92_legacy-eyes': { agent: 'facial_rig_eyes', stage: 'eyes', title: '旧版眼部绑定' },
  'step94_legacy-smile': { agent: 'facial_rig_smile', stage: 'smile', title: '笑眼绑定' },
};

const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

export type FacialRigOptions = {
  name: string;
  dir?: string;
  krita?: string;
  knowledge?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  resume?: boolean;
  retry?: boolean;
  toEyeRound?: string;
  materialBounds?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;

export type FacialRigDependencies = {
  environment?: WorkflowEnvironment;
  agents?: Agents;
  prepare?: typeof prepareFacialRig;
  repair?: FacialRepairCallback;
  upstream?: typeof discoverFacialUpstream;
};

/** 读取步骤目录的累计快照；缺少参数文档时返回 undefined。 */
export async function readStepSnapshot(taskRoot: string, stepDir: string): Promise<StepSnapshot | undefined> {
  if (!await hasFile(join(taskRoot, stepDir, 'parameters.json'))) return undefined;
  return (await readFacialSnapshot(taskRoot, stepDir, await facialDocument(taskRoot))).snapshot;
}

/** 把上一步的累计快照复制到程序验收步骤。 */
export async function inheritSnapshot(taskRoot: string, stepDir: string, previousStep: string): Promise<StepSnapshot | undefined> {
  return (await inheritFacialSnapshot(taskRoot, stepDir, previousStep)).draft;
}

async function checkDeliveries(taskRoot: string, stepDir: string, id: string): Promise<void> {
  const missing: string[] = [];
  for (const file of deliveries[id] ?? []) {
    if (!await hasFile(join(taskRoot, stepDir, file))) missing.push(file);
  }
  if (missing.length) throw Error(`${id} 缺少非空交付文件：${missing.join('、')}`);
}

/** 校验 agent 返回的单字段约定。 */
function checkResult(name: string, result: AgentResult): void {
  let value: unknown;
  try { value = JSON.parse(result.text); }
  catch { throw Error(`${name}没有返回结果`); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !('error' in value)) {
    throw Error(`${name}结果须为 {"error":null} 或 {"error":"原因"}`);
  }
  // 空字符串与 null 等价：部分模型会用 "" 表示没有错误。
  if (typeof value.error === 'string' && value.error.trim()) throw agentOutcomeError(`${name}：${value.error}`, result);
  if (value.error !== null && value.error !== '') throw Error(`${name}结果须为 {"error":null} 或 {"error":"原因"}`);
}

async function readCompletedRounds(path: string, ids: readonly { id: string }[]): Promise<string[]> {
  const value = await readFile(path, 'utf8').then(JSON.parse, error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  if (!Array.isArray(value) || !continuationPrefix(ids, value)) throw Error('眼部轮次进度无效：' + path);
  return value;
}

/** 复用步骤会话，保留继续和恢复的 thread 语义。 */
async function withStepSession<T>(agents: Agents, sectionDir: string, id: string, run: (runner: Pick<Agents, 'run'>) => Promise<T>) {
  let saved = await readStepSession(sectionDir, id) ?? {};
  const persist = async (threadId: string | null, harness?: Harness) => {
    const next = { threadId: threadId || undefined, harness: harness ?? saved.harness };
    if (next.threadId !== saved.threadId || next.harness !== saved.harness) await writeStepSession(sectionDir, id, next);
    saved = next;
  };
  const session = agents.createSession?.(saved.threadId, {
    resumeHarness: saved.harness, onSessionStarted: persist, onThreadReplacement: async () => persist(null),
  });
  try {
    return await run({
      async run(task: AgentTask, signal?: AbortSignal) {
        const result = session ? await session.run(task, signal) : await agents.run(task, signal);
        if (result.threadId) await persist(result.threadId, result.harness);
        return result;
      },
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'threadId' in error && typeof (error as { threadId?: unknown }).threadId === 'string') {
      await persist((error as { threadId: string }).threadId);
    }
    throw error;
  } finally { await session?.close(); }
}

/**
 * 运行五官绑定 section。
 * @returns 本次执行摘要
 */
export async function runWorkflow(options: FacialRigOptions, dependencies: FacialRigDependencies = {}): Promise<string> {
  if (options.knowledge) selectKnowledge(options.knowledge);
  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root), sectionDir = join(task, 'facial-rig');
  const release = options.dryRun ? undefined : await acquireTaskLock(task);
  try {
    return await runFacialSection(task, root, sectionDir, options, dependencies);
  } finally { await release?.(); }
}

async function runFacialSection(task: string, root: string, sectionDir: string, options: FacialRigOptions,
  dependencies: FacialRigDependencies): Promise<string> {
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(facialRigSteps, selection);
  const modernEyeRounds = ['initial', 'smile', 'gaze'] as const;
  const legacyEyeRounds = Object.keys(facialEyeRounds);
  const eyeLimit = options.toEyeRound === undefined ? undefined
    : range?.from === 6 && range.to === 6
      ? modernEyeRounds.indexOf(options.toEyeRound as typeof modernEyeRounds[number]) + 1
      : range?.from === 92 && range.to === 92
        ? legacyEyeRounds.indexOf(options.toEyeRound) + 1
        : 0;
  if (eyeLimit !== undefined && !eyeLimit) {
    throw Error('--to-eye-round 需配合 --step step06_eyes（initial/smile/gaze）或 --step step92_legacy-eyes（initial/right/gaze）');
  }
  let partialEyeStep = false;
  if (options.retry && (!options.step || options.resume)) throw Error('--retry 需要指定一个 --step，且不能与 --resume 一起使用');
  // 范围只决定要执行哪些步骤；步骤链必须完整，runSection 才能按 needs 解析前置交付。
  const steps = stepSpecs;
  if (range && range.from > range.to) throw Error('所选的五官步骤范围为空');
  const progress = options.progress ?? (() => {});
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  let summary = 'facial-rig：所选步骤均已完成';
  let pool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    const dispatcher = pool ??= new AgentDispatcher({
      environment, cwd: sectionDir, logDirectory: join(sectionDir, 'agents'), progress, agentConcurrency: 1,
    });
    return { run: dispatcher.run.bind(dispatcher), createSession: dispatcher.createSession.bind(dispatcher) };
  };

  const stepDirectory = (id: string) => join(sectionDir, id);
  /** 任务根目录下的步骤相对路径；快照与工具都按这个路径读写。 */
  const stepPath = (id: string) => posix.join(facialRigSection, id);
  const previousStep = (id: string) => {
    const index = facialRigSteps.indexOf(id as typeof facialRigSteps[number]);
    return index > 0 ? facialRigSteps[index - 1] : undefined;
  };

  const refresh = new Set<string>();
  let upstreamChoice: string | undefined;
  if (!options.dryRun) {
    for (const [index, id] of facialRigSteps.entries()) {
      const stepNum = stepSpecs[index].number;
      if (stepNum > (range?.to ?? Infinity)) break;
      const previous = previousStep(id);
      const directory = stepDirectory(id);
      const { status } = await readStep(directory);
      if (options.retry && stepNum === range?.from) {
        if (previous && refresh.has(previous)) throw Error(`前置步骤 ${previous} 缺少有效交付，请先完成该步骤。`);
        await clearStepSession(sectionDir, id, 'retry');
        if (status !== 'absent') {
          const archive = join(sectionDir, '.retries');
          await mkdir(archive, { recursive: true });
          await rename(directory, join(archive, id + '-' + randomUUID()));
        }
        refresh.add(id);
        continue;
      }
      if (status !== 'completed') {
        refresh.add(id);
        continue;
      }
      const complete = (await Promise.all(deliveries[id].map(file => hasFile(join(directory, file))))).every(Boolean);
      let current = complete;
      if (id === 'step01_artwork') {
        const source = await facialArtworkSource(task);
        if (source || complete) {
          upstreamChoice = await (dependencies.upstream ?? discoverFacialUpstream)(task);
          const upstreamDoc = toTaskPath(task, await resolveStepKraPath(task, upstreamChoice));
          current = complete && !!source && source.step === upstreamChoice && source.upstreamDocument === upstreamDoc
            && source.inputVersion === await stepContentVersion(task, upstreamChoice, upstreamDoc);
        }
      } else if (id === 'step02_clean-overlays') {
        const source = await facialCleanOverlaysSource(task);
        const artwork = await facialArtworkSource(task);
        current = !refresh.has('step01_artwork') && complete && !!source && !!artwork
          && source.inputVersion === await stepContentVersion(task, 'facial-rig/step01_artwork', artwork.document);
      } else if (id === 'step05_eye-detail') {
        const source = await facialEyeDetailSource(task);
        const prevDoc = await facialDocument(task, 'step04_brows');
        current = !refresh.has('step04_brows') && complete && !!source && !!prevDoc
          && source.inputVersion === await stepContentVersion(task, 'facial-rig/step04_brows', prevDoc);
      } else if (id === 'step91_legacy-preparation') {
        const source = await facialSource(task);
        const clean = await facialCleanOverlaysSource(task);
        const artwork = clean ?? await facialArtworkSource(task);
        if (source || complete) {
          upstreamChoice ??= artwork?.step ?? await (dependencies.upstream ?? discoverFacialUpstream)(task);
          const document = artwork?.document ?? toTaskPath(task, await resolveStepKraPath(task, upstreamChoice));
          current = !refresh.has('step04_brows') && !refresh.has('step03_mouth') && !refresh.has('step02_clean-overlays') && complete && !!source
            && source.step === upstreamChoice && source.document === document
            && source.inputVersion === await stepContentVersion(task, upstreamChoice, document);
        }
      } else if (current && previous) {
        const receipt = await readInheritance(task, stepPath(id));
        current = !refresh.has(previous) && receipt?.version === await stepContentVersion(task, stepPath(previous));
        if (current && id === 'step95_legacy-verify') current = await currentFacialVerification(task, stepPath(id));
      }
      if (!current) {
        if (stepNum < (range?.from ?? 1)) throw Error(`前置步骤 ${id} 的继承或交付已过期，请从该步继续。`);
        refresh.add(id);
        await rename(join(directory, '.completed'), join(directory, '.running'));
      }
    }
  }

  const readManifest = async (id: string): Promise<FacialPartsManifest> => {
    const candidates = id === 'step06_eyes' || id === 'step07_eye-physics' || id === 'step08_facial-vtube' || id === 'step09_expressions'
      ? ['step05_eye-detail', 'step02_clean-overlays', 'step01_artwork', 'step91_legacy-preparation']
      : id === 'step03_mouth' || id === 'step04_brows'
        ? ['step02_clean-overlays', 'step01_artwork', 'step91_legacy-preparation']
        : ['step91_legacy-preparation', 'step05_eye-detail', 'step02_clean-overlays', 'step01_artwork'];
    for (const dir of candidates) {
      const file = join(stepDirectory(dir), 'facial_parts_manifest.json');
      if (await hasFile(file)) return JSON.parse(await readFile(file, 'utf8')) as FacialPartsManifest;
    }
    throw Error(`缺少五官候选图层清单（facial_parts_manifest.json）`);
  };

  /** 现代通用自由步骤的最小写入边界：只守上游表不被破坏，不限制图层名或固定关键点。 */
  const freeFacialScope = (upstream: StepSnapshot, allowedParameterIds: readonly string[], writableFormIds: readonly string[]) => {
    const allowedParams = new Set(allowedParameterIds);
    const allowedForms = new Set(writableFormIds);
    const upstreamParams = new Map(upstream.parameters.parameters.filter(p => !allowedParams.has(p.id)).map(p => [p.id, p]));
    const upstreamBindings = new Map(upstream.parameters.bindings.filter(b => !allowedForms.has(b.source)).map(b => [b.id, b]));
    return {
      writableForms: writableFormIds,
      assertEdit(next: StepSnapshot): void {
        if (!equalMotions(upstream, next)) throw Error('本步不能修改上游动画');
        if (!equalExpressions(upstream, next)) throw Error('本步不能修改上游表情');
        if (!equalJson(next.physics, upstream.physics) || !equalJson(next.vtube, upstream.vtube)) {
          throw Error('本步不能修改 physics 或 vtube 配置');
        }
        for (const [paramId, spec] of upstreamParams) {
          const current = next.parameters.parameters.find(p => p.id === paramId);
          if (!equalJson(current, spec)) throw Error(`本步不能改动上游参数 ${paramId}`);
        }
        for (const spec of next.parameters.parameters) {
          if (!upstreamParams.has(spec.id) && !allowedParams.has(spec.id)) {
            throw Error(`本步只能增改 ${allowedParameterIds.join(' / ')} 参数，不能新增 ${spec.id}`);
          }
        }
        for (const [bindingId, binding] of upstreamBindings) {
          const current = next.parameters.bindings.find(b => b.id === bindingId);
          if (!equalJson(current, binding)) throw Error(`本步不能改动上游绑定 ${bindingId}`);
        }
        for (const binding of next.parameters.bindings) {
          if (!upstreamBindings.has(binding.id) && !allowedForms.has(binding.source)) {
            throw Error(`本步新增或修改的绑定 ${binding.id} 只能指向 ${writableFormIds.join(' / ')}`);
          }
        }
        for (const [source, group] of upstream.forms) {
          if (allowedForms.has(source)) continue;
          if (!equalJson(next.forms.get(source), group)) throw Error(`本步不能改写上游表单 ${source}`);
        }
        for (const source of next.forms.keys()) {
          if (!upstream.forms.has(source) && !allowedForms.has(source)) {
            throw Error(`本步不能新建表单 ${source}`);
          }
        }
      },
    };
  };

  const runAgentStep = async (id: string, config: NonNullable<typeof agentSteps[string]>) => {
    const step = stepPath(id);
    const previous = previousStep(id)!;
    const faceGroupIds = (groupId: string) => FACE_PARAM_GROUPS.find(group => group.id === groupId)?.ids ?? [];
    const freeStep = id === 'step03_mouth'
      ? { params: faceGroupIds('mouth'), forms: [facialFormGroups.mouth] }
      : id === 'step04_brows'
        ? { params: faceGroupIds('brows'), forms: [facialFormGroups.browLeft, facialFormGroups.browRight] }
        : id === 'step06_eyes'
          ? { params: [...faceGroupIds('eyes'), ...faceGroupIds('gaze')], forms: [facialFormGroups.eyeLeft, facialFormGroups.eyeRight, facialFormGroups.eyeBall] }
          : undefined;
    const manifest = await readManifest(id);
    const candidates = manifest.groups[config.stage === 'brows' ? 'brow' : config.stage === 'mouth' ? 'mouth' : 'eye'];
    const layerIds = new Set(candidates.map(layer => layer.uuid));
    const kraPath = await facialDocument(task, id) ?? toTaskPath(task, await resolveStepKraPath(task, stepPath(previous)));
    const materials = dependencies.agents && !options.materialBounds ? undefined
      : await loadRigMaterials(task, stepDirectory(id), { kraPath, krita: options.krita });
    const seed = id === 'step03_mouth'
      ? (snapshot: StepSnapshot) => seedFacialMouth(snapshot, facialMouthRest(snapshot))
      : id === 'step04_brows'
        ? seedFacialBrows
        : id === 'step06_eyes'
          ? seedFacialEyes
          : undefined;
    const { upstream, draft, changed } = await inheritFacialSnapshot(task, step, stepPath(previous), config.stage, layerIds, step, materials, seed);
    const knowledge = stepKnowledge('facial-rig', id);
    const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
    const stagePlans = facialBindingsForStage(config.stage, facialMouthRest(upstream));
    const wholeStep = freeStep
      ? freeFacialScope(upstream, freeStep.params, freeStep.forms)
      : facialEditScope(upstream, stagePlans, layerIds, config.stage === 'smile' ? layerIds : undefined);
    const rounds = knowledge.rounds('main');
    const multi = id === 'step06_eyes' || id === 'step92_legacy-eyes';
    const selectedRounds = multi && eyeLimit !== undefined ? rounds.slice(0, eyeLimit) : rounds;
    const expectedRoundIds = id === 'step06_eyes' ? modernEyeRounds.join(',') : Object.keys(facialEyeRounds).join(',');
    if (multi && rounds.map(round => round.id).join(',') !== expectedRoundIds) {
      throw Error(`眼部步骤 ${id} 需要依次配置 ${expectedRoundIds} 三个轮次`);
    }
    const progressPath = join(stepDirectory(id), 'rounds.json');
    const completed = multi ? await readCompletedRounds(progressPath, rounds) : [];
    const checkpoint = (round: string) => posix.join(step, '.accepted', round);
    const load = (path: string) => loadStepSnapshot(task, path, upstream.layers, { canvas: upstream.canvas, includeLocalForms: true });
    const lastAccepted = completed.at(-1);
    let accepted = lastAccepted ? await load(checkpoint(lastAccepted)) : upstream;
    if (lastAccepted) {
      // Rebase the accepted prefix as well, using its own authored contribution.
      accepted = (await inheritFacialSnapshot(task, checkpoint(lastAccepted), stepPath(previous), 'eyes', layerIds, step, materials, seed)).draft;
    }
    const notesPath = join(stepDirectory(id), 'notes.md');
    const reportPath = join(stepDirectory(id), 'validation.json');
    const visualDiagnostics: Awaited<ReturnType<ReturnType<typeof createFacialReview>['review']>>['diagnostics'] = [];
    const validate = async (snapshot: StepSnapshot) => {
      wholeStep.assertEdit(snapshot);
      if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) throw Error(`${config.title}缺少 notes.md 制作记录`);
      if (freeStep) {
        const authoredPoses = freeStep.forms.flatMap(source => {
          const group = snapshot.forms.get(source);
          return Object.keys(group?.poses ?? {}).filter(name => name !== 'rest' && Object.keys(group!.poses[name] ?? {}).length > 0);
        });
        if (!authoredPoses.length) throw Error(`${config.title}尚未写入任何关键形`);
        await writeAtomic(reportPath, JSON.stringify({ stage: config.stage, authoredPoses }, null, 2) + '\n');
        return;
      }
      const report = verifyFacialRig(snapshot, config.stage);
      report.diagnostics.push(...visualDiagnostics);
      await writeAtomic(reportPath, JSON.stringify(report, null, 2) + '\n');
    };
    if (!multi && changed && config.stage !== 'smile' && await hasFile(reportPath) && await hasFile(notesPath)) {
      await validate(draft);
      progress(`facial-rig/${id} 已重新合入原有关键形`);
      return;
    }
    if (options.resume) await clearStepSession(sectionDir, id, 'resume');
    if (completed.length < selectedRounds.length && !dependencies.agents) {
      await preflightAgentSteps(environment, [config.agent], { runsRoot: root, progress, env: environment.env });
    }
    await withStepSession(dependencies.agents ?? agents(), sectionDir, id, runner => runContinuation({
      rounds: selectedRounds, completed, signal: options.signal,
      async run(round, { last }) {
        const plans = multi && !freeStep ? stagePlans.filter(plan => facialEyeRounds[round.id].includes(plan.id)) : stagePlans;
        const frozen = new Set(config.stage === 'smile' ? layerIds : []);
        if (multi && !freeStep && completed.length) {
          for (const source of new Set(stagePlans.map(plan => plan.source))) {
            for (const pose of Object.values(accepted.forms.get(source)?.poses ?? {})) {
              for (const id of Object.keys(pose)) frozen.add(id);
            }
          }
        }
        const side = round.id === 'initial' ? 'left' : 'right';
        const editableLayers = multi && !freeStep && round.id !== 'gaze'
          ? new Set(candidates.filter(layer => !layer.side || layer.side === side).map(layer => layer.uuid)) : layerIds;
        const scope = freeStep
          ? freeFacialScope(accepted, freeStep.params, freeStep.forms)
          : facialEditScope(accepted, plans, editableLayers, frozen);
        if (multi) scope.assertEdit(await load(step));
        const checkContact = !freeStep && (config.stage === 'smile' || (multi && round.id !== 'gaze'));
        const context: RigToolContext = {
          taskRoot: task, stepDir: step, kraPath, krita: options.krita, upstream: accepted, ...scope,
          reviewEdit: checkContact ? (current, next) => rejectContactRegression(current, next, plans, editableLayers) : undefined,
        };
        const faceIds = config.stage === 'smile' || config.stage === 'brows'
          ? new Set([...manifest.groups.brow, ...manifest.groups.eye,
            ...(config.stage === 'smile' ? manifest.groups.mouth : [])].map(layer => layer.uuid)) : undefined;
        const visual = freeStep ? undefined : createFacialReview(context, plans, editableLayers, round.id, faceIds);
        const provided = [
          createInspectRigTool(context), createEditDeformerTool(context),
          ...(freeStep ? [createEditParameterTool(context), createBitmapTool(task, join(stepDirectory(id), 'observations'))] : []),
          createEditFormTool(context), createInspectParametersTool(context), createViewRigTool(context),
        ];
        const title = multi ? `${config.title} · ${round.id}` : config.title;
        const agentTask: AgentTask = {
          step: config.agent, name: title, cwd: sectionDir, outputDirectory: stepDirectory(id),
          outputSchema, tools: knowledge.tools('main', provided),
          prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task, round }), paths),
        };
        const started = performance.now();
        accepted = await checkedTurn({
          agents: runner, task: agentTask, records: join(stepDirectory(id), 'checks', round.id), signal: options.signal,
          check: async result => {
            checkResult(title, result);
            return asCheck('invalid-output', async () => {
              const snapshot = await load(step);
              scope.assertEdit(snapshot);
              if (!freeStep) {
                verifyFacialRig(snapshot, config.stage, plans);
                if (materials && visual) {
                  const evidence = await visual.review(options.signal ?? new AbortController().signal);
                  const problems = evidence.diagnostics.filter(item => item.severity === 'error');
                  if (problems.length) throw Error(problems.map(item => item.message).join('\n') + `\n${evidence.savedPath}`);
                  visualDiagnostics.push(...evidence.diagnostics);
                }
              }
              if (last && !multi) await validate(snapshot);
              return snapshot;
            });
          },
        });
        progress(`facial-rig/${id} ${round.id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
      },
      async commit(round) {
        if (!multi) return;
        await saveStepSnapshot(task, checkpoint(round.id), accepted, {
          writableForms: [...accepted.forms.keys()], writableAnimations: [], writableExpressions: [],
          writeMotions: await readStepTable(task, step, 'motions') !== undefined,
          writeExpressions: await readStepTable(task, step, 'expressions') !== undefined,
        });
        // The checkpoint has the same parent as the step itself.
        const receipt = await readInheritance(task, step);
        if (!receipt) throw Error('缺少眼部继承记录');
        await writeAtomic(join(task, checkpoint(round.id), 'inheritance.json'), JSON.stringify(receipt) + '\n');
        completed.push(round.id);
        await writeAtomic(progressPath, JSON.stringify(completed) + '\n');
      },
    }));
    if (multi && completed.length < rounds.length) {
      partialEyeStep = true;
      summary = `facial-rig/${id} 已通过 ${completed.length}/${rounds.length} 个轮次的程序验收`;
      return;
    }
    if (multi) {
      const snapshot = await load(step);
      if (!freeStep) facialEditScope(accepted, [], new Set()).assertEdit(snapshot);
      // 多轮眼部由管线分轮验收，agent 可能没有单独写记录；这里补齐可审计的轮次摘要。
      if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
        await writeAtomic(notesPath,
          `# ${config.title}\n\n- 轮次：${completed.join('、')} 均通过程序验收。\n- 逐条绑定的位移与诊断见 validation.json。\n`);
      }
      await validate(snapshot);
    }
    summary = `facial-rig/${id} 已完成：${config.title}`;
  };

  const plan = await runSection({
    directory: sectionDir, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async finished(step) { return (step.id !== 'step06_eyes' && step.id !== 'step92_legacy-eyes') || !partialEyeStep; },
    async step(step, status): Promise<(() => Promise<void>) | undefined> {
      if (status === 'completed') {
        await checkDeliveries(task, stepPath(step.id), step.id);
        return undefined;
      }
      const id = step.id;
      if (options.dryRun) {
        return async () => { summary = `[dry-run] facial-rig/${id}`; };
      }
      if (id === 'step01_artwork' || id === 'step02_clean-overlays' || id === 'step05_eye-detail') {
        const isArtwork = id === 'step01_artwork';
        const isEyeDetail = id === 'step05_eye-detail';
        const editsDeformers = isArtwork || isEyeDetail;
        const role: AgentStep = isArtwork
          ? 'facial_rig_artwork'
          : isEyeDetail
            ? 'facial_rig_eye_detail'
            : 'facial_rig_clean_overlays';
        const title = isArtwork
          ? '五官画稿补全'
          : isEyeDetail
            ? '眼部晶体精修与细节分层'
            : '隐藏非基础表情图案';
        return async () => {
          const stepDir = stepPath(id);
          const { snapshot: baseline, source: preparedSource } = isArtwork
            ? await prepareFacialArtwork(task, stepDir, upstreamChoice ?? await (dependencies.upstream ?? discoverFacialUpstream)(task))
            : isEyeDetail
              ? await prepareFacialEyeDetail(task, stepDir)
              : await prepareFacialCleanOverlays(task, stepDir);
          const knowledge = stepKnowledge('facial-rig', id);
          const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
          const notesPath = join(stepDirectory(id), 'notes.md');
          const assertArtworkDeformers = (next: StepSnapshot) => {
            if (!equalMotions(baseline, next) || !equalExpressions(baseline, next) || !equalJson(next.parameters, baseline.parameters)
              || !equalJson(next.physics, baseline.physics)
              || !equalJson(next.vtube, baseline.vtube)) {
              throw Error(`${title}不能改写上游参数、物理、动画、表情或面捕映射表`);
            }
            const baseRest = { ...baseline.deformers, parents: undefined };
            const nextRest = { ...next.deformers, parents: undefined };
            if (!equalJson(nextRest, baseRest)) {
              throw Error(`${title}只允许为新建图层挂接已有上游父变形器，不能增删或改写已有变形器`);
            }
            const baseParents = baseline.deformers.parents ?? {};
            const nextParents = next.deformers.parents ?? {};
            for (const [uuid, parent] of Object.entries(baseParents)) {
              if (nextParents[uuid] !== parent) {
                throw Error(`${title}不能改动已有图层 ${uuid} 的上游父变形器归属`);
              }
            }
          };
          const artworkTools = (instance: Parameters<typeof createKritaTool>[0]) => {
            const baseTools = [createKritaTool(instance, task), createBitmapTool(task, join(stepDirectory(id), 'observations'))];
            if (!editsDeformers) return baseTools;
            const rigContext: RigToolContext = {
              taskRoot: task, stepDir, kraPath: preparedSource.document,
              krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
              upstream: baseline, writableForms: [], assertEdit: assertArtworkDeformers,
            };
            return knowledge.tools('main', [
              ...baseTools,
              ...(isEyeDetail ? [createUpscaleImageTool()] : []),
              createInspectRigTool(rigContext),
              createInspectParametersTool(rigContext),
              createEditDeformerTool(rigContext),
              createViewRigTool(rigContext),
            ]);
          };
          if (options.resume) await clearStepSession(sectionDir, id, 'resume');
          await withArtwork({
            root, task, directory: sectionDir, environment, progress, role,
            injected: Boolean(dependencies.agents), krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
            signal: options.signal,
          }, async instance => {
            await withStepSession(dependencies.agents ?? agents(), sectionDir, id, async runner => {
              await checkedTurn({
                agents: runner, signal: options.signal, records: join(stepDirectory(id), 'checks', 'main'),
                task: {
                  step: role, name: title, cwd: sectionDir, outputDirectory: stepDirectory(id),
                  outputSchema, shell: true,
                  tools: artworkTools(instance),
                  prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }).trim(), paths),
                },
                async check(result) {
                  checkResult(title, result);
                  await asCheck('invalid-output', async () => {
                    if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                      throw Error(`${title}缺少 notes.md 记录`);
                    }
                    const { source } = await finalizeFacialArtwork(task, stepDir);
                    const { snapshot: current } = await readFacialSnapshot(task, stepDir, source.document);
                    if (editsDeformers) {
                      assertArtworkDeformers(current);
                    } else if (!equalMotions(baseline, current) || !equalExpressions(baseline, current) || !equalJson(current.parameters, baseline.parameters)
                      || !equalJson(current.deformers, baseline.deformers)
                      || !equalJson(current.physics, baseline.physics)
                      || !equalJson(current.vtube, baseline.vtube)) {
                      throw Error(`${title}只修改画稿，不能改写上游累计模型表`);
                    }
                    if (editsDeformers && baseline.deformers.deformers.length > 0) {
                      const baselineLayerIds = new Set(baseline.layers.map(item => item.uuid));
                      const deformerIds = new Set(current.deformers.deformers.map(item => item.id));
                      const parents = current.deformers.parents ?? {};
                      const unbound = current.layers.filter(layer => {
                        if (layer.nodeType !== 'paintlayer' || !layer.effectiveVisible || baselineLayerIds.has(layer.uuid)) return false;
                        const parent = parents[layer.uuid];
                        return !parent || !deformerIds.has(parent);
                      });
                      if (unbound.length) {
                        throw Error('以下新建可见图层尚未挂入上游父变形器（请用 edit_deformer 挂回对应变形器）：'
                          + unbound.map(item => `${item.name}（${item.uuid}）`).join('、'));
                      }
                    }
                  });
                },
              });
            });
          });
          await checkDeliveries(task, stepDir, id);
          summary = `facial-rig/${id} 已完成：${title}`;
        };
      }
      if (id === 'step07_eye-physics') {
        return async () => {
          const stepDir = stepPath(id);
          const previous = stepPath(previousStep(id)!);
          const manifest = await readManifest(id).catch(() => undefined);
          const { context, project, verify } = await prepareEyePhysics(task, stepDir, previous, {
            krita: options.krita,
            materialBounds: options.materialBounds,
            injectedAgents: Boolean(dependencies.agents),
            manifest,
          });
          const knowledge = stepKnowledge('facial-rig', id);
          const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
          const notesPath = join(stepDirectory(id), 'notes.md');
          const role: AgentStep = 'facial_rig_eye_physics';
          const title = '眼部果冻与光效物理';
          if (options.resume) await clearStepSession(sectionDir, id, 'resume');
          if (!dependencies.agents) {
            await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
          }
          const rounds = knowledge.rounds('main');
          const progressPath = join(stepDirectory(id), 'rounds.json');
          const completed = await readCompletedRounds(progressPath, rounds);
          const provided = [
            createEditPhysicsTool(context),
            createEditParameterTool(context),
            createEditFormTool(context, project),
            createInspectRigTool(context),
            createInspectParametersTool(context),
            createViewRigTool(context, { editablePhysics: context.source }),
            createBitmapTool(task, join(stepDirectory(id), 'observations')),
          ];
          await withStepSession(dependencies.agents ?? agents(), sectionDir, id, runner => runContinuation({
            rounds, completed, signal: options.signal,
            async run(round, { last }) {
              const roundTitle = rounds.length > 1 ? `${title} · ${round.id}` : title;
              const started = performance.now();
              await checkedTurn({
                agents: runner, signal: options.signal, records: join(stepDirectory(id), 'checks', round.id),
                task: {
                  step: role, name: roundTitle, cwd: sectionDir, outputDirectory: stepDirectory(id),
                  outputSchema, tools: knowledge.tools('main', provided),
                  prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task, round }).trim(), paths),
                },
                async check(result) {
                  checkResult(roundTitle, result);
                  await asCheck('invalid-output', async () => {
                    await verify();
                    if (last && !(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                      throw Error(`${title}缺少 notes.md 制作记录`);
                    }
                  });
                },
              });
              progress(`facial-rig/${id} ${round.id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
            },
            async commit(round) {
              completed.push(round.id);
              await writeAtomic(progressPath, JSON.stringify(completed) + '\n');
            },
          }));
          await checkDeliveries(task, stepDir, id);
          summary = `facial-rig/${id} 已完成：${title}`;
        };
      }
      if (id === 'step08_facial-vtube') {
        return async () => {
          const stepDir = stepPath(id);
          const previous = stepPath(previousStep(id)!);
          const { context, allowedOutputs, verify } = await prepareFacialVtube(task, stepDir, previous, {
            krita: options.krita,
            materialBounds: options.materialBounds,
            injectedAgents: Boolean(dependencies.agents),
          });
          const knowledge = stepKnowledge('facial-rig', id);
          const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
          const notesPath = join(stepDirectory(id), 'notes.md');
          const role: AgentStep = 'facial_rig_vtube';
          const title = '五官面捕映射';
          if (options.resume) await clearStepSession(sectionDir, id, 'resume');
          if (!dependencies.agents) {
            await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
          }
          const provided = [
            createInspectRigTool(context),
            createInspectParametersTool(context),
            createEditVTubeTool(context, { allowedOutputs }),
            createViewRigTool(context),
            createBitmapTool(task, join(stepDirectory(id), 'observations')),
          ];
          const started = performance.now();
          await withStepSession(dependencies.agents ?? agents(), sectionDir, id, async runner => {
            await checkedTurn({
              agents: runner, signal: options.signal, records: join(stepDirectory(id), 'checks'),
              task: {
                step: role, name: title, cwd: sectionDir, outputDirectory: stepDirectory(id),
                outputSchema, tools: knowledge.tools('main', provided),
                prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }).trim(), paths),
              },
              async check(result) {
                checkResult(title, result);
                await asCheck('invalid-output', async () => {
                  await verify();
                  if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                    throw Error(`${title}缺少 notes.md 制作记录`);
                  }
                });
              },
            });
          });
          progress(`facial-rig/${id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
          await checkDeliveries(task, stepDir, id);
          summary = `facial-rig/${id} 已完成：${title}`;
        };
      }
      if (id === 'step09_expressions') {
        return async () => {
          const stepDir = stepPath(id);
          const previous = stepPath(previousStep(id)!);
          const { context, allowedParameters, verify } = await prepareFacialExpressions(task, stepDir, previous, {
            krita: options.krita,
            materialBounds: options.materialBounds,
            injectedAgents: Boolean(dependencies.agents),
          });
          const knowledge = stepKnowledge('facial-rig', id);
          const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
          const notesPath = join(stepDirectory(id), 'notes.md');
          const role: AgentStep = 'facial_rig_expressions';
          const title = '基础表情预设';
          if (options.resume) await clearStepSession(sectionDir, id, 'resume');
          if (!dependencies.agents) {
            await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
          }
          const provided = [
            createInspectRigTool(context),
            createInspectParametersTool(context),
            createEditExpressionTool(context, { allowedParameters }),
            createViewRigTool(context),
            createBitmapTool(task, join(stepDirectory(id), 'observations')),
          ];
          const started = performance.now();
          await withStepSession(dependencies.agents ?? agents(), sectionDir, id, async runner => {
            await checkedTurn({
              agents: runner, signal: options.signal, records: join(stepDirectory(id), 'checks'),
              task: {
                step: role, name: title, cwd: sectionDir, outputDirectory: stepDirectory(id),
                outputSchema, tools: knowledge.tools('main', provided),
                prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }).trim(), paths),
              },
              async check(result) {
                checkResult(title, result);
                await asCheck('invalid-output', async () => {
                  await verify();
                  if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                    throw Error(`${title}缺少 notes.md 制作记录`);
                  }
                });
              },
            });
          });
          progress(`facial-rig/${id} 已通过程序验收，${Math.round((performance.now() - started) / 1000)} 秒`);
          await checkDeliveries(task, stepDir, id);
          summary = `facial-rig/${id} 已完成：${title}`;
        };
      }
      if (id === 'step91_legacy-preparation') {
        return async () => {
          const clean = await facialCleanOverlaysSource(task);
          const artwork = clean ?? await facialArtworkSource(task);
          await (dependencies.prepare ?? prepareFacialRig)(task, stepPath(id),
            upstreamChoice ?? artwork?.step ?? await (dependencies.upstream ?? discoverFacialUpstream)(task), {
              krita: options.krita,
              documentOverride: artwork?.document,
              materialBounds: options.materialBounds ?? Boolean(options.krita),
              repair: dependencies.repair,
            });
          const manifest = JSON.parse(await readFile(join(stepDirectory(id), 'facial_parts_manifest.json'), 'utf8')) as FacialPartsManifest;
          const hiddenList = manifest.groups.special.length
            ? manifest.groups.special.map(item => `${item.path}（KRA 默认隐藏）`).join('、')
            : '无';
          const auditLine = manifest.audit.complete
            ? '基础眼、眉、嘴部件齐全。'
            : `缺失基础部件（需按拆分先验补绘并摆入 KRA）：${manifest.audit.missing.map(item =>
              `${item.region}${item.side ? `/${item.side}` : ''}/${item.part}${item.replacedBySpecial ? '（被特殊符号替代）' : ''}`).join('、')}。`;
          await writeAtomic(join(stepDirectory(id), 'notes.md'),
            `# 五官参数准备（旧版占位）\n\n- 已继承上游画稿与累计快照，补齐旧版眼/眉/笑眼参数与空绑定，候选图层见 facial_parts_manifest.json。\n- 非基础特殊表情图案（已在 KRA 关掉默认开关，留待后续特殊表情篇）：${hiddenList}。\n- 基础五官完整性检查：${auditLine}\n`);
          await checkDeliveries(task, stepPath(id), id);
          summary = 'facial-rig/step91_legacy-preparation 已完成：五官参数与空绑定';
        };
      }
      if (id === 'step95_legacy-verify') {
        return async () => {
          const previous = previousStep(id);
          const snapshot = previous
            ? await inheritSnapshot(task, stepPath(id), stepPath(previous))
            : await readStepSnapshot(task, stepPath(id));
          if (!snapshot) throw Error('缺少待验收的五官累计快照');
          const kraPath = await facialDocument(task);
          const context = { taskRoot: task, stepDir: stepPath(id), kraPath, krita: options.krita };
          await writeAtomic(join(stepDirectory(id), 'vtube.json'), JSON.stringify(facialTracking(snapshot), null, 2) + '\n');
          const rig = options.materialBounds ? await readRig(context) : undefined;
          const report = verifyFacialRig(rig?.snapshot ?? snapshot, 'all');
          let preview: string | undefined;
          if (rig) {
            const manifest = await readManifest(id);
            const { eye, mouth } = manifest.groups;
            const plans = facialBindingsForStage('all', facialMouthRest(snapshot));
            for (const plan of plans) {
              if (plan.id === 'eye-ball-y' || plan.id === 'eye-r-smile') continue;
              const candidates = plan.stage === 'mouth' ? mouth : plan.stage === 'brows' ? manifest.groups.brow : eye;
              const side = plan.id === 'eye-l-open' ? 'left' : plan.id === 'eye-r-open' ? 'right' : undefined;
              const ids = new Set(candidates.filter(layer => !side || !layer.side || layer.side === side).map(layer => layer.uuid));
              report.diagnostics.push(...await facialMeasurements(rig, [plan], ids));
            }
            const signal = options.signal ?? new AbortController().signal;
            report.diagnostics.push(...await checkHighlights(rig, new Set(eye.map(l => l.uuid)), signal));
            preview = await expressionReview(context, rig, manifest, signal);
          }
          const outputVersion = await stepContentVersion(task, stepPath(id));
          await writeAtomic(join(stepDirectory(id), 'validation.json'), JSON.stringify({ ...report, outputVersion, preview }, null, 2) + '\n');
          const errors = report.diagnostics.filter(item => item.severity === 'error');
          if (errors.length) throw Error(errors.map(item => item.message).join('\n'));
          await checkDeliveries(task, stepPath(id), id);
          summary = 'facial-rig/step06_verify 已完成：五官验收记录';
        };
      }
      const config = agentSteps[id];
      if (!config) throw Error(`未实现的五官步骤：${id}`);
      return async () => {
        await runAgentStep(id, config);
        if (!partialEyeStep) await checkDeliveries(task, stepPath(id), id);
      };
    },
  });
  return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' }, dir: { type: 'string' }, krita: { type: 'string' }, knowledge: { type: 'string' },
      step: { type: 'string' }, 'from-step': { type: 'string' }, 'to-step': { type: 'string' },
      resume: { type: 'boolean' },
      retry: { type: 'boolean' },
      'to-eye-round': { type: 'string' },
      'dry-run': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  const controller = new AbortController();
  const stop = () => controller.abort(Error('五官流水线已暂停，草稿和轮次记录保留'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  runWorkflow({
    name: values.name, dir: values.dir, krita: values.krita, knowledge: values.knowledge,
    step: values.step,
    selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    materialBounds: true,
    dryRun: values['dry-run'], resume: values.resume, retry: values.retry, toEyeRound: values['to-eye-round'], signal: controller.signal,
    progress: message => console.log(message),
  }).then(summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; })
    .finally(() => { process.off('SIGINT', stop); process.off('SIGTERM', stop); });
}
