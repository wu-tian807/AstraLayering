import { join } from 'node:path';
import { activeExecution, readExecution, steps, type Execution, type Member } from '../../workflow/executions.ts';
import { readRun } from '../../workflow/state.ts';
import { historyReader, type TaskHistory } from '../../workflow/task-history.ts';
import { groupDepth, layerItem, parentGroupId, partSteps } from '../step-paths.js';
import { hasFile } from '../step-section.ts';
import { readJson } from './artifact-facts.ts';
import { type GroupStore, normalizeGroups, walkGroups } from './groups.ts';
import { layerTaskName } from './part-steps.ts';
import { isOutline, paths, shapeId } from './outline-files.ts';

const isSplit = (item: Execution) => item.dir.endsWith('/' + partSteps.children);

async function deliveredGroups(history: TaskHistory, item: Execution) {
  const commit = await history.find(item.executionId, item.dir);
  if (!commit) throw Error('缺少分件交付提交：' + item.step);
  const bytes = await history.read(commit, paths(item).groups);
  return new Map(walkGroups(normalizeGroups(JSON.parse(bytes.toString()).groups)).map(({ group }) => [group.id, group]));
}

// A request describes only the work actually dispatched. A completed layer
// also delivers the siblings reused from earlier requests.
async function deliveredMember(history: TaskHistory, item: Execution, id: string) {
  const { parts } = paths(item);
  if (isOutline(item)) {
    const svg = parts + '/' + id + '.svg';
    if (!item.outputs?.includes(svg)) return false;
    if (item.state === 'completed' || item.drafts?.[svg]) return true;
    return !!item.retryOf && (await history.tree(item.baseCommit, [svg], false)).has(svg);
  }
  if (isSplit(item) && item.state === 'completed') {
    const group = (await deliveredGroups(history, item)).get(id);
    return group && group.kind !== 'part' && group.steps.children.status === 'completed';
  }
  return false;
}

// An outline already present when a replacement opened was carried over.
// Follow only that layer's retry chain until we reach its actual opening
// version. Never move the base of the shared groups document with it.
async function restoreBases(root: string, history: TaskHistory, item: Execution, files: string[]) {
  const bases = new Map(files.map(file => [file, item.baseCommit]));
  if (!isOutline(item)) return bases;
  let shapes = files.filter(file => shapeId(item, file));
  while (shapes.length && item.retryOf) {
    const carried = await history.tree(item.baseCommit, shapes, false);
    shapes = shapes.filter(file => carried.has(file));
    if (!shapes.length) break;
    const prior = await readExecution(root, item.retryOf);
    if (prior.step !== item.step) throw Error('分件重试与原步骤不一致');
    shapes = shapes.filter(file => prior.outputs?.includes(file));
    for (const file of shapes) bases.set(file, prior.baseCommit);
    item = prior;
  }
  return bases;
}

async function retryOutlines(root: string, item: Execution, history: TaskHistory, executions: Record<string, string>, target?: string) {
  const files: string[] = [];
  const ids = target ? [target] : item.units.flatMap(unit =>
    unit.state === 'completed' || unit.state === 'skipped' ? [] : unit.targets ?? []);
  for (const id of ids) {
    const stem = paths(item).parts + '/' + id;
    if (!target && await hasFile(join(root, stem + '.svg'))) continue;
    for (const file of [stem + '.svg', stem + '.png']) if (item.outputs?.includes(file)) files.push(file);
  }
  const owned = new Map<string, string | null | undefined>();
  for (const file of files) {
    if (item.drafts?.[file] !== undefined || item.units.some(unit => unit.assignment && unit.targets?.includes(shapeId(item, file)!)))
      owned.set(file, item.drafts?.[file]);
  }
  const bases = await restoreBases(root, history, item, files);
  // Adding a sibling during an interrupted redraw also retires its old
  // descendants. They may still be present in pending lower layers.
  if (target && item.retryOf) for (const [key, executionId] of Object.entries(executions)) {
    if (key === item.step || !key.startsWith(item.dir + '/')) continue;
    const layer = await readExecution(root, executionId);
    if (layer.state !== 'pending') continue;
    const children = (layer.outputs ?? []).filter(file => shapeId(layer, file)?.startsWith(target + '/'));
    for (const [file, base] of await restoreBases(root, history, layer, children)) bases.set(file, base);
  }
  const expected = await history.planRestore([...bases.keys()], owned);
  for (const [base, entries] of Map.groupBy(bases, ([, base]) => base)) {
    await history.restore(base, Object.fromEntries(entries.map(([file]) => [file, expected[file]])));
  }
  if (item.drafts) Object.assign(item.drafts, await history.versions(files));
}

