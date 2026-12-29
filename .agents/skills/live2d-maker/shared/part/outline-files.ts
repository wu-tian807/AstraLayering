import type { Execution, Member } from '../../workflow/executions.ts';
import type { FileVersions, TaskHistory } from '../../workflow/task-history.ts';
import { partFiles, partSteps } from '../step-paths.js';

export const isOutline = (item: Execution) => item.dir.endsWith('/' + partSteps.outline);
export const paths = (item: Execution) => partFiles(item.dir.split('/')[0]);
export function shapeId(item: Execution, file: string) {
  const prefix = paths(item).parts + '/';
  if (file.startsWith(prefix) && /\.(svg|png)$/.test(file)) return file.slice(prefix.length, -4);
}

// A continued batch can shrink from [A, B] to [B]. Keep A's last known
// fingerprint; only a new request for A can claim further edits to it.
export function resumeOutlines(item: Execution) {
  if (!isOutline(item) || !item.drafts) delete item.drafts;
  else delete item.drafts[paths(item).groups];
}

export async function dispatchOutlines(item: Execution, unit: Member, history: TaskHistory) {
  if (!isOutline(item) || unit.state !== 'running') return;
  // Parent batches can be regrouped before their first request. The actual
  // request takes over any still-unassigned work it covers.
  item.units = item.units.filter(old => old.id === unit.id || old.assignment || old.state !== 'pending'
    || !old.targets?.every(id => unit.targets?.includes(id)));
  const previous = item.units.find(old => old.id === unit.id);
  const retired: string[] = [];
  for (const file of item.outputs ?? []) {
    const id = shapeId(item, file);
    if (!id) continue;
    if (unit.targets?.includes(id)) delete item.drafts?.[file];
    else if (previous?.targets?.includes(id) && item.drafts?.[file] === undefined) retired.push(file);
  }
  if (retired.length) Object.assign(item.drafts ??= {}, await history.versions(retired));
}

export async function stoppedOutlines(item: Execution, versions: FileVersions, history: TaskHistory) {
  if (!isOutline(item)) return versions;
  const assigned = new Set(item.units.filter(unit => unit.assignment).flatMap(unit => unit.targets ?? []));
  const retained = Object.keys(versions).filter(file => {
    const id = shapeId(item, file);
    return id && !assigned.has(id);
  });
  if (retained.length) {
    const opening = await history.tree(item.baseCommit, retained, false);
    for (const file of retained) versions[file] = item.drafts?.[file] !== undefined ? item.drafts[file] : opening.get(file) ?? null;
  }
  return versions;
}

// Extending a retry before delivery has no restore commit. Stage removal of
// an old optional PNG on delivery, without advertising a missing output.
export async function outlineDelivery(item: Execution, files: string[], history: TaskHistory) {
  if (!item.retryOf || !isOutline(item)) return files;
  const omitted = files.filter(file => file.endsWith('.svg') && shapeId(item, file))
    .map(file => file.slice(0, -4) + '.png').filter(file => !files.includes(file));
  if (!omitted.length) return files;
  const tracked = await history.tree(item.baseCommit, omitted, false);
  if (!tracked.size) return files;
  const versions = await history.versions([...tracked.keys()]);
  return [...files, ...Object.keys(versions).filter(file => versions[file] === null)];
}
