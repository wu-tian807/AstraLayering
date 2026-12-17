import { join } from 'node:path';
import { readDecision } from '../shared/agents/system-tools.ts';
import { savedSource } from '../shared/raster/review.ts';
import { hasFile } from '../shared/step-section.ts';
import { partFiles, partSteps } from '../shared/step-paths.js';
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
  if (selected.state === 'pending') return key + ' 已等待重新执行。';
  if (target && !selected.units.some(unit => unit.targets?.includes(target))) throw new Error('该成员尚未派发：' + target);
  const partial = selected.state !== 'completed' && selected.dir.endsWith('/' + partSteps.outline)
    && selected.units.some(unit => unit.state !== 'completed' && unit.targets?.length);
  if (action !== 'retry' || partial) {
    if (selected.state === 'completed') throw new Error(key + ' 已完成，重做请选择重试。');
    const reset = [];
    for (const unit of selected.units) {
      if (unit.state === 'completed' || unit.state === 'skipped' || target && !unit.targets?.includes(target)) continue;
      if (action !== 'retry' && unit.role === 'review' && unit.requestId && unit.state !== 'blocked') {
        const source = await savedSource(unit.id, { root, execution: selected });
        const result = await readDecision(source.directory, true, source.scope);
        if (result && result.verdict !== 'blocked') {
          unit.state = 'completed';
          continue;
        }
      }
      if (action === 'retry') {
        const parts = partFiles(selected.dir.split('/')[0]).parts;
        const files = [];
        for (const id of unit.targets ?? []) {
          if (target && id !== target) continue;
          const stem = parts + '/' + id;
          if (!target && await hasFile(join(root, stem + '.svg'))) continue;
          files.push(stem + '.svg', stem + '.png');
        }
        reset.push(...files.filter(file => selected.outputs?.includes(file)));
      }
      if (action === 'retry' || unit.state === 'failed' || unit.state === 'blocked') {
        delete unit.requestId;
        unit.repairsUsed = 0;
      }
      if (action !== 'continue') unit.replace = action;
      unit.state = 'pending';
    }
    if (reset.length) {
      noteDrafts(owned, selected);
      await history.restore(selected.baseCommit, await history.planRestore(reset, owned));
      if (selected.drafts) Object.assign(selected.drafts, await history.versions(reset));
    }
    selected.state = 'interrupted';
    await writeExecution(root, selected);
    if (action === 'retry') return key + ' 将重做选定的未完成成员。';
    return key + (action === 'resume' ? ' 保留成果，由新会话接手未完成的工作。' : ' 保留进度，继续原会话。');
  }

  // Keys are inserted by the single dispatcher in actual start order, including
  // OR and parallel sections. Follow file dependencies only towards consumers.
  const affected = new Map<string, Execution>();
  const changed = new Set<string>();
  const targets = new Map<string, string[]>();
  for (const [name, id] of Object.entries(ids)) {
    if (name !== key && !affected.size) continue;
    const previous = name === key ? selected : await readExecution(root, id);
    // Already restored by an earlier retry. A pending step has made no edits
    // and its old opening version may contain files that have since been retired.
    if (previous.state === 'pending') continue;
    if (name !== key && !Object.keys(previous.sources ?? {}).some(source => affected.has(source))
      && ![...previous.inputs ?? [], ...previous.outputs ?? []].some(file => changed.has(file))) continue;
    if (previous.state === 'saving') throw new Error(name + ' 尚未保存，请先完成提交。');
    const part = target && name === key && selected.dir.endsWith('/' + partSteps.outline)
      ? partFiles(selected.dir.split('/')[0]).parts + '/' : undefined;
    const files = (previous.outputs ?? []).filter(file => !changed.has(file) &&
      (!part || !file.startsWith(part) || file === part + target + '.svg' || file === part + target + '.png'));
    noteDrafts(owned, previous);
    targets.set(name, files);
    for (const path of files) changed.add(path);
    affected.set(name, { executionId: randomUUID(), dir: previous.dir, step: name,
      retryOf: previous.executionId, state: 'pending', baseCommit: previous.baseCommit, units: [],
      sources: previous.sources, inputs: previous.inputs, outputs: previous.outputs });
  }
  // Preflight the whole dependency closure before replacing even the first ID.
  const expected = await history.planRestore([...changed], owned);
  const byBase: Record<string, FileVersions> = {};
  for (const [name, paths] of targets) {
    const base = affected.get(name)!.baseCommit;
    const batch = byBase[base] ??= Object.create(null);
    for (const path of paths) batch[path] = expected[path];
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
