import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { rangeSummary, requireStepInputs, runSection } from '../shared/step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { agentWorkflowStep } from '../shared/agent-knowledge.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { imageGenerationTool } from '../shared/agents/images.ts';
import { CheckFailure, asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { preflightAgentSteps, sectionAgentSteps } from '../shared/agents/preflight.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { finishViews, frameOverlay, generateVideo, produceLeftVideo, producePitchVideos, produceCornerVideos, resolveTurnInput, runFrameSelection, checkSelectedFrames, cornerViews, turnViews, viewsY, type ViewY, type Box, type GenerateVideo, type TurnInput, type VideoPrompts } from './turn.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { angleScale } from './angles.ts';
import { beginStep, completeStep, readStep, type ChainStep } from '../shared/step-chain.ts';
import { readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { headCouplingStep, headMouseMappingStep, headPhysicsStep, headRollStep, nineAxisSteps, nineAxisBranches, nineAxisProgressSteps } from '../shared/nine-axis.ts';
import { ensureFFmpeg, ffmpegEnvironment } from '../shared/ffmpeg.ts';
import { createFrameTool } from '../shared/tools/extract_video_frame/index.ts';
import { missingDeliveries } from '../shared/step-deliveries.ts';
import { requireVideoApi } from '../shared/video.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import { saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { Bbox } from '../shared/deformer/types.js';
import { readRig } from '../shared/tools/rig-context.ts';
import { createEditContourSvgTool, createTraceAlphaContourTool, createEditDeformerTool, createEditFormTool,
  createFitFormTool, createInspectRigTool, createViewRigTool, type RigToolContext } from '../shared/tools/rig.ts';
import { createSvgPreviewTool } from '../shared/tools/preview_svg/index.ts';
import { angleModelStep, protectNextAngleRound, readAcceptedAngles, seedAngleModel, synthesizeHeadCorners,
  verifyAngleProtection, verifyAngleRound } from './angles-step.ts';
import { writeHeadMouseMapping } from './mouse-mapping.ts';
import { angleRoundLabel, angleRounds, completeAngleRound, readAngleProgress } from './angle-progress.ts';
import { createEditAngleKeyformsTool } from './tools/edit-angle-keyforms.ts';
import { angleArtwork } from './angle-artwork.ts';
import { readOptionalJson } from './internal.ts';
export { requireVideoApi } from '../shared/video.ts';

export const help = `nine-axis — 头部九轴
pnpm nine-axis --name <任务名> --knowledge <先验知识目录> [--krita <可执行文件>] [--dir <绝对运行根目录>] [--dry-run]
用 --from-step 选择单步，可加 --to-step 选择范围，用 --step step03_angles/video 等路径选择步内分支或恢复目标。
独立 section 启动无状态；每次启动及续跑显式传入先验知识目录，按需传入 Krita 路径，不从步骤产物恢复配置。
step01_video：直接读取上游 KRA，裁切正面参考并生成 left/up/down 视频。
step02_frames：从视频提取并选择单轴参考帧。
step03_angles：并行生成斜角视频和 Cubism 单轴模型（左右转头、抬头、低头，完成后合成斜角）。
step04_mouse-mapping：按已完成模型的 X/Y 参数范围生成全幅鼠标映射。
第 05 步（step04_frames）：从 step03 的视频提取并选择斜角参考帧。后续原有步骤保留已保存的目录名。
以下建模、物理及联动步骤正在迁移，暂不可用。
step05_angle-xy：基于 step03 单轴模型与 step04_frames 的参考帧制作斜角。
step06_jaw-line：完成下颌与固定脖子连接，交付脸部＋五官九轴的中间成果。
step07_hair：left/right，Y=0；同一 KRA、同一会话，依次制作并保存前发、侧发、后发、其余头发与整体协调。
step08_head-accessories：基于已完成脸发制作 head_accessories 的 left/right，Y=0，连同关联投影检查最终遮挡。
step09_head-pitch：从完整左右结果并发制作整个头部的 up/down；两个独立上下文，完成后由程序合并。可用 --step step09_head-pitch/up 或 down 选择分支。
step10_head-angle-xy：在已有完整左右、上下的基础上，一个持续会话统一调整整个头部四角。
step11_head-roll：生成 ±${HEAD_ROLL_LIMIT}° 的 Z 轴倾斜。
step12_head-physics：在已完成的三轴模型上制作头发及悬垂饰品物理。
step13_head-coupling：按角色气质配置头部 X/Y → Z 次级联动参数与平滑曲线。
部件与 Warp 组织方式由实际工程决定，角度配置见 knowledge/head-nine-axis/step01_video/references/angles.json。
`;

// The turns use the step file; up and down replace it through their groups.
export const videoPrompt = (view?: ViewY) => stepKnowledge('nine-axis', 'step01_video').render('main', {}, view ? { group: view } : {}).trim();
const videoPrompts = (): VideoPrompts => ({ turn: videoPrompt(), ...Object.fromEntries(viewsY.map(view => [view, videoPrompt(view)])) as Record<ViewY, string> });
export function cornerVideoPrompts(): Record<ViewY, string> {
  const step = stepKnowledge('nine-axis', 'step03_angles/video');
  return Object.fromEntries(viewsY.map(view => [view, step.render('main', {}, { group: `left-${view}` }).trim()])) as Record<ViewY, string>;
}
const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

const framePrompt = (step: string, taskRoot: string) =>
  stepKnowledge('nine-axis', step).render('main', {}, { taskRoot }).trim();

export const viewFramesPrompt = (taskRoot: string) => framePrompt('step02_frames', taskRoot);
export const cornerFramesPrompt = (taskRoot: string) => framePrompt('step04_frames', taskRoot);

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
type AgentTurn = { step: AgentStep; knowledge: string; name: string; checks?: string;
  tools: FunctionTool[]; prompt: string; verify: () => Promise<unknown>; onImageSaved?: AgentTask['onImageSaved'] };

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
    tools: stepKnowledge('nine-axis', turn.knowledge).tools('main', turn.tools), prompt: workspacePrompt(turn.prompt, paths),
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
const frameAgents = { step02_frames: { agent: 'nine_axis_view_frames', knowledge: 'step02_frames', name: '单轴选帧', names: turnViews },
  'step04_frames': { agent: 'nine_axis_frames', knowledge: 'step04_frames', name: '斜向选帧', names: cornerViews } } as const;
export function createFramesHead(agents: Agents, tools: (directory: string) => Promise<FunctionTool[]>, step: keyof typeof frameAgents, signal?: AbortSignal, sectionDirectory?: string): FramesHead {
  const { agent, knowledge, name, names } = frameAgents[step];
  const videoDirectory = (directory: string) => join(sectionDirectory ?? join(directory, '..'), step === 'step02_frames' ? 'step01_video' : 'step03_angles/video');
  return async (directory, prompt) => {
    const video = videoDirectory(directory);
    return runFrameSelection(directory, names, async () => {
      await requireStepInputs(step, video, names.map(view => view + '.mp4'));
      const nine = sectionDirectory ?? join(directory, '..');
      await withStepSession(agents, nine, step, async runner => runAgentTurn(runner, nine, directory, {
        step: agent, knowledge, name, prompt, tools: await tools(directory),
        verify: () => checkSelectedFrames(directory, names, undefined, video),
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
  angleRig?: Pick<RigToolContext, 'exporter'>;
  viewFramesHead?: FramesHead;
  framesHead?: FramesHead;
  resolveInput?: (name: string, root: string) => Promise<TurnInput>;
};

const orderedSteps = nineAxisSteps.map((id, index) => ({ id, number: index + 1 }));
const stepOrders = orderedSteps.map(step => step.number);

function selectNineAxisSteps(options: Pick<NineAxisOptions, 'step' | 'selection'>) {
  const [target, branch] = options.step?.split('/') ?? [];
  const range = resolveStepRange(nineAxisSteps, options.selection, stepOrders);
  const selected = orderedSteps.filter(step => target ? step.id === target : includesStep(range, step.number));
  return { target, branch, range, selected };
}

export function needsNineAxisFFmpeg(options: Pick<NineAxisOptions, 'step' | 'selection' | 'dryRun'>): boolean {
  if (options.dryRun) return false;
  return selectNineAxisSteps(options).selected.some(({ id }) => id === 'step02_frames' || id === 'step04_frames');
}

const migratingSteps = new Set([
  'step05_angle-xy', 'step06_jaw-line', 'step07_hair',
  'step08_head-accessories', 'step09_head-pitch', 'step10_head-angle-xy',
  headRollStep, headPhysicsStep, headCouplingStep,
]);
const migrationError = (step: string) => new Error(`头部九轴步骤 ${step} 正在向 Cubism 原生原语迁移，暂不可用`);
type StepHandler = (step: ChainStep) => Promise<void>;

export async function runWorkflow(options: NineAxisOptions, dependencies: NineAxisDependencies = {}): Promise<string> {
  if (options.step && !nineAxisProgressSteps.includes(options.step)) throw Error('--step 须为已定义的九轴步骤或分支');
  const { target, branch, range, selected } = selectNineAxisSteps(options);
  const selectedIds = selected.map(step => step.id);
  const requested = selectedIds.length === 1 ? selectedIds[0] : undefined;
  // Mouse mapping and corner frames each need only one Step 03 branch.
  const singleStep = target ?? (requested && (migratingSteps.has(requested) || requested === headMouseMappingStep || requested === 'step04_frames') ? requested : undefined);
  const steps = singleStep ? orderedSteps.filter(step => step.id === singleStep) : orderedSteps;
  if (!steps.length) throw Error('--step 须为已定义的九轴步骤');
  const root = resolveRunsDirectory(options.dir), progress = options.progress ?? (() => {}), task = taskDirectory(options.name, root), directory = join(task, 'nine-axis');
  const videos = join(directory, 'step01_video'), frames = join(directory, 'step02_frames');
  const angles = join(directory, 'step03_angles'), cornerVideos = join(angles, 'video');
  const angleModel = join(directory, angleModelStep);
  const cornerFrames = join(directory, 'step04_frames');
  if (singleStep && migratingSteps.has(singleStep)) {
    const id = options.step ?? singleStep;
    if ((await readStep(join(directory, id))).status === 'completed') return 'nine-axis 已完成（沿用已有结果）';
    throw migrationError(id);
  }
  const baseEnvironment = dependencies.environment ?? loadWorkflowEnvironment(), scale = angleScale();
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
    sectionAgentSteps('nine-axis').filter(step => agentWorkflowStep(step) in frameAgents
      && selectedIds.includes(agentWorkflowStep(step) as typeof selectedIds[number])),
    { runsRoot: root, progress, env: environment.env });
  const video = () => {
    const generate: GenerateVideo = dependencies.generate ?? ((prompt, image, o) => generateVideo(requireVideoApi(environment), prompt, image, o));
    return { model: dependencies.generate ? 'injected' : environment.videoApi?.model, generate };
  };
  const crop = async () => JSON.parse(await readFile(join(videos, 'crop.json'), 'utf8')).box as Box;
  const framesTools = async (output: string): Promise<FunctionTool[]> => [
    createBitmapTool(directory, join(output, 'observations', 'frames')),
    createFrameTool({ ffmpeg: ffmpeg!, taskRoot: task, directory: output,
      videos: output === frames ? videos : cornerVideos, names: output === frames ? turnViews : cornerViews, size: (await crop()).size,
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
    if (planned.map(round => round.id).join(',') !== 'initial,up,down') throw Error('Step 03 requires initial, up and down prompts');
    return angleRounds.map((id, index) => ({ ...planned[index], id }));
  };
  const runAngleModel = async () => {
    const { status } = await readStep(angleModel);
    if (status === 'completed') {
      await checkDelivery(angleModelStep);
      if ((await readAngleProgress(angleModel)).next !== 'done') throw Error('模型轮次尚未全部通过，请恢复进度记录或重试模型分支。');
      return;
    }
    const prompts = anglePrompts(), saved = await readAngleProgress(angleModel);
    const cropFile = join(videos, 'crop.json');
    const context: RigToolContext = { taskRoot: task, stepDir: angleModel, kraPath: await angleArtwork(task),
      krita: options.krita, writableForms: ['head-xy'], ...dependencies.angleRig };
    await beginStep(angleModel, status);
    if (saved.next !== 'done') {
      await requireStepInputs(angleModelStep, frames, [`${saved.next}.png`]);
      if (!dependencies.angleAgent) await preflightAgentSteps(environment, ['nine_axis_head'], { runsRoot: root, progress, env: environment.env });
      const snapshot = saved.completed.length ? (await readRig(context)).snapshot : await seedAngleModel(context, cropFile);
      const box = (await readOptionalJson(cropFile))?.box as Box | undefined;
      const defaultCrop: Bbox = box ? [box.x, box.y, box.x + box.size, box.y + box.size] : [0, 0, ...snapshot.canvas];
      const canvas = { width: defaultCrop[2] - defaultCrop[0], height: defaultCrop[3] - defaultCrop[1] };
      const observationDirectory = join(angleModel, 'observations');
      await withStepSession(dependencies.angleAgent ?? agents(), directory, angleModelStep, runner => runContinuation({
        rounds: prompts, completed: saved.completed, signal: options.signal,
        async run(round) {
          const id = round.id, accepted = await readAcceptedAngles(context, id);
          verifyAngleProtection((await readRig(context)).snapshot, id, accepted);
          const scope: RigToolContext = { ...context, assertEdit: next => verifyAngleProtection(next, id, accepted) };
          await requireStepInputs(angleModelStep, frames, [id + '.png']);
          const reference = join(frames, id + '.png');
          const previewTool = createSvgPreviewTool({ directory: angleModel, canvas, reference, observationDirectory, referenceAlignment: 'canvas' });
          const imagegen = imageGenerationTool(environment, 'nine_axis_head', angleModel);
          const nativeImages = new Set<string>();
          const tools = [createInspectRigTool(scope), createEditDeformerTool(scope), createEditFormTool(scope), createFitFormTool(scope),
            createViewRigTool(scope), createTraceAlphaContourTool({ taskRoot: task, stepDir: angleModel, defaultCrop, rigContext: scope, nativeImages }),
            createEditContourSvgTool({ taskRoot: task, stepDir: angleModel, canvas, reference, observationDirectory, previewTool }),
            createEditAngleKeyformsTool(scope, { allowedAxis: id === 'left' ? 'x' : 'y', direction: id }),
            createBitmapTool(directory, observationDirectory), previewTool, ...(imagegen ? [imagegen] : [])];
          await runAgentTurn(runner, directory, angleModel, {
            step: 'nine_axis_head', knowledge: 'step03_angles', name: angleRoundLabel(id),
            checks: join(angleModel, 'checks', id), tools,
            prompt: angleKnowledge().render('main', {}, { taskRoot: task, round }),
            onImageSaved: async ({ savedPath }) => { nativeImages.add(savedPath); },
            async verify() {
              const checked = await verifyAngleRound(context, id, accepted);
              if (id === 'down') {
                options.signal?.throwIfAborted();
                await saveStepSnapshot(task, angleModel, synthesizeHeadCorners(checked), context);
              } else await protectNextAngleRound(context, checked, id === 'left' ? 'up' : 'down');
            },
          }, options.signal);
        },
        commit: round => completeAngleRound(angleModel, round.id),
      }));
    }
    await checkDelivery(angleModelStep);
    options.signal?.throwIfAborted();
    await completeStep(angleModel);
  };
  const runCornerVideo = async () => {
    const { status } = await readStep(cornerVideos);
    if (status === 'completed') return checkDelivery('step03_angles/video');
    await beginStep(cornerVideos, status);
    const { model, generate } = video();
    await produceCornerVideos(cornerVideos, frames, generate, cornerVideoPrompts(), { signal: options.signal, progress, model });
    options.signal?.throwIfAborted();
    await checkDelivery('step03_angles/video');
    await completeStep(cornerVideos);
  };
  const stepHandlers: Record<string, StepHandler> = {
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
      const select = dependencies.viewFramesHead ?? (await preflight(), createFramesHead(dependencies.frameAgent ?? agents(), framesTools, 'step02_frames', options.signal, directory));
      await select(frames, viewFramesPrompt(task));
      await finishViews(frames, { left: scale.x[1], up: scale.y[1], down: -scale.y[0] }, videos);
      summary = 'nine-axis/step02_frames 已完成：单轴参考帧';
    },
    async 'step03_angles'() {
      if (options.dryRun) {
        const prompts = branch === 'video' ? [] : anglePrompts().map(round => angleKnowledge().render('main', {}, { taskRoot: task, round }));
        if (branch !== 'model') prompts.push(...Object.values(cornerVideoPrompts()));
        return preview(prompts.join('\n\n'));
      }
      if (branch === 'model') await runAngleModel();
      else if (branch === 'video') await runCornerVideo();
      else {
        const outcomes = await Promise.allSettled([runAngleModel(), runCornerVideo()]);
        const failures = outcomes.filter(outcome => outcome.status === 'rejected');
        if (failures.length === 1) throw failures[0].reason;
        if (failures.length) throw new AggregateError(failures.map(failure => failure.reason),
          failures.map(failure => String(failure.reason)).join('\n'));
      }
      summary = `nine-axis/step03_angles${branch ? '/' + branch : ''} 已完成`;
    },
    async [headMouseMappingStep]() {
      if (options.dryRun) return preview('按 Step 03 的参数范围生成鼠标 X/Y 到头部 X/Y 的全幅映射');
      await writeHeadMouseMapping(directory);
      summary = `nine-axis/${headMouseMappingStep} 已完成：鼠标 X/Y 映射`;
    },
    async 'step04_frames'() {
      if (options.dryRun) return preview(cornerFramesPrompt(task));
      const select = dependencies.framesHead ?? (await preflight(), createFramesHead(dependencies.frameAgent ?? agents(), framesTools, 'step04_frames', options.signal, directory));
      await select(cornerFrames, cornerFramesPrompt(task));
      await checkSelectedFrames(cornerFrames, cornerViews, (await crop()).size, cornerVideos);
      summary = 'nine-axis/step04_frames 已完成：斜角参考帧';
    },

  };
  const plan = await runSection({ directory, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async finished(step) {
      if (step.id === 'step03_angles' && !(await Promise.all(nineAxisBranches.map(async b => (await readStep(join(angles, b))).status === 'completed'))).every(Boolean)) return false;
      await checkDelivery(step.id);
      return true;
    },
    async step(step, status) {
      if (status === 'completed') {
        if (step.id === headMouseMappingStep && !options.dryRun) await checkDelivery(step.id);
        if (step.id === 'step03_angles' && !options.dryRun) {
          if (branch !== 'video') await checkDelivery(angleModelStep);
          if (branch !== 'model') await checkDelivery('step03_angles/video');
        }
        return;
      }
      if (migratingSteps.has(step.id)) throw migrationError(step.id);
      return () => stepHandlers[step.id](step);
    },
  });
  return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('nine-axis'));
