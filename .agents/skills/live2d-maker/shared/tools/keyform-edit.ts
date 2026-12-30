import { constants } from 'node:buffer';
import { combineLocalGeometry, densityLookup, insertion, insertSlice, interpolatePose, removeSlice, resolveGroup } from '../deformer/mutate.js';
import { blendAxis, objectTables, poseNames } from '../deformer/parameter-catalog.js';
import { gridSize } from '../deformer/parameter-grid.ts';
import type { BindingAxis, KeyformGrid, NodePoseForm, ObjectSnapshot, StepSnapshot } from '../deformer/types.js';
import { latticeIssue, own } from './rig-form-state.ts';

export type Synthesis = {
  op: 'synthesize_corners'; reference?: 'default' | 'center'; overwriteSlots?: string[];
};
export type KeyEdit = { op: 'insert_key' | 'remove_key' | 'move_key'; parameterId: string; value: number; to?: number };

// Work on one private copy per transaction. Shared pose names remain shared
// across objects. Isolate only aliases of the same object's geometry.
function ordinary(snapshot: ObjectSnapshot, id: string) {
  const grid = own(snapshot.parameters.objects, id)?.grid;
  if (!grid) throw Error(id + ' 没有普通参数关键形表');
  return grid;
}

function poseWriter(snapshot: ObjectSnapshot, id: string, source: string) {
  const { poses } = resolveGroup(snapshot.forms, source);
  const read = (name: string) => own(own(poses, name), id);
  let serial = 0;
  function add(form?: NodePoseForm) {
    let name: string;
    do { name = id + '_pose_' + (++serial); } while (Object.hasOwn(poses, name));
    poses[name] = form ? { [id]: form } : {};
    return name;
  }
  return { poses, read, add };
}

function writableGrid(snapshot: ObjectSnapshot, id: string, grid: KeyformGrid) {
  const { poses, read, add } = poseWriter(snapshot, id, grid.source);
  const references = new Map<string, number>();
  for (const table of objectTables(snapshot.parameters.objects[id])) {
    if (resolveGroup(snapshot.forms, table.source).poses !== poses) continue;
    for (const name of poseNames(table)) references.set(name, (references.get(name) ?? 0) + 1);
  }
  function isolate(slot: string) {
    const old = grid.keyforms[slot];
    if (old === 'rest' || references.get(old)! > 1) grid.keyforms[slot] = add(read(old));
    return grid.keyforms[slot];
  }
  return { poses, read, isolate };
}

export function editKeyform(state: StepSnapshot, id: string, source: string, params: Record<string, number>) {
  if (state.parameters.version !== 2) throw Error('v1 工程请使用姿势名');
  const snapshot = { ...state, parameters: state.parameters };
  const grid = ordinary(snapshot, id);
  if (resolveGroup(snapshot.forms, source) !== resolveGroup(snapshot.forms, grid.source)) throw Error(id + ' 的 source 不匹配');
  const slot = grid.axes.map(axis => {
    const index = axis.keys.indexOf(params[axis.parameterId]);
    if (index < 0) throw Error(id + ' 需要已有键值 ' + axis.parameterId + ' ∈ [' + axis.keys.join(', ') + ']');
    return index;
  }).join(',');
  const previousPose = grid.keyforms[slot];
  return { slot, previousPose, pose: writableGrid(snapshot, id, grid).isolate(slot) };
}

