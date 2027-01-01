import { traceStep } from './prompt-bindings.ts';
import { deliveryTargets, pendingDeliveries } from './artifact-plan.ts';
import { stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { activeExecution, readExecution, steps as stepService } from '../workflow/executions.ts';
import { requireCurrentLayout } from '../workflow/layout.ts';
import { findBlocker } from './agents/system-tools.ts';
import { toTaskPath } from './task-paths.ts';
import { readStep, type ChainStep, type StepStatus } from './step-chain.ts';
import { stepName } from './step-paths.js';
import { includesStep, resolveStepRange, type StepRange, type StepSelection } from './step-range.ts';

// Sections order logical steps. Only the execution index determines progress.
// Numbers are fixed per step, so a step that a run does not use leaves a gap,
// and steps sharing a number are alternatives a run picks one of. An explicit
// id keeps a saved directory stable when a new step is inserted before it.
export { stepName };
export type StepInput = string | { path: string; source?: string; check?(path: string): void | Promise<void> };
type Inputs = readonly StepInput[] | (() => readonly StepInput[] | Promise<readonly StepInput[]>);
type Outputs = readonly string[] | (() => readonly string[] | Promise<readonly string[]>);
export type SectionStep = { number: number; note?: string; id?: string; sources?: readonly string[]; inputs?: Inputs; outputs?: Outputs; branch?(): Promise<string>; occurrence?: string; optionalOutputs?: string[]; requiredFiles?: readonly string[]; needs?: readonly number[] };
type PlannedStep = ChainStep & Pick<SectionStep, 'number' | 'sources' | 'inputs' | 'outputs' | 'branch' | 'occurrence' | 'optionalOutputs' | 'requiredFiles' | 'needs'>;
export type SectionPlan = { statuses: Map<string, StepStatus>; chain: PlannedStep[]; defined: Set<string> };
export type SectionRunPlan = SectionPlan & { selected: PlannedStep[] };

export function sectionChain(directory: string, steps: readonly SectionStep[]): PlannedStep[] {
  let previous = 0;
  for (const step of steps) {
    if (!Number.isInteger(step.number) || step.number < 1 || step.number > 99 || step.number <= previous) {
      throw new Error('步骤编号须为 step01–step99，从小到大且不重复。');
    }
    previous = step.number;
  }
  return steps.map(({ number, note, id = stepName(number, note), ...contract }) =>
    ({ id, number, directory: join(directory, id), ...contract }));
}

export async function inspectSection(directory: string, steps: readonly SectionStep[], through = Infinity): Promise<SectionPlan> {
  const chain = sectionChain(directory, steps), statuses = new Map<string, StepStatus>();
  for (const step of chain) {
    if (step.number > through) break;
    statuses.set(step.id, (await readStep(step.occurrence ? join(step.directory, step.occurrence) : step.directory)).status);
  }
  return { statuses, chain, defined: new Set(chain.map(step => step.id)) };
}

export type SectionRun = {
  directory: string;
  steps: readonly SectionStep[];
  selection?: StepSelection;
  // A runner with multiple phases can resolve the entire section route once.
  range?: StepRange;
  dryRun?: boolean;
  signal?: AbortSignal;
  progress?: (message: string) => void;
  // Read-only checks for the plan.
  check?(plan: SectionRunPlan): Promise<void>;
  // Right before steps run; not in a dry run.
  prepare?(plan: SectionRunPlan): Promise<void>;
  // Only called for an interrupted save without a task commit. The producer
  // supplies the same data checks, without dispatching new agent work.
  validateSaved?(step: ChainStep): Promise<unknown>;
  // The work a step still needs, or nothing for a completed step that is kept.
  // A dry run previews work without registering an execution.
  step(step: ChainStep, status: StepStatus, plan: SectionRunPlan): Promise<(() => Promise<void>) | undefined>;
  // A round or targeted child may return while the step still waits for more
  // work. Keep this execution open and stop before any dependent next step.
  finished?(step: ChainStep): Promise<boolean>;
};

export async function hasFile(path: string): Promise<boolean> {
  const info = await stat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
  return Boolean(info?.isFile() && info.size > 0);
}

// Consumer checks run outside the agent repair loop. Resolve dynamic inputs
// only at dispatch, after the upstream delivery and branch choice are known.
export class StepInputError extends Error {}

export async function requireStepInputs(consumer: string, directory: string, inputs: Inputs) {
  const paths: string[] = [];
  for (const input of typeof inputs === 'function' ? await inputs() : inputs) {
    const file = typeof input === 'string' ? { path: input } : input;
    const path = resolve(directory, file.path);
    const origin = file.source ? `（来自 ${file.source}）` : '';
    if (!await hasFile(path)) throw new StepInputError(`${consumer} 缺少输入：${path}${origin}`);
    paths.push(toTaskPath(directory, path));
    try { await file.check?.(path); }
    catch (cause) {
      throw new StepInputError(`${consumer} 输入无效：${path}${origin}，${cause instanceof Error ? cause.message : cause}`, { cause });
    }
  }
  return paths;
}

// Preflight and execution must agree on which upstream deliveries can be reused.
export async function planSection(run: Pick<SectionRun, 'directory' | 'steps' | 'range' | 'selection'>): Promise<SectionRunPlan> {
  const range = run.range ?? resolveStepRange(run.steps.map(step => step.id ?? stepName(step.number, step.note)),
    run.selection, run.steps.map(step => step.number));
  const inspected = await inspectSection(run.directory, run.steps, range?.to);
  const requested = inspected.chain.filter(step => includesStep(range, step.number));
  const usesDeliveries = requested.length > 0 && requested.every(step => step.needs !== undefined);
  let selected = requested;
  if (usesDeliveries) {
    const byNumber = new Map(inspected.chain.map(step => [step.number, step]));
    const needs = (step: PlannedStep) => step.needs!.map(number => {
      const source = byNumber.get(number);
      if (!source) throw new Error(`${step.id} 缺少已声明的输入步骤 ${number}`);
      return source;
    });
    const reusable = new Set<PlannedStep>();
    for (const step of inspected.chain) {
      if (inspected.statuses.get(step.id) === 'completed'
        && (await Promise.all((step.requiredFiles ?? []).map(file => hasFile(resolve(step.directory, file))))).every(Boolean)) reusable.add(step);
    }
    const wanted = pendingDeliveries(range ? requested : deliveryTargets(requested, needs), reusable,
      step => reusable.has(step) ? [] : needs(step), new Set(requested));
    selected = requested.filter(step => wanted.has(step));
    for (const step of selected) if (!reusable.has(step)) for (const source of needs(step)) {
      if (!wanted.has(source) && !reusable.has(source)) {
        throw new Error(`前置步骤 ${source.id} 缺少有效交付：${source.directory}`);
      }
      if (inspected.statuses.get(source.id) === 'completed' && !reusable.has(source)) await requireStepInputs(source.id, source.directory, source.requiredFiles ?? []);
    }
  }
  const plan = { ...inspected, selected };
  const prefix = range && !usesDeliveries ? plan.chain.filter(step => step.number < range.from) : [];
  for (const step of prefix) {
    if (plan.statuses.get(step.id) !== 'completed') {
      throw new Error(`前置步骤 ${step.id} 尚未完成：${step.directory}`);
    }
  }
  return plan;
}

// The one run loop: keep completed steps, continue running ones, start the rest.
export async function runSection(run: SectionRun): Promise<SectionRunPlan> {
  const plan = await planSection(run);
  await run.check?.(plan);
  if (!run.dryRun) {
    run.signal?.throwIfAborted();
    await run.prepare?.(plan);
  }
  for (const step of plan.selected) {
    run.signal?.throwIfAborted();
    const status = plan.statuses.get(step.id)!;
    const execute = async () => {
      const work = await run.step(step, status, plan);
      if (status === 'completed') {
        if (work) throw new Error(`${step.id} 已完成，不能重跑`);
        return;
      }
      if (!work) throw new Error(`${step.id} 尚未完成，不能跳过`);
      await work();
    };
    const root = dirname(run.directory);
    const prefix = basename(run.directory) + '/' + step.id;
    const key = prefix + (step.occurrence ? '/' + step.occurrence : '');
    if (status === 'completed') { await execute(); continue; }
    if (run.dryRun) {
      const id = (await requireCurrentLayout(root))?.executions?.[key];
      if (id) await activeExecution.run({ root, execution: await readExecution(root, id) }, execute);
      else await execute();
      continue;
    }
    const dispatch = stepService.getStore();
    if (!dispatch || !step.outputs) throw Error('步骤需要任务调度和明确的交付范围：' + key);
    // Saving is resumable without executing the step again. In-place outputs
    // may already have replaced an earlier version of the input.
    const saved = (await requireCurrentLayout(root))?.executions?.[key];
    const prior = saved ? await readExecution(root, saved) : undefined;
    const inputs = prior?.state !== 'saving' && step.inputs ? await requireStepInputs(step.id, root, step.inputs) : [];
    const outputs = [...(typeof step.outputs === 'function' ? [] : step.outputs), ...step.optionalOutputs ?? []];
    const dir = prior && prior.state !== 'pending' ? prior.dir : step.branch ? basename(run.directory) + '/' + await step.branch() : prefix;
    const { execution } = await dispatch({ kind: 'begin', dir, step: key, sources: step.sources, inputs, outputs });
    const requireFiles = async (files: readonly string[]) => {
      for (const file of files) {
        if (!await hasFile(resolve(root, file))) throw new Error(`${step.id} 缺少有效交付：${file}`);
      }
    };
    if (execution.state === 'saving') {
      if (!execution.delivery) throw new Error('缺少本次交付的文件范围');
      await requireFiles(execution.delivery.files.filter(file => !execution.optional?.includes(file)));
      await run.validateSaved?.(step);
      run.signal?.throwIfAborted();
      await dispatch({ kind: 'save', executionId: execution.executionId, ...execution.delivery });
    } else if (execution.state !== 'completed') {
      plan.statuses.set(step.id, 'running');
      let files: string[];
      const optional: string[] = [];
      try {
        run.signal?.throwIfAborted();
        await activeExecution.run({ root, execution }, () => traceStep(execution, execute));
        run.signal?.throwIfAborted();
        if (await run.finished?.(step) === false) break;
        files = [...(typeof step.outputs === 'function' ? await step.outputs() : step.outputs)];
        await requireFiles(files);
        for (const file of step.optionalOutputs ?? []) if (!files.includes(file) && await hasFile(resolve(root, file))) {
          files.push(file);
          optional.push(file);
        }
      } catch (error) {
        // An agent can also deliver files directly. A partial manifest must
        // not mask the original error or lose paths already reserved by tools.
        let declared: readonly string[] = [];
        if (typeof step.outputs === 'function') {
          try { declared = await step.outputs(); } catch { /* not yet readable */ }
        }
        await dispatch({ kind: 'stop', executionId: execution.executionId, files: declared,
          state: findBlocker(error) ? 'blocked' : run.signal?.aborted ? 'interrupted' : 'failed' });
        throw error;
      }
      await dispatch({ kind: 'save', executionId: execution.executionId, files, optional, summary: '完成 ' + step.id });
    }
    plan.statuses.set(step.id, 'completed');
  }
  return plan;
}

export function rangeSummary(plan: SectionRunPlan): string {
  const last = plan.selected.at(-1);
  if (!last) return '本次没有需调度的步骤';
  const pending = plan.selected.find(step => plan.statuses.get(step.id) !== 'completed');
  return pending ? `本次范围尚未完成：${pending.id}` : `本次范围已完成，停在 ${last.id}`;
}
