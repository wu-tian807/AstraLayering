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
  if (execution.state === 'completed') return;
  if (execution.state === 'pending') {
    for (const [file, version] of Object.entries(execution.drafts ?? {})) owned.set(file, version);
    return;
  }
  const retained = new Set(execution.retained ?? []);
  for (const file of execution.outputs ?? []) {
    if (retained.has(file)) {
      if (execution.drafts && Object.hasOwn(execution.drafts, file)) owned.set(file, execution.drafts[file]);
      continue;
    }
    owned.set(file, execution.drafts?.[file]);
  }
}

function targetDispatched(execution: Execution, target: string): boolean {
  return execution.units.some(unit => unit.targets?.includes(target));
}

function outlinePartsPrefix(execution: Execution): string | undefined {
  if (!execution.dir.endsWith('/' + partSteps.outline)) return undefined;
  return partFiles(execution.dir.split('/')[0]).parts + '/';
}

function outlinePartPaths(prefix: string, id: string): [string, string] {
  return [prefix + id + '.svg', prefix + id + '.png'];
}

function outlinePartId(prefix: string, path: string): string | undefined {
  if (!path.startsWith(prefix) || (!path.endsWith('.svg') && !path.endsWith('.png'))) return undefined;
  return path.slice(prefix.length, -4);
}

function restoreBase(execution: Execution, path: string): string {
  return execution.partBases?.[path] ?? execution.baseCommit;
}

function groupByBase(byBase: Record<string, FileVersions>, execution: Execution, paths: readonly string[], expected: FileVersions) {
  for (const path of paths) {
    const base = restoreBase(execution, path);
    const batch = byBase[base] ??= Object.create(null);
    batch[path] = expected[path];
  }
}

