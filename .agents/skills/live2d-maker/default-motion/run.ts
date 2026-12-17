import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { parseArgs } from 'node:util';
import { AgentDispatcher, type AgentResult, type AgentTask } from '../shared/agents/dispatcher.ts';
import type { AgentStep, Harness } from '../shared/agents/models.ts';
import { preflightAgentSteps } from '../shared/agents/preflight.ts';
import { clearStepSession, readStepSession, writeStepSession } from '../shared/agents/step-session.ts';
import { prepareWorkspace, workspacePrompt } from '../shared/agents/workspace.ts';
import {
  defaultMotionActiveIdleStep,
  defaultMotionPlanStep,
  defaultMotionSection,
  defaultMotionSteps,
} from '../shared/default-motion.ts';
import { asCheck, checkedTurn } from '../shared/harness/checked-turn.ts';
import { agentOutcomeError } from '../shared/harness/diagnostics.ts';
import { loadWorkflowEnvironment, type WorkflowEnvironment } from '../shared/harness/environment.ts';
import { selectKnowledge, stepKnowledge } from '../shared/knowledge.ts';
import { resolveRunsDirectory, taskDirectory } from '../shared/paths.ts';
import { readStep } from '../shared/step-chain.ts';
import { runContinuation, saveContinuation, savedContinuation } from '../shared/step-continuation.ts';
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
  createViewRigTool,
} from '../shared/tools/rig.ts';
import { createBitmapTool } from '../shared/tools/view_bitmap/index.ts';
import { acquireTaskLock } from '../workflow/state.ts';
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

const stepSpecs: readonly SectionStep[] = [
  { number: 1, id: defaultMotionPlanStep, note: 'plan', requiredFiles: ['source.json', 'plan.json', 'notes.md'] },
  {
    number: 2,
    id: defaultMotionActiveIdleStep,
    note: 'active-idle',
    needs: [1],
    requiredFiles: ['source.json', 'deformers.json', 'parameters.json', 'physics.json', 'motions.json', 'notes.md'],
  },
];

export const help = `用法：pnpm default-motion --name <任务名> [选项]

默认动画与有源物理独立入口（位于五官绑定之后，自动沿用最新原生模型与画稿）：
- step01_plan         部件盘点与分工规划（默认 medium 模型，产出 plan.json 与 notes.md）
- step02_active-idle  单上下文两轮制作：先逐部件完成有源物理，再叠着物理逐条制作默认动画（默认 high 模型）

常用选项：
  --dir <绝对路径>         自定义运行根目录
  --krita <路径>           Krita 可执行文件路径（默认回退读取 ASTRA_STUDIO_KRITA）
  --upstream-step <路径>   显式指定上游原生模型步骤（默认自动发现最新五官/九轴模型）
  --step <步骤>            只运行指定一步（step01_plan / step02_active-idle）
  --from-step / --to-step  指定步骤范围
  --resume                 清除会话后保留产物续跑
  --retry                  清除目标步骤产物与会话后重做
  --dry-run                仅列出待执行步骤`;

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    error: { anyOf: [{ type: 'string' }, { type: 'null' }] },
  },
  required: ['error'],
};

function checkResult(title: string, result: AgentResult): void {
  let value: unknown;
  try { value = JSON.parse(result.text); }
  catch { throw Error(`${title}没有返回结果`); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !('error' in value)) {
    throw Error(`${title}结果须为 {"error":null} 或 {"error":"原因"}`);
  }
  const err = (value as { error: unknown }).error;
  if (typeof err === 'string' && err.trim()) throw agentOutcomeError(`${title}：${err}`, result);
  if (err !== null && err !== '') throw Error(`${title}结果须为 {"error":null} 或 {"error":"原因"}`);
}

