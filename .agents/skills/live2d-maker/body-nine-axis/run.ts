import { recoverExpressionTable, recoverMotionTable, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { readStepTable } from '../shared/deformer/snapshot.js';
import { validateParameters } from '../shared/deformer/validate.js';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { movementModes } from '../shared/deformer/tracking.ts';
import { acquireTaskLock } from '../workflow/state.ts';
import { clearAgentAttempts } from '../workflow/step-actions.ts';
import { access, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveInput, resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { stepNumber } from '../shared/step-paths.js';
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
import { createKritaTool } from '../shared/krita/tool.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { createFitFormTool, createInspectPhysicsTool, type RigToolContext } from '../shared/tools/rig.ts';
import { prepareFinishingStep, withArtwork } from '../nine-axis/finishing-step.ts';
import { seedBodyShading } from './body-poses.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep, bodyZposStep, bodyXposStep, bodyVtubeStep,
  isNativeBodyStep, nativeBodyFiles, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { createEditParameterTool } from '../shared/tools/edit_parameter/index.ts';
import { createEditFormTool } from '../shared/tools/edit_form/index.ts';
import { createEditDeformerTool } from '../shared/tools/edit_deformer/index.ts';
import { createInspectParametersTool } from '../shared/tools/inspect_paramaters/index.ts';
import { createViewRigTool } from '../shared/tools/view_rig/index.ts';
import { createInspectRigTool } from '../shared/tools/inspect_rig/index.ts';
import { prepareBodyStage } from './physics-step.ts';
import { bodyModels } from './physics-stage.ts';
import type { RigMaterialOptions } from '../shared/deformer/materials.ts';
import { createBodyGuideTool, createStepGuideTool } from './guide-tool.ts';

export const help = `body-nine-axis — 身体九轴
pnpm body-nine-axis --name <任务名> [--krita <可执行文件>] [--dir <绝对运行根目录>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--dry-run]
原生步骤默认继续。--step 可搭配 --resume 保留成果并换会话，或 --retry 清除本步与后续步骤重做。
${bodyTurnStep}：全身转向、近远透视与支撑。
${bodyVerticalStep}：胸肩俯仰、下肢承重和必要的 XY 组合修形。
step03_body-z：身体侧倾和承重。
step04_zpos：日常靠近与退远，兼顾衣物遮挡和原有支撑。
step05_xpos：按姿势条件选择是否让角色整体横移，复查转身和侧倾组合。
step06_body-shading：姿态明暗与按需补画。
step07_body-physics：头身联动与末梢惯性。
step08_body-vtube：头身面捕映射。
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
  agents?: Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;
};

const exists = (path: string) => access(path).then(() => true, () => false);

export async function bodyStepDeliveries(directory: string, id: string): Promise<string[]> {
  if (!isNativeBodyStep(id)) throw Error('未知身体步骤 ' + id);
  return snapshotFiles(dirname(directory), bodyModels.stage(id));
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
  const range = resolveStepRange(bodyModels.ids, selection);
  const steps = bodyModels.ids.map(id => ({ number: stepNumber(id)!, id, requiredFiles: nativeBodyFiles[id] }));
  if (options.recovery && (!options.step || !range || options.dryRun)) {
    throw Error('恢复或重试需指定单个原生身体步骤 --step，不能与 --dry-run 同用。');
  }
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const progress = (message: string) => options.progress?.(message);

  const know = (step: string) => stepKnowledge('body-nine-axis', step);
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
    if (!saved && id === bodyPhysicsStep) {
      const upstream = await readStepTable(task, bodyModels.stage(id).previous!.path, 'parameters');
      if (upstream && !validateParameters(upstream).parameters.some(p => p.id === POSE_AXES.position.PosX.id)) {
        plan.rounds = plan.rounds.filter(round => round.id !== 'xpos');
      }
    }
    const prompt = (round: typeof plan.rounds[number]) => knowledge.render('main', {}, { taskRoot: task, round }).trim();
    if (options.dryRun) return plan.rounds.slice(plan.completed.length)
      .map(round => `[dry-run] body-nine-axis/${id} · ${round.id}\n${prompt(round)}`).join('\n');
    const [role, name] = ({
      [bodyTurnStep]: ['body_nine_axis_turn', '身体 X'],
      [bodyVerticalStep]: ['body_nine_axis_vertical', '身体 Y'],
      [bodyTiltStep]: ['body_nine_axis_tilt', '身体 Z'],
      [bodyZposStep]: ['body_nine_axis_zpos', '日常远近'],
      [bodyXposStep]: ['body_nine_axis_xpos', '角色横移'],
      [bodyVtubeStep]: ['body_nine_axis_vtube', '头身面捕映射'],
      [bodyShadingStep]: ['body_nine_axis_shading', '身体明暗'],
      [bodyPhysicsStep]: ['body_nine_axis_physics', '身体物理'],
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
      const guides = id === bodyTurnStep || id === bodyTiltStep ? [createBodyGuideTool(context, 'draw_body_axis')]
        : id === bodyXposStep ? [createStepGuideTool(context)] : [];
      const tools = knowledge.tools('main', [...specific, ...guides, createInspectRigTool(context),
        createInspectParametersTool(context), createViewRigTool(context, { bodyMapping: id === bodyVtubeStep,
          editablePhysics: id === bodyPhysicsStep ? bodyModels.stage(id).blendForm : undefined }),
        ...(id === bodyPhysicsStep || id === bodyVtubeStep ? [] : [createEditParameterTool(context), createEditFormTool(context), createEditDeformerTool(context)]),
        ...(knowledge.toolNames('main').includes('view_bitmap') ? [createBitmapTool(directory, join(output, 'observations'))] : [])]);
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
      const { context, verify, physics } = await prepareBodyStage(task, id, {
        krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA, ...dependencies.rig,
      });
      await author(context, verify, physics
        ? [createInspectPhysicsTool(context), createEditPhysicsTool(context), createEditParameterTool(context), createEditFormTool(context, physics.project)]
        : id === bodyVtubeStep ? [createInspectPhysicsTool(context)] : []);
    }
    return done;
  };

  let summary = '';
  const release = !options.dryRun ? await acquireTaskLock(task) : undefined;
  try {
    if (options.recovery && range) {
      const index = steps.findIndex(step => step.number === range.from);
      const id = steps[index].id;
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
        for (const child of bodyModels.ids.slice(index).reverse()) {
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
        for (const step of inspected.chain) {
          if (!options.dryRun && isNativeBodyStep(step.id)) {
            await recoverMotionTable(task, bodyModels.stage(step.id));
            await recoverExpressionTable(task, bodyModels.stage(step.id));
          }
          if (inspected.statuses.get(step.id) !== 'completed') continue;
          if (isNativeBodyStep(step.id)) await snapshotFiles(task, bodyModels.stage(step.id), true);
          const missing = await missingBodyDeliveries(directory, step.id);
          if (missing.length) throw Error(`${step.id} 缺少必要交付文件：${missing.join('、')}`);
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
        throw Error(`未实现的身体九轴步骤：${step.id}`);
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary || 'body-nine-axis：所选步骤均已完成';
  } finally {
    await release?.();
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
