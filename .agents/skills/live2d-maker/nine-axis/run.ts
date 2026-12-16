import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { hasFile, rangeSummary, requireStepInputs, runSection } from '../shared/step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { imageGenerationTool } from '../shared/agents/images.ts';
import { CheckFailure, asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { finishViews, frameOverlay, generateVideo, produceLeftVideo, producePitchVideos, resolveTurnInput, runFrameSelection, checkSelectedFrames, turnViews, viewsY, type ViewY, type Box, type GenerateVideo, type TurnInput, type VideoPrompts } from './turn.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { stepNumber } from '../shared/step-paths.js';
import { angleScale } from './angles.ts';
import { beginStep, completeStep, readStep, type ChainStep } from '../shared/step-chain.ts';
import { readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { prepareFinishingStep, withArtwork } from './finishing-step.ts';
import { writeHeadRoll } from './roll-step.ts';
import { prepareHeadPhysics } from './physics-step.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { writeHeadVtube } from './vtube-step.ts';
import { recoverMotionTable } from '../shared/deformer/snapshot-chain.ts';
import { headVtubeStep, headPhysicsStep, headRollStep, finishingSteps, headAccessoriesStep, headJawStep, type FinishingStep, headHairStep, legacyHairStep, headModels, hairYawRounds, headMouseMappingStep, nativeNineAxisSteps, nineAxisSteps, nineAxisProgressSteps } from '../shared/nine-axis.ts';
import { ensureFFmpeg, ffmpegEnvironment } from '../shared/ffmpeg.ts';
import { createFrameTool } from '../shared/tools/extract_video_frame/index.ts';
import { missingDeliveries, nativeHairSaved, nativeHeadStep } from '../shared/step-deliveries.ts';
import { requireVideoApi } from '../shared/video.ts';
import { preflightTurnVideo } from './video-inputs.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import type { Bbox } from '../shared/deformer/types.js';
import { readRig } from '../shared/tools/rig-context.ts';
import { createEditContourSvgTool, createTraceAlphaContourTool, createEditDeformerTool, createEditParameterTool, createEditFormTool,
  createFitFormTool, createInspectParametersTool, createInspectRigTool, createViewRigTool, type RigToolContext } from '../shared/tools/rig.ts';
import { createSvgPreviewTool } from '../shared/tools/preview_svg/index.ts';
import { angleModelStep, protectNextAngleRound, readAcceptedAngles, readAngleSnapshot, seedAngleModel,
  verifyAngleProtection, verifyAngleRound, verifyAngleTable } from './angles-step.ts';
import { writeHeadMouseMapping } from './mouse-mapping.ts';
import { angleRoundLabel, angleRounds, completeAngleRound, readAngleProgress } from './angle-progress.ts';
import { angleArtwork } from './angle-artwork.ts';
import { readOptionalJson } from './internal.ts';
import { migrateHairDirectory } from './hair-migration.ts';
import { completeHairRound, hairCallName, isYawRound, hairRounds, readHairState, saveHairPlan } from './hair-progress.ts';
import { prepareHairRound, prepareHairSnapshot } from './hair-step.ts';
import { STEP_FILES } from '../shared/deformer/snapshot.js';
import { createKritaTool } from '../shared/krita/tool.ts';
export { requireVideoApi } from '../shared/video.ts';

export const help = `nine-axis — 头部九轴
pnpm nine-axis --name <任务名> --knowledge <先验知识目录> [--krita <可执行文件>] [--dir <绝对运行根目录>] [--dry-run]
用 --from-step 选择单步，可加 --to-step 选择范围，用 --step step03_angles/model 选择模型制作或恢复目标。
独立 section 启动无状态；每次启动及续跑显式传入先验知识目录，按需传入 Krita 路径，不从步骤产物恢复配置。
step01_video：直接读取上游 KRA，裁切正面参考并生成 left/up/down 视频。
step02_frames：从视频提取并选择单轴参考帧。
step03_angles：同一个 agent 制作左右转头、抬头、低头和整个 headXY 二维参数表。
step04_mouse-mapping：校验并交接头部 X/Y 参数快照。
step05_hair：继承 Step04。先做前发、侧发、后发、其余头发左右转面，再在同一会话做整头发抬头、低头和二维斜角。
step06_head-accessories：接续已完成的脸和头发制作头饰与投影。
step07_head-roll：生成 ±${HEAD_ROLL_LIMIT}° 的独立 Z 轴倾斜。
step08_jaw-line：检查头部 XYZ 叠加并修正头颈衔接，制作下颌线与随姿态变化的明暗。
step09_head-physics：在已完成的三轴模型上制作头发及悬垂饰品物理。
step10_head-vtube：生成头部面捕映射。
部件与 Warp 组织方式由实际工程决定，角度配置见 knowledge/head-nine-axis/step01_video/references/angles.json。
`;

// The turns use the step file; up and down replace it through their groups.
export const videoPrompt = (view?: ViewY) => stepKnowledge('nine-axis', 'step01_video').render('main', {}, view ? { group: view } : {}).trim();
const videoPrompts = (): VideoPrompts => ({ turn: videoPrompt(), ...Object.fromEntries(viewsY.map(view => [view, videoPrompt(view)])) as Record<ViewY, string> });
const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

export const viewFramesPrompt = (taskRoot: string) =>
  stepKnowledge('nine-axis', 'step02_frames').render('main', {}, { taskRoot }).trim();

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
type AgentTurn = { step: AgentStep; knowledge: string; name: string; checks?: string;
  tools: FunctionTool[]; onlyTools?: readonly string[]; prompt: string; verify: () => Promise<unknown>; onImageSaved?: AgentTask['onImageSaved'] };

async function withStepSession<T>(agents: Agents, nine: string, id: string, run: (runner: Pick<Agents, 'run'>) => Promise<T>) {
  let saved = await readStepSession(nine, id) ?? {};
  const persist = async (threadId: string | null, harness?: Harness) => {
    const next = { threadId: threadId || undefined, harness: harness ?? saved.harness };
    if (next.threadId !== saved.threadId || next.harness !== saved.harness) await writeStepSession(nine, id, next);
    saved = next;
  };
  const session = agents.createSession?.(saved.threadId, { resumeHarness: saved.harness, onSessionStarted: persist, onThreadReplacement: async () => persist(null) });
  try {
    return await run({ async run(task: AgentTask, signal?: AbortSignal) {
      const result = session ? await session.run(task, signal) : await agents.run(task, signal);
      if (result.threadId) await persist(result.threadId, result.harness);
      return result;
    } });
  } catch (error) {
    if (error && typeof error === 'object' && 'threadId' in error && typeof error.threadId === 'string') await persist(error.threadId);
    throw error;
  } finally { await session?.close(); }
}

async function runAgentTurn(agents: Pick<Agents, 'run'>, nine: string, directory: string, turn: AgentTurn, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const paths = await prepareWorkspace({ cwd: nine, outputDirectory: directory }, nine);
  const task = { step: turn.step, name: turn.name, cwd: nine, outputDirectory: directory, outputSchema,
    ...(turn.onlyTools ? { onlyTools: turn.onlyTools } : {}),
    tools: stepKnowledge('nine-axis', turn.knowledge).tools('main', turn.tools, turn.onlyTools), prompt: workspacePrompt(turn.prompt, paths),
    ...(turn.onImageSaved ? { onImageSaved: turn.onImageSaved } : {}) };
  const checkResult = (result: AgentResult) => {
    let value: unknown;
    try { value = JSON.parse(result.text); } catch { throw new CheckFailure('bad-result', `${turn.name}没有返回结果`, { detail: '没有返回结果' }); }
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !('error' in value)
      || (value.error !== null && typeof value.error !== 'string'))
      throw new CheckFailure('bad-result', `${turn.name}结果须为 {"error":null} 或 {"error":"原因"}`, { detail: '结果须为 {"error":null} 或 {"error":"原因"}' });
    if (typeof value.error === 'string') throw agentOutcomeError(`${turn.name}：${value.error || '返回了空错误原因'}`, result);
  };
  const check = async (result: AgentResult) => { checkResult(result); await asCheck('invalid-output', turn.verify); };
  await checkedTurn({ agents, task, check, records: turn.checks ?? join(directory, 'checks'), signal });
}

// Reference frames are chosen from the videos by their own agent, so the outline and fit start from them.
type FramesHead = (directory: string, prompt: string) => Promise<void>;
const frameStep = 'step02_frames';
const frameAgent = 'nine_axis_view_frames';
export function createFramesHead(agents: Agents, tools: (directory: string) => Promise<FunctionTool[]>, signal?: AbortSignal, sectionDirectory?: string): FramesHead {
  return async (directory, prompt) => {
    const nine = sectionDirectory ?? join(directory, '..');
    const video = join(nine, 'step01_video');
    return runFrameSelection(directory, turnViews, async () => {
      await requireStepInputs(frameStep, video, turnViews.map(view => view + '.mp4'));
      await withStepSession(agents, nine, frameStep, async runner => runAgentTurn(runner, nine, directory, {
        step: frameAgent, knowledge: frameStep, name: '单轴选帧', prompt, tools: await tools(directory),
        verify: () => checkSelectedFrames(directory, turnViews, undefined, video),
      }, signal));
    }, video);
  };
}

type NineAxisOptions = { name: string; dir?: string; krita?: string; step?: string; selection?: StepSelection;
  dryRun?: boolean; signal?: AbortSignal; progress?: (message: string) => void };
type NineAxisDependencies = {
  environment?: WorkflowEnvironment;
  prepareFFmpeg?: typeof ensureFFmpeg;
  generate?: GenerateVideo;
  frameAgent?: Agents;
  angleAgent?: Agents;
  hairAgent?: Agents;
  finishingAgent?: Agents;
  physicsAgent?: Agents;
  angleRig?: Pick<RigToolContext, 'exporter'>;
  viewFramesHead?: FramesHead;
  resolveInput?: (name: string, root: string) => Promise<TurnInput>;
};

const orderedSteps = nineAxisSteps.map(id => ({ id, number: stepNumber(id)! }));
const stepOrders = orderedSteps.map(step => step.number);

function selectNineAxisSteps(options: Pick<NineAxisOptions, 'step' | 'selection'>) {
  const canonical = (step?: string) => step === legacyHairStep ? headHairStep : step;
  const [target] = canonical(options.step)?.split('/') ?? [];
  const range = resolveStepRange(nineAxisSteps, { fromStep: canonical(options.selection?.fromStep),
    toStep: canonical(options.selection?.toStep) }, stepOrders);
  const available = range || target ? orderedSteps : orderedSteps.filter(step => nativeNineAxisSteps.includes(step.id));
  const selected = available.filter(step => target ? step.id === target : includesStep(range, step.number));
  return { target, range, selected };
}

export function selectsNineAxisVideo(options: Pick<NineAxisOptions, 'step' | 'selection' | 'dryRun'>): boolean {
  return !options.dryRun && selectNineAxisSteps(options).selected.some(({ id }) => id === 'step01_video');
}

export function needsNineAxisFFmpeg(options: Pick<NineAxisOptions, 'step' | 'selection' | 'dryRun'>): boolean {
  if (options.dryRun) return false;
  return selectNineAxisSteps(options).selected.some(({ id }) => id === frameStep);
}

type StepHandler = (step: ChainStep) => Promise<void>;

export async function runWorkflow(options: NineAxisOptions, dependencies: NineAxisDependencies = {}): Promise<string> {
  if (options.step && options.step !== legacyHairStep && !nineAxisProgressSteps.includes(options.step)) throw Error('--step 须为已定义的九轴步骤或分支');
  const { target, range, selected } = selectNineAxisSteps(options);
  const selectedIds = selected.map(step => step.id);
  const requested = selectedIds.length === 1 ? selectedIds[0] : undefined;
  // Single native model steps check their declared predecessor, even when the task has no video history.
  const singleStep = target ?? (requested && (requested === headMouseMappingStep || requested === headHairStep || requested === headRollStep || requested === headPhysicsStep || requested === headVtubeStep || finishingSteps.some(id => id === requested)) ? requested : undefined);
  // A range over native stages skips retired directories such as the old jaw step.
  const steps = !singleStep && range ? orderedSteps.filter(step => nativeNineAxisSteps.includes(step.id)) : selected;
  if (!steps.length) throw Error('--step 须为已定义的九轴步骤');
  const root = resolveRunsDirectory(options.dir), progress = options.progress ?? (() => {}), task = taskDirectory(options.name, root), directory = join(task, 'nine-axis');
  const videos = join(directory, 'step01_video'), frames = join(directory, 'step02_frames');
  const angleModel = join(directory, angleModelStep);
  const baseEnvironment = dependencies.environment ?? loadWorkflowEnvironment(), scale = angleScale();
  if (!dependencies.generate && !options.dryRun && selectedIds.includes('step01_video')) await preflightTurnVideo(task, baseEnvironment);
  const ffmpeg = needsNineAxisFFmpeg(options) ? await (dependencies.prepareFFmpeg ?? ensureFFmpeg)({ signal: options.signal }) : undefined;
  const environment = ffmpeg ? {
    ...baseEnvironment,
    env: ffmpegEnvironment(ffmpeg, baseEnvironment.env),
    codex: {
      ...baseEnvironment.codex,
      ...(baseEnvironment.codex.env ? { env: ffmpegEnvironment(ffmpeg, baseEnvironment.codex.env) } : {}),
    },
  } : baseEnvironment;
  let turnInput: Promise<TurnInput> | undefined;
  const getTurnInput = () => turnInput ??= (dependencies.resolveInput ?? resolveTurnInput)(options.name, root);
  let summary = 'nine-axis 已完成（沿用已有结果）', agentPool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    const pool = agentPool ??= new AgentDispatcher({ environment, cwd: directory, logDirectory: join(directory, 'agents'), progress, agentConcurrency: 3 });
    return { run: pool.run.bind(pool), createSession: pool.createSession.bind(pool) };
  };
  let preflightPromise: Promise<unknown> | undefined;
  const preflight = () => dependencies.frameAgent ? undefined : preflightPromise ??= preflightAgentSteps(environment,
    [frameAgent],
    { runsRoot: root, progress, env: environment.env });
  const video = () => {
    const generate: GenerateVideo = dependencies.generate ?? ((prompt, image, o) => generateVideo(requireVideoApi(environment), prompt, image, o));
    return { model: dependencies.generate ? 'injected' : environment.videoApi?.model, generate };
  };
  const crop = async () => JSON.parse(await readFile(join(videos, 'crop.json'), 'utf8')).box as Box;
  const framesTools = async (output: string): Promise<FunctionTool[]> => [
    createBitmapTool(directory, join(output, 'observations', 'frames')),
    createFrameTool({ ffmpeg: ffmpeg!, taskRoot: task, directory: output,
      videos, names: turnViews, size: (await crop()).size,
      overlay: (frame, size) => frameOverlay(frame, task, size) }),
  ];
  const preview = (text: string) => { progress(`预览：${text}`); summary = '预览完成，未调用模型'; };
  const checkDelivery = async (id: string) => {
    const missing = await missingDeliveries(directory, 'nine-axis', id, { includeChildren: false });
    if (missing.length) throw new Error(`九轴步骤 ${id} 缺少非空交付文件：${missing.join('、')}。请恢复文件，或对该步骤重试。`);
  };
  const angleKnowledge = () => stepKnowledge('nine-axis', 'step03_angles');
  const anglePrompts = () => {
    const planned = angleKnowledge().rounds('main');
    const expected = ['initial', ...angleRounds.slice(1)];
    if (planned.map(round => round.id).join(',') !== expected.join(',')) throw Error('Step 03 requires rounds ' + expected.join(', '));
    return angleRounds.map((id, index) => ({ ...planned[index], id }));
  };
  const checkCompletedAngleModel = async () => {
    await checkDelivery(angleModelStep);
    await readAngleSnapshot(task);
    if ((await readAngleProgress(angleModel, true)).next !== 'done') throw Error('模型轮次尚未全部通过，请恢复进度记录或重试模型分支。');
  };
  // Face, hair and accessories use the same reference coordinates and native-image scope.
  // A new turn only accepts images registered by that turn's generator.
  const contourTools = async (scope: RigToolContext, role: 'nine_axis_head' | 'nine_axis_head_hair' | 'nine_axis_head_accessories',
    direction: 'left' | 'up' | 'down', size: [number, number]) => {
    const { stepDir } = scope;
    const box = (await readOptionalJson(join(videos, 'crop.json')))?.box as Box | undefined;
    const defaultCrop: Bbox = box ? [box.x, box.y, box.x + box.size, box.y + box.size] : [0, 0, ...size];
    const canvas = { width: defaultCrop[2] - defaultCrop[0], height: defaultCrop[3] - defaultCrop[1] };
    const reference = join(frames, direction + '.png'), observationDirectory = join(stepDir, 'observations');
    const previewTool = createSvgPreviewTool({ directory: stepDir, canvas, reference, observationDirectory, referenceAlignment: 'canvas' });
    const imagegen = imageGenerationTool(environment, role, stepDir);
    const nativeImages = new Set<string>();
    const tools = [
      createTraceAlphaContourTool({ taskRoot: task, stepDir, defaultCrop, rigContext: scope, nativeImages }),
      createEditContourSvgTool({ taskRoot: task, stepDir, canvas, reference, observationDirectory, previewTool }),
      previewTool, ...(imagegen ? [imagegen] : []),
    ];
    const onImageSaved: AgentTask['onImageSaved'] = async ({ savedPath }) => { nativeImages.add(savedPath); };
    return { tools, onImageSaved };
  };
  const runAngleModel = async () => {
    const { status } = await readStep(angleModel);
    if (status === 'completed') return checkCompletedAngleModel();
    const prompts = anglePrompts(), saved = await readAngleProgress(angleModel);
    const context: RigToolContext = { taskRoot: task, stepDir: angleModel, kraPath: await angleArtwork(task),
      krita: options.krita, writableForms: headModels.stage(angleModelStep).writableForms, ...dependencies.angleRig };
    await beginStep(angleModel, status);
    if (saved.next !== 'done') {
      if (saved.next !== 'xy') await requireStepInputs(angleModelStep, frames, [`${saved.next}.png`]);
      if (!dependencies.angleAgent) await preflightAgentSteps(environment, ['nine_axis_head'], { runsRoot: root, progress, env: environment.env });
      const snapshot = saved.completed.length ? (await readRig(context)).snapshot : await seedAngleModel(context, join(videos, 'crop.json'));
      const observationDirectory = join(angleModel, 'observations');
      const formTools = (scope: RigToolContext) => [
        createInspectRigTool(scope), createEditParameterTool(scope), createEditFormTool(scope), createFitFormTool(scope), createInspectParametersTool(scope), createViewRigTool(scope),
        createBitmapTool(directory, observationDirectory),
      ];
      await withStepSession(dependencies.angleAgent ?? agents(), directory, angleModelStep, runner => runContinuation({
        rounds: prompts, completed: saved.completed, signal: options.signal,
        async run(round) {
          const id = round.id;
          const turn = { step: 'nine_axis_head' as const, knowledge: 'step03_angles', name: angleRoundLabel(id),
            checks: join(angleModel, 'checks', id), prompt: angleKnowledge().render('main', {}, { taskRoot: task, round }) };
          if (id === 'xy') {
            const tools = formTools(context);
            return runAgentTurn(runner, directory, angleModel, { ...turn, tools, onlyTools: tools.map(tool => tool.name),
              verify: () => verifyAngleTable(context) }, options.signal);
          }
          const accepted = await readAcceptedAngles(context, id);
          verifyAngleProtection((await readRig(context)).snapshot, id, accepted);
          const scope: RigToolContext = { ...context, assertEdit: next => verifyAngleProtection(next, id, accepted) };
          await requireStepInputs(angleModelStep, frames, [id + '.png']);
          const { tools: contours, onImageSaved } = await contourTools(scope, 'nine_axis_head', id, snapshot.canvas);
          const tools = [...formTools(scope), createEditDeformerTool(scope), ...contours];
          await runAgentTurn(runner, directory, angleModel, {
            ...turn, tools, onImageSaved,
            async verify() {
              const checked = await verifyAngleRound(context, id, accepted);
              if (id !== 'down') await protectNextAngleRound(context, checked, id === 'left' ? 'up' : 'down');
            },
          }, options.signal);
        },
        commit: round => completeAngleRound(angleModel, round.id),
      }));
    }
    await checkCompletedAngleModel();
    options.signal?.throwIfAborted();
    await completeStep(angleModel);
  };
  if (!options.dryRun && selectedIds.includes(headHairStep)) await migrateHairDirectory(directory);
  const hairKnowledge = () => stepKnowledge('nine-axis', headHairStep);
  const hairDirectory = join(directory, headHairStep);
  let mapping: Awaited<ReturnType<typeof writeHeadMouseMapping>> | undefined;
  const ensureMapping = async () => {
    mapping ??= await writeHeadMouseMapping(directory);
    await checkDelivery(headMouseMappingStep);
    return mapping;
  };
  const prepareHair = async (mode: 'start' | 'resume' | 'verify') => {
    if ((await readStep(join(directory, headMouseMappingStep))).status !== 'completed') {
      throw Error('头发制作需要已完成的 Step04 头部参数快照。');
    }
    const { snapshot, artwork } = await ensureMapping();
    return prepareHairSnapshot(task, snapshot, artwork, mode);
  };
  const checkCompletedHair = async (mode: 'resume' | 'verify') => {
    // Legacy markers alone did not imply a native snapshot.
    if (mode === 'resume' && !await nativeHairSaved(directory)) return;
    await prepareHair(mode);
    await checkDelivery(headHairStep);
    const saved = await readHairState(hairDirectory);
    if (saved?.progress.next !== 'done' || saved.progress.completed.join() !== hairRounds.join()) {
      throw Error('头发轮次尚未全部通过。');
    }
  };
  const hairPrompts = () => {
    const rounds = hairKnowledge().rounds('main');
    if (rounds.length !== hairRounds.length || rounds.some((r, i) => i && r.id !== hairRounds[i])) {
      throw Error('头发先验须依次包含左右四轮、抬头、低头和二维斜角。');
    }
    return hairRounds.map((id, index) => ({ ...rounds[index], id }));
  };
  const artwork = { root, task, directory, environment, progress, krita: options.krita, signal: options.signal,
    exporter: dependencies.angleRig?.exporter };
  const runHair = async () => {
    const initial = await readHairState(hairDirectory);
    const completed = initial?.progress.completed ?? [];
    if (initial?.progress.next === 'done' && completed.length === hairRounds.length) return checkCompletedHair('resume');
    const plan = initial?.plan ?? hairPrompts();
    const extend = plan.length === hairYawRounds.length;
    const rounds = extend ? [...plan, ...hairPrompts().slice(hairYawRounds.length)] : plan;
    if (rounds.map(r => r.id).join() !== hairRounds.join()) throw Error('头发轮次顺序不完整，请核对原有进度。');
    if (completed.length < hairYawRounds.length) await requireStepInputs(headHairStep, frames, ['left.png']);
    const hair = await prepareHair(initial?.progress.completed.length ? 'resume' : 'start');
    const role = 'nine_axis_head_hair';
    await withArtwork({ ...artwork, role, injected: !!dependencies.hairAgent }, async (instance, exporter) => {
      const context: RigToolContext = { ...hair, exporter };
      if (!initial?.plan || extend) await saveHairPlan(hairDirectory, rounds, completed);
      await withStepSession(dependencies.hairAgent ?? agents(), directory, headHairStep, runner => runContinuation({
        rounds, completed, signal: options.signal,
        async run(round) {
          if (round.id === 'up' || round.id === 'down') await requireStepInputs(headHairStep, frames, [round.id + '.png']);
          const { scope, canvas, shown, verify } = await prepareHairRound(context, round.id);
          const locked = isYawRound(round.id) ? [POSE_AXES.head.Y.id] : [];
          const view = createViewRigTool(scope, { lockedIds: locked });
          const direction = round.id === 'up' || round.id === 'down' ? round.id : 'left';
          const contour = round.id === 'xy' ? undefined : await contourTools(scope, role, direction, canvas);
          const tools = [createKritaTool(instance, task), createBitmapTool(directory, join(hairDirectory, 'observations')),
            createInspectRigTool(scope), createEditParameterTool(scope), createEditFormTool(scope), createFitFormTool(scope),
            createInspectParametersTool(scope, locked),
            ...(isYawRound(round.id) ? [createEditDeformerTool(scope)] : []), ...(contour?.tools ?? []), {
              ...view,
              async execute(value: unknown, signal: AbortSignal) {
                const args = value as { only?: string[] } | null;
                return view.execute({ ...args, only: args?.only ?? [...shown] }, signal);
              },
            }];
          // Native image generation is granted by name independently of dynamic tools.
          const onlyTools = isYawRound(round.id) ? undefined
            : [...new Set([...tools.map(tool => tool.name), ...(contour ? ['imagegen'] : [])])];
          await runAgentTurn(runner, directory, hairDirectory, { step: role, knowledge: headHairStep,
            name: hairCallName(round.id), onlyTools, onImageSaved: contour?.onImageSaved,
            checks: join(hairDirectory, 'checks', round.id), tools, verify,
            prompt: hairKnowledge().render('main', {}, { taskRoot: task, round }) }, options.signal);
        },
        commit: round => completeHairRound(hairDirectory, round.id),
      }));
    });
  };
  const runFinishing = async (id: FinishingStep) => {
    const accessories = id === headAccessoriesStep;
    const role = accessories ? 'nine_axis_head_accessories' : 'nine_axis_head_jaw';
    const name = accessories ? '头饰与投影' : '头颈衔接与转面明暗';
    const prompt = stepKnowledge('nine-axis', id).render('main', {}, { taskRoot: task });
    if (options.dryRun) return preview(prompt);
    const { context, verify } = await prepareFinishingStep(task, id, 'start');
    const { stepDir } = context;
    const injected = dependencies.finishingAgent;
    await withArtwork({ ...artwork, role, injected: !!injected }, async (instance, exporter) => {
      const scope = { ...context, exporter };
      const contour = role === 'nine_axis_head_accessories'
        ? await contourTools(scope, role, 'left', (await readRig(scope)).canvas) : undefined;
      const tools = [createKritaTool(instance, task), createBitmapTool(directory, join(stepDir, 'observations')),
        createInspectRigTool(scope), createEditDeformerTool(scope), createEditParameterTool(scope), createEditFormTool(scope),
        createFitFormTool(scope), createInspectParametersTool(scope), createViewRigTool(scope), ...(contour?.tools ?? [])];
      await withStepSession(injected ?? agents(), directory, id, runner => runAgentTurn(runner, directory, stepDir, {
        step: role, knowledge: id, name, tools, prompt, verify, onImageSaved: contour?.onImageSaved,
      }, options.signal));
      summary = 'nine-axis/' + id + ' 已完成：' + name;
    });
  };
  const stepHandlers: Record<string, StepHandler> = {
    [headAccessoriesStep]: () => runFinishing(headAccessoriesStep),
    [headJawStep]: () => runFinishing(headJawStep),
    async [headVtubeStep]() {
      if (options.dryRun) return preview('从头部参数生成面捕映射');
      await writeHeadVtube(task);
      summary = 'nine-axis/' + headVtubeStep + ' 已完成：头部面捕映射';
    },
    async [headPhysicsStep]() {
      const id = headPhysicsStep, role = 'nine_axis_head_physics';
      const prompt = stepKnowledge('nine-axis', id).render('main', {}, { taskRoot: task });
      if (options.dryRun) return preview(prompt);
      const { context, verify } = await prepareHeadPhysics(task, { krita: options.krita, ...dependencies.angleRig });
      const injected = dependencies.physicsAgent;
      if (!injected) await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
      const tools = [createEditPhysicsTool(context), createInspectParametersTool(context), createViewRigTool(context),
        createBitmapTool(directory, join(context.stepDir, 'observations'))];
      await withStepSession(injected ?? agents(), directory, id, runner => runAgentTurn(runner, directory, context.stepDir, {
        step: role, knowledge: id, name: '头部物理', tools, prompt, verify,
      }, options.signal));
      summary = 'nine-axis/' + id + ' 已完成：头部物理';
    },
    async [headRollStep]() {
      if (options.dryRun) return preview('沿用 Step06 画稿和投影，生成头部 Z 轴');
      await writeHeadRoll(task, { krita: options.krita, ...dependencies.angleRig });
      summary = 'nine-axis/' + headRollStep + ' 已完成：头部 Z 轴';
    },
    async 'step01_video'() {
      const prompts = videoPrompts();
      if (options.dryRun) return preview([prompts.turn, prompts.up, prompts.down].join('\n\n'));
      const { model, generate } = video();
      await produceLeftVideo(videos, getTurnInput, generate, prompts.turn, { signal: options.signal, progress, model });
      await producePitchVideos(videos, videos, generate, prompts, { signal: options.signal, progress, model });
      summary = 'nine-axis/step01_video 已完成：三向视频';
    },
    async 'step02_frames'() {
      if (options.dryRun) return preview(viewFramesPrompt(task));
      const select = dependencies.viewFramesHead ?? (await preflight(), createFramesHead(dependencies.frameAgent ?? agents(), framesTools, options.signal, directory));
      await select(frames, viewFramesPrompt(task));
      await finishViews(frames, { left: scale.x[1], up: scale.y[1], down: -scale.y[0] }, videos);
      summary = 'nine-axis/step02_frames 已完成：单轴参考帧';
    },
    async 'step03_angles'() {
      if (options.dryRun) return preview(anglePrompts().map(round => angleKnowledge().render('main', {}, { taskRoot: task, round })).join('\n\n'));
      await runAngleModel();
      summary = 'nine-axis/step03_angles 已完成：headXY 二维模型';
    },
    async [headMouseMappingStep]() {
      if (options.dryRun) return preview('校验并交接头部 X/Y 参数快照');
      await ensureMapping();
      summary = `nine-axis/${headMouseMappingStep} 已完成：头部参数快照`;
    },
    async [headHairStep]() {
      if (options.dryRun) return preview(hairPrompts().map(round => hairKnowledge().render('main', {}, { taskRoot: task, round })).join('\n\n'));
      await runHair();
      summary = `nine-axis/${headHairStep} 已完成：头发九轴`;
    },
  };
  const plan = await runSection({ directory, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async check(plan) {
      if (!options.dryRun && singleStep === headRollStep && plan.statuses.get(headRollStep) !== 'completed' &&
          (await readStep(join(directory, headAccessoriesStep))).status !== 'completed') {
        throw Error('头部 Z 轴需要已完成的 ' + headAccessoriesStep);
      }
    },
    async finished(step) {
      if (step.id === headHairStep) await checkCompletedHair('verify');
      else if (step.id !== 'step03_angles') await checkDelivery(step.id);
      return true;
    },
    async step(step, status) {
      const model = headModels.ids.find(id => id === step.id);
      if (!options.dryRun && model) await recoverMotionTable(task, headModels.stage(model));
      if (status === 'completed') {
        if (step.id === headMouseMappingStep && !options.dryRun) await ensureMapping();
        if (step.id === 'step03_angles' && !options.dryRun) await checkCompletedAngleModel();
        if (step.id === headHairStep && !options.dryRun) await checkCompletedHair('resume');
        if (step.id === headRollStep && !options.dryRun) await checkDelivery(headRollStep);
        if ((step.id === headPhysicsStep || step.id === headVtubeStep) && !options.dryRun) await checkDelivery(step.id);
        const finish = finishingSteps.find(id => id === step.id);
        if (finish && !options.dryRun && await nativeHeadStep(directory, finish)) {
          await (await prepareFinishingStep(task, finish, 'resume')).verify();
          await checkDelivery(finish);
        }
        return;
      }
      return () => stepHandlers[step.id](step);
    },
  });
  // The Step04 completion marker must be visible before a downstream repair.
  // A targeted mapping run never dispatches hair production.
  if (singleStep === headMouseMappingStep && !options.dryRun && await nativeHairSaved(directory) &&
      await hasFile(join(hairDirectory, STEP_FILES.parameters)) && await hasFile(join(hairDirectory, STEP_FILES.deformers))) {
    await recoverMotionTable(task, headModels.stage(headHairStep));
    await prepareHair('resume');
    for (const id of finishingSteps) {
      if ((await readStep(join(directory, id))).status !== 'completed' || !await nativeHeadStep(directory, id)) break;
      await recoverMotionTable(task, headModels.stage(id));
      await prepareFinishingStep(task, id, 'resume');
    }
  }
  return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('nine-axis'));