export function expandAxis(snapshot: ObjectSnapshot, id: string, input: BindingAxis) {
  const grid = ordinary(snapshot, id);
  const axis = { outOfRange: 'clamp' as const, ...input };
  const size = gridSize([...grid.axes, axis]);
  if (size * (7 + 2 * grid.axes.length) > constants.MAX_STRING_LENGTH) {
    throw Error(id + ' 扩维后至少 ' + size + ' 个交点，超过单个参数文件容量。可将共同运动分到父级');
  }
  const spec = snapshot.parameters.parameters.find(p => p.id === axis.parameterId);
  if (spec?.kind !== 'ordinary' || !axis.keys.includes(spec.default)) throw Error('新增普通轴必须包含默认键 ' + axis.parameterId);
  if (axis.outOfRange === 'disable' && (axis.keys[0] > spec.min || axis.keys.at(-1)! < spec.max)) {
    throw Error('扩维须保留原动作，请覆盖参数范围或用 clamp');
  }
  const keyforms: Record<string, string> = {};
  for (const [slot, pose] of Object.entries(grid.keyforms)) {
    for (let i = 0; i < axis.keys.length; i++) keyforms[slot + ',' + i] = pose;
  }
  grid.axes.push(axis);
  grid.keyforms = keyforms;
  if (grid.axes.length !== 2 || grid.axes.some(a => a.interpolation === 'step')) return;
  const [x, y] = referenceKeys(snapshot, grid);
  if (x.index < 0) return;
  // Distinguish a newly blank slot from an intentional rest, including a one-sided axis.
  const writer = poseWriter(snapshot, id, grid.source);
  for (const { slot, name } of offAxis(grid, x.index, y.index)) {
    if (name === 'rest') keyforms[slot] = writer.add();
  }
}

export function editKey(snapshot: ObjectSnapshot, id: string, op: KeyEdit) {
  const { parameterId, value, to } = op;
  const object = own(snapshot.parameters.objects, id);
  const table = own(object?.blendShapes, parameterId) ?? object?.grid;
  const i = table && 'axes' in table ? table.axes.findIndex(a => a.parameterId === parameterId) : -1;
  if (!table || ('axes' in table && i < 0)) throw Error(id + ' 找不到指定轴 ' + parameterId);
  if (op.op !== 'move_key' && to !== undefined) throw Error('只有 move_key 接受 to');
  if ('deltas' in table && (value === 0 || to === 0)) throw Error('BlendShape 的零点固定为原形');
  const axis = 'axes' in table ? table.axes[i] : blendAxis(parameterId, table);
  if (op.op === 'insert_key') {
    const spec = snapshot.parameters.parameters.find(p => p.id === parameterId);
    if (!spec) throw Error('未声明参数 ' + parameterId);
    const at = insertion(axis, value, spec);
    const { read, add } = poseWriter(snapshot, id, table.source);
    const density = densityLookup(snapshot);
    const makePose = (left: string, right: string) => add(at.t === 0 || left === right ? read(left)
      : interpolatePose(snapshot, id, read(left) ?? {}, read(right) ?? {}, at.t, density));
    if ('deltas' in table) {
      const poses = new Map(table.deltas.map(d => [d.value, d.pose]));
      const pose = makePose(poses.get(axis.keys[at.lo]) ?? 'rest', poses.get(axis.keys[at.hi]) ?? 'rest');
      table.deltas.push({ value, pose });
      table.deltas.sort((a, b) => a.value - b.value);
    } else {
      const { axes, keyforms } = insertSlice(table, i, at, makePose);
      table.axes = axes;
      table.keyforms = keyforms;
    }
    return;
  }
  const index = 'deltas' in table ? table.deltas.findIndex(d => d.value === value) : axis.keys.indexOf(value);
  if (index < 0) throw Error('找不到键值 ' + value);
  if (op.op === 'move_key') {
    if (to === undefined || !Number.isFinite(to)) throw Error('move_key 需要目标键值 to');
    if ('deltas' in table) table.deltas[index].value = to;
    else axis.keys[index] = to;
    return;
  }
  const names = new Set(poseNames(table));
  if ('deltas' in table) table.deltas.splice(index, 1);
  else {
    const { axes, keyforms } = removeSlice(table, i, index);
    table.axes = axes;
    table.keyforms = keyforms;
  }
  for (const name of poseNames(table)) names.delete(name);
  return { source: table.source, target: id, names: [...names] };
}

function geometry(form?: NodePoseForm) {
  return !!(form?.points || form?.rotation);
}

function referenceKeys(snapshot: StepSnapshot, b: KeyformGrid, reference: Synthesis['reference'] = 'default') {
  return b.axes.map(axis => {
    const spec = snapshot.parameters.parameters.find(p => p.id === axis.parameterId)!;
    const value = reference === 'center' ? (spec.min + spec.max) / 2 : spec.default;
    return { id: spec.id, value, index: axis.keys.indexOf(value) };
  });
}