export function partRetry(root: string, history: TaskHistory, selected: Execution, target?: string) {
  const section = selected.dir.split('/')[0];
  const pending = selected.state === 'pending';
  const listed = !!target && selected.units.some(unit => unit.targets?.includes(target));
  const inBranch = (id: string) => !target || id === target || id.startsWith(target + '/');
  function units(item: Execution): Member[] {
    if (!target || item !== selected) return [];
    const parents = new Set(item.outputs?.flatMap(file => {
      const id = shapeId(item, file);
      return id ? [parentGroupId(id)] : [];
    }));
    const id = layerTaskName(isSplit(item) ? 'children' : 'outline', groupDepth(target),
      parents.size > 1 ? parentGroupId(target) : undefined);
    const planned = pending ? structuredClone(item.units) : [];
    const batch = planned.find(unit => unit.id === id);
    if (batch) batch.targets = [...batch.targets ?? [], target];
    else planned.push({ id, state: 'pending', targets: [target] });
    return planned;
  }
  async function drafts(item: Execution) {
    if (!target || item.state === 'completed' || !isOutline(item)) return;
    const retained = (item.outputs ?? []).filter(file => {
      const id = shapeId(item, file);
      return id && !inBranch(id) && (item.drafts?.[file] !== undefined || item.units.some(unit => unit.targets?.includes(id)));
    });
    if (!retained.length) return;
    const versions = await history.versions(retained);
    for (const file of retained) if (item.drafts?.[file] !== undefined) versions[file] = item.drafts[file];
    return versions;
  }
  return {
    queued: pending && (!selected.units.length || listed),
    async accepts(retry: boolean) {
      if (!target || listed) return true;
      if (!retry) return false;
      const source = pending ? await readExecution(root, selected.retryOf!) : selected;
      return deliveredMember(history, source, target);
    },
    async retryInPlace(executions: Record<string, string>) {
      if (pending || selected.state === 'completed') return false;
      if (isOutline(selected) && selected.units.some(unit =>
        unit.state !== 'completed' && unit.state !== 'skipped' && unit.targets?.length)) {
        await retryOutlines(root, selected, history, executions, target);
        return true;
      }
      // A missing split has no file of its own to withdraw. Retrying its
      // request must not undo other splits already submitted in this turn.
      if (isSplit(selected) && target) {
        const tree = await readJson(join(root, paths(selected).groups));
        return !!tree && walkGroups(normalizeGroups(tree.groups)).some(({ group }) =>
          group.id === target && group.steps.children.status === 'pending');
      }
      return false;
    },
    async plan(item: Execution, outputs: string[]) {
      if (!isOutline(item) && !isSplit(item)) return;
      const files = outputs.filter(file => {
        // Pending steps have no edits of their own. A scoped retry can
        // still leave sibling outlines, or extend its own split request.
        if (isSplit(item)) return item.state !== 'pending' || item === selected;
        const id = shapeId(item, file);
        if (!id) return item.state !== 'pending' && !(target && item === selected && item.state !== 'completed');
        return !item.dir.startsWith(section + '/') || inBranch(id);
      });
      if (item.state === 'pending' && item !== selected && !files.length && !item.units.length) return;
      return { bases: await restoreBases(root, history, item, files), units: units(item), drafts: await drafts(item) };
    },
  };
}

// Only the producer can reuse a note or split. The restore commit contains
// the exact opening document, never a synthesized mix of two trees.
export async function reuseLayer(store: GroupStore, depth: number) {
  const current = activeExecution.getStore();
  if (!current) return;
  const { root, execution } = current;
  if (!execution.retryOf || execution.units.some(unit => unit.assignment)) return;
  const prior = await readExecution(root, execution.retryOf);
  if (prior.state !== 'completed') return;
  const dispatch = steps.getStore();
  const history = dispatch?.history ?? await historyReader.open(root);
  const splitting = isSplit(execution);
  const ids = walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth).map(({ group }) => group.id);
  const todo = (item: Execution) => new Set(item.units.flatMap(unit => unit.targets ?? []));
  let retained: string[];
  if (splitting && execution.units.length) {
    const requested = todo(execution);
    retained = ids.filter(id => !requested.has(id));
  } else {
    let draw = execution;
    if (splitting) {
      // A whole-layer split retry must not reuse a previous split. For a
      // dependent split, only outlines carried into this layer are reusable.
      if (await history.find(execution.executionId, execution.dir, 'Restore-Id')) return;
      const run = dispatch?.run ?? await readRun(root);
      const key = [execution.dir.split('/')[0], partSteps.outline, layerItem(depth)].join('/');
      const drawId = run?.executions?.[key];
      if (!drawId) return;
      draw = await readExecution(root, drawId);
    }
    if (!draw.retryOf) return;
    const svg = (id: string) => paths(draw).parts + '/' + id + '.svg';
    const opening = await history.tree(draw.baseCommit, ids.map(svg), false);
    const requested = todo(draw);
    retained = ids.filter(id => !requested.has(id) && opening.has(svg(id)));
  }
  if (!retained.length) return;
  const previous = await deliveredGroups(history, prior);
  await store.update(document => {
    for (const { group } of walkGroups(document.groups)) {
      if (!retained.includes(group.id)) continue;
      const source = previous.get(group.id);
      if (!source) continue;
      if (!splitting) {
        if (group.steps.outline.status === 'completed' && source.note !== undefined) group.note = source.note;
      } else if (group.steps.children.status !== 'completed' && source.steps.children.status === 'completed') {
        group.groups = source.groups;
        group.splitReason = source.splitReason;
        group.steps.children = source.steps.children;
      }
    }
  });
  return true;
}
