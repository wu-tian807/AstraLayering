import { acquireTaskLock, readRun, saveRun } from './state.ts';
import { coordinator, steps } from './executions.ts';
import { prepareHistory } from './task-history.ts';
import { recoverExecution } from './recovery.ts';

type Options = { dryRun?: boolean; signal?: AbortSignal; recovery?: 'resume' | 'retry' | 'continue'; key?: string };

export function modelAction(options: { continue?: boolean; resume?: boolean; retry?: boolean }) {
  const actions = (['continue', 'resume', 'retry'] as const).filter(action => options[action]);
  if (actions.length > 1) throw Error('--continue、--resume、--retry 只能选择一种操作。');
  return actions[0];
}

// Independent model sections always build on a task produced by the main workflow.
export async function modelSection<T>(root: string, options: Options, execute: () => Promise<T>) {
  if (options.recovery && (options.dryRun || !options.key)) throw Error('继续、恢复或重试需指定单个 --step，不能与 --dry-run 同用。');
  if (options.dryRun) return execute();
  const current = steps.getStore();
  if (current && !options.recovery) return execute();
  const release = current ? undefined : await acquireTaskLock(root);
  try {
    const run = current?.run ?? await readRun(root);
    if (!run) throw Error('缺少已完成的上游任务：' + root);
    if (run.archive) throw Error('交付包只支持查看和导出。');
    const history = current?.history ?? await prepareHistory(root, { signal: options.signal });
    const { key, recovery } = options;
    if (key && recovery) {
      if (!run.executions?.[key]) throw Error(key + ' 尚未开始，请直接运行。');
      await recoverExecution(root, run, key, recovery, history);
    }
    if (current?.run) return await execute();
    return await steps.run(await coordinator(root, history, run, () => saveRun(root, run)), execute);
  } finally {
    await release?.();
  }
}
