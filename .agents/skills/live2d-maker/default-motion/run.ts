import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';
import { AgentDispatcher } from '../shared/agents/dispatcher.ts';
import type { AgentStep } from '../shared/agents/models.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import {
defaultMotionActiveIdleStep,
defaultMotionPlanStep,
defaultMotionSection,
defaultMotionSteps,
} from '../shared/default-motion.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { selectKnowledge, stepKnowledge } from '../shared/knowledge.ts';
import { resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { runContinuation } from '../shared/step-continuation.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { rangeSummary, runSection, type SectionStep } from '../shared/step-section.ts';
import { createEditPhysicsTool } from '../shared/tools/edit_physics/index.ts';
import {
createEditDeformerTool,
createEditFormTool,
createEditMotionTool,
createEditParameterTool,
createInspectParametersTool,
createInspectPhysicsTool,
createInspectRigTool,
createInspectVTubeTool,
createViewRigTool,
} from '../shared/tools/rig.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { modelAction, modelSection } from '../workflow/model-section.ts';
import { modelVersion, modelInputs } from '../workflow/model-files.ts';
import { activeFiles, activeOutputs } from '../shared/model-deliveries.ts';
import { completedRounds, workDirectory } from '../shared/agents/work.ts';
import { asCheck, checkedTurn, missingSubmit } from '../shared/harness/checked-turn.ts';
import { modelValidator } from '../shared/agents/model-validation.ts';
import {
discoverDefaultMotionUpstream,
prepareDefaultMotionActiveIdle,
prepareDefaultMotionPlan,
readDefaultMotionPlan,
readDefaultMotionSource,
} from './preparation.ts';
import { createSubmitDefaultMotionPlanTool } from './tools.ts';

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;

export type DefaultMotionOptions = {
  name: string;
  dir?: string;
  krita?: string;
  knowledge?: string;
  step?: string;
  selection?: StepSelection;
  upstreamStep?: string;
  dryRun?: boolean;
  continue?: boolean;
  resume?: boolean;
  retry?: boolean;
  materialBounds?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

type Dependencies = {
  agents?: Agents;
  environment?: WorkflowEnvironment;
};

export const help = `用法：pnpm default-motion --name <任务名> [选项]

默认动画与有源物理独立入口（位于五官绑定之后，自动沿用最新原生模型与画稿）：
- step01_plan         部件盘点与分工规划（默认思考力度 medium，产出 motion-plan.json）
- step02_active-idle  单上下文两轮制作：先逐部件完成有源物理，再叠着物理逐条制作默认动画（默认思考力度 high）

常用选项：
  --dir <绝对路径>         自定义运行根目录
  --krita <路径>           Krita 可执行文件路径（默认回退读取 ASTRA_STUDIO_KRITA）
  --upstream-step <路径>   显式指定上游原生模型步骤（默认自动发现最新五官/九轴模型）
  --step <步骤>            只运行指定一步（step01_plan / step02_active-idle）
  --from-step / --to-step  指定步骤范围
  --continue               保留进度并接回原会话
  --resume                 保留进度，交给新会话接手
  --retry                  还原目标步骤并重做，保留历史
  --dry-run                仅列出待执行步骤`;

export async function runWorkflow(options: DefaultMotionOptions, dependencies: Dependencies = {}): Promise<string> {
  if (options.knowledge) selectKnowledge(options.knowledge);
  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root);
  const sectionDir = join(task, defaultMotionSection);
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const progress = options.progress ?? (() => {});
  const stepDirectory = (id: string) => join(sectionDir, id);
  const stepPath = (id: string) => posix.join(defaultMotionSection, id);
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(defaultMotionSteps, selection);
  const key = options.step && range ? stepPath(defaultMotionSteps[range.from - 1]) : undefined;
  let pool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    if (dependencies.agents) return dependencies.agents;
    const dispatcher = pool ??= new AgentDispatcher({
      environment,
      cwd: sectionDir,
      logDirectory: join(task, 'agents'),
      progress,
      agentConcurrency: 1,
    });
    return { run: dispatcher.run.bind(dispatcher), createSession: dispatcher.createSession.bind(dispatcher) };
  };

  return modelSection(task, { ...options, id: defaultMotionSection, key, recovery: modelAction(options) }, async () => {
    const saved = !options.dryRun && await readDefaultMotionSource(task);
    if (saved && options.upstreamStep && saved.upstream !== options.upstreamStep) {
      throw Error('已基于 ' + saved.upstream + ' 完成规划，切换上游请对 step01_plan 使用 --retry。');
    }
    const source = options.dryRun ? '' : await discoverDefaultMotionUpstream(task, saved ? saved.upstream : options.upstreamStep);
    const stepSpecs: SectionStep[] = [
      { number: 1, id: defaultMotionPlanStep, sources: [source], outputs: ['motion-plan.json'],
        inputs: async () => {
          const version = await modelVersion(task, source);
          return (await modelInputs(version, source)).map(file => ({ ...file, path: join(version, file.path) }));
        } },
      { number: 2, id: defaultMotionActiveIdleStep, sources: [source, stepPath(defaultMotionPlanStep)],
        inputs: async () => [...await modelInputs(task, source), { path: 'motion-plan.json', source: stepPath(defaultMotionPlanStep),
          check: async () => { await readDefaultMotionPlan(task); } }],
        optionalOutputs: activeFiles, outputs: () => activeOutputs(task) },
    ];
    let summary = '';
    const plan = await runSection({
      directory: sectionDir,
      steps: stepSpecs,
      range,
      dryRun: options.dryRun,
      signal: options.signal,
      progress,
      async validateSaved({ id }) {
        if (id === defaultMotionPlanStep) return readDefaultMotionPlan(task);
        return modelValidator({ taskRoot: task, stepDir: task, krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA })();
      },
      async step(step, status): Promise<(() => Promise<void>) | undefined> {
        if (status === 'completed') {
          summary = `${defaultMotionSection}/${step.id} 已完成（沿用已有交付）`;
          return undefined;
        }
        const id = step.id;
        if (options.dryRun) {
          return async () => { summary = `[dry-run] ${defaultMotionSection}/${id}`; };
        }
        if (id === defaultMotionPlanStep) {
          return async () => {
            const stepDir = stepPath(id);
            const { context } = await prepareDefaultMotionPlan(task, stepDir, {
              upstreamStep: source,
              krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
              materialBounds: options.materialBounds,
              injectedAgents: Boolean(dependencies.agents),
            });
            const knowledge = stepKnowledge(defaultMotionSection, id);
            const output = await workDirectory(stepDirectory(id));
            context.previewDir = output;
            const planPath = join(task, 'motion-plan.json');
            const role: AgentStep = 'default_motion_plan';
            const title = '默认动画与有源物理盘点规划';
            if (!dependencies.agents) {
              await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
            }
            const provided = [
              createInspectRigTool(context),
              await createInspectParametersTool(context),
              createInspectPhysicsTool(context),
              createInspectVTubeTool(context),
              createViewRigTool(context),
              createBitmapTool(task, join(output, 'observations')),
              createSubmitDefaultMotionPlanTool(planPath),
            ];
            const started = performance.now();
            await checkedTurn({ agents: agents(), signal: options.signal, work: { owner: 'author', unit: 'main' },
              task: { step: role, name: title, cwd: sectionDir, outputDirectory: output,
                tools: knowledge.tools('main', provided), prompt: knowledge.render('main', {}, { taskRoot: task }).trim() },
              validators: [modelValidator(context), () => readDefaultMotionPlan(task)],
              check: (_, [, plan]) => {
                if (!plan) throw missingSubmit('submit_default_motion_plan', '缺少 motion-plan.json');
              } });
            progress(`${defaultMotionSection}/${id} 已完成，${Math.round((performance.now() - started) / 1000)} 秒`);
            summary = `${defaultMotionSection}/${id} 已完成：${title}`;
          };
        }

        if (id === defaultMotionActiveIdleStep) {
          return async () => {
            const stepDir = stepPath(id);
            const planDir = stepPath(defaultMotionPlanStep);
            const { context, verifyPhysicsRound, verifyFinal } = await prepareDefaultMotionActiveIdle(task, stepDir, planDir, {
              upstreamStep: source,
              krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
              materialBounds: options.materialBounds,
              injectedAgents: Boolean(dependencies.agents),
            });
            const knowledge = stepKnowledge(defaultMotionSection, id);
            const configuredRounds = knowledge.rounds('main');
            const output = await workDirectory(stepDirectory(id));
            context.previewDir = output;
            const role: AgentStep = 'default_motion_active_idle';
            if (!dependencies.agents) {
              await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
            }
            const provided = [
              createInspectRigTool(context),
              await createInspectParametersTool(context),
              createInspectPhysicsTool(context),
              createInspectVTubeTool(context),
              createEditDeformerTool(context),
              await createEditParameterTool(context),
              await createEditFormTool(context),
              createEditPhysicsTool(context),
              createEditMotionTool(context),
              createViewRigTool(context),
              createBitmapTool(task, join(output, 'observations')),
            ];
            const tools = knowledge.tools('main', provided);
            const completed = completedRounds(configuredRounds.map(round => round.id));
            if (completed.length) await verifyPhysicsRound();
            const prompt = (round: typeof configuredRounds[number]) => knowledge.render('main', {}, { taskRoot: task, round }).trim();
            const started = performance.now(), runner = agents();
            await runContinuation({
              rounds: configuredRounds, completed, signal: options.signal,
              async run(round, { first, last }) {
                const name = first ? '有源物理与呼吸底座制作' : '默认循环动画制作与联检';
                await checkedTurn({ agents: runner, signal: options.signal, work: { owner: 'author', unit: round.id },
                  task: { step: role, name, cwd: sectionDir, outputDirectory: output, tools,
                    prompt: prompt(round), resumeContext: first ? undefined : prompt(configuredRounds[0]) },
                  validators: [modelValidator(context)],
                  check: () => asCheck('invalid-output', last ? verifyFinal : verifyPhysicsRound) });
              },
              async commit() {},
            });
            await verifyFinal();
            progress(`${defaultMotionSection}/${id} 全部通过验收，${Math.round((performance.now() - started) / 1000)} 秒`);
            summary = `${defaultMotionSection}/${id} 已完成：有源物理与默认动画制作`;
          };
        }

        throw Error(`未知的默认动画与有源物理步骤：${id}`);
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
  });
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      name: { type: 'string' },
      dir: { type: 'string' },
      krita: { type: 'string' },
      knowledge: { type: 'string' },
      step: { type: 'string' },
      'from-step': { type: 'string' },
      'to-step': { type: 'string' },
      'upstream-step': { type: 'string' },
      continue: { type: 'boolean' }, resume: { type: 'boolean' },
      retry: { type: 'boolean' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  const controller = new AbortController();
  const stop = () => controller.abort(Error('默认动画与有源物理流水线已暂停，草稿已保留'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  runWorkflow({
    name: values.name,
    dir: values.dir,
    krita: values.krita,
    knowledge: values.knowledge,
    step: values.step,
    selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    upstreamStep: values['upstream-step'],
    materialBounds: true,
    dryRun: values['dry-run'],
    continue: values.continue, resume: values.resume,
    retry: values.retry,
    signal: controller.signal,
    progress: message => console.log(message),
  }).then(
    summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; },
  );
}
