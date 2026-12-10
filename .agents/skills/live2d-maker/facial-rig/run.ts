import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { taskDirectory, resolveRunsDirectory } from '../shared/paths.ts';
import { rangeSummary, runSection } from '../shared/step-section.ts';
import { resolveStepRange, type StepSelection } from '../shared/step-range.ts';
import { resolveStepKraPath } from '../shared/deformer/materials.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { stepKnowledge, selectKnowledge } from '../shared/knowledge.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import {
  createInspectRigTool, createEditDeformerTool, createEditFormTool, createViewRigTool, type RigToolContext,
} from '../shared/tools/rig.ts';
import { saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import {
  facialParameterIds, facialRigSteps, facialBindingPlans, type FacialRigStage,
} from '../shared/facial-rig.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { hasFile } from '../shared/step-section.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { discoverFacialUpstream, facialDocument, prepareFacialRig, readFacialSnapshot } from './preparation.ts';
import { verifyFacialRig } from './verify.ts';

export const help = `facial-rig — 五官绑定
pnpm facial-rig --name <任务名> [--dir <绝对运行根目录>] [--krita <可执行文件>] [--knowledge <先验知识目录>]
  [--step <步骤> | --from-step <步骤> --to-step <步骤>] [--dry-run]
step01_preparation：读取已完成的上游九轴快照，写入 14 个五官参数、blend 绑定与空姿势组，并输出图层候选清单。
step02_eyes：制作左右眼开合、视线 X/Y。
step03_brows：制作左右眉高度、角度与形状。
step04_mouth：制作嘴部开合 × 形状六形。
step05_smile：制作左右笑眼。
step06_verify：验收全部五官绑定并写入 validation.json。
`;

const stepSpecs = [
  { number: 1, note: 'preparation' },
  { number: 2, note: 'eyes' },
  { number: 3, note: 'brows' },
  { number: 4, note: 'mouth' },
  { number: 5, note: 'smile' },
  { number: 6, note: 'verify' },
] as const;

const agentSteps: Partial<Record<string, { agent: AgentStep; stage: FacialRigStage; title: string }>> = {
  step02_eyes: { agent: 'facial_rig_eyes', stage: 'eyes', title: '眼部绑定' },
  step03_brows: { agent: 'facial_rig_brows', stage: 'brows', title: '眉毛绑定' },
  step04_mouth: { agent: 'facial_rig_mouth', stage: 'mouth', title: '嘴部绑定' },
  step05_smile: { agent: 'facial_rig_smile', stage: 'smile', title: '笑眼绑定' },
};

/** 每个步骤的交付文件；用于完成标记与重试前的完整性检查。 */
const deliveries: Record<string, readonly string[]> = {
  step01_preparation: ['deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  step02_eyes: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step03_brows: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step04_mouth: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step05_smile: ['deformers.json', 'parameters.json', 'validation.json', 'notes.md'],
  step06_verify: ['deformers.json', 'parameters.json', 'validation.json'],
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
  signal?: AbortSignal;
  progress?: (message: string) => void;
};

type Agents = Pick<AgentDispatcher, 'run'> & Partial<Pick<AgentDispatcher, 'createSession'>>;

export type FacialRigDependencies = {
  environment?: WorkflowEnvironment;
  agents?: Agents;
  prepare?: typeof prepareFacialRig;
  upstream?: typeof discoverFacialUpstream;
};

/** 读取步骤目录的累计快照；缺少参数文档时返回 undefined。 */
async function readStepSnapshot(taskRoot: string, stepDir: string): Promise<StepSnapshot | undefined> {
  if (!await hasFile(join(taskRoot, stepDir, 'parameters.json'))) return undefined;
  return (await readFacialSnapshot(taskRoot, stepDir, await facialDocument(taskRoot))).snapshot;
}

/** 把上一步的累计快照复制到当前步骤目录，保留当前步骤已有成果。 */
async function inheritSnapshot(taskRoot: string, stepDir: string, previousStep: string): Promise<StepSnapshot | undefined> {
  const current = await readStepSnapshot(taskRoot, stepDir);
  if (current) return current;
  const previous = await readStepSnapshot(taskRoot, previousStep);
  if (!previous) throw Error(`${previousStep} 缺少累计快照，无法继续 ${stepDir}`);
  await saveStepSnapshot(taskRoot, stepDir, previous, { writableForms: [...previous.forms.keys()] });
  return previous;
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
  if (typeof (value as { error?: unknown }).error === 'string') {
    throw agentOutcomeError(`${name}：${(value as { error: string }).error || '返回了空错误原因'}`, result);
  }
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
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(facialRigSteps, selection);
  const steps = stepSpecs.filter(spec => !range || (spec.number >= range.from && spec.number <= range.to));
  if (!steps.length) throw Error('所选的五官步骤范围为空');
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
  const previousStep = (id: string) => {
    const index = facialRigSteps.indexOf(id as typeof facialRigSteps[number]);
    return index > 0 ? facialRigSteps[index - 1] : undefined;
  };

  const runAgentStep = async (id: string, config: NonNullable<typeof agentSteps[string]>) => {
    const previous = previousStep(id);
    const initial = previous ? await inheritSnapshot(task, id, previous) : await readStepSnapshot(task, id);
    if (!initial) throw Error(`${id} 缺少累计快照`);
    const kraPath = await facialDocument(task) ?? toTaskPath(task, await resolveStepKraPath(task, id));
    const facialSources = [...new Set(facialBindingPlans.map(plan => plan.source))];
    const lockedForms = [...initial.forms.keys()].filter(source => !facialSources.includes(source));
    const lockedBindings = initial.parameters.bindings.map(binding => binding.id)
      .filter(binding => !facialBindingPlans.some(plan => plan.id === binding));
    const context: RigToolContext = {
      taskRoot: task, stepDir: id, kraPath, writableForms: facialSources,
      upstream: initial, policy: {
        allowedParameters: [...facialParameterIds], protectedBindingIds: lockedBindings, protectedFormSources: lockedForms,
      },
    };
    const observation = join(task, id, 'observations');
    const provided = [
      createInspectRigTool(context), createEditDeformerTool(context), createEditFormTool(context), createViewRigTool(context),
      createBitmapTool(task, observation),
    ];
    const knowledge = stepKnowledge('facial-rig', id);
    const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
    const agentTask: AgentTask = {
      step: config.agent, name: config.title, cwd: sectionDir, outputDirectory: stepDirectory(id),
      outputSchema, tools: knowledge.tools('main', provided),
      prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }), paths),
    };
    await withStepSession(agents(), sectionDir, id, runner => checkedTurn({
      agents: runner, task: agentTask, records: join(stepDirectory(id), 'checks'), signal: options.signal,
      check: async result => {
        checkResult(config.title, result);
        await asCheck('invalid-output', async () => {
          const snapshot = await readStepSnapshot(task, id);
          if (!snapshot) throw Error(`${config.title}没有保存模型`);
          const notes = await readFile(join(stepDirectory(id), 'notes.md'), 'utf8').catch(() => '');
          if (!notes.trim()) throw Error(`${config.title}缺少 notes.md 制作记录`);
          const report = verifyFacialRig(snapshot, config.stage);
          await writeAtomic(join(stepDirectory(id), 'validation.json'), JSON.stringify(report, null, 2) + '\n');
        });
      },
    }));
    summary = `facial-rig/${id} 已完成：${config.title}`;
  };

  const plan = await runSection({
    directory: sectionDir, steps, range, dryRun: options.dryRun, signal: options.signal, progress,
    async step(step, status): Promise<(() => Promise<void>) | undefined> {
      if (status === 'completed') {
        await checkDeliveries(task, step.id, step.id);
        return undefined;
      }
      const id = step.id;
      if (options.dryRun) {
        return async () => { summary = `[dry-run] facial-rig/${id}`; };
      }
      if (id === 'step01_preparation') {
        return async () => {
          await (dependencies.prepare ?? prepareFacialRig)(task, id, await (dependencies.upstream ?? discoverFacialUpstream)(task));
          await writeAtomic(join(stepDirectory(id), 'notes.md'),
            '# 五官准备\n\n已从上游九轴快照写入 14 个五官参数与空绑定，候选图层见 facial_parts_manifest.json。\n');
          await checkDeliveries(task, id, id);
          summary = 'facial-rig/step01_preparation 已完成：五官参数与空绑定';
        };
      }
      if (id === 'step06_verify') {
        return async () => {
          const previous = previousStep(id);
          const snapshot = previous ? await inheritSnapshot(task, id, previous) : await readStepSnapshot(task, id);
          if (!snapshot) throw Error('缺少待验收的五官累计快照');
          const report = verifyFacialRig(snapshot, 'all');
          await writeAtomic(join(stepDirectory(id), 'validation.json'), JSON.stringify(report, null, 2) + '\n');
          await checkDeliveries(task, id, id);
          summary = 'facial-rig/step06_verify 已完成：五官验收记录';
        };
      }
      const config = agentSteps[id];
      if (!config) throw Error(`未实现的五官步骤：${id}`);
      return async () => {
        if (!dependencies.agents) await preflightAgentSteps(environment, [config.agent], { runsRoot: root, progress, env: environment.env });
        await runAgentStep(id, config);
        await checkDeliveries(task, id, id);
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
      'dry-run': { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || !values.name) {
    console.log(help);
    process.exit(values.help ? 0 : 1);
  }
  runWorkflow({
    name: values.name, dir: values.dir, krita: values.krita, knowledge: values.knowledge,
    step: values.step,
    selection: { fromStep: values['from-step'], toStep: values['to-step'] },
    dryRun: values['dry-run'], progress: message => console.log(message),
  }).then(summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
}