async function withStepSession<T>(
  agents: Agents,
  sectionDir: string,
  id: string,
  run: (runner: Pick<Agents, 'run'>) => Promise<T>,
) {
  let saved = await readStepSession(sectionDir, id) ?? {};
  const persist = async (threadId: string | null, harness?: Harness) => {
    const next = { threadId: threadId || undefined, harness: harness ?? saved.harness };
    if (next.threadId !== saved.threadId || next.harness !== saved.harness) await writeStepSession(sectionDir, id, next);
    saved = next;
  };
  const session = agents.createSession?.(saved.threadId, {
    resumeHarness: saved.harness,
    onSessionStarted: persist,
    onThreadReplacement: async () => persist(null),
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
  } finally {
    await session?.close();
  }
}

export async function runWorkflow(options: DefaultMotionOptions, dependencies: Dependencies = {}): Promise<string> {
  if (options.knowledge) selectKnowledge(options.knowledge);
  const root = resolveRunsDirectory(options.dir);
  const task = taskDirectory(options.name, root);
  const sectionDir = join(task, defaultMotionSection);
  await mkdir(sectionDir, { recursive: true });
  const environment = dependencies.environment ?? loadWorkflowEnvironment();
  const progress = options.progress ?? (() => {});
  const stepDirectory = (id: string) => join(sectionDir, id);
  const stepPath = (id: string) => posix.join(defaultMotionSection, id);
  const selection = options.step ? { fromStep: options.step, toStep: options.step } : options.selection;
  const range = resolveStepRange(defaultMotionSteps, selection, stepSpecs.map(spec => spec.number));

  const release = options.dryRun ? async () => {} : await acquireTaskLock(task);
  let pool: AgentDispatcher | undefined;
  const agents = (): Agents => {
    if (dependencies.agents) return dependencies.agents;
    const dispatcher = pool ??= new AgentDispatcher({
      environment,
      cwd: sectionDir,
      logDirectory: join(sectionDir, 'agents'),
      progress,
      agentConcurrency: 1,
    });
    return { run: dispatcher.run.bind(dispatcher), createSession: dispatcher.createSession.bind(dispatcher) };
  };

  try {
    if (!options.dryRun && options.retry) {
      const targetNum = range?.from ?? stepSpecs[0].number;
      for (const spec of stepSpecs) {
        if (spec.number < targetNum || spec.number > (range?.to ?? Infinity)) continue;
        const id = spec.id!;
        const directory = stepDirectory(id);
        await clearStepSession(sectionDir, id, 'retry');
        const { status } = await readStep(directory);
        if (status !== 'absent') {
          const archive = join(sectionDir, '.retries');
          await mkdir(archive, { recursive: true });
          await rename(directory, join(archive, `${id}-${randomUUID()}`));
        }
      }
    }

    let summary = '';
    const plan = await runSection({
      directory: sectionDir,
      steps: stepSpecs,
      range,
      dryRun: options.dryRun,
      signal: options.signal,
      progress,
      async step(step, status): Promise<(() => Promise<void>) | undefined> {
        if (status === 'completed') {
          if (options.upstreamStep && !options.dryRun) {
            const requested = await discoverDefaultMotionUpstream(task, options.upstreamStep);
            const saved = await readDefaultMotionSource(task, stepPath(step.id));
            if (saved && saved.upstream !== requested) {
              throw Error(`${defaultMotionSection}/${step.id} 已基于 ${saved.upstream} 完成，如需切换到 ${requested} 请加 --retry。`);
            }
          }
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
              upstreamStep: options.upstreamStep,
              krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
              materialBounds: options.materialBounds,
              injectedAgents: Boolean(dependencies.agents),
            });
            const knowledge = stepKnowledge(defaultMotionSection, id);
            const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
            const planPath = join(stepDirectory(id), 'plan.json');
            const notesPath = join(stepDirectory(id), 'notes.md');
            const role: AgentStep = 'default_motion_plan';
            const title = '默认动画与有源物理盘点规划';
            if (options.resume) await clearStepSession(sectionDir, id, 'resume');
            if (!dependencies.agents) {
              await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
            }
            const provided = [
              createInspectRigTool(context),
              createInspectParametersTool(context),
              createInspectPhysicsTool(context),
              createViewRigTool(context),
              createBitmapTool(task, join(stepDirectory(id), 'observations')),
              createSubmitDefaultMotionPlanTool(planPath),
            ];
            const started = performance.now();
            await withStepSession(agents(), sectionDir, id, async runner => {
              await checkedTurn({
                agents: runner,
                signal: options.signal,
                records: join(stepDirectory(id), 'checks'),
                task: {
                  step: role,
                  name: title,
                  cwd: sectionDir,
                  outputDirectory: stepDirectory(id),
                  outputSchema,
                  tools: knowledge.tools('main', provided),
                  prompt: workspacePrompt(knowledge.render('main', {}, { taskRoot: task }).trim(), paths),
                },
                async check(result) {
                  checkResult(title, result);
                  await asCheck('invalid-output', async () => {
                    const savedPlan = await readDefaultMotionPlan(task, stepDir);
                    if (!savedPlan) throw Error('尚未通过 submit_default_motion_plan 提交有效的 plan.json');
                    if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                      throw Error('盘点规划缺少 notes.md 说明');
                    }
                  });
                },
              });
            });
            progress(`${defaultMotionSection}/${id} 已完成，${Math.round((performance.now() - started) / 1000)} 秒`);
            summary = `${defaultMotionSection}/${id} 已完成：${title}`;
          };
        }

        if (id === defaultMotionActiveIdleStep) {
          return async () => {
            const stepDir = stepPath(id);
            const planDir = stepPath(defaultMotionPlanStep);
            const { context, verifyPhysicsRound, verifyFinal } = await prepareDefaultMotionActiveIdle(task, stepDir, planDir, {
              upstreamStep: options.upstreamStep,
              krita: options.krita ?? environment.env.ASTRA_STUDIO_KRITA,
              materialBounds: options.materialBounds,
              injectedAgents: Boolean(dependencies.agents),
            });
            const knowledge = stepKnowledge(defaultMotionSection, id);
            const configuredRounds = knowledge.rounds('main');
            const paths = await prepareWorkspace({ cwd: sectionDir, outputDirectory: stepDirectory(id) }, sectionDir);
            const notesPath = join(stepDirectory(id), 'notes.md');
            const roundsPath = join(stepDirectory(id), 'rounds.json');
            const role: AgentStep = 'default_motion_active_idle';
            if (options.resume) await clearStepSession(sectionDir, id, 'resume');
            if (!dependencies.agents) {
              await preflightAgentSteps(environment, [role], { runsRoot: root, progress, env: environment.env });
            }
            const provided = [
              createInspectRigTool(context),
              createInspectParametersTool(context),
              createInspectPhysicsTool(context),
              createEditDeformerTool(context),
              createEditParameterTool(context),
              createEditFormTool(context),
              createEditPhysicsTool(context),
              createEditMotionTool(context),
              createViewRigTool(context),
              createBitmapTool(task, join(stepDirectory(id), 'observations')),
            ];
            const tools = knowledge.tools('main', provided);
            const saved = await savedContinuation(roundsPath);
            const state = saved ?? { version: 1 as const, rounds: configuredRounds, completed: [] as string[] };
            let stateDirty = !saved;
            if (state.completed.includes(state.rounds[0]?.id ?? 'initial')) {
              try {
                await verifyPhysicsRound();
              } catch {
                state.completed = [];
                stateDirty = true;
              }
            }
            if (stateDirty) await saveContinuation(roundsPath, state);

            const initialPrompt = workspacePrompt(
              knowledge.render('main', {}, { taskRoot: task, round: state.rounds[0] }).trim(),
              paths,
            );
            const started = performance.now();
            await withStepSession(agents(), sectionDir, id, async runner => {
              await runContinuation({
                rounds: state.rounds,
                completed: state.completed,
                signal: options.signal,
                async run(round, { first, last }) {
                  const title = first ? '有源物理与呼吸底座制作' : '默认循环动画制作与联检';
                  const prompt = first
                    ? initialPrompt
                    : workspacePrompt(knowledge.render('main', {}, { taskRoot: task, round }).trim(), paths);
                  progress(`${defaultMotionSection}/${id} 开始轮次：${title} (${round.id})`);
                  await checkedTurn({
                    agents: runner,
                    signal: options.signal,
                    records: join(stepDirectory(id), 'checks', round.id),
                    task: {
                      step: role,
                      name: title,
                      cwd: sectionDir,
                      outputDirectory: stepDirectory(id),
                      outputSchema,
                      tools,
                      prompt,
                      ...(!first ? { resumeContext: initialPrompt } : {}),
                    },
                    async check(result) {
                      checkResult(title, result);
                      await asCheck('invalid-output', async () => {
                        if (last) {
                          await verifyFinal();
                          if (!(await readFile(notesPath, 'utf8').catch(() => '')).trim()) {
                            throw Error('默认动画与有源物理完成后，缺少最终制作记录 notes.md');
                          }
                        } else {
                          await verifyPhysicsRound();
                        }
                      });
                    },
                  });
                  progress(`${defaultMotionSection}/${id} 完成轮次：${title} (${round.id})`);
                },
                async commit(round) {
                  state.completed.push(round.id);
                  if (state.completed.length < state.rounds.length) {
                    await saveContinuation(roundsPath, state);
                  }
                },
              });
            });
            await rm(roundsPath, { force: true });
            progress(`${defaultMotionSection}/${id} 全部通过验收，${Math.round((performance.now() - started) / 1000)} 秒`);
            summary = `${defaultMotionSection}/${id} 已完成：有源物理与默认动画制作`;
          };
        }

        throw Error(`未知的默认动画与有源物理步骤：${id}`);
      },
    });
    return range && !options.dryRun ? `${summary}\n${rangeSummary(plan)}` : summary;
  } finally {
    await release();
  }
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
      resume: { type: 'boolean' },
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
    resume: values.resume,
    retry: values.retry,
    signal: controller.signal,
    progress: message => console.log(message),
  }).then(
    summary => { if (summary) console.log(summary); },
    error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; },
  );
}
