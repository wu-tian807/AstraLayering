import { deliveryTargets, pendingDeliveries } from './artifact-plan.ts';
import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { readStep, runStep, type ChainStep, type StepStatus } from './step-chain.ts';
import { stepName } from './step-paths.js';
import { includesStep, resolveStepRange, type StepRange, type StepSelection } from './step-range.ts';

// A section is one part of the pipeline: a directory of steps stepNN or
// stepNN_<note> (step-paths.js), each run by its own marker (step-chain.ts).
// Numbers are fixed per step, so a step that a run does not use leaves a gap,
// and steps sharing a number are alternatives a run picks one of. An explicit
// id keeps a saved directory stable when a new step is inserted before it.
export { stepName };
export type SectionStep = { number: number; note?: string; id?: string; requiredFiles?: readonly string[]; needs?: readonly number[] };
type PlannedStep = ChainStep & Pick<SectionStep, 'number' | 'requiredFiles' | 'needs'>;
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
  return steps.map(({ number, note, id = stepName(number, note), requiredFiles, needs }) => {
    return { id, number, directory: join(directory, id), ...(requiredFiles ? { requiredFiles } : {}), ...(needs ? { needs } : {}) };
  });
}

export async function inspectSection(directory: string, steps: readonly SectionStep[], through = Infinity): Promise<SectionPlan> {
  const chain = sectionChain(directory, steps), statuses = new Map<string, StepStatus>();
  for (const step of chain) {
    if (step.number > through) break;
    statuses.set(step.id, (await readStep(step.directory)).status);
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
  // The work a step still needs, or nothing for a completed step that is kept.
  // A dry run calls the work without touching markers, so it only previews.
  step(step: ChainStep, status: StepStatus, plan: SectionRunPlan): Promise<(() => Promise<void>) | undefined>;
  // A round or targeted child may return while the step still waits for more
  // work. Keep its running marker and stop before any dependent next step.
  finished?(step: ChainStep): Promise<boolean>;
};

export async function hasFile(path: string): Promise<boolean> {
  const info = await stat(path).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  });
  return Boolean(info?.isFile() && info.size > 0);
}

export async function requireStepInputs(consumer: string, directory: string, files: readonly string[]): Promise<void> {
  for (const file of files) {
    const path = resolve(directory, file);
    if (!await hasFile(path)) throw new Error(`${consumer} 缺少输入：${path}`);
  }
}

async function requireDeliveries(step: PlannedStep): Promise<void> {
  for (const file of step.requiredFiles ?? []) {
    const path = resolve(step.directory, file);
    if (!await hasFile(path)) throw new Error(`${step.id} 缺少有效交付：${path}。请恢复文件，或重试该步骤。`);
  }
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
      if (inspected.statuses.get(source.id) === 'completed' && !reusable.has(source)) await requireDeliveries(source);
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
    if (run.dryRun || status === 'completed') { await execute(); continue; }
    const outcome = await runStep(step.directory, status, async () => {
      plan.statuses.set(step.id, 'running');
      await execute();
      run.signal?.throwIfAborted();
      if (await run.finished?.(step) === false) return false;
      await requireDeliveries(step);
    });
    plan.statuses.set(step.id, outcome);
    if (outcome === 'running') break;
  }
  return plan;
}

export function rangeSummary(plan: SectionRunPlan): string {
  const last = plan.selected.at(-1);
  if (!last) return '本次没有需调度的步骤';
  const pending = plan.selected.find(step => plan.statuses.get(step.id) !== 'completed');
  return pending ? `本次范围尚未完成：${pending.id}` : `本次范围已完成，停在 ${last.id}`;
}
