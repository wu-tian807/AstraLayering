import { modelDeliveryOutputs, modelOutputs, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { readStepTable } from '../shared/deformer/snapshot.js';
import { validateParameters } from '../shared/deformer/validate.js';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { movementModes } from '../shared/deformer/tracking.ts';
import { modelAction, modelSection } from '../workflow/model-section.ts';
import { runModelTurn, modelWorkspace, completedRounds } from '../shared/agents/model-turn.ts';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { stepNumber } from '../shared/step-paths.js';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { createFitFormTool, createInspectPhysicsTool, type RigToolContext } from '../shared/tools/rig.ts';
import { prepareFinishingStep, withArtwork } from '../nine-axis/finishing-step.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import {
  bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep, bodyZposStep, bodyXposStep, bodyVtubeStep,
  isNativeBodyStep, type NativeBodyStep,
} from '../shared/body-nine-axis.ts';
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
原生步骤默认继续。--step 可搭配 --continue 沿用会话，或 --resume 保留成果并换会话，或 --retry 清除本步与后续步骤重做。
${bodyTurnStep}：全身转向、近远透视与支撑。
${bodyVerticalStep}：胸肩俯仰、下肢承重和必要的 XY 组合修形。
step03_body-z：身体侧倾和承重。
step04_zpos：日常靠近与退远，兼顾衣物遮挡和原有支撑。
step05_xpos：按姿势条件选择是否让角色整体横移，复查转身和侧倾组合。
step06_body-shading：姿态明暗与按需补画。
step07_body-physics：头身联动与末梢惯性。
step08_body-vtube：头身面捕映射。
`;

const directionSchema = { type: 'object', additionalProperties: false, properties: {
  movement: { type: 'string', enum: movementModes }, reverseX: { type: 'boolean' }, reverseZ: { type: 'boolean' },
}, required: ['reverseX', 'reverseZ', 'movement'] };

function directions(result: AgentResult) {
  const response = JSON.parse(result.text);
  if (typeof response?.reverseX !== 'boolean' || typeof response.reverseZ !== 'boolean' || !movementModes.includes(response.movement)) {
    throw Error('面捕方向需要 reverseX、reverseZ 和 movement');
  }
  return response;
}

export type BodyNineAxisOptions = {
  name: string;
  dir?: string;
  krita?: string;
  step?: string;
  selection?: StepSelection;
  dryRun?: boolean;
  recovery?: 'continue' | 'resume' | 'retry';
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
  const steps = bodyModels.ids.map(id => {
    const stage = bodyModels.stage(id), parent = stage.previous!;
    const extra = id === bodyShadingStep ? ['character.kra', 'shadows.json'] : [];
    return { id, number: stepNumber(id)!, optionalOutputs: [...modelOutputs(stage), ...extra],
      outputs: async () => [...new Set([...await modelDeliveryOutputs(task, stage), ...extra])],
      inputs: async () => (await snapshotFiles(task, parent)).map(path => ({ path, source: parent.path })) };
  });
  if (options.recovery && (!options.step || !range || options.dryRun)) {
    throw Error('恢复或重试需指定单个原生身体步骤 --step，不能与 --dry-run 同用。');
  }
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const progress = (message: string) => options.progress?.(message);

  const know = (step: string) => stepKnowledge('body-nine-axis', step);
  const agents = () => dependencies.agents ?? new AgentDispatcher({ environment, cwd: directory, logDirectory: join(task, 'agents'), progress });
  const runNative = async (id: NativeBodyStep, output: string) => {
    const knowledge = know(id);
    let rounds = know(id).rounds('main');
    if (id === bodyPhysicsStep) {
      const upstream = await readStepTable(task, '.', 'parameters');
      if (upstream && !validateParameters(upstream).parameters.some(p => p.id === POSE_AXES.position.PosX.id)) {
        rounds = rounds.filter(round => round.id !== 'xpos');
      }
    }
    const plan = { rounds, completed: completedRounds(rounds.map(round => round.id)) };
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
      output = await modelWorkspace(output);
      context.previewDir = output;
      const guides = id === bodyTurnStep || id === bodyTiltStep ? [createBodyGuideTool(context, 'draw_body_axis')]
        : id === bodyXposStep ? [createStepGuideTool(context)] : [];
      const tools = knowledge.tools('main', [...specific, ...guides, createInspectRigTool(context),
        createInspectParametersTool(context), createViewRigTool(context, { bodyMapping: id === bodyVtubeStep,
          editablePhysics: id === bodyPhysicsStep }),
        ...(id === bodyPhysicsStep || id === bodyVtubeStep ? [] : [createEditParameterTool(context), createEditFormTool(context), createEditDeformerTool(context)]),
        ...(knowledge.toolNames('main').includes('view_bitmap') ? [createBitmapTool(directory, join(output, 'observations'))] : [])]);
      const runner = agents();
      await runContinuation({
        ...plan, signal: options.signal,
        async run(round, { first, last }) {
          const chooseDirection = id === bodyVtubeStep;
          await runModelTurn(runner, { step: role, name: first ? name : name + ' · 自查', cwd: directory, outputDirectory: output,
            ...(chooseDirection ? { outputSchema: directionSchema } : {}), tools, prompt: prompt(round), shell: id === bodyShadingStep,
            resumeContext: first ? undefined : prompt(plan.rounds[0]) },
          result => verify(last, chooseDirection ? directions(result) : undefined), options.signal, round.id);
        },
        async commit() {},
      });
    };
    if (id === bodyShadingStep) {
      const { context, verify } = await prepareFinishingStep(task, { stage: bodyModels.stage(id) }, 'start');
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
        ? [createInspectPhysicsTool(physics.context), createEditPhysicsTool(physics.context), createEditParameterTool(context), createEditFormTool(context, physics.project)]
        : id === bodyVtubeStep ? [createInspectPhysicsTool(context)] : []);
    }
    return done;
  };

  let summary = '';
  return modelSection(task, { ...options, key: options.step && 'body-nine-axis/' + bodyModels.ids.find(id => stepNumber(id) === range?.from) }, async () => {
    const plan = await runSection({
      directory,
      steps,
      range,
      dryRun: options.dryRun,
      signal: options.signal,
      check: async inspected => {
        for (const step of inspected.chain) {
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
  });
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
      continue: { type: 'boolean' }, resume: { type: 'boolean' }, retry: { type: 'boolean' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  resolveStepRange(bodyModels.ids, values.step ? { fromStep: values.step, toStep: values.step }
    : { fromStep: values['from-step'], toStep: values['to-step'] });
  runWorkflow({
    recovery: modelAction(values),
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
