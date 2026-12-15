import { snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { movementModes } from '../shared/deformer/tracking.ts';
import { acquireTaskLock } from '../workflow/state.ts';
import { clearAgentAttempts } from '../workflow/step-actions.ts';
import { access, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveInput, resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { rangeSummary, requireStepInputs, runSection } from '../shared/step-section.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { readStep } from '../shared/step-chain.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { clearStepSession, readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { runContinuation, saveContinuation, savedContinuation } from '../shared/step-continuation.ts';
import { checkKrita } from '../shared/raster/krita.ts';
import { SectionKrita, kritaRecordFile } from '../shared/krita/section-krita.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { createFitFormTool, type RigToolContext } from '../shared/tools/rig.ts';
import { prepareFinishingStep, withArtwork } from '../nine-axis/finishing-step.ts';
import { seedBodyShading } from './body-poses.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { bodyNineAxisSteps, bodyStepFiles, bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep, bodyDistanceStep, bodyTranslationStep, bodyVtubeStep,
  isNativeBodyStep, nativeBodyFiles, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { createEditFormTool } from '../shared/tools/edit_form/index.ts';
import { createEditDeformerTool } from '../shared/tools/edit_deformer/index.ts';
import { createInspectParametersTool } from '../shared/tools/inspect_paramaters/index.ts';
import { createViewRigTool } from '../shared/tools/view_rig/index.ts';
import { createInspectRigTool } from '../shared/tools/inspect_rig/index.ts';
import { prepareBodyStage } from './physics-step.ts';
import { bodyModels } from './physics-stage.ts';
import type { RigMaterialOptions } from '../shared/deformer/materials.ts';
import { resolveBodyInput, type BodyInput } from './materials.ts';
import { defaultBodyScale, prepareBodyNeutral, type BodyScale } from './preparation.ts';
import { BodyKraMaterials, nativeMaterialExport, type BodyMaterialLoader } from './kra-materials.ts';
import { bodyRoundLabel, isBodyRoundPlan, readBodyProgress, saveBodyProgress, type BodyRoundPlan } from './body-progress.ts';
import { createBodyRigTool, readBodyDraft } from './rig-tool.ts';
import { createBodyYTool, verifyBodyYDelivery } from './y-tool.ts';
import { createBodyGuideTool } from './guide-tool.ts';
import { createBodyViewTool } from './view-tool.ts';
import { createBodyEditTool } from './edit-tool.ts';
import { createBodyXTool, verifyBodyXDelivery } from './x-tool.ts';
import { createBodyZTool, verifyBodyZDelivery } from './z-tool.ts';
import { createBodyLeanTool, verifyBodyLeanDelivery } from './lean-tool.ts';
import { createBodyPlanTool, verifyBodyPlanDelivery } from './plan-tool.ts';
import { acquireBodyPlanLock } from './plan-runner-lock.ts';

export const help = `body-nine-axis — 身体九轴
pnpm body-nine-axis --name <任务名> [--krita <可执行文件>] [--dir <绝对运行根目录>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--dry-run]
原生步骤默认继续。--step 可搭配 --resume 保留成果并换会话，或 --retry 清除本步与后续步骤重做。
step01_body-y：胸肩轻微俯仰，下肢不动。
step02_body-x：身体转身和必要的 XY 四角修形。
step03_body-z：身体侧倾和承重。
step04_body-distance：独立前倾与后仰。
step05_body-translation：横移换重心和上下平移，自查轮验收身体姿势组合。
step06_body-shading：腿部遮蔽与按需补画。
step07_body-physics：六轮无源物理。
step08_body-vtube：面捕映射。
`;

const outputSchema = { type: 'object', properties: { error: { type: ['string', 'null'] } }, required: ['error'], additionalProperties: false };

const directionSchema = { ...outputSchema, properties: { ...outputSchema.properties,
  movement: { type: 'string', enum: movementModes }, reverseX: { type: 'boolean' }, reverseZ: { type: 'boolean' },
}, required: ['error', 'reverseX', 'reverseZ', 'movement'] };

async function checkAgentResult(name: string, result: AgentResult, schema = outputSchema) {
  const response = await asCheck('bad-result', () => {
    const response = JSON.parse(result.text);
    if (!response || typeof response !== 'object' || Object.keys(response).length !== schema.required.length ||
        schema.required.some(key => key === 'movement' ? !movementModes.includes(response[key])
          : key !== 'error' && typeof response[key] !== 'boolean') ||
        !Object.hasOwn(response, 'error') || (response.error !== null && typeof response.error !== 'string')) {
      throw Error('请按结果格式返回 ' + schema.required.join('、'));
    }
    return response;
  });
  const { error } = response;
  if (error !== null) throw agentOutcomeError(`${name}：${error || '返回了空错误原因'}`, result);
  return response;
}

export type BodyNineAxisOptions = {
  name: string;
  dir?: string;
  krita?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  recovery?: 'resume' | 'retry';
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

export type BodyNineAxisDependencies = {
  environment?: WorkflowEnvironment;
  rig?: RigMaterialOptions;
  resolveInput?: (taskRoot: string) => Promise<BodyInput>;
  prepareBodyNeutral?: (directory: string, input: BodyInput, scale: BodyScale, taskRoot: string) => Promise<void>;
  agents?: Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
  materialize?: BodyMaterialLoader;
};

const exists = (path: string) => access(path).then(() => true, () => false);

export async function bodyStepDeliveries(directory: string, id: string): Promise<string[]> {
  if (isNativeBodyStep(id)) return snapshotFiles(dirname(directory), bodyModels.stage(id));
  return Object.hasOwn(bodyStepFiles, id)
    ? bodyStepFiles[id as keyof typeof bodyStepFiles].map(file => join(directory, id, file)) : [];
}

export async function missingBodyDeliveries(directory: string, id: string): Promise<string[]> {
  const missing: string[] = [];
  for (const file of await bodyStepDeliveries(directory, id)) {
    if (!await exists(file)) missing.push(file);
  }
  return missing;
}

export async function runWorkflow(options: BodyNineAxisOptions, dependencies: BodyNineAxisDependencies = {}): Promise<string> {
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;

  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root);
  const directory = join(task, 'body-nine-axis');
  const endpoints = [selection?.fromStep, selection?.toStep];
  const native = !endpoints.some(id => id && Object.hasOwn(bodyStepFiles, id));
  const range = resolveStepRange(native ? bodyModels.ids : bodyNineAxisSteps, selection);
  const steps = native ? bodyModels.ids.map((id, i) => ({ number: i + 1, id, requiredFiles: nativeBodyFiles[id] }))
    : bodyNineAxisSteps.map((id, i) => ({ number: i + 1, note: id.slice(7), requiredFiles: bodyStepFiles[id] }));
  if (options.recovery && (!native || !options.step || !range || options.dryRun)) {
    throw Error('恢复或重试需指定单个原生身体步骤 --step，不能与 --dry-run 同用。');
  }
  const scale = defaultBodyScale();
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const progress = (message: string) => options.progress?.(message);

  let input: BodyInput | undefined;
  const getInput = async () => input ??= await (dependencies.resolveInput ?? resolveBodyInput)(task);

  let sectionKrita: SectionKrita | undefined;
  const krita = async () => {
    if (!sectionKrita) {
      const raw = options.krita ?? environment.env.ASTRA_STUDIO_KRITA;
      if (!raw?.trim()) throw Error('身体九轴需要 --krita（或设置 ASTRA_STUDIO_KRITA）以读取 KRA 图层元数据');
      const checked = await checkKrita(resolveInput(options.name, raw, root), environment.env);
      sectionKrita = new SectionKrita({ section: directory, krita: checked.executable, env: environment.env, record: join(directory, kritaRecordFile) });
    }
    await sectionKrita.reserve(options.signal, progress);
    return sectionKrita;
  };

  const bodyYStep = 'step02_body-y';
  const bodyPlanStep = 'step03_body-plan';
  const bodyXStep = 'step04_body-x';
  const bodyZStep = 'step05_body-z';
  const bodyLeanStep = 'step06_body-lean';
  const upstream = join(directory, 'step01_preparation');
  const bodyYDirectory = join(directory, bodyYStep);
  const bodyPlanDirectory = join(directory, bodyPlanStep);
  const bodyXDirectory = join(directory, bodyXStep);
  const bodyZDirectory = join(directory, bodyZStep);
  const know = (step: string) => stepKnowledge('body-nine-axis', step);
  const bodyYPrompt = (round: BodyRoundPlan) =>
    know(bodyYStep).render('main', {}, { taskRoot: task, round }).trim();
  const withStepSession = async (step: string, execute: (runner: Pick<AgentDispatcher, 'run'>) => Promise<void>) => {
    const agents = dependencies.agents ?? new AgentDispatcher({ environment, cwd: directory, logDirectory: join(directory, 'agents'), progress });
    let sessionState = await readStepSession(directory, step) ?? {};
    const persist = async (threadId: string | null, harness = sessionState.harness) => {
      const next = { threadId: threadId || undefined, harness };
      if (next.threadId !== sessionState.threadId || next.harness !== sessionState.harness) await writeStepSession(directory, step, next);
      sessionState = next;
    };
    const session = agents.createSession?.(sessionState.threadId, { resumeHarness: sessionState.harness, onSessionStarted: persist, onThreadReplacement: () => persist(null) });
    try {
      await execute({ async run(...args: Parameters<typeof agents.run>) {
        try {
          const result = await (session ? session.run(...args) : agents.run(...args));
          if (result.threadId) await persist(result.threadId, result.harness);
          return result;
        } catch (error) {
          if (error && typeof error === 'object' && 'threadId' in error && typeof error.threadId === 'string') await persist(error.threadId);
          throw error;
        }
      } });
    } finally { await session?.close(); }
  };

  const runNative = async (id: NativeBodyStep, output: string) => {
    const knowledge = know(id);
    const checkpoint = join(output, '.rounds.json');
    const saved = await savedContinuation(checkpoint);
    const plan = saved ?? { version: 1 as const, rounds: knowledge.rounds('main'), completed: [] as string[] };
    const prompt = (round: typeof plan.rounds[number]) => knowledge.render('main', {}, { taskRoot: task, round }).trim();
    if (options.dryRun) return plan.rounds.slice(plan.completed.length)
      .map(round => `[dry-run] body-nine-axis/${id} · ${round.id}\n${prompt(round)}`).join('\n');
    const [role, name] = ({
      [bodyVerticalStep]: ['body_nine_axis_vertical', '身体 Y'],
      [bodyTurnStep]: ['body_nine_axis_turn', '身体 X'],
      [bodyTiltStep]: ['body_nine_axis_tilt', '身体 Z'],
      [bodyTranslationStep]: ['body_nine_axis_translation', '身体平移'],
      [bodyVtubeStep]: ['body_nine_axis_vtube', '身体面捕映射'],
      [bodyShadingStep]: ['body_nine_axis_shading', '腿部遮蔽与身体明暗'],
      [bodyPhysicsStep]: ['body_nine_axis_physics', '身体物理'],
      [bodyDistanceStep]: ['body_nine_axis_distance', '身体前倾'],
    } as const)[id];
    const done = 'body-nine-axis/' + id + ' 已完成：' + name;
    const pending = plan.completed.length < plan.rounds.length;
    const author = async (context: RigToolContext, verify: Awaited<ReturnType<typeof prepareBodyStage>>['verify'],
      specific: FunctionTool[]) => {
      if (!pending) {
        await verify();
        return;
      }
      if (!saved) await saveContinuation(checkpoint, plan);
      const paths = await prepareWorkspace({ cwd: directory, outputDirectory: output }, directory);
      const guide = id === bodyTurnStep || id === bodyTiltStep ? 'draw_body_axis'
        : id === bodyDistanceStep ? 'draw_hip_line' : undefined;
      const tools = knowledge.tools('main', [...specific, ...(guide ? [createBodyGuideTool(context, guide)] : []), createInspectRigTool(context),
        createInspectParametersTool(context), createViewRigTool(context), ...(id === bodyPhysicsStep || id === bodyVtubeStep ? [] : [createEditFormTool(context), createEditDeformerTool(context)]),
        createBitmapTool(directory, join(output, 'observations'))]);
      await withStepSession(id, agents => runContinuation({
        ...plan, signal: options.signal,
        async run(round, { first, last }) {
          const chooseDirection = id === bodyVtubeStep;
          const schema = chooseDirection ? directionSchema : outputSchema;
          await checkedTurn({
            agents, signal: options.signal, records: join(output, 'checks', round.id),
            task: { step: role, name: first ? name : name + ' · 自查', cwd: directory, outputDirectory: output,
              outputSchema: schema,
              tools, prompt: workspacePrompt(prompt(round), paths), shell: id === bodyShadingStep,
              resumeContext: first ? undefined : prompt(plan.rounds[0]) },
            async check(result) {
              const response = await checkAgentResult(name, result, schema);
              await asCheck('invalid-output', () => verify(last, chooseDirection ? response : undefined));
            },
          });
        },
        async commit(round) {
          plan.completed.push(round.id);
          await saveContinuation(checkpoint, plan);
        },
      }));
    };
    if (id === bodyShadingStep) {
      const { context, verify } = await prepareFinishingStep(task, { stage: bodyModels.stage(id), initial: seedBodyShading }, 'start');
      await withArtwork({ root, task, directory, environment, progress, role, injected: !!dependencies.agents,
        krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA, signal: options.signal, exporter: dependencies.rig?.exporter },
      async (instance, exporter) => {
        const scope = { ...context, exporter };
        await author(scope, verify, [createKritaTool(instance, task), createFitFormTool(scope)]);
      });
    } else {
      if (pending && !dependencies.agents) await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
      const { context, verify } = await prepareBodyStage(task, id, {
        krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA, ...dependencies.rig,
      });
      await author(context, verify, id === bodyPhysicsStep || id === bodyVtubeStep ? [createEditPhysicsTool(context, id === bodyVtubeStep)] : []);
    }
    return done;
  };

  let releaseBodyPlan: (() => Promise<void>) | undefined;
  const runBodyPlan = async (output: string) => {
    const knowledge = know(bodyPlanStep);
    const prompt = knowledge.render('main', {}, { taskRoot: task }).trim();
    if (options.dryRun) return `[dry-run] body-nine-axis/${bodyPlanStep}\n${prompt}`;
    await requireStepInputs(bodyPlanStep, upstream, ['source.json']);
    await requireStepInputs(bodyPlanStep, join(directory, bodyYStep), bodyStepFiles[bodyYStep]);
    releaseBodyPlan = await acquireBodyPlanLock(output);
    if ((await readStep(output)).status === 'completed') throw Error('身体方案已在另一运行中完成');
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, ['body_nine_axis_plan'], { runsRoot: root, progress, env: environment.env });
    }
    const paths = await prepareWorkspace({ cwd: directory, outputDirectory: output }, directory);
    const planTool = createBodyPlanTool(task);
    const name = '身体方案判断';
    await withStepSession(bodyPlanStep, agents => checkedTurn({
      agents, signal: options.signal, records: join(output, 'checks'),
      task: { step: 'body_nine_axis_plan', name, cwd: directory, outputDirectory: output, outputSchema,
        tools: knowledge.tools('main', [planTool]), prompt: workspacePrompt(prompt, paths), shell: false },
      async check(result) {
        await checkAgentResult(name, result);
        await asCheck('invalid-output', () => verifyBodyPlanDelivery(output));
      },
    }));
    return `body-nine-axis/${bodyPlanStep}：身体方案已完成`;
  };

  const runBodyY = async (output: string) => {
    const saved = await readBodyProgress(output);
    const knowledge = know(bodyYStep);
    const configured = knowledge.rounds('main').map((round, i) => i === 0 ? { ...round, id: 'body_y' } : round);
    if (!isBodyRoundPlan(configured)) throw Error('身体九轴先验的串行轮次无效');
    const rounds = saved?.rounds ?? configured, completed = [...saved?.completed ?? []];
    if (options.dryRun) return `[dry-run] body-nine-axis/${bodyYStep}\n${rounds.slice(completed.length).map(bodyYPrompt).join('\n\n')}`;
    await requireStepInputs(bodyYStep, upstream, bodyStepFiles.step01_preparation);
    if (saved?.next === 'done') {
      await verifyBodyYDelivery(output, { allowLegacy: true });
      return `body-nine-axis/${bodyYStep}：身体 Y 已完成`;
    }
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, ['body_nine_axis_y'], { runsRoot: root, progress, env: environment.env });
      await krita();
    }
    if (!saved) await saveBodyProgress(output, rounds, completed);
    const observations = join(output, 'observations');
    const materials = new BodyKraMaterials(task, nativeMaterialExport(krita));
    const rigTool = createBodyRigTool(output, upstream, { taskRoot: task });
    const yTool = createBodyYTool(output, upstream, {
      taskRoot: task,
      observationDirectory: observations,
      materialize: async (doc, signal) => {
        const built = { doc, textures: new Map() };
        return dependencies.materialize ? dependencies.materialize(output, built, signal) : materials.materialize(built, signal);
      },
    });
    const view = createBodyViewTool(output, observations, async () => {
      const built = { doc: await readBodyDraft(output, upstream), textures: new Map() };
      return dependencies.materialize ? dependencies.materialize(output, built, options.signal) : materials.materialize(built, options.signal);
    });
    const paths = await prepareWorkspace({ cwd: directory, outputDirectory: output }, directory);
    await withStepSession(bodyYStep, runner => runContinuation({
      rounds, completed, signal: options.signal,
      async run(round) {
        const name = bodyRoundLabel(round.id);
        await checkedTurn({
          agents: runner, signal: options.signal, records: join(output, 'checks', round.id),
          task: { step: 'body_nine_axis_y', name, cwd: directory, outputDirectory: output,
            outputSchema, tools: knowledge.tools('main', [createBitmapTool(directory, observations), rigTool, yTool, view]),
            prompt: workspacePrompt(bodyYPrompt(round), paths) },
          async check(result) {
            const value = await asCheck('bad-result', () => {
              const value = JSON.parse(result.text);
              if (!value || !Object.hasOwn(value, 'error') || (value.error !== null && typeof value.error !== 'string')) {
                throw Error('结果须为 {"error":null} 或 {"error":"原因"}');
              }
              return value;
            });
            if (value.error !== null) throw agentOutcomeError(`${name}：${value.error}`, result);
            await asCheck('invalid-output', () => verifyBodyYDelivery(output));
          },
        });
      },
      async commit(round) {
        completed.push(round.id);
        await saveBodyProgress(output, rounds, completed);
        progress(`body-nine-axis/${bodyYStep}：${bodyRoundLabel(round.id)}已完成并保存`);
      },
    }));
    return `body-nine-axis/${bodyYStep}：身体 Y 已完成`;
  };
  const runBodyRotation = async (output: string, step: typeof bodyXStep | typeof bodyZStep) => {
    const isZ = step === bodyZStep;
    const agentStep = isZ ? 'body_nine_axis_z' : 'body_nine_axis_x';
    const name = isZ ? '身体 Z 轴' : '身体 X 轴';
    const label = `body-nine-axis/${step}`;
    const knowledge = know(step);
    const prompt = knowledge.render('main', {}, { taskRoot: task }).trim();
    if (options.dryRun) return `[dry-run] ${label}\n${prompt}`;
    await requireStepInputs(step, upstream, bodyStepFiles.step01_preparation);
    await requireStepInputs(step, bodyYDirectory, bodyStepFiles[bodyYStep]);
    await requireStepInputs(step, bodyPlanDirectory, bodyStepFiles[bodyPlanStep]);
    if (isZ) await requireStepInputs(step, bodyXDirectory, bodyStepFiles[bodyXStep]);
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, [agentStep], { runsRoot: root, progress, env: environment.env });
      await krita();
    }
    const paths = await prepareWorkspace({ cwd: directory, outputDirectory: output }, directory);
    const observations = join(output, 'observations');
    const materials = new BodyKraMaterials(task, nativeMaterialExport(krita));
    const modelUpstream = isZ ? bodyXDirectory : bodyYDirectory;
    const solve = isZ
      ? createBodyZTool(output, bodyYDirectory, bodyXDirectory, bodyPlanDirectory, { taskRoot: task })
      : createBodyXTool(output, bodyYDirectory, bodyPlanDirectory, { taskRoot: task });
    const edit = createBodyEditTool(output, modelUpstream, { authorFileName: 'deformers.json', taskRoot: task, scale });
    const view = createBodyViewTool(output, observations, async () => {
      const built = { doc: await readBodyDraft(output, modelUpstream), textures: new Map() };
      return dependencies.materialize ? dependencies.materialize(output, built, options.signal) : materials.materialize(built, options.signal);
    });
    const tools = knowledge.tools('main', [solve, edit, view, createBitmapTool(directory, observations)]);
    const verify = isZ ? verifyBodyZDelivery : verifyBodyXDelivery;
    await withStepSession(step, agents => checkedTurn({
      agents, signal: options.signal, records: join(output, 'checks'),
      task: { step: agentStep, name, cwd: directory, outputDirectory: output,
        outputSchema, tools, prompt: workspacePrompt(prompt, paths) },
      async check(result) {
        await checkAgentResult(name, result);
        await asCheck('invalid-output', () => verify(output, bodyPlanDirectory));
      },
    }));
    return `${label}：${name}已完成`;
  };
  const runBodyLean = async (output: string) => {
    const agentStep = 'body_nine_axis_lean';
    const name = '身体前倾';
    const label = `body-nine-axis/${bodyLeanStep}`;
    const knowledge = know(bodyLeanStep);
    const prompt = knowledge.render('main', {}, { taskRoot: task }).trim();
    if (options.dryRun) return `[dry-run] ${label}\n${prompt}`;
    await requireStepInputs(bodyLeanStep, upstream, bodyStepFiles.step01_preparation);
    await requireStepInputs(bodyLeanStep, bodyYDirectory, bodyStepFiles[bodyYStep]);
    await requireStepInputs(bodyLeanStep, bodyZDirectory, bodyStepFiles[bodyZStep]);
    if (!dependencies.agents) {
      await preflightAgentSteps(environment, [agentStep], { runsRoot: root, progress, env: environment.codex.env });
      await krita();
    }
    const paths = await prepareWorkspace({ cwd: directory, outputDirectory: output }, directory);
    const observations = join(output, 'observations');
    const materials = new BodyKraMaterials(task, nativeMaterialExport(krita));
    const solve = createBodyLeanTool(output, bodyYDirectory, bodyZDirectory, {
      taskRoot: task,
      observationDirectory: observations,
      materialize: async (doc, signal) => {
        const built = { doc, textures: new Map() };
        return dependencies.materialize ? dependencies.materialize(output, built, signal) : materials.materialize(built, signal);
      },
    });
    const tools = knowledge.tools('main', [solve, createBitmapTool(directory, observations)]);
    await withStepSession(bodyLeanStep, agents => checkedTurn({
      agents, signal: options.signal, records: join(output, 'checks'),
      task: { step: agentStep, name, cwd: directory, outputDirectory: output,
        outputSchema, tools, prompt: workspacePrompt(prompt, paths) },
      async check(result) {
        await checkAgentResult(name, result);
        await asCheck('invalid-output', () => verifyBodyLeanDelivery(output));
      },
    }));
    return `${label}：${name}已完成`;
  };
  let summary = '';
  const release = native && !options.dryRun ? await acquireTaskLock(task) : undefined;
  try {
    if (options.recovery && range) {
      const id = bodyModels.ids[range.from - 1];
      const stage = bodyModels.stage(id);
      const status = (await readStep(join(directory, id))).status;
      if (status === 'absent') throw Error(id + ' 尚未开始，请直接运行。');
      if (options.recovery === 'resume') {
        if (status === 'completed') throw Error(id + ' 已完成，重做请用 --retry。');
        await clearStepSession(directory, id, '保留身体模型和轮次，换会话继续');
      } else {
        const parent = stage.previous!;
        if ((await readStep(join(task, parent.path))).status !== 'completed') throw Error('请先完成 ' + parent.path);
        await snapshotFiles(task, parent, true);
        for (const child of bodyModels.ids.slice(range.from - 1).reverse()) {
          await clearAgentAttempts(directory, join(directory, child));
          await rm(join(directory, 'agents', 'steps', child), { recursive: true, force: true });
          await rm(join(directory, child), { recursive: true, force: true });
        }
      }
    }
    const plan = await runSection({
      directory,
      steps,
      range,
      dryRun: options.dryRun,
      signal: options.signal,
      check: async inspected => {
        const planOnly = inspected.selected.length === 1 && inspected.selected[0].id === bodyPlanStep;
        for (const step of inspected.chain) {
          if (inspected.statuses.get(step.id) !== 'completed') continue;
          if (planOnly && step.id === 'step01_preparation') {
            await requireStepInputs(bodyPlanStep, step.directory, ['source.json']);
            continue;
          }
          if (isNativeBodyStep(step.id)) await snapshotFiles(task, bodyModels.stage(step.id), true);
          const missing = await missingBodyDeliveries(directory, step.id);
          if (missing.length) throw Error(`${step.id} 缺少必要交付文件：${missing.join('、')}`);
          if (step.id === bodyYStep) {
            if ((await readBodyProgress(step.directory))?.next !== 'done') throw Error('已完成的身体九轴缺少轮次完成记录');
            await verifyBodyYDelivery(step.directory, { allowLegacy: true });
          }
          if (step.id === bodyPlanStep) await verifyBodyPlanDelivery(step.directory);
          if (step.id === bodyXStep) await verifyBodyXDelivery(step.directory, bodyPlanDirectory);
          if (step.id === bodyZStep) await verifyBodyZDelivery(step.directory, bodyPlanDirectory);
          if (step.id === bodyLeanStep) await verifyBodyLeanDelivery(step.directory);
        }
      },
      async finished(step) {
        if (isNativeBodyStep(step.id)) await snapshotFiles(task, bodyModels.stage(step.id), true);
        return true;
      },
      step: async (step, status) => {
        if (status === 'completed') return;
        const id = step.id;
        if (isNativeBodyStep(id)) return async () => { summary = [summary, await runNative(id, step.directory)].filter(Boolean).join('\n'); };
        if (step.id === bodyYStep) return async () => { summary = [summary, await runBodyY(step.directory)].filter(Boolean).join('\n'); };
        if (step.id === bodyPlanStep) return async () => { summary = [summary, await runBodyPlan(step.directory)].filter(Boolean).join('\n'); };
        if (step.id === bodyXStep || step.id === bodyZStep) {
          const id = step.id;
          return async () => { summary = [summary, await runBodyRotation(step.directory, id)].filter(Boolean).join('\n'); };
        }
        if (step.id === bodyLeanStep) return async () => { summary = [summary, await runBodyLean(step.directory)].filter(Boolean).join('\n'); };
        if (step.id === 'step01_preparation') {
          return async () => {
            const resolved = await getInput();
            if (options.dryRun) {
              summary = `[dry-run] body-nine-axis/step01_preparation：将读取 ${resolved.document}`;
              return;
            }
            if (dependencies.prepareBodyNeutral) {
              await dependencies.prepareBodyNeutral(step.directory, resolved, scale, task);
            } else {
              await prepareBodyNeutral(step.directory, resolved, await krita(), scale, options.signal, task);
            }
            const missing = await missingBodyDeliveries(directory, step.id);
            if (missing.length) throw Error(`step01_preparation 交付缺失：${missing.join('、')}`);
            summary = 'body-nine-axis/step01_preparation：已整理身体与衣物图层 UUID、head_mount 及解剖参考线';
            progress(summary);
          };
        }
        throw Error(`未实现的身体九轴步骤：${step.id}`);
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary || 'body-nine-axis：所选步骤均已完成';
  } finally {
    await Promise.all([sectionKrita?.release(), releaseBodyPlan?.(), release?.()]);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' },
      dir: { type: 'string' },
      krita: { type: 'string' },
      step: { type: 'string' },
      'from-step': { type: 'string' },
      'to-step': { type: 'string' },
      resume: { type: 'boolean' }, retry: { type: 'boolean' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  if (values.retry && values.resume) throw Error('--resume 和 --retry 不能同时使用');
  resolveStepRange(bodyModels.ids, values.step ? { fromStep: values.step, toStep: values.step }
    : { fromStep: values['from-step'], toStep: values['to-step'] });
  runWorkflow({
    recovery: values.retry ? 'retry' : values.resume ? 'resume' : undefined,
    name: values.name,
    dir: values.dir,
    krita: values.krita,
    step: values.step,
    selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    dryRun: values['dry-run'],
    progress: message => console.log(message),
  }).then(
    summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); },
  );
}
