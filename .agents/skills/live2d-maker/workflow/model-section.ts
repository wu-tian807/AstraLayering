import { acquireProductionLock, readRun, saveRun } from './state.ts';
import { coordinator, steps } from './executions.ts';
import { prepareRuntime, type RuntimeServices } from './runtime-preparation.ts';
import { createTaskLog } from './log.ts';
import type { ModelSectionId } from '../shared/model-sections.ts';
import type { StepSelection } from '../shared/step-range.ts';
import { sectionSize } from '../shared/section-size.ts';
import { resolveUpscaleSize } from '../shared/upscale-environment.ts';
import { recoverExecution } from './recovery.ts';

type Options = { id: ModelSectionId; step?: string; selection?: StepSelection; progress?: (message: string) => void;
  dryRun?: boolean; signal?: AbortSignal; recovery?: 'resume' | 'retry' | 'continue'; key?: string };

export function modelAction(options: { continue?: boolean; resume?: boolean; retry?: boolean }) {
  const actions = (['continue', 'resume', 'retry'] as const).filter(action => options[action]);
  if (actions.length > 1) throw Error('--continue、--resume、--retry 只能选择一种操作。');
  return actions[0];
}

// Independent model sections always build on a task produced by the main workflow.
export async function modelSection<T>(root: string, options: Options, execute: () => Promise<T>, runtime?: RuntimeServices) {
  if (options.recovery && (options.dryRun || !options.key)) throw Error('继续、恢复或重试需指定单个 --step，不能与 --dry-run 同用。');
  if (options.dryRun) return execute();
  const current = steps.getStore();
  if (current && !options.recovery) return execute();
  const release = current ? undefined : await acquireProductionLock(root);
  try {
    const run = current?.run ?? await readRun(root);
    if (!run) throw Error('缺少已完成的上游任务：' + root);
    if (run.archive) throw Error('交付包只支持查看和导出。');
    const { id, step, key, recovery } = options;
    if (key && recovery && !run.executions?.[key]) throw Error(key + ' 尚未开始，请直接运行。');
    // Only the dedicated model CLIs own their launch. A worker already has a coordinator.
    let history = current?.history;
    if (!current) {
      const log = createTaskLog(root, options.progress);
      try {
        const size = await resolveUpscaleSize(sectionSize(run.size), undefined, log.write);
        const selection = step ? { fromStep: step } : options.selection;
        history = await prepareRuntime(root, [{ id, selection, retry: recovery === 'retry' }], size, {
          signal: options.signal ?? new AbortController().signal, report: event => log.preparation('standalone', event),
        }, runtime);
      } finally { await log.flush(); }
    }
    if (!history) throw Error('缺少任务历史。');
    if (key && recovery) await recoverExecution(root, run, key, recovery, history);
    if (current?.run) return await execute();
    return await steps.run(await coordinator(root, history, run, () => saveRun(root, run)), execute);
  } finally {
    await release?.();
  }
}
