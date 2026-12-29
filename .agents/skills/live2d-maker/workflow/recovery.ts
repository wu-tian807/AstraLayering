import { readDecision } from '../shared/agents/system-tools.ts';
import { partRetry } from '../shared/part/recovery.ts';
import { savedSource } from '../shared/raster/review.ts';
import { randomUUID } from 'node:crypto';
import { finishRestore, readExecution, writeExecution, type Execution } from './executions.ts';
import { saveRun, type TaskRun } from './state.ts';
import type { FileVersions, TaskHistory } from './task-history.ts';
import type { StepAction } from './step-actions.ts';

function noteDrafts(owned: Map<string, string | null | undefined>, execution: Execution) {
  if (execution.state === 'completed' || execution.state === 'pending') return;
  for (const file of execution.outputs ?? []) {
    owned.set(file, execution.drafts?.[file]);
  }
}

// Called under the task lock. Publish the entire replacement set before
// touching a file, so a crash cannot leave stale dependants marked completed.
export async function recoverExecution(root: string, run: TaskRun, key: string, action: StepAction, history: TaskHistory, target?: string) {
  const persist = () => saveRun(root, run);
  await finishRestore(root, history, run, persist);
  const ids = run.executions!;
  const selected = await readExecution(root, ids[key]);
  const owned = new Map<string, string | null | undefined>();
  if (selected.step !== key) throw new Error('执行与步骤不一致');
  if (selected.state === 'saving') return key + ' 正在保存，下次运行先核对提交。';
  const scope = partRetry(root, history, selected, target);
  if (selected.state === 'pending' && (action !== 'retry' || scope.queued)) return key + ' 已等待重新执行。';
  if (!await scope.accepts(action === 'retry')) throw new Error('该成员尚未派发：' + target);
  if (action !== 'retry' || await scope.retryInPlace(ids)) {
    if (selected.state === 'completed') throw new Error(key + ' 已完成，重做请选择重试。');
    for (const unit of selected.units) {
      if (target && !unit.targets?.includes(target)) continue;
      if ((unit.state === 'completed' || unit.state === 'skipped') && !(target && action === 'retry')) continue;
      if (action !== 'retry' && unit.role === 'review' && unit.requestId && unit.state !== 'blocked') {
        const source = await savedSource(unit.id, { root, execution: selected });
        const result = await readDecision(source.directory, true, source.scope);
        if (result && result.verdict !== 'blocked') {
          unit.state = 'completed';
          continue;
        }
      }
      if (action === 'retry' || unit.state === 'failed' || unit.state === 'blocked') {
        delete unit.requestId;
        unit.repairsUsed = 0;
      }
      if (action !== 'continue') unit.replace = action;
      unit.state = 'pending';
    }
    selected.state = 'interrupted';
    await writeExecution(root, selected);
    if (action === 'retry') return key + ' 将重做选定的未完成成员。';
    return key + (action === 'resume' ? ' 保留成果，由新会话接手未完成的工作。' : ' 保留进度，继续原会话。');
  }

  // Keys are inserted by the single dispatcher in actual start order, including
  // OR and parallel sections. Follow file dependencies only towards consumers.
  const affected = new Map<string, Execution>();
  const bases = new Map<string, string>();
  for (const [name, id] of Object.entries(ids)) {
    if (name !== key && !affected.size) continue;
    const previous = name === key ? selected : await readExecution(root, id);
    if (name !== key && !Object.keys(previous.sources ?? {}).some(source => affected.has(source))
      && ![...previous.inputs ?? [], ...previous.outputs ?? []].some(file => bases.has(file))) continue;
    if (previous.state === 'saving') throw new Error(name + ' 尚未保存，请先完成提交。');
    const files = (previous.outputs ?? []).filter(file => !bases.has(file));
    const layer = await scope.plan(previous, files);
    if (previous.state === 'pending' && !layer) continue;
    noteDrafts(owned, previous);
    if (layer) for (const [file, base] of layer.bases) bases.set(file, base);
    else for (const file of files) bases.set(file, previous.baseCommit);
    const units = layer?.units ?? [];
    if (previous.state === 'pending') {
      affected.set(name, { ...previous, units });
      continue;
    }
    affected.set(name, { executionId: randomUUID(), dir: previous.dir, step: name,
      retryOf: previous.executionId, state: 'pending', baseCommit: previous.baseCommit, units, drafts: layer?.drafts,
      sources: previous.sources, inputs: previous.inputs, outputs: previous.outputs });
  }
  // Preflight the whole dependency closure before replacing even the first ID.
  const expected = await history.planRestore([...bases.keys()], owned);
  const byBase: Record<string, FileVersions> = {};
  for (const [path, base] of bases) {
    const batch = byBase[base] ??= Object.create(null);
    batch[path] = expected[path];
  }
  run.restoring = { step: key, commit: selected.state === 'completed', byBase };
  for (const [name, next] of affected) {
    await writeExecution(root, next);
    ids[name] = next.executionId;
    const section = name.split('/')[0] as keyof TaskRun['sections'];
    delete run.sections[section];
  }
  run.status = 'ready';
  delete run.error;
  await persist();
  await finishRestore(root, history, run, persist);
  return key + ' 已按开工版本还原，等待重做 ' + affected.size + ' 个步骤。';
}