function* offAxis(b: KeyformGrid, x0: number, y0: number) {
  for (const [slot, name] of Object.entries(b.keyforms)) {
    const [i, j] = slot.split(',').map(Number);
    if (i === x0 || j === y0) continue;
    const horizontal = b.keyforms[i + ',' + y0], vertical = b.keyforms[x0 + ',' + j];
    yield { slot, name, horizontal, vertical, inherited: name === horizontal || name === vertical };
  }
}

// Reusing a slice or keeping an explicit rest can be intentional. Report
// structural facts only, without judging quality or blocking delivery.
export function cornerCoverage(snapshot: StepSnapshot, ids: Iterable<string>) {
  if (snapshot.parameters.version !== 2) return {};
  const coverage = [];
  for (const targetId of ids) {
    const grid = own(snapshot.parameters.objects, targetId)?.grid;
    if (!grid || grid.axes.length !== 2 || grid.axes.some(a => a.interpolation === 'step')) continue;
    const [x, y] = referenceKeys(snapshot, grid);
    if (x.index < 0 || y.index < 0) {
      coverage.push({ targetId, missingReference: [x, y].filter(a => a.index < 0).map(a => a.id) });
      continue;
    }
    const { poses } = resolveGroup(snapshot.forms, grid.source);
    const counts = { targetId, offAxis: 0, rest: 0, reused: 0, empty: 0 };
    for (const { name, inherited } of offAxis(grid, x.index, y.index)) {
      counts.offAxis++;
      if (name === 'rest') counts.rest++;
      else if (inherited) counts.reused++;
      else if (!own(own(poses, name), targetId)) counts.empty++;
    }
    coverage.push(counts);
  }
  return coverage.length ? { cornerCoverage: coverage } : {};
}

// Preserve explicit rest, corrections and unrelated channels unless selected.
export function synthesizeCorners(snapshot: ObjectSnapshot, id: string, op: Synthesis, floors?: ReadonlyMap<string, number>) {
  const grid = ordinary(snapshot, id);
  if (grid.axes.length !== 2 || grid.axes.some(a => a.interpolation === 'step')) throw Error(id + ' 需要两条连续轴');
  const [x0, y0] = referenceKeys(snapshot, grid, op.reference).map(({ id, value, index }) => {
    if (index < 0) throw Error(id + ' 缺少基准键 ' + value + '，可先插键保留已有形状');
    return index;
  });
  const { poses, read, isolate } = writableGrid(snapshot, id, grid);
  const base = read(grid.keyforms[x0 + ',' + y0]);
  const overwrite = op.overwriteSlots && new Set(op.overwriteSlots);
  const updated: string[] = [];
  const issues: string[] = [];
  const meshDensity = densityLookup(snapshot);
  for (const { slot, name, horizontal, vertical, inherited } of offAxis(grid, x0, y0)) {
    const previous = read(name);
    if (overwrite ? !overwrite.delete(slot) : name === 'rest' || (!inherited && geometry(previous))) continue;
    const x = read(horizontal), y = read(vertical);
    if (!geometry(x) && !geometry(y) && !geometry(base)) continue;
    const form = { ...previous, ...combineLocalGeometry(snapshot, id, x ?? {}, y ?? {}, base ?? {}, meshDensity) };
    const issue = latticeIssue(snapshot, id, form, floors?.get(id));
    if (issue) {
      const indices = slot.split(',').map(Number);
      const values = grid.axes.map((axis, i) => axis.parameterId + '=' + axis.keys[indices[i]]);
      issues.push(id + '[' + slot + '] ' + values.join(', ') + ' — ' + issue);
      continue;
    }
    const pose = isolate(slot);
    poses[pose] = { ...poses[pose], [id]: form };
    updated.push(slot);
  }
  if (overwrite?.size) throw Error('仅可覆盖离轴交点 ' + [...overwrite].join(' / '));
  if (issues.length) throw Error('合成的网格未通过检查，本批未写入。\n' + issues.join('\n'));
  return updated;
}
