import { modelDeliveryOutputs, modelOutputs, snapshotFiles } from '../shared/deformer/snapshot-chain.ts';
import { modelAction, modelSection } from '../workflow/model-section.ts';
import { completedRounds, workDirectory } from '../shared/agents/work.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { modelValidator } from '../shared/agents/model-validation.ts';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { stepNumber } from '../shared/step-paths.js';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { stepKnowledge } from '../shared/knowledge.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import { createEditShadowsTool } from '../shared/tools/edit_shadows/index.ts';
import { createKritaTool } from '../shared/krita/tool.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { createFitFormTool, createInspectPhysicsTool, createInspectVTubeTool, type RigToolContext } from '../shared/tools/rig.ts';
import { prepareFinishingStep, withArtwork } from '../nine-axis/finishing-step.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import {
  bodyVtubeStep, bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep, bodyZposStep, bodyXposStep,
  isNativeBodyStep, type NativeBodyStep,
} from '../shared/body-nine-axis.ts';
import { createEditVTubeTool } from '../shared/tools/edit_vtube/index.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import { createEditParameterTool } from '../shared/tools/edit_parameter/index.ts';
import { createEditFormTool } from '../shared/tools/edit_form/index.ts';
import { createEditDeformerTool } from '../shared/tools/edit_deformer/index.ts';
import { createInspectParametersTool } from '../shared/tools/inspect_paramaters/index.ts';
import { createViewRigTool } from '../shared/tools/view_rig/index.ts';
import { createInspectRigTool } from '../shared/tools/inspect_rig/index.ts';
import { prepareBodyStage } from './physics-step.ts';
import { bodyAxes, isBodyPosePopulated } from './body-poses.ts';
import { readRig } from '../shared/tools/rig-context.ts';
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
step06_body-physics：头身四肢与迈步、衣裙与附肢、局部软组织、联合验收。
step07_body-shading：先处理已有投影挂载与修形，再完成姿态明暗与画稿修补。
step08_body-vtube：校准头身面捕与位置响应，交付 vtube.json。
`;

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

const physicsTitles: Record<string, string> = {
  initial: '躯干、四肢与动态迈步',
  garments: '衣裙、垂饰与附肢',
  'soft-tissue': '局部软组织弹性',
  combined: '身体物理 · 联合验收',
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
    const rounds = knowledge.rounds('main');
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
      [bodyPhysicsStep]: ['body_nine_axis_physics', '身体物理'],
      [bodyShadingStep]: ['body_nine_axis_shading', '身体明暗'],
      [bodyVtubeStep]: ['body_nine_axis_vtube', '头身面捕'],
    } as const)[id];
    const done = 'body-nine-axis/' + id + ' 已完成：' + name;
    const pending = plan.completed.length < plan.rounds.length;
    const author = async (context: RigToolContext, verify: Awaited<ReturnType<typeof prepareBodyStage>>['verify'],
      specific: FunctionTool[]) => {
      if (!pending) {
        await verify();
        return;
      }
      output = await workDirectory(output);
      context.previewDir = output;
      const guides = id === bodyTurnStep || id === bodyTiltStep ? [createBodyGuideTool(context)]
        : id === bodyXposStep ? [createStepGuideTool(context)] : [];
      const tools = knowledge.tools('main', [...specific, ...guides, createInspectRigTool(context),
        await createInspectParametersTool(context), createViewRigTool(context),
        ...(id === bodyVtubeStep ? [createInspectVTubeTool(context), createEditVTubeTool(context), createInspectPhysicsTool(context)]
          : [await createEditParameterTool(context), await createEditFormTool(context), createEditDeformerTool(context)]),
        ...(knowledge.toolNames('main').includes('view_bitmap') ? [createBitmapTool(directory, join(output, 'observations'))] : [])]);
      const runner = agents();
      const isPoseStep = id in bodyAxes;
      await runContinuation({
        ...plan, signal: options.signal,
        async run(round, { first, last }) {
          if (!first && isPoseStep) {
            const { snapshot } = await readRig(context);
            if (!isBodyPosePopulated(snapshot, id as keyof typeof bodyAxes)) {
              await verify(last);
              return;
            }
          }
          const title = id === bodyShadingStep ? (first ? '身体投影挂载与修形' : '姿态明暗与画稿修补')
            : id === bodyPhysicsStep ? physicsTitles[round.id]
            : first ? name : name + ' · 自查';
          // A fresh thread needs the handoff, not the first round's authoring instructions.
          const resumeContext = first ? undefined : id === bodyPhysicsStep
            ? '身体物理已完成轮次（含按角色判断后略过的项目）为'
              + rounds.slice(0, rounds.indexOf(round)).map(r => physicsTitles[r.id]).join('、') + '。沿用当前模型，继续本轮。'
            : prompt(plan.rounds[0]);
          await checkedTurn({ agents: runner, signal: options.signal, work: { owner: 'author', unit: round.id },
            task: { step: role, name: title, cwd: directory, outputDirectory: output, tools, prompt: prompt(round), resumeContext },
            validators: [modelValidator(context)],
            check: (_, [snapshot]) => asCheck('invalid-output', () => verify(last, snapshot)) });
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
        await author(scope, (_, snapshot) => verify(snapshot), [createKritaTool(instance, task), createEditShadowsTool(task), createInspectPhysicsTool(scope), createFitFormTool(scope)]);
      });
    } else {
      if (pending && !dependencies.agents) await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
      const { context, verify, physics } = await prepareBodyStage(task, id, {
        krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA, ...dependencies.rig,
      });
      await author(context, verify, physics
        ? [createInspectPhysicsTool(physics), createEditPhysicsTool(physics)]
        : []);
    }
    return done;
  };

  let summary = '';
  return modelSection(task, { ...options, id: 'body-nine-axis', key: options.step && 'body-nine-axis/' + bodyModels.ids.find(id => stepNumber(id) === range?.from) }, async () => {
    const plan = await runSection({
      directory,
      steps,
      range,
      dryRun: options.dryRun,
      signal: options.signal,
      validateSaved: modelValidator({ taskRoot: task, stepDir: task,
        krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA, ...dependencies.rig }),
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