function hasPendingUncommitted(execution: Execution): boolean {
  if (execution.drafts && Object.keys(execution.drafts).length > 0) return true;
  return Object.keys(execution.partBases ?? {}).some(file => !execution.retained?.includes(file));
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
  const selectedPrefix = outlinePartsPrefix(selected);
  const retainedTarget = Boolean(target && action === 'retry' && selectedPrefix
    && selected.retained?.includes(selectedPrefix + target + '.svg'));
  if (selected.state === 'pending') {
    const canExpandPending = action === 'retry' && Boolean(selected.retained?.length) && (!target || retainedTarget);
    if (!canExpandPending) return key + ' 已等待重新执行。';
  }
  if (target && !targetDispatched(selected, target) && !retainedTarget) throw new Error('该成员尚未派发：' + target);
  const partial = selected.state !== 'completed' && selected.state !== 'pending' && !!selectedPrefix
    && selected.units.some(unit => unit.state !== 'completed' && unit.targets?.length);
  if (action !== 'retry' || partial) {
    if (selected.state === 'completed') throw new Error(key + ' 已完成，重做请选择重试。');
    const reset = [];
    const addedRetained = new Set<string>();
    for (const unit of selected.units) {
      if (((!target || action !== 'retry') && unit.state === 'completed') || unit.state === 'skipped'
        || target && !unit.targets?.includes(target)) continue;
      if (action !== 'retry' && unit.role === 'review' && unit.requestId && unit.state !== 'blocked') {
        const source = await savedSource(unit.id, { root, execution: selected });
        const result = await readDecision(source.directory, true, source.scope);
        if (result && result.verdict !== 'blocked') {
          unit.state = 'completed';
          continue;
        }
      }
      if (action === 'retry') {
        const files = [];
        for (const id of unit.targets ?? []) {
          if (target && id !== target) continue;
          const [svg, png] = outlinePartPaths(selectedPrefix!, id);
          if (!target && await hasFile(join(root, svg))) continue;
          files.push(svg, png);
        }
        reset.push(...files.filter(file => selected.outputs?.includes(file)));
        if (target && unit.state === 'completed' && (unit.targets?.length ?? 0) > 1) {
          for (const id of unit.targets ?? []) {
            if (id === target) continue;
            for (const path of outlinePartPaths(selectedPrefix!, id)) {
              if (selected.outputs?.includes(path)) addedRetained.add(path);
            }
          }
          unit.targets = [target];
        }
      }
      if (action === 'retry' || unit.state === 'failed' || unit.state === 'blocked') {
        delete unit.requestId;
        unit.repairsUsed = 0;
      }
      if (action !== 'continue') unit.replace = action;
      unit.state = 'pending';
    }
    const retainedFiles = action === 'retry' && retainedTarget
      ? outlinePartPaths(selectedPrefix!, target!).filter(file => selected.retained?.includes(file))
      : [];
    for (const file of retainedFiles) if (!reset.includes(file)) reset.push(file);
    if (reset.length) {
      noteDrafts(owned, selected);
      const expected = await history.planRestore(reset, owned);
      const byBase: Record<string, FileVersions> = {};
      groupByBase(byBase, selected, reset, expected);
      for (const [base, batch] of Object.entries(byBase)) await history.restore(base, batch);
      if (action === 'retry') {
        for (const file of reset) (selected.partBases ??= {})[file] = restoreBase(selected, file);
      }
      if (selected.drafts) Object.assign(selected.drafts, await history.versions(reset));
    }
    if (action === 'retry' && (addedRetained.size || retainedFiles.length)) {
      const nextRetained = new Set([...(selected.retained ?? []), ...addedRetained]);
      for (const file of retainedFiles) nextRetained.delete(file);
      if (nextRetained.size) selected.retained = [...nextRetained];
      else delete selected.retained;
    }
    selected.state = 'interrupted';
    await writeExecution(root, selected);
    if (action === 'retry') return key + ' 将重做选定的未完成成员。';
    return key + (action === 'resume' ? ' 保留成果，由新会话接手未完成的工作。' : ' 保留进度，继续原会话。');
  }

  // Keys are inserted by the single dispatcher in actual start order, including
  // OR and parallel sections. Follow file dependencies only towards consumers.
  const affected = new Map<string, { previous: Execution; next: Execution; files: string[] }>();
  const changed = new Set<string>();
  for (const [name, id] of Object.entries(ids)) {
    if (name !== key && !affected.size) continue;
    const previous = name === key ? selected : await readExecution(root, id);
    // Already restored by an earlier retry. A pending step has made no edits
    // and its old opening version may contain files that have since been retired,
    // except sibling outline parts explicitly retained by a single-member retry.
    if (previous.state === 'pending' && !previous.retained?.length) continue;
    if (name !== key && !Object.keys(previous.sources ?? {}).some(source => affected.has(source))
      && ![...previous.inputs ?? [], ...previous.outputs ?? []].some(file => changed.has(file))) continue;
    if (previous.state === 'saving') throw new Error(name + ' 尚未保存，请先完成提交。');
    const part = target && name === key ? selectedPrefix : undefined;
    const partFilesForTarget = part && target ? outlinePartPaths(part, target) : undefined;
    const candidates = previous.state === 'pending' ? previous.retained ?? [] : previous.outputs ?? [];
    const files = candidates.filter(file => !changed.has(file) &&
      (!part || !file.startsWith(part) || partFilesForTarget!.includes(file)));
    noteDrafts(owned, previous);
    for (const path of files) changed.add(path);
    affected.set(name, {
      previous,
      files,
      next: { executionId: randomUUID(), dir: previous.dir, step: name,
        retryOf: previous.executionId, state: 'pending', baseCommit: previous.baseCommit, units: [],
        sources: previous.sources, inputs: previous.inputs, outputs: previous.outputs },
    });
  }
  // Preflight the whole dependency closure before replacing even the first ID.
  const expected = await history.planRestore([...changed], owned);
  const byBase: Record<string, FileVersions> = {};
  for (const { previous, files } of affected.values()) {
    groupByBase(byBase, previous, files, expected);
  }
  const commit = selected.state === 'completed'
    || (selected.state === 'pending' && !hasPendingUncommitted(selected)
      && changed.size > 0 && (await history.tree(await history.head(), [...changed], false)).size > 0);
  for (const { previous, next, files } of affected.values()) {
    const prefix = outlinePartsPrefix(previous);
    if (!prefix) continue;
    const restored = new Set(files);
    const candidates = previous.state === 'pending' ? previous.retained ?? [] : previous.outputs ?? [];
    const nextRetained: string[] = [];
    const nextPartBases: Record<string, string> = { ...previous.partBases };
    for (const file of candidates) {
      const partId = outlinePartId(prefix, file);
      if (!partId) continue;
      if (!restored.has(file)) {
        if (previous.retained?.includes(file) || targetDispatched(previous, partId)) {
          nextRetained.push(file);
          nextPartBases[file] = restoreBase(previous, file);
        }
      } else if (commit) {
        delete nextPartBases[file];
      } else {
        nextPartBases[file] = restoreBase(previous, file);
      }
    }
    if (nextRetained.length) {
      next.retained = nextRetained;
      const ownedRetained = nextRetained.filter(file => owned.has(file));
      if (ownedRetained.length) {
        const current = await history.versions(ownedRetained);
        const drafts: FileVersions = Object.create(null);
        for (const file of ownedRetained) {
          const recorded = owned.get(file);
          drafts[file] = recorded !== undefined ? recorded : current[file];
        }
        next.drafts = drafts;
      }
    }
    if (Object.keys(nextPartBases).length) next.partBases = nextPartBases;
  }
  run.restoring = { step: key, commit, byBase };
  for (const [name, { next }] of affected) {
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
