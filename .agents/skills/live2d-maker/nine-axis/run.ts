import { join } from 'node:path';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { taskDirectory, resolveInput, resolveRunsDirectory } from '../shared/paths.ts';
import { stepKnowledge, type KnowledgeRole } from '../shared/knowledge.ts';
import { rangeSummary, requireStepInputs, runSection, stepName } from '../shared/step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { agentWorkflowStep } from '../shared/agent-knowledge.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { CheckFailure, asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { preflightAgentSteps, sectionAgentSteps } from '../shared/agents/preflight.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { SectionKrita, kritaRecordFile } from '../shared/krita/section-krita.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import { createBitmapTool } from '../shared/part/bitmap-tool.ts';
import { createSvgPreviewTool } from '../shared/part/svg-tools.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { finishViews, generateVideo, produceLeftVideo, producePitchVideos, produceCornerVideos, resolveTurnInput, runFrameSelection, checkSelectedFrames, turnViews, viewsY, type ViewY, type Box, type GenerateVideo, type TurnInput, type VideoPrompts } from './turn.ts';
import { buildHead, finishHead, stepDocument, type Built, type HeadInput } from './head.ts';
import { buildAngleY, finishAngleY } from './angle-y.ts';
import { buildAngleXY, checkCornerReferences, corners, finishAngleXY, writeLinearCorners, type Corner } from './angle-xy.ts';
import { buildJawLine, finishJawLine } from './jaw-line.ts';
import { prepareHair, buildHair, finishHair, hairPreviewScope, hairRoundLabel, readHairProgress, completeHairRound, checkHairRound, type HairRound } from './hair.ts';
import { isHairPromptPlan, readHairState, saveHairPlan, type HairPromptRound } from './hair-progress.ts';
import { prepareAccessories, buildAccessories, finishAccessories, checkAccessories, checkAccessoryShadows, accessoryPreviewScope } from './accessories.ts';
import { headPitchDirections, headPitchStage, headPitchScope, headPitchPreviewScope, seedHeadPitch, buildHeadPitch, mergeHeadPitch, checkHeadPitchDelivery, type HeadPitchDirection } from './head-pitch.ts';
import { finishHeadRoll } from './head-roll.ts';
import { seedHeadPhysics, finishHeadPhysics } from './head-physics.ts';
import { createEditHeadPhysicsTool, createViewHeadPhysicsTool } from './head-physics-tool.ts';
import { finishHeadCoupling, seedHeadCoupling } from './head-coupling.ts';
import { createEditHeadCouplingTool } from './head-coupling-tool.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { headCornerScope, seedHeadCorners, buildHeadCorners, finishHeadCorners } from './head-corners.ts';
import { createNineAxisViewTool, type PreviewScope } from './view-tool.ts';
import { createHeadEditTool } from './edit-tool.ts';
import { createNineAxisFitTool, type HeadFitStage } from './fit-tool.ts';
import type { OwnershipScope } from './ownership.ts';
import { createContinuationEditTool } from './continuation-edit-tool.ts';
import { readUpstream, startContinuation } from './continuation.ts';
import { angleScale } from './angles.ts';
import { beginStep, completeStep, readStep } from '../shared/step-chain.ts';
import { writeBuilt } from './head.ts';
import { prepareNeutral } from './neutral.ts';
import { kraContents } from '../shadow/delivery.ts';
import { KraMaterials, nativeMaterialExport, type MaterialLoader } from './kra-materials.ts';
import { readHeadShadowRelations } from './materials.ts';
import { exists, modelDocument, withDocument } from './source.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { mergeAxes, type AxisMergeManifest } from './axis-merge.ts';
import { axisGroups, checkAxisSource, runAxisGroups, seedAxis, type AxisGroup } from './axis-groups.ts';
import { readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { checkOutlineFiles, runOutline } from './outline.ts';
import sharp from 'sharp';
import { createStepDispatcher, runStepBatch } from '../shared/step-dispatch.ts';
import { headCouplingStep, headPhysicsStep, headRollStep, nineAxisSteps, nineAxisBranches } from '../shared/nine-axis.ts';
import { upperBodyBox } from './turn.ts';
import { ensureFFmpeg, ffmpegEnvironment } from '../shared/ffmpeg.ts';
import { createFrameTool } from './frame-tool.ts';
import { missingDeliveries } from '../shared/step-deliveries.ts';
import { requireVideoApi } from '../shared/video.ts';
export { requireVideoApi } from '../shared/video.ts';

export const help = `nine-axis — 头部九轴
pnpm nine-axis --name <任务名> --knowledge <先验知识目录> --krita <可执行文件> [--dir <绝对运行根目录>] [--dry-run]
用 --from-step 选择单步，用 --step step04_angles/model/up 等路径选择步内分支或恢复目标。
独立 section 启动无状态；每次启动及续跑显式传入软件路径与先验知识目录，不从步骤产物恢复配置。
step01_preparation：从上游工程一次整理完整头部素材与独立投影，保留头发和头饰供后续制作。
step02_video：生成 left/up/down 视频。
step03_frames：从视频提取并选择单轴参考帧。
step04_angles：并发制作独立单轴模型和斜角视频；单轴的描边、补全、拟合与五官指引沿用。
step05_frames：从 step04 的视频提取并选择斜角参考帧。
step06_angle-xy：基于 step04 单轴模型与 step05 参考帧制作斜角。
step07_jaw-line：完成下颌与固定脖子连接，交付脸部＋五官九轴的中间成果。
step08_hair：left/right，Y=0；同一 KRA、同一会话，依次制作并保存前发、侧发、后发、其余头发与整体协调。
step09_head-accessories：基于已完成脸发制作 head_accessories 的 left/right，Y=0，连同关联投影检查最终遮挡。
step10_head-pitch：从完整左右结果并发制作整个头部的 up/down；两个独立上下文，完成后由程序合并。可用 --step step10_head-pitch/up 或 down 选择分支。
step11_head-angle-xy：在已有完整左右、上下的基础上，一个持续会话统一调整整个头部四角。
step12_head-roll：从完整头部四角生成 ±${HEAD_ROLL_LIMIT}° 的 Z 轴倾斜。
step13_head-physics：在已完成的三轴模型上制作头发及悬垂饰品物理。
step14_head-coupling：按角色气质配置头部 X/Y → Z 次级联动参数与平滑曲线。
部件与 Warp 组织方式由实际工程决定，角度配置见 knowledge/head-nine-axis/step02_video/references/angles.json。
`;

// The turns use the step file; up and down replace it through their groups.
export const videoPrompt = (view?: ViewY) => stepKnowledge('nine-axis', 'step02_video').render('main', {}, view ? { group: view } : {}).trim();
const videoPrompts = (): VideoPrompts => ({ turn: videoPrompt(), ...Object.fromEntries(viewsY.map(view => [view, videoPrompt(view)])) as Record<ViewY, string> });
export function cornerVideoPrompts(): Record<ViewY, string> {
  const step = stepKnowledge('nine-axis', 'step04_angles/video');
  return Object.fromEntries(viewsY.map(view => [view, step.render('main', {}, { group: `left-${view}` }).trim()])) as Record<ViewY, string>;
}
const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

const stepPrompt = (step: string, taskRoot: string, group?: string) =>
  stepKnowledge('nine-axis', step).render('main', group === undefined ? {} : { group_id: group }, { taskRoot, group }).trim();

export const axisPrompt = (taskRoot: string, group: AxisGroup) => stepPrompt('step04_angles', taskRoot, group);
export const outlinePrompt = (taskRoot: string, group: AxisGroup | Corner) => stepPrompt('step04_outline', taskRoot, group);
export const viewFramesPrompt = (taskRoot: string) => stepPrompt('step03_frames', taskRoot);
export const cornerFramesPrompt = (taskRoot: string) => stepPrompt('step05_frames', taskRoot);
export const angleXYPrompt = (taskRoot: string) => stepPrompt('step06_angle-xy', taskRoot);
export const jawLinePrompt = (taskRoot: string) => stepPrompt('step07_jaw-line', taskRoot);
export const accessoriesPrompt = (taskRoot: string) => stepPrompt('step09_head-accessories', taskRoot);
export const headPitchPrompt = (taskRoot: string, group: HeadPitchDirection) => stepPrompt('step10_head-pitch', taskRoot, group);
export const headCornersPrompt = (taskRoot: string) => stepPrompt('step11_head-angle-xy', taskRoot);

function hairPromptPlan(): HairPromptRound[] {
  const [initial, ...then] = stepKnowledge('nine-axis', 'step08_hair').rounds('main');
  const plan = [{ ...initial, id: 'front' }, ...then];
  if (!isHairPromptPlan(plan)) throw Error('头发轮次必须使用已有的制作和检查规则');
  return plan;
}

export const hairPrompt = (taskRoot: string, round: HairRound = 'front', plan: readonly HairPromptRound[] = hairPromptPlan()) => {
  const prompt = plan.find(item => item.id === round);
  if (!prompt) throw Error(`头发接续中没有轮次：${round}`);
  const knowledge = stepKnowledge('nine-axis', 'step08_hair');
  return knowledge.render('main', {}, { taskRoot, round: prompt }).trim();
};

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
// One agent turn. With `session` the turn continues that step's saved thread;
// without it the turn is a fresh session that is never saved (a reviewer).
// `recoveryPrompt` replaces the prompt when the saved thread is gone.
type AgentTurn = { step: AgentStep; knowledge: string; role: KnowledgeRole; session?: string; name: string;
  tools: FunctionTool[]; prompt: string; recoveryPrompt?: string;
  // Program check of the delivered files; a failure goes back to the same thread as a repair turn.
  verify?: () => Promise<unknown> };
async function runAgentTurn(agents: Agents, nine: string, directory: string, turn: AgentTurn, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const paths = await prepareWorkspace({ cwd: nine, outputDirectory: directory }, nine);
  let saved = turn.session ? await readStepSession(nine, turn.session) ?? {} : {};
  const persist = async (threadId: string | null, harness?: Harness) => {
    if (!turn.session) return;
    const next = { threadId: threadId || undefined, harness: harness ?? saved.harness };
    if (next.threadId !== saved.threadId || next.harness !== saved.harness) await writeStepSession(nine, turn.session, next);
    saved = next;
  };
  const session = turn.session ? agents.createSession?.(saved.threadId, { resumeHarness: saved.harness, onSessionStarted: persist, onThreadReplacement: async () => persist(null) }) : undefined;
  const prompt = turn.recoveryPrompt && !saved.threadId ? turn.recoveryPrompt : turn.prompt;
  const task = { step: turn.step, name: turn.name, cwd: nine, outputDirectory: directory, outputSchema,
    tools: stepKnowledge('nine-axis', turn.knowledge).tools(turn.role, turn.tools), prompt: workspacePrompt(prompt, paths),
    ...(turn.recoveryPrompt ? { recoveryPrompt: workspacePrompt(turn.recoveryPrompt, paths) } : {}) };
  const checkResult = (result: AgentResult) => {
    let value: unknown;
    try { value = JSON.parse(result.text); } catch { throw new CheckFailure('bad-result', `${turn.name}没有返回结果`, { detail: '没有返回结果' }); }
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !('error' in value)
      || (value.error !== null && typeof value.error !== 'string'))
      throw new CheckFailure('bad-result', `${turn.name}结果须为 {"error":null} 或 {"error":"原因"}`, { detail: '结果须为 {"error":null} 或 {"error":"原因"}' });
    if (typeof value.error === 'string') throw agentOutcomeError(`${turn.name}：${value.error || '返回了空错误原因'}`, result);
  };
  const check = async (result: AgentResult) => { checkResult(result); if (turn.verify) await asCheck('invalid-output', turn.verify); };
  try {
    await checkedTurn({ agents: session ? { async run(next: AgentTask, abort?: AbortSignal) {
      const result = await session.run(next, abort);
      if (result.threadId) await persist(result.threadId, result.harness);
      return result;
    } } : agents, task, check, records: join(directory, 'checks'), signal });
  } catch (error) {
    if (error && typeof error === 'object' && 'threadId' in error && typeof error.threadId === 'string') await persist(error.threadId);
    throw error;
  } finally { await session?.close(); }
}

export type FitHead = (directory: string, prompt: string, verify?: () => Promise<unknown>) => Promise<void>;
export function createFitHead(agents: Agents, tools: (step: string) => Promise<FunctionTool[]>, step: string, name: string, signal?: AbortSignal, sectionDirectory?: string): FitHead {
  return async (directory, prompt, verify) => {
    const group = step.split('/').length > 2 ? step.split('/').at(-1) : undefined;
    const pitch=step.startsWith('step10_head-pitch/');
    const agentStep = pitch?'nine_axis_head_pitch':step==='step11_head-angle-xy'?'nine_axis_head_corners':group || step === 'step04_angles' ? 'nine_axis_head' : step === 'step06_angle-xy' ? 'nine_axis_head_xy' : step==='step09_head-accessories'?'nine_axis_head_accessories':'nine_axis_head_jaw';
    await runAgentTurn(agents, sectionDirectory ?? join(directory, '..'), directory, { step: agentStep, knowledge: pitch?'step10_head-pitch':group ? 'step04_angles' : step,
      role: 'main', session: step, name, tools: await tools(step), prompt, verify }, signal);
  };
}

// Each saved round advances the scheduler. All rounds use the same step session.
export function createHairHead(agents: Agents, tools: (step: string) => Promise<FunctionTool[]>, signal?: AbortSignal, sectionDirectory?: string): FitHead {
  return async (directory,prompt,verify) => {
    const {next}=await readHairProgress(directory);
    if(next==='done')throw Error('头发轮次已全部完成');
    return runAgentTurn(agents,sectionDirectory ?? join(directory,'..'),directory,{
      step:'nine_axis_head_hair',knowledge:'step08_hair',role:'main',session:'step08_hair',name:`${hairRoundLabel(next)}左右制作`,tools:await tools('step08_hair'),prompt,verify,
    },signal);
  };
}

// The outline has its own thread under the step it feeds (agents/steps/<step>/outline[/<corner>]), so a retry of that step drops it.
type OutlineHead = (directory: string, prompt: string) => Promise<void>;
export function createOutlineHead(agents: Agents, tools: (directory: string) => Promise<FunctionTool[]>, session: string, name: string, signal?: AbortSignal, sectionDirectory?: string): OutlineHead {
  return async (directory, prompt) => runOutline(directory, async () => { await runAgentTurn(agents, sectionDirectory ?? join(directory, '../..'), directory, {
    step: 'nine_axis_outline', knowledge: 'step04_outline', role: 'main', session, name, prompt, tools: await tools(directory),
    verify: () => checkOutlineFiles(directory) }, signal); });
}
// Reference frames are chosen from the videos by their own agent, so the outline and fit start from them.
type FramesHead = (directory: string, prompt: string) => Promise<void>;
const frameAgents = { step03_frames: { agent: 'nine_axis_view_frames', knowledge: 'step03_frames', name: '单轴选帧', names: turnViews },
  'step05_frames': { agent: 'nine_axis_frames', knowledge: 'step05_frames', name: '斜向选帧', names: corners } } as const;
export function createFramesHead(agents: Agents, tools: (directory: string) => Promise<FunctionTool[]>, step: keyof typeof frameAgents, signal?: AbortSignal, sectionDirectory?: string): FramesHead {
  const { agent, knowledge, name, names } = frameAgents[step];
  const videoDirectory = (directory: string) => join(sectionDirectory ?? join(directory, '..'), step === 'step03_frames' ? 'step02_video' : 'step04_angles/video');
  return async (directory, prompt) => {
    const video = videoDirectory(directory);
    return runFrameSelection(directory, names, async () => {
      await requireStepInputs(step, video, names.map(view => view + '.mp4'));
      await runAgentTurn(agents, sectionDirectory ?? join(directory, '..'), directory, {
        step: agent, knowledge, role: 'main', session: step, name, prompt, tools: await tools(directory),
        verify: () => checkSelectedFrames(directory, names, undefined, video) }, signal);
    }, video);
  };
}

type NineAxisOptions = { name: string; dir?: string; krita?: string; step?: string; selection?: StepSelection;
  dryRun?: boolean; signal?: AbortSignal; progress?: (message: string) => void };
type NineAxisDependencies = { environment?: WorkflowEnvironment; prepareFFmpeg?: typeof ensureFFmpeg; generate?: GenerateVideo; fitHead?: FitHead; outlineHead?: OutlineHead; viewFramesHead?: FramesHead; framesHead?: FramesHead; fitUp?: FitHead; fitDown?: FitHead; fitAngleXY?: FitHead; fitJawLine?: FitHead;
  materialize?: MaterialLoader;
  prepareNeutral?: (directory: string, input: HeadInput, box: Box, taskRoot: string) => Promise<void>;
  prepareHair?: typeof prepareHair; fitHair?: FitHead;
  prepareAccessories?:typeof prepareAccessories;fitAccessories?:FitHead;
  fitHeadPitch?:Partial<Record<HeadPitchDirection,FitHead>>;
  fitHeadCorners?: FitHead;
  physicsAgents?: Agents;
  couplingAgents?: Agents;
  resolveInput?: (name: string, root: string) => Promise<TurnInput> };
const isArtworkOnly = (step?: string) => ['step08_hair', 'step09_head-accessories', 'step10_head-pitch', 'step11_head-angle-xy', headRollStep, headPhysicsStep, headCouplingStep].includes(step ?? '');
export function needsNineAxisFFmpeg(options: Pick<NineAxisOptions, 'step' | 'selection' | 'dryRun'>): boolean {
  if (options.dryRun) return false;
  const target = options.step?.split('/')[0];
  const range = resolveStepRange(nineAxisSteps, options.selection);
  const selected = nineAxisSteps.filter(id => target ? id === target : includesStep(range, id));
  return selected.length > 0 && !selected.every(isArtworkOnly);
}

const facePreviewScope: PreviewScope = { includes: part => part.level === 'face' && !part.context };

export function createStageViewTool(directory: string, stepId: string, build: () => Promise<Built>,
  materialize: MaterialLoader, signal?: AbortSignal, scope?: PreviewScope) {
  const output = join(directory, stepId);
  const faceOnly = stepId.startsWith('step04_angles/model/') || stepId === 'step06_angle-xy' || stepId === 'step07_jaw-line';
  return createNineAxisViewTool(directory, join(output, 'observations'),
    async () => materialize(output, await build(), signal, faceOnly ? 'face' : undefined),
    undefined, faceOnly ? facePreviewScope : scope, faceOnly ? 'face' : undefined);
}

export async function runWorkflow(options: NineAxisOptions, dependencies: NineAxisDependencies = {}): Promise<string> {
  if (options.step && options.step.split('/').length > 3) throw Error('--step 须为已定义的九轴步骤或分支');
  const [target, branch, part] = options.step?.split('/') ?? [];
  const group = part as AxisGroup | undefined;
  const range = resolveStepRange(nineAxisSteps, options.selection);
  const selectedIds = nineAxisSteps.filter(id => target ? id === target : includesStep(range, id));
  const requested = selectedIds.length === 1 ? selectedIds[0] : undefined;
  if (branch && !(requested==='step10_head-pitch'&&!group&&(headPitchDirections as readonly string[]).includes(branch))
    && (requested !== 'step04_angles' || !nineAxisBranches.includes(branch as 'model' | 'video') || group && (branch !== 'model' || !axisGroups.includes(group))))
    throw Error('--step 子项支持 step04_angles/model、video、model/left|up|down，或 step10_head-pitch/up|down');
  const singleStep = target ?? (requested === headPhysicsStep || requested === headCouplingStep ? requested : undefined);
  const steps = nineAxisSteps.map((id, i) => ({ number: i + 1, note: id.slice(7) }))
    .filter(step => !singleStep || stepName(step.number, step.note) === singleStep);
  if (!steps.length) throw Error('--step 须为已定义的九轴步骤');
  const root = resolveRunsDirectory(options.dir), progress = options.progress ?? (() => {}), task = taskDirectory(options.name, root), directory = join(task, 'nine-axis');
  const preparation = join(directory, 'step01_preparation'), videos = join(directory, 'step02_video'), frames = join(directory, 'step03_frames');
  const angles = join(directory, 'step04_angles'), modelDirectory = join(angles, 'model'), cornerVideos = join(angles, 'video');
  const cornerFrames = join(directory, 'step05_frames'), xyDirectory = join(directory, 'step06_angle-xy');
  const baseEnvironment = dependencies.environment ?? loadWorkflowEnvironment(), scale = angleScale();
  const artworkOnly = selectedIds.every(isArtworkOnly);
  const ffmpeg = options.dryRun || artworkOnly ? undefined : await (dependencies.prepareFFmpeg ?? ensureFFmpeg)({ signal: options.signal });
  const environment = ffmpeg ? {
    ...baseEnvironment,
    env: ffmpegEnvironment(ffmpeg, baseEnvironment.env),
    codex: {
      ...baseEnvironment.codex,
      ...(baseEnvironment.codex.env ? { env: ffmpegEnvironment(ffmpeg, baseEnvironment.codex.env) } : {}),
    },
  } : baseEnvironment;
  let turnInput: Promise<{ input: TurnInput; head: HeadInput }> | undefined;
  const getTurnInput = () => turnInput ??= (async () => {
    const input = await (dependencies.resolveInput ?? resolveTurnInput)(options.name, root);
    const head: HeadInput = { ...input, document: input.document ?? input.color.replace(/\.png$/, '.kra') };
    // A resumed child uses the same saved KRA source as its siblings.
    const neutralPath = join(preparation, 'deformers.json');
    if (await exists(neutralPath, { ignoreErrors: true })) {
      const neutral = JSON.parse(await readFile(neutralPath, 'utf8'));
      if (neutral.source?.document) head.document = fromTaskPath(task, neutral.source.document);
    }
    if (input.document && await exists(join(preparation, 'source-composite.png'), { ignoreErrors: true })) head.color = join(preparation, 'source-composite.png');
    return { input, head };
  })();
  let summary = 'nine-axis 已完成（沿用已有结果）', sectionKrita: SectionKrita | undefined, agentPool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    const pool = agentPool ??= new AgentDispatcher({ environment, cwd: directory, logDirectory: join(directory, 'agents'), progress, agentConcurrency: 3 });
    return { run: pool.run.bind(pool), createSession: pool.createSession.bind(pool) };
  };
  let preflightPromise: Promise<unknown> | undefined;
  const preflight = () => preflightPromise ??= preflightAgentSteps(environment,
    sectionAgentSteps('nine-axis').filter(step => selectedIds.some(id => agentWorkflowStep(step).split('/')[0] === id)
      || selectedIds.includes('step04_angles') && step === 'nine_axis_outline'),
    { runsRoot: root, progress, env: environment.env });
  const video = () => {
    const generate: GenerateVideo = dependencies.generate ?? ((prompt, image, o) => generateVideo(requireVideoApi(environment), prompt, image, o));
    return { model: dependencies.generate ? 'injected' : environment.videoApi?.model, generate };
  };
  const crop = async () => JSON.parse(await readFile(join(preparation, 'crop.json'), 'utf8')).box as Box;
  const krita = async () => {
    if (!sectionKrita) {
      if (!options.krita?.trim()) throw Error('从原 KRA 导出需要 --krita <Krita 可执行文件路径>');
      const checked = await checkKrita(resolveInput(options.name, options.krita, root), environment.env);
      sectionKrita = new SectionKrita({ section: directory, krita: checked.executable, env: environment.env, record: join(directory, kritaRecordFile) });
    }
    await sectionKrita.reserve(options.signal, progress); return sectionKrita;
  };
  const builds: Record<string, () => Promise<Built>> = {};
  const materials = new KraMaterials(nativeMaterialExport(krita));
  const materialize: MaterialLoader = dependencies.materialize ?? ((output, built, signal, context = true, protect) => materials.resolve(task, output, built, signal ?? options.signal, context, protect));
  const faceTools = async (stepId: string): Promise<FunctionTool[]> => {
    const output = join(directory, stepId), observations = join(output, 'observations');
    const hairRound=stepId==='step08_hair'?(await readHairProgress(output)).next:undefined;
    if(hairRound==='done')throw Error('头发轮次已全部完成');
    const pitch=stepId.startsWith('step10_head-pitch/')?stepId.split('/')[1] as HeadPitchDirection:undefined;
    const axis = stepId.startsWith('step04_angles/model/') ? stepId.split('/').at(-1) as AxisGroup : undefined;
    const scope = stepId === 'step11_head-angle-xy' ? { includes: headCornerScope.includes!, label: headCornerScope.label }
      : pitch ? headPitchPreviewScope(pitch) : hairRound ? hairPreviewScope(hairRound)
        : stepId === 'step09_head-accessories' ? accessoryPreviewScope : undefined;
    const bitmap = createBitmapTool(directory, observations);
    const view = createStageViewTool(directory, stepId, () => builds[stepId](), materialize, options.signal, scope);
    const headFit = async (stage: HeadFitStage, upstreamDirectory: string, ownership: OwnershipScope) => {
      const { head } = await getTurnInput();
      return createNineAxisFitTool(output, head, await crop(), scale, { stage, upstreamDirectory, ownership,
        ...(stage === 'hair' || stage === 'accessories' ? { materialize } : {}) },
        { taskRoot: task, materialize, referenceDirectory: stage === 'head-xy' ? cornerFrames : frames });
    };
    if (pitch) {
      const upstream = join(directory, 'step09_head-accessories'), stage = headPitchStage(pitch);
      return [bitmap, view, createContinuationEditTool(output, upstream, stage, scale, task, materialize, headPitchScope),
        await headFit(stage, upstream, headPitchScope)];
    }
    if (stepId === 'step11_head-angle-xy') {
      const box = await crop(), upstream = join(directory, 'step10_head-pitch');
      const svg = createSvgPreviewTool({ directory: output, reference: join(cornerFrames, 'left-up.png'),
        canvas: { width: box.size, height: box.size }, observationDirectory: observations, referenceAlignment: 'canvas', comparisonModes: ['edge'] });
      return [bitmap, view, createContinuationEditTool(output, upstream, 'head-xy', scale, task, materialize, headCornerScope),
        await headFit('head-xy', upstream, headCornerScope),
        { ...svg, async execute(value, signal, context) {
          const args = value as { mode?: string; reference?: string };
          if (args?.mode === 'edge' && !args.reference) throw Error('斜角 edge 比较须指定实际参考帧');
          return svg.execute(value, signal, context);
        } }];
    }
    const stage = axis === 'up' || axis === 'down' ? axis : undefined;
    const upstream = axis ? preparation : stepId === 'step06_angle-xy' ? modelDirectory : xyDirectory;
    if (stepId === 'step08_hair') {
      const upstreamDirectory = join(directory, 'step07_jaw-line'), ownership = hairPreviewScope(hairRound!);
      return [createKritaTool(await krita(), task), bitmap, view,
        createContinuationEditTool(output, upstreamDirectory, 'hair', scale, task, materialize, ownership),
        await headFit('hair', upstreamDirectory, ownership)];
    }
    if(stepId==='step09_head-accessories') {
      const upstream=join(directory,'step08_hair');
      return [createKritaTool(await krita(),task),bitmap,view,
        createContinuationEditTool(output,upstream,'accessories',scale,task,materialize,accessoryPreviewScope),
        await headFit('accessories', upstream, accessoryPreviewScope)];
    }
    if (stepId === 'step07_jaw-line') return [createKritaTool(await krita(), task), bitmap, view, createContinuationEditTool(output, upstream, 'jaw', scale, task, materialize)];
    const { head } = await getTurnInput();
    const box=await crop();
    const continuation = stage ? { stage, upstreamDirectory: preparation } : axis ? undefined : { stage: 'xy' as const, upstreamDirectory: upstream };
    const edit = axis === 'left' ? createHeadEditTool(output, head, box, scale, task, preparation) : createContinuationEditTool(output, upstream, stage ?? 'xy', scale, task, materialize);
    const referenceDirectory = axis ? frames : cornerFrames;
    const svg = createSvgPreviewTool({ directory: output, reference: join(referenceDirectory, axis ? `${axis}.png` : 'left-up.png'), canvas: { width: box.size, height: box.size }, observationDirectory: observations, referenceAlignment: 'canvas', comparisonModes: ['edge'] });
    return [bitmap, view, edit, createNineAxisFitTool(output, head, box, scale, continuation, { taskRoot: task, referenceDirectory, materialize }), axis ? svg : { ...svg, async execute(value, signal, context) {
      const args = value as { mode?: string; reference?: string };
      if (args?.mode === 'edge' && !args.reference) throw Error('斜向 edge 必须指定所选 corner 参考帧');
      return svg.execute(value, signal, context);
    } }];
  };
  const outlineTools = (reference: string) => async (output: string): Promise<FunctionTool[]> => {
    const observations = join(output, 'observations', 'outline'), box = await crop();
    const neutralView=createNineAxisViewTool(directory,observations,async()=>materialize(preparation,{doc:(await readUpstream(preparation)).doc,textures:new Map()}));
    return [createBitmapTool(directory, observations),neutralView, createSvgPreviewTool({ directory: output, reference, canvas: { width: box.size, height: box.size }, observationDirectory: observations, referenceAlignment: 'canvas', comparisonModes: ['edge'] })];
  };
  const framesTools = async (output: string): Promise<FunctionTool[]> => [
    createBitmapTool(directory, join(output, 'observations', 'frames')),
    createFrameTool({ ffmpeg: ffmpeg!, taskRoot: task, directory: output,
      videos: output === frames ? videos : cornerVideos, names: output === frames ? turnViews : corners, size: (await crop()).size }),
  ];
  const preview = (text: string) => { progress(`预览：${text}`); summary = '预览完成，未调用模型'; };
  const checkDelivery = async (id: string) => {
    const missing = await missingDeliveries(directory, 'nine-axis', id, { includeChildren: false });
    if (missing.length) throw new Error(`九轴步骤 ${id} 缺少非空交付文件：${missing.join('、')}。请恢复文件，或对该步骤重试。`);
  };
  const rollUpstream = 'step11_head-angle-xy';
  const headUpstream: Record<string, string> = {
    'step09_head-accessories': 'step08_hair',
    'step10_head-pitch': 'step09_head-accessories',
    'step11_head-angle-xy': 'step10_head-pitch',
    [headRollStep]: rollUpstream,
    [headPhysicsStep]: headRollStep,
    [headCouplingStep]: headPhysicsStep,
  };
  try {
    const plan = await runSection({ directory, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
      async check(plan) {
        if (options.dryRun || !singleStep || plan.statuses.get(singleStep) === 'completed') return;
        const upstream = headUpstream[singleStep];
        if (upstream && (await readStep(join(directory, upstream))).status !== 'completed') {
          throw Error(`${singleStep} 需要先完成 ${upstream}：${join(directory, upstream)}`);
        }
      },
      async finished(step) {
        if(step.id==='step08_hair'&&(await readHairProgress(step.directory)).next!=='done') return false;
        if (step.id === 'step04_angles' && !(await Promise.all(nineAxisBranches.map(async b => (await readStep(join(angles, b))).status === 'completed'))).every(Boolean)) return false;
        if(step.id==='step10_head-pitch'&&!(await Promise.all(headPitchDirections.map(async d=>(await readStep(join(step.directory,d))).status==='completed'))).every(Boolean))return false;
        await checkDelivery(step.id); return true;
      },
      async step(step, status) {
        if (status === 'completed') return;
        if (step.id === headCouplingStep) return async () => {
          const prompt = stepKnowledge('nine-axis', step.id).render('main', {}, { taskRoot: task }).trim();
          if (options.dryRun) return preview(prompt);
          const rollDirectory = join(directory, headRollStep), physicsDirectory = join(directory, headPhysicsStep);
          await checkDelivery(headRollStep);
          await checkDelivery(headPhysicsStep);
          const doc = await seedHeadCoupling(step.directory, rollDirectory, physicsDirectory, task);
          const build = (signal: AbortSignal) => materialize(rollDirectory, { doc, textures: new Map() }, signal, 'studio');
          const couplingAgents = dependencies.couplingAgents ?? (await preflight(), agents());
          const verify = () => finishHeadCoupling(step.directory, rollDirectory, physicsDirectory, task);
          await runAgentTurn(couplingAgents, directory, step.directory, {
            step: 'nine_axis_head_coupling', knowledge: step.id, role: 'main', session: step.id, name: '头部联动配置', prompt,
            tools: [createEditHeadCouplingTool(task, step.directory, physicsDirectory, doc, build)], verify,
          }, options.signal);
          summary = `nine-axis/${headCouplingStep}：头部联动配置已完成`;
        };
        if (step.id === headPhysicsStep) return async () => {
          const prompt = stepKnowledge('nine-axis', step.id).render('main', {}, { taskRoot: task }).trim();
          if (options.dryRun) return preview(prompt);
          const upstream = join(directory, headRollStep), observations = join(step.directory, 'observations');
          await checkDelivery(headRollStep);
          const doc = await seedHeadPhysics(step.directory, upstream, task);
          const cache = new KraMaterials();
          const build = (signal: AbortSignal) => dependencies.materialize
            ? dependencies.materialize(upstream, { doc, textures: new Map() }, signal, 'studio')
            : cache.resolve(task, upstream, { doc, textures: new Map() }, signal, 'studio');
          const physicsAgents = dependencies.physicsAgents ?? (await preflight(), agents());
          const verify = () => finishHeadPhysics(step.directory, upstream, task);
          await runAgentTurn(physicsAgents, directory, step.directory, {
            step: 'nine_axis_head_physics', knowledge: step.id, role: 'main', session: step.id, name: '头部物理制作', prompt,
            tools: [createBitmapTool(directory, observations), createEditHeadPhysicsTool(task, step.directory, doc),
              createViewHeadPhysicsTool(task, step.directory, build)], verify,
          }, options.signal);
          summary = 'nine-axis/step13_head-physics：头部物理已完成';
        };
        if (step.id === headRollStep) return async () => {
          if (options.dryRun) return preview(`从完整头部四角生成 ±${HEAD_ROLL_LIMIT}° 的 Z 轴倾斜`);
          await finishHeadRoll(step.directory, join(directory, rollUpstream), task);
          summary = `nine-axis/${headRollStep}：头部 Z 轴已完成（±${HEAD_ROLL_LIMIT}°）`;
        };
        if (step.id === 'step11_head-angle-xy') return async () => {
          const upstream = join(directory, 'step10_head-pitch');
          if (options.dryRun) return preview(headCornersPrompt(task));
          await seedHeadCorners(step.directory, upstream, task, scale);
          builds[step.id] = () => buildHeadCorners(step.directory, upstream, scale, materialize);
          const fit = dependencies.fitHeadCorners ?? (await preflight(), createFitHead(agents(), faceTools, step.id, '完整头部四角', options.signal, directory));
          const verify = async () => {
            await finishHeadCorners(step.directory, upstream, scale, materialize);
            await checkDelivery(step.id);
          };
          await fit(step.directory, headCornersPrompt(task), verify);
          await verify();
          // Roll preserves the native material rows. Prepare the shared Studio
          // cache here, outside agent repairs, while this step owns Krita.
          if (!dependencies.fitHeadCorners || dependencies.materialize) {
            const { doc } = await readUpstream(step.directory);
            await materialize(step.directory, { doc, textures: new Map() }, options.signal, 'studio');
          }
          summary = 'nine-axis/step11_head-angle-xy：完整头部四角已完成';
        };
        if(step.id==='step10_head-pitch')return async()=>{
          const upstream=join(directory,'step09_head-accessories');
          if(options.dryRun)return preview(headPitchDirections.filter(d=>!branch||d===branch).map(d=>headPitchPrompt(task, d)).join('\n\n'));
          const { doc } = await readUpstream(upstream);
          if (!modelDocument(task, doc)) throw Error('头部上下缺少最新 KRA 来源');
          const finished=await runAxisGroups(step.directory,{
            seed:(g,folder)=>seedHeadPitch(folder,upstream,task,g as HeadPitchDirection,scale),
            async run(g,folder){
              const direction=g as HeadPitchDirection,id=`${step.id}/${direction}`;
              builds[id]=()=>buildHeadPitch(folder,upstream,direction,scale,materialize);
              const fit=dependencies.fitHeadPitch?.[direction]??(await preflight(),createFitHead(agents(),faceTools,id,`完整头部${direction==='up'?'抬头':'低头'}`,options.signal,directory));
              let verified=false;
              const verify=async()=>{
                const built=await builds[id]();checkHeadPitchDelivery(built.doc,direction,scale);
                await writeBuilt(folder,built);await checkDelivery(id);verified=true;
              };
              await fit(folder,headPitchPrompt(task, direction),verify);
              if(!verified)await verify();
              progress(`${id} 已完成，另一方向独立继续`);
            },
            async merge() { await mergeHeadPitch(step.directory, upstream, scale); },
          },{groups:headPitchDirections,group:branch as HeadPitchDirection|undefined,signal:options.signal});
          summary=finished?'nine-axis/step10_head-pitch：完整头部上下已完成并合并':`nine-axis/step10_head-pitch/${branch} 已完成，等待另一方向`;
        };
        if (step.id === 'step01_preparation') return async () => {
          const { input, head } = await getTurnInput();
          if (options.dryRun) return preview('从上游原工程整理头部素材与投影关系，导出统一 neutral。');
          // Preparation only reads artwork. Keep the upstream KRA reference;
          // the saved projection is a derived snapshot, never a second master.
          if (input.document) {
            head.color = join(preparation, 'source-composite.png');
            await mkdir(preparation, { recursive: true });
            await writeFile(head.color, kraContents(await readFile(head.document)).merged);
          }
          const { width = 0, height = 0 } = await sharp(head.color).metadata(), box = await upperBodyBox(head, width, height);
          await writeFile(join(preparation, 'crop.json'), JSON.stringify({ canvas: [width, height], box }) + '\n');
          if (dependencies.prepareNeutral) await dependencies.prepareNeutral(preparation, head, box, task);
          else { const instance = await krita(); await prepareNeutral(preparation, head, instance, box, scale, options.signal, task); await instance.release(); sectionKrita = undefined; }
          summary = 'nine-axis/step01_preparation 已完成：完整头部共享素材';
        };
        if (step.id === 'step02_video') return async () => {
          const prompts = videoPrompts();
          if (options.dryRun) return preview([prompts.turn, prompts.up, prompts.down].join('\n\n'));
          const { model, generate } = video();
          await produceLeftVideo(videos, async () => {
            const { input, head } = await getTurnInput();
            if (input.document) {
              head.color = join(preparation, 'source-composite.png');
              await mkdir(preparation, { recursive: true });
              await writeFile(head.color, kraContents(await readFile(head.document)).merged);
            }
            return head;
          }, generate, prompts.turn, { signal: options.signal, progress, model });
          await producePitchVideos(videos, videos, generate, prompts, { signal: options.signal, progress, model });
          summary = 'nine-axis/step02_video 已完成：三向视频';
        };
        if (step.id === 'step03_frames') return async () => {
          if (options.dryRun) return preview(viewFramesPrompt(task));
          const select = dependencies.viewFramesHead ?? (await preflight(), createFramesHead(agents(), framesTools, 'step03_frames', options.signal, directory));
          await select(frames, viewFramesPrompt(task));
          await finishViews(frames, { left: scale.x[1], up: scale.y[1], down: -scale.y[0] }, videos);
          summary = 'nine-axis/step03_frames 已完成：单轴参考帧';
        };
        if (step.id === 'step04_angles') return async () => {
          const selected = branch ? [branch as 'model' | 'video'] : [...nineAxisBranches];
          if (options.dryRun) return preview([
            ...(selected.includes('model') ? (group ? [group] : axisGroups).flatMap(g => [outlinePrompt(task, g), axisPrompt(task, g)]) : []),
            ...(selected.includes('video') ? Object.values(cornerVideoPrompts()) : []),
          ].join('\n\n'));
          if (selected.includes('model') && (await readStep(modelDirectory)).status !== 'completed') {
            const { head } = await getTurnInput();
            await readHeadShadowRelations(head.document, task);
          }
          async function runBranch(b: (typeof selected)[number]) {
            const output = join(angles, b), { status } = await readStep(output);
            await beginStep(output, status);
            if (b === 'video') {
              const { model, generate } = video();
              await produceCornerVideos(output, frames, generate, cornerVideoPrompts(), { signal: options.signal, progress, model });
            } else {
              const finished = await runAxisGroups(output, {
                seed: (g, folder) => seedAxis(folder, preparation, g, scale),
                async run(g, folder) {
                  const id = `step04_angles/model/${g}`;
                  await requireStepInputs(id, frames, [g + '.png']);
                  const { head } = await getTurnInput(), box = await crop();
                  builds[id] = () => g === 'left' ? buildHead(folder, head, box, scale, task) : buildAngleY(folder, preparation, g, scale);
                  const injected = g === 'left' ? dependencies.fitHead : g === 'up' ? dependencies.fitUp : dependencies.fitDown;
                  const outline = dependencies.outlineHead ?? (injected ? undefined : (await preflight(), createOutlineHead(agents(), outlineTools(join(frames, `${g}.png`)), `${id}/outline`, `描边 ${g}`, options.signal, directory)));
                  if (outline) { const o = join(folder, 'outline'); await mkdir(o, { recursive: true }); await outline(o, outlinePrompt(task, g)); }
                  const fit = injected ?? (await preflight(), createFitHead(agents(), faceTools, id, `单轴 ${g}`, options.signal, directory));
                  await fit(folder, axisPrompt(task, g), async () => checkAxisSource(preparation, await builds[id]()));
                  if (g === 'left') await finishHead(folder, head, box, scale, task); else await finishAngleY(folder, preparation, g, scale);
                  await checkDelivery(id); progress(`${id} 已完成，其他分支独立继续`);
                },
                async merge() {
                  const mergedDirectory = join(output, 'merged');
                  const sources = Object.fromEntries(axisGroups.map(g => [g, join(output, g)])) as Record<AxisGroup, string>;
                  const manifestPath = join(mergedDirectory, 'axis-sources.json');
                  let merged: Built;
                  if (await exists(join(mergedDirectory, 'deformers.json'), { ignoreErrors: true })) {
                    const { doc } = await readUpstream(mergedDirectory);
                    const { textures } = JSON.parse(await readFile(manifestPath, 'utf8')) as AxisMergeManifest;
                    merged = { doc, textures: new Map(textures.map(({ texture }) => [texture, join(mergedDirectory, texture)])) };
                  } else merged = await mergeAxes(mergedDirectory, preparation, sources, scale, task);
                  await writeBuilt(output, merged);
                  await copyFile(manifestPath, join(output, 'axis-sources.json'));
                  await copyFile(join(preparation, 'source.json'), join(output, 'source.json'));
                },
              }, { group, signal: options.signal });
              if (!finished) return;
            }
            options.signal?.throwIfAborted();
            await checkDelivery(`step04_angles/${b}`);
            await completeStep(output);
          }
          await createStepDispatcher().run(async () => {
            const ready = await Promise.all(selected.map(async b => {
              if ((await readStep(join(angles, b))).status === 'completed') return;
              return { id: b, run: () => runBranch(b) };
            }));
            return ready.filter((item): item is NonNullable<typeof item> => !!item);
          });
          summary = group ? `nine-axis/step04_angles/model/${group} 已完成` : 'nine-axis/step04_angles 已完成：单轴模型与斜角视频';
        };
        if (step.id === 'step05_frames') return async () => {
          if (options.dryRun) return preview(cornerFramesPrompt(task));
          const select = dependencies.framesHead ?? (await preflight(), createFramesHead(agents(), framesTools, 'step05_frames', options.signal, directory));
          await select(cornerFrames, cornerFramesPrompt(task));
          await checkSelectedFrames(cornerFrames, corners, (await crop()).size, cornerVideos);
          summary = 'nine-axis/step05_frames 已完成：斜角参考帧';
        };
        if (step.id === 'step06_angle-xy') return async () => {
          if (options.dryRun) return preview([...corners.map(c => outlinePrompt(task, c)), angleXYPrompt(task)].join('\n\n'));
          await requireStepInputs(step.id, cornerFrames, corners.map(c => c + '.png'));
          await writeLinearCorners(xyDirectory, modelDirectory, scale); builds[step.id] = () => buildAngleXY(xyDirectory, modelDirectory, scale);
          const injected = Boolean(dependencies.fitAngleXY);
          await runStepBatch(corners.map(c => {
            const id = `${step.id}/outline/${c}`;
            return {
              id,
              async run() {
                const outline = dependencies.outlineHead ?? (injected ? undefined : (await preflight(), createOutlineHead(agents(), outlineTools(join(cornerFrames, `${c}.png`)), id, `描边 ${c}`, options.signal, directory)));
                if (!outline) return;
                const output = join(xyDirectory, 'outline', c);
                await mkdir(output, { recursive: true });
                await outline(output, outlinePrompt(task, c));
              },
            };
          }));
          const fit = dependencies.fitAngleXY ?? (await preflight(), createFitHead(agents(), faceTools, step.id, '脸部与双耳斜向', options.signal, directory));
          await fit(xyDirectory, angleXYPrompt(task), async () => { await checkCornerReferences(xyDirectory, (await crop()).size, cornerFrames, cornerVideos); await builds[step.id](); });
          summary = `nine-axis/step06_angle-xy 已完成：${await finishAngleXY(xyDirectory, modelDirectory, scale, cornerFrames, cornerVideos)} 个原图层的斜向四角`;
        };
        if (step.id === 'step08_hair') return async () => {
          const saved = await readHairState(step.directory);
          const completed = saved?.progress.completed ?? [];
          const plan = saved?.plan ?? hairPromptPlan();
          const pending = plan.slice(completed.length);
          if (!pending.length) { summary='nine-axis/step08_hair：全部头发左右制作已完成'; return; }
          if (options.dryRun) return preview(pending.map(({ id }) => hairPrompt(task, id, plan)).join('\n\n'));
          const { input } = await getTurnInput();
          const hair=stepDocument(input,step.directory), upstream=join(directory,'step07_jaw-line');
          const round = pending[0].id;
          if (completed.length) await requireStepInputs(`${step.id}/${round}`, step.directory, ['hair.json', 'character-nine-axis.kra']);
          if (!saved?.plan) await saveHairPlan(step.directory, plan, completed);
          await (dependencies.prepareHair ?? prepareHair)(step.directory,upstream,task,materialize,scale,options.signal);
          builds[step.id]=()=>buildHair(step.directory,upstream,scale,materialize);
          const fit=dependencies.fitHair ?? (await preflight(),createHairHead(agents(),faceTools,options.signal,directory));
          await runContinuation({
            rounds: plan, completed, signal: options.signal,
            async run({ id }) {
              const before = await materialize(step.directory, await builds[step.id](), options.signal, true, true);
              let verified = false;
              const verify = async () => {
                await checkHairRound(before, await materialize(step.directory, await builds[step.id](), options.signal, true, true), id);
                await writeFile(hair.color, kraContents(await readFile(hair.document)).merged);
                await finishHair(step.directory, upstream, scale, materialize);
                await checkDelivery(step.id);
                verified = true;
              };
              await fit(step.directory, hairPrompt(task, id, plan), verify);
              if (!verified) await verify();
            },
            async commit({ id }) {
              await completeHairRound(step.directory, id);
              progress(`nine-axis/step08_hair：${hairRoundLabel(id)}轮次已完成并保存`);
            },
          });
          summary='nine-axis/step08_hair：全部头发左右制作已完成';
        };
        if(step.id==='step09_head-accessories')return async()=>{
          const { input } = await getTurnInput();
          const accessories=stepDocument(input,step.directory),upstream=join(directory,'step08_hair');
          if(options.dryRun)return preview(accessoriesPrompt(task));
          await (dependencies.prepareAccessories??prepareAccessories)(step.directory,upstream,task,materialize,scale,options.signal);
          builds[step.id]=()=>buildAccessories(step.directory,upstream,scale,materialize);
          const before=await materialize(step.directory,await builds[step.id](),options.signal,true,true);
          const fit=dependencies.fitAccessories??(await preflight(),createFitHead(agents(),faceTools,step.id,'头部饰品左右制作',options.signal,directory));
          let verified=false;
          const verify=async()=>{
            const after=await materialize(step.directory,await builds[step.id](),options.signal,true,true);
            await checkAccessories(before,after);await checkAccessoryShadows(task,after.doc);
            await writeFile(accessories.color,kraContents(await readFile(accessories.document)).merged);
            await finishAccessories(step.directory,upstream,scale,materialize);await checkDelivery(step.id);verified=true;
          };
          await fit(step.directory,accessoriesPrompt(task),verify);if(!verified)await verify();
          summary='nine-axis/step09_head-accessories：头部饰品左右形变与组合检查已完成';
        };
        return async () => {
          const { input } = await getTurnInput();
          const jaw = stepDocument(input, step.directory);
          if (options.dryRun) return preview(jawLinePrompt(task));
          const { doc: upstream } = await readUpstream(xyDirectory);
          if (!await exists(jaw.document, { ignoreErrors: true })) {
            const document = modelDocument(task, upstream);
            if (!document) throw Error('斜向九轴模型缺少 KRA 来源');
            await copyFile(document, jaw.document);
          }
          const authorPath = join(step.directory, 'jaw.json');
          if (!await exists(authorPath, { ignoreErrors: true })) {
            const author = withDocument(startContinuation(upstream, 'jaw', scale), task, jaw.document);
            await writeFile(authorPath, JSON.stringify(author) + '\n', { flag: 'wx' });
          }
          builds[step.id] = () => buildJawLine(step.directory, xyDirectory, scale, materialize);
          const fit = dependencies.fitJawLine ?? (await preflight(), createFitHead(agents(), faceTools, step.id, '下颌线与脖子', options.signal, directory));
          await fit(step.directory, jawLinePrompt(task), async () => { await builds[step.id](); });
          await writeFile(jaw.color, kraContents(await readFile(jaw.document)).merged);
          summary = `nine-axis/step07_jaw-line 已完成：${await finishJawLine(step.directory, xyDirectory, scale, materialize)} 个部件的下颌线与脖子`;
        };
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
  } finally { await sectionKrita?.release(); }
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('nine-axis'));
