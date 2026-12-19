import type { ChainStep } from '../shared/step-chain.ts';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { rangeSummary, requireStepInputs, runSection } from '../shared/step-section.ts';
import { includesStep, resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentTask } from '../shared/agents/dispatcher.ts';
import { imageGenerationTool } from '../shared/agents/images.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { finishViews, frameOverlay, generateVideo, produceLeftVideo, producePitchVideos, resolveTurnInput, runFrameSelection, checkSelectedFrames, turnViews, viewsY, type ViewY, type Box, type GenerateVideo, type TurnInput, type VideoPrompts } from './turn.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { stepNumber } from '../shared/step-paths.js';
import type { AgentStep } from '../shared/agents/models.ts';
import { prepareFinishingStep, withArtwork } from './finishing-step.ts';
import { writeHeadRoll } from './roll-step.ts';
import { prepareHeadPhysics } from './physics-step.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { completedRounds, modelWorkspace, runModelTurn } from '../shared/agents/model-turn.ts';
import { modelDeliveryOutputs, modelOutputs, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { headPhysicsStep, headRollStep, finishingSteps, headAccessoriesStep, headJawStep, type FinishingStep, headHairStep, headModels, nineAxisSteps, nineAxisProgressSteps } from '../shared/nine-axis.ts';
import { ensureFFmpeg, ffmpegEnvironment } from '../shared/ffmpeg.ts';
import { createFrameTool } from '../shared/tools/extract_video_frame/index.ts';
import { missingDeliveries, videoFiles, frameFiles } from '../shared/step-deliveries.ts';
import { requireVideoApi } from '../shared/video.ts';
import { preflightTurnVideo } from './video-inputs.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import type { Bbox } from '../shared/deformer/types.js';
import { readRig } from '../shared/tools/rig-context.ts';
import {
createEditContourSvgTool, createTraceAlphaContourTool, createEditDeformerTool, createEditParameterTool, createEditFormTool,
createFitFormTool, createInspectParametersTool, createInspectPhysicsTool, createInspectRigTool, createViewRigTool, type RigToolContext
} from '../shared/tools/rig.ts';
import { createSvgPreviewTool } from '../shared/tools/preview_svg/index.ts';
import {
angleModelStep, angleCatalog, checkHeadParameters, headParameters, readAngleSnapshot, seedAngleModel,
verifyAngleRound
} from './angles-step.ts';
import { angleRoundLabel, angleRounds } from './angle-progress.ts';
import { angleArtwork } from './angle-artwork.ts';
import { readOptionalJson } from './internal.ts';

import { hairCallName, isYawRound, hairRounds } from './hair-progress.ts';
import { prepareHairRound, prepareHairSnapshot } from './hair-step.ts';
import { createEditShadowsTool } from '../shared/tools/edit_shadows/index.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
export { requireVideoApi } from '../shared/video.ts';

export const help = `nine-axis — 头部九轴
pnpm nine-axis --name <任务名> --knowledge <先验知识目录> [--krita <可执行文件>] [--dir <绝对运行根目录>] [--dry-run]
用 --from-step 选择单步，可加 --to-step 选择范围，用 --step step03_angles 选择模型制作或恢复目标。
独立 section 启动无状态；每次启动及续跑显式传入先验知识目录，按需传入 Krita 路径，不从步骤产物恢复配置。
step01_video：直接读取上游 KRA，裁切正面参考并生成 left/up/down 视频。
step02_frames：同一会话从三段视频选取主参考及有用的过渡帧，交付选帧目录与清单。
step03_angles：同一个 agent 制作左右转头、抬头、低头和二维转面。
step04_hair：继承 Step03 脸部快照。先做前发、侧发、后发、其余头发左右转面，再在同一会话做整头发抬头、低头和二维斜角。
step05_head-accessories：接续已完成的脸和头发，分两轮制作头部其他物件（先贴合随动件，再兽角/帽子/立体眼镜/面具等强纵深件）。
step06_head-roll：生成 ±${HEAD_ROLL_LIMIT}° 的独立 Z 轴倾斜。
step07_head-physics：在已完成的三轴模型上制作头发及悬垂饰品物理。
step08_jaw-line：先处理已有投影挂载与修形，再完成下颌线、头颈衔接和转面明暗。
部件与 Warp 组织方式由实际工程决定，初始角度范围见 knowledge/head-nine-axis/step01_video/references/angles.json。
`;

// The turns use the step file; up and down replace it through their groups.
export const videoPrompt = (view?: ViewY) => stepKnowledge('nine-axis', 'step01_video').render('main', {}, view ? { group: view } : {}).trim();
const videoPrompts = (): VideoPrompts => ({ turn: videoPrompt(), ...Object.fromEntries(viewsY.map(view => [view, videoPrompt(view)])) as Record<ViewY, string> });
export const viewFramesPrompt = (taskRoot: string) =>
  stepKnowledge('nine-axis', 'step02_frames').render('main', {}, { taskRoot }).trim();

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
type AgentTurn = { step: AgentStep; knowledge: string; name: string; unit?: string; resumeContext?: string;
  tools: FunctionTool[]; onlyTools?: readonly string[]; prompt: string; verify: () => Promise<unknown>; onImageSaved?: AgentTask['onImageSaved'] };

async function runAgentTurn(agents: Agents, nine: string, directory: string, turn: AgentTurn, signal?: AbortSignal) {
  await runModelTurn(agents, { step: turn.step, name: turn.name, cwd: nine, outputDirectory: directory,
    onlyTools: turn.onlyTools, tools: stepKnowledge('nine-axis', turn.knowledge).tools('main', turn.tools, turn.onlyTools),
    prompt: turn.prompt, resumeContext: turn.resumeContext, onImageSaved: turn.onImageSaved }, turn.verify, signal, turn.unit);
}

// Reference frames are chosen from the videos by their own agent, so the outline and fit start from them.
type FramesHead = (directory: string, prompt: string) => Promise<void>;
const frameStep = 'step02_frames';
const frameAgent = 'nine_axis_view_frames';
export function createFramesHead(agents: Agents, tools: (directory: string) => Promise<FunctionTool[]>, signal?: AbortSignal, sectionDirectory?: string, size?: number): FramesHead {
  return async (directory, prompt) => {
    const nine = sectionDirectory ?? join(directory, '..');
    const video = join(directory, '..', 'videos');
    return runFrameSelection(directory, turnViews, async () => {
      await requireStepInputs(frameStep, video, turnViews.map(view => view + '.mp4'));
      await runAgentTurn(agents, nine, directory, {
        step: frameAgent, knowledge: frameStep, name: '单轴选帧', prompt, tools: await tools(directory),
        verify: () => checkSelectedFrames(directory, turnViews, size, video),
      }, signal);
    }, video, size);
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
  const target = options.step;
  const range = resolveStepRange(nineAxisSteps, options.selection ?? {}, stepOrders);
  const selected = orderedSteps.filter(step => target ? step.id === target : includesStep(range, step.number));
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
  if (options.step && !nineAxisProgressSteps.includes(options.step)) throw Error('--step 须为已定义的九轴步骤或分支');
  const { target, range, selected } = selectNineAxisSteps(options);
  const selectedIds = selected.map(step => step.id);
  if (!selected.length) throw Error('--step 须为已定义的九轴步骤');
  const root = resolveRunsDirectory(options.dir), progress = options.progress ?? (() => {}), task = taskDirectory(options.name, root), directory = join(task, 'nine-axis');
  const videos = join(task, 'videos'), frames = join(task, 'frames');
  const from = (source: string, files: readonly string[]) => files.map(path => ({ source, path }));
  const steps = selected.map(step => {
    if (step.id === 'step01_video') return { ...step, outputs: videoFiles,
      inputs: dependencies.resolveInput ? [] : [...from('shadow / character-assembly', ['character.kra']), ...from('part-layering', ['parts/character/face.svg'])] };
    if (step.id === frameStep) return { ...step, inputs: from('nine-axis/step01_video', videoFiles), outputs: () => frameFiles(task),
      optionalOutputs: ['frames/views.json', 'frames/selected-frames.json'] };
    const stage = headModels.stage(step.id);
    const editable = finishingSteps.some(id => id === step.id);
    const references = step.id === angleModelStep || step.id === headHairStep || step.id === headAccessoriesStep;
    const extra = editable || step.id === headHairStep ? ['character.kra'] : [];
    if (step.id === headJawStep) extra.push('shadows.json');
    return { ...step, optionalOutputs: [...modelOutputs(stage), ...extra],
      outputs: async () => [...new Set([...await modelDeliveryOutputs(task, stage), ...extra])],
      inputs: async () => [
        ...stage.previous ? from(stage.previous.path, await snapshotFiles(task, stage.previous)) : from('shadow / character-assembly', ['character.kra']),
        ...references ? from('nine-axis/step02_frames', await frameFiles(task)) : [],
      ] };
  });
  const baseEnvironment = dependencies.environment ?? loadWorkflowEnvironment();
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
  const crop = async () => {
    await requireStepInputs(frameStep, videos, ['crop.json']);
    return JSON.parse(await readFile(join(videos, 'crop.json'), 'utf8')).box as Box;
  };
  const framesTools = async (output: string): Promise<FunctionTool[]> => [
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
  // Face, hair and accessories use the same reference coordinates and native-image scope.
  // A new turn only accepts images registered by that turn's generator.
  const contourTools = async (scope: RigToolContext, role: 'nine_axis_head' | 'nine_axis_head_hair' | 'nine_axis_head_accessories',
    direction: 'left' | 'up' | 'down', size: [number, number]) => {
    const stepDir = scope.previewDir!;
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
    const prompts = anglePrompts(), completed = completedRounds(angleRounds);
    const angleModel = await modelWorkspace(join(directory, angleModelStep));
    const context: RigToolContext = { taskRoot: task, stepDir: task, previewDir: angleModel, kraPath: await angleArtwork(task),
      krita: options.krita, assertEdit: checkHeadParameters, ...dependencies.angleRig };
    if (completed.length < prompts.length) {
      if (!dependencies.angleAgent) await preflightAgentSteps(environment, ['nine_axis_head'], { runsRoot: root, progress, env: environment.env });
      const snapshot = completed.length ? (await readRig(context)).snapshot : await seedAngleModel(context, join(videos, 'crop.json'));
      const observationDirectory = join(angleModel, 'observations');
      const formTools = (scope: RigToolContext) => [
        createInspectRigTool(scope), createEditParameterTool(scope), createEditFormTool(scope), createFitFormTool(scope), createInspectParametersTool(scope), createViewRigTool(scope),
      ];
      const runner = dependencies.angleAgent ?? agents();
      await runContinuation({
        rounds: prompts, completed, signal: options.signal,
        async run(round) {
          const id = round.id;
          const turn = { step: 'nine_axis_head' as const, knowledge: 'step03_angles', name: angleRoundLabel(id),
            unit: id, prompt: angleKnowledge().render('main', {}, { taskRoot: task, round }) };
          if (id === 'xy') {
            const tools = formTools(context);
            return runAgentTurn(runner, directory, angleModel, { ...turn, tools, onlyTools: tools.map(tool => tool.name),
              verify: () => verifyAngleRound(context, 'xy') }, options.signal);
          }
          const scope = context;
          await requireStepInputs(angleModelStep, frames, [id + '.png']);
          const { tools: contours, onImageSaved } = await contourTools(scope, 'nine_axis_head', id, snapshot.canvas);
          const tools = [...formTools(scope), createBitmapTool(directory, observationDirectory), createEditDeformerTool(scope), ...contours];
          await runAgentTurn(runner, directory, angleModel, {
            ...turn, tools, onImageSaved,
            verify: () => verifyAngleRound(context, id),
          }, options.signal);
        },
        commit: async () => {},
      });
    }
    await readAngleSnapshot(task);
  };
  const hairKnowledge = () => stepKnowledge('nine-axis', headHairStep);
  const prepareHair = async (mode: 'start' | 'resume' | 'verify') => {
    const { canvas, layers, artwork } = await angleCatalog(task);
    return prepareHairSnapshot(task, { canvas, layers }, artwork, mode);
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
    const rounds = hairPrompts(), completed = completedRounds(hairRounds);
    const hairDirectory = await modelWorkspace(join(directory, headHairStep));
    const hair = await prepareHair(completed.length ? 'resume' : 'start');
    const role = 'nine_axis_head_hair';
    await withArtwork({ ...artwork, role, injected: !!dependencies.hairAgent }, async (instance, exporter) => {
      const context: RigToolContext = { ...hair, previewDir: hairDirectory, exporter };
      const runner = dependencies.hairAgent ?? agents();
      await runContinuation({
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
            unit: round.id, tools, verify,
            prompt: hairKnowledge().render('main', {}, { taskRoot: task, round }) }, options.signal);
        },
        commit: async () => {},
      });
    });
  };
  const runFinishing = async (id: FinishingStep) => {
    const accessories = id === headAccessoriesStep;
    const role = accessories ? 'nine_axis_head_accessories' : 'nine_axis_head_jaw';
    const name = accessories ? '头部其他物件' : '下颌线与头部阴影';
    const knowledge = stepKnowledge('nine-axis', id);
    const rounds = knowledge.rounds('main');
    const prompt = (round: typeof rounds[number]) => knowledge.render('main', {}, { taskRoot: task, round });
    if (options.dryRun) return preview(rounds.map(prompt).join('\n'));
    if (accessories) await checkDelivery(frameStep);
    const { context, verify } = await prepareFinishingStep(task, id, 'start');
    const stepDir = await modelWorkspace(join(directory, id));
    const injected = dependencies.finishingAgent;
    await withArtwork({ ...artwork, role, injected: !!injected }, async (instance, exporter) => {
      const scope = { ...context, previewDir: stepDir, exporter };
      const contour = role === 'nine_axis_head_accessories'
        ? await contourTools(scope, role, 'left', (await readRig(scope)).canvas) : undefined;
      const tools = [createKritaTool(instance, task), ...(accessories ? [] : [createEditShadowsTool(task), createInspectPhysicsTool(scope)]),
        createBitmapTool(directory, join(stepDir, 'observations')),
        createInspectRigTool(scope), createEditDeformerTool(scope), createEditParameterTool(scope), createEditFormTool(scope),
        createFitFormTool(scope), createInspectParametersTool(scope), createViewRigTool(scope, { editablePhysics: !accessories }), ...(contour?.tools ?? [])];
      const runner = injected ?? agents();
      const completed = completedRounds(rounds.map(round => round.id));
      if (completed.length === rounds.length) await verify();
      await runContinuation({
        rounds, completed, signal: options.signal,
        async run(round, { first }) {
          const roundName = accessories
            ? (first ? '头部贴合与随动件' : '头部强纵深立体件')
            : (first ? '头部投影挂载与修形' : '下颌线与转面明暗');
          await runAgentTurn(runner, directory, stepDir, {
            step: role, knowledge: id, name: roundName,
            unit: round.id, tools, prompt: prompt(round), resumeContext: first ? undefined : prompt(rounds[0]), verify,
            onImageSaved: contour?.onImageSaved,
          }, options.signal);
        },
        async commit() {},
      });
      summary = 'nine-axis/' + id + ' 已完成：' + name;
    });
  };
  const stepHandlers: Record<string, StepHandler> = {
    [headAccessoriesStep]: () => runFinishing(headAccessoriesStep),
    [headJawStep]: () => runFinishing(headJawStep),
    async [headPhysicsStep]() {
      const id = headPhysicsStep, role = 'nine_axis_head_physics';
      const know = stepKnowledge('nine-axis', id);
      const rounds = know.rounds('main');
      const prompt = (round: typeof rounds[number]) => know.render('main', {}, { taskRoot: task, round });
      if (options.dryRun) return preview(rounds.map(prompt).join('\n\n'));
      const { context, verify } = await prepareHeadPhysics(task, { krita: options.krita, ...dependencies.angleRig });
      const injected = dependencies.physicsAgent;
      context.previewDir = await modelWorkspace(join(directory, id));
      const completed = completedRounds(rounds.map(round => round.id));
      if (completed.length < rounds.length && !injected) {
        await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
      }
      const tools = [createInspectPhysicsTool(context), createEditPhysicsTool(context), createEditDeformerTool(context), createEditParameterTool(context),
        createEditFormTool(context), createInspectParametersTool(context),
        createViewRigTool(context, { editablePhysics: true })];
      const runner = injected ?? agents();
      if (completed.length === rounds.length) await verify();
      const roundLabels: Record<string, string> = {
        initial: '头发物理',
        ears: '兽耳物理',
        accessories: '头部挂件物理与整头验收',
      };
      await runContinuation({
        rounds, completed, signal: options.signal,
        async run(round, { first }) {
          const index = rounds.findIndex(item => item.id === round.id);
          await runAgentTurn(runner, directory, context.previewDir!, {
            step: role, knowledge: id, name: roundLabels[round.id] ?? round.id,
            unit: round.id, tools, prompt: prompt(round),
            resumeContext: first ? undefined : rounds.slice(0, index).map(prompt).join('\n\n'), verify,
          }, options.signal);
        },
        async commit() {},
      });
      summary = 'nine-axis/' + id + ' 已完成：头部物理';
    },
    async [headRollStep]() {
      if (options.dryRun) return preview('沿用 Step05 画稿，生成头部 Z 轴');
      await writeHeadRoll(task, { krita: options.krita, ...dependencies.angleRig });
      summary = 'nine-axis/' + headRollStep + ' 已完成：头部 Z 轴';
    },
    async 'step01_video'() {
      const prompts = videoPrompts();
      if (options.dryRun) return preview([prompts.turn, prompts.up, prompts.down].join('\n\n'));
      const { model, generate } = video();
      await mkdir(videos, { recursive: true });
      await produceLeftVideo(videos, getTurnInput, generate, prompts.turn, { signal: options.signal, progress, model });
      await producePitchVideos(videos, videos, generate, prompts, { signal: options.signal, progress, model });
      summary = 'nine-axis/step01_video 已完成：三向视频';
    },
    async 'step02_frames'() {
      if (options.dryRun) return preview(viewFramesPrompt(task));
      await mkdir(frames, { recursive: true });
      const select = dependencies.viewFramesHead ?? (await preflight(), createFramesHead(dependencies.frameAgent ?? agents(), framesTools, options.signal, directory, (await crop()).size));
      await select(frames, viewFramesPrompt(task));
      await finishViews(frames, videos);
      summary = 'nine-axis/step02_frames 已完成：单轴参考帧';
    },
    async 'step03_angles'() {
      if (options.dryRun) return preview(anglePrompts().map(round => angleKnowledge().render('main', {}, { taskRoot: task, round })).join('\n\n'));
      await runAngleModel();
      summary = 'nine-axis/step03_angles 已完成：头部二维模型';
    },
    async [headHairStep]() {
      if (options.dryRun) return preview(hairPrompts().map(round => hairKnowledge().render('main', {}, { taskRoot: task, round })).join('\n\n'));
      await runHair();
      summary = `nine-axis/${headHairStep} 已完成：头发九轴`;
    },
  };
  const plan = await runSection({ directory, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async step(step, status) {
      if (status === 'completed') {
        if (!options.dryRun) await checkDelivery(step.id);
        return;
      }
      return () => stepHandlers[step.id](step);
    },
  });
  return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
}

if (import.meta.main) void import('../workflow/section-cli.ts').then(cli => cli.launchSection('nine-axis'));
