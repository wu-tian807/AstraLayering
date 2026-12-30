import { constants } from 'node:buffer';
import { combineLocalGeometry, densityLookup, expandBindingAxis, resolveGroup } from '../deformer/mutate.js';
import { gridSize } from '../deformer/parameter-grid.ts';
import type { BindingAxis, NodePoseForm, ParameterBinding, StepSnapshot } from '../deformer/types.js';
import { latticeIssue, own, withGroup } from './rig-form-state.ts';

export type Expansion = { op: 'expand_axis'; id: string; axis: BindingAxis; targetIds?: string[]; newId?: string };
export type Synthesis = {
  op: 'synthesize_corners'; id: string; targetIds?: string[]; reference?: 'default' | 'center'; overwriteSlots?: string[];
};

function ordinary(snapshot: StepSnapshot, id: string) {
  const b = snapshot.parameters.bindings.find(item => item.id === id);
  if (snapshot.parameters.version !== 2 || b?.mode !== 'primary') throw Error(id + ' 需要 v2 普通参数绑定');
  return b;
}

function replace(snapshot: StepSnapshot, b: ParameterBinding, next: ParameterBinding[]) {
  return { ...snapshot, parameters: { ...snapshot.parameters,
    bindings: snapshot.parameters.bindings.flatMap(item => item === b ? next : [item]) } };
}

// Count references across all bindings of this group, including file aliases.
// An edited slot gets its own pose only when needed. Other slots retain their IDs.
function writableGrid(snapshot: StepSnapshot, b: ParameterBinding) {
  const group = resolveGroup(snapshot.forms, b.source);
  const poses = { ...group.poses }, keyforms = { ...b.keyforms };
  const references = new Map<string, number>();
  for (const item of snapshot.parameters.bindings) {
    if (resolveGroup(snapshot.forms, item.source) !== group) continue;
    for (const name of Object.values(item.keyforms)) references.set(name, (references.get(name) ?? 0) + 1);
  }
  let serial = 0;
  function add(nodes: Record<string, NodePoseForm>) {
    let name: string;
    do { name = b.id + '_pose_' + (++serial); } while (Object.hasOwn(poses, name));
    poses[name] = nodes;
    return name;
  }
  function isolate(slot: string) {
    const old = keyforms[slot];
    if (!old) throw Error('无效交点 ' + slot);
    const nodes = { ...own(poses, old) };
    if (old === 'rest' || (references.get(old) ?? 0) > 1) keyforms[slot] = add(nodes);
    else poses[old] = nodes;
    return nodes;
  }
  function finish(bindings: ParameterBinding[] = [{ ...b, keyforms }]) {
    return withGroup(replace(snapshot, b, bindings), b.source, group, { ...group, poses });
  }
  return { group, keyforms, poses, references, add, isolate, finish };
}

export function editKeyform(snapshot: StepSnapshot, id: string, source: string, params: Record<string, number>) {
  const b = ordinary(snapshot, id);
  if (resolveGroup(snapshot.forms, source) !== resolveGroup(snapshot.forms, b.source)) throw Error(id + ' 的 source 不匹配');
  const slot = b.axes.map(axis => {
    const index = axis.keys.indexOf(params[axis.parameterId]);
    if (index < 0) throw Error(id + ' 需要已有键值 ' + axis.parameterId + ' ∈ [' + axis.keys.join(', ') + ']');
    return index;
  }).join(',');
  const grid = writableGrid(snapshot, b);
  grid.isolate(slot);
  return { snapshot: grid.finish(), pose: grid.keyforms[slot], slot, previousPose: b.keyforms[slot] };
}

export function expandAxis(snapshot: StepSnapshot, op: Expansion) {
  let b = ordinary(snapshot, op.id);
  const axis = { outOfRange: 'clamp' as const, ...op.axis };
  const size = gridSize([...b.axes, axis]);
  // The shortest serialized entry is "0,0":"x". Check before allocating aliases.
  if (size * (7 + 2 * b.axes.length) > constants.MAX_STRING_LENGTH) {
    throw Error(b.id + ' 扩维后至少 ' + size + ' 个交点，超过单个参数文件容量。可将共同运动分到父级');
  }
  const spec = snapshot.parameters.parameters.find(p => p.id === axis.parameterId);
  if (spec?.kind !== 'ordinary' || !axis.keys.includes(spec.default)) throw Error('新增普通轴必须包含默认键 ' + axis.parameterId);
  if (axis.outOfRange === 'disable' && (axis.keys[0] > spec.min || axis.keys.at(-1)! < spec.max)) {
    throw Error('扩维须保留原动作，请覆盖参数范围或用 clamp');
  }
  if (op.targetIds || op.newId) {
    if (!op.targetIds?.length || !op.newId || snapshot.parameters.bindings.some(item => item.id === op.newId)) {
      throw Error('局部扩维需要 targetIds 和未被占用的 newId');
    }
    const selected = new Set(op.targetIds), seen = new Set<string>();
    const grid = writableGrid(snapshot, b);
    const split = new Map<string, string>([['rest', 'rest']]);
    const slotsByPose = new Map<string, string[]>();
    for (const [slot, pose] of Object.entries(b.keyforms)) {
      if (pose === 'rest') continue;
      if (!slotsByPose.has(pose)) slotsByPose.set(pose, []);
      slotsByPose.get(pose)!.push(slot);
    }
    for (const [pose, slots] of slotsByPose) {
      const entries = Object.entries(grid.group.poses[pose]);
      const local = entries.filter(([node]) => selected.has(node));
      if (!local.length) { split.set(pose, 'rest'); continue; }
      for (const [node] of local) seen.add(node);
      // A shared pose in a second binding must not lose its targets.
      const remaining = Object.fromEntries(entries.filter(([node]) => !selected.has(node)));
      if (grid.references.get(pose)! > slots.length) {
        const name = grid.add(remaining);
        for (const slot of slots) grid.keyforms[slot] = name;
      } else grid.poses[pose] = remaining;
      split.set(pose, grid.add(Object.fromEntries(local)));
    }
    if (seen.size !== selected.size) throw Error('所选对象不全属于绑定 ' + b.id);
    const local = { ...b, id: op.newId, keyforms: Object.fromEntries(
      Object.entries(b.keyforms).map(([slot, pose]) => [slot, split.get(pose)!])) };
    snapshot = grid.finish([{ ...b, keyforms: grid.keyforms }, local]);
    b = local;
  }
  const expanded = expandBindingAxis(snapshot, b.id, axis);
  if (b.axes.length !== 1 || b.axes[0].interpolation === 'step' || axis.interpolation === 'step') return expanded;
  const joint = ordinary(expanded, b.id);
  const [x, y] = referenceKeys(expanded, joint);
  if (x.index < 0) return expanded;
  // A new off-axis copy of an implicit rest is still blank. Give it an
  // empty editable pose so synthesis can distinguish it from a deliberate
  // rest assigned by an author. Otherwise a one-sided X would erase Y.
  let grid: ReturnType<typeof writableGrid> | undefined;
  for (const { slot, name } of offAxis(joint, x.index, y.index)) {
    if (name !== 'rest') continue;
    grid ??= writableGrid(expanded, joint);
    grid.isolate(slot);
  }
  return grid ? grid.finish() : expanded;
}

function geometry(form?: NodePoseForm) {
  return !!(form?.points || form?.rotation);
}

function referenceKeys(snapshot: StepSnapshot, b: ParameterBinding, reference: Synthesis['reference'] = 'default') {
  return b.axes.map(axis => {
    const spec = snapshot.parameters.parameters.find(p => p.id === axis.parameterId)!;
    const value = reference === 'center' ? (spec.min + spec.max) / 2 : spec.default;
    return { id: spec.id, value, index: axis.keys.indexOf(value) };
  });
}

function* offAxis(b: ParameterBinding, x0: number, y0: number) {
  for (const [slot, name] of Object.entries(b.keyforms)) {
    const [i, j] = slot.split(',').map(Number);
    if (i === x0 || j === y0) continue;
    const horizontal = b.keyforms[i + ',' + y0], vertical = b.keyforms[x0 + ',' + j];
    yield { slot, name, horizontal, vertical, inherited: name === horizontal || name === vertical };
  }
}

// Reusing a slice or keeping an explicit rest can be intentional. Report
// structural facts only, without judging quality or blocking delivery.
export function cornerCoverage(snapshot: StepSnapshot, bindings: ParameterBinding[]) {
  if (snapshot.parameters.version !== 2) return {};
  const coverage = [];
  for (const b of bindings) {
    if (b.mode !== 'primary' || b.axes.length !== 2 || b.axes.some(a => a.interpolation === 'step')) continue;
    const [x, y] = referenceKeys(snapshot, b);
    if (x.index < 0 || y.index < 0) {
      coverage.push({ id: b.id, missingReference: [x, y].filter(a => a.index < 0).map(a => a.id) });
      continue;
    }
    const { poses } = resolveGroup(snapshot.forms, b.source);
    const counts = { id: b.id, offAxis: 0, rest: 0, reused: 0, empty: 0 };
    for (const { name, inherited } of offAxis(b, x.index, y.index)) {
      counts.offAxis++;
      if (name === 'rest') counts.rest++;
      else if (inherited) counts.reused++;
      else if (!Object.keys(own(poses, name) ?? {}).length) counts.empty++;
    }
    coverage.push(counts);
  }
  return coverage.length ? { cornerCoverage: coverage } : {};
}

// Default to filling uninitialized or inherited geometry. Explicit rest, named
// corrections and unrelated channels survive unless that exact slot is selected.
export function synthesizeCorners(snapshot: StepSnapshot, op: Synthesis, floors?: ReadonlyMap<string, number>) {
  const b = ordinary(snapshot, op.id);
  if (b.axes.length !== 2 || b.axes.some(a => a.interpolation === 'step')) throw Error(b.id + ' 需要两条连续轴');
  const [x0, y0] = referenceKeys(snapshot, b, op.reference).map(({ id, value, index }) => {
    if (index < 0) throw Error(id + ' 缺少基准键 ' + value + '，可先插键保留已有形状');
    return index;
  });
  const grid = writableGrid(snapshot, b);
  const read = (name: string) => own(grid.group.poses, name) ?? {};
  const center = read(b.keyforms[x0 + ',' + y0]);
  const overwrite = op.overwriteSlots && new Set(op.overwriteSlots);
  const selected = op.targetIds && new Set(op.targetIds);
  const updated: string[] = [];
  const issues: string[] = [];
  const meshDensity = densityLookup(snapshot);
  for (const { slot, name, horizontal, vertical, inherited } of offAxis(b, x0, y0)) {
    if (overwrite && !overwrite.has(slot)) continue;
    if (overwrite) overwrite.delete(slot);
    else if (name === 'rest') continue;
    const a = read(horizontal), c = read(vertical), current = read(name);
    let dest: Record<string, NodePoseForm> | undefined;
    for (const target of new Set([...Object.keys(a), ...Object.keys(c), ...Object.keys(center)])) {
      if (selected && !selected.has(target)) continue;
      const previous = own(current, target);
      if (!overwrite && !inherited && geometry(previous)) continue;
      const x = own(a, target), y = own(c, target), base = own(center, target);
      if (!geometry(x) && !geometry(y) && !geometry(base)) continue;
      const form = { ...previous, ...combineLocalGeometry(snapshot, target, x ?? {}, y ?? {}, base ?? {}, meshDensity) };
      const issue = latticeIssue(snapshot, target, form, floors?.get(target));
      if (issue) {
        const indices = slot.split(',').map(Number);
        const values = b.axes.map((axis, i) => axis.parameterId + '=' + axis.keys[indices[i]]);
        issues.push(b.id + '[' + slot + '] ' + values.join(', ') + ' — ' + issue);
        continue;
      }
      dest ??= grid.isolate(slot);
      Object.defineProperty(dest, target, { value: form, enumerable: true, configurable: true, writable: true });
    }
    if (dest) updated.push(slot);
  }
  if (overwrite?.size) throw Error('仅可覆盖离轴交点 ' + [...overwrite].join(' / '));
  if (issues.length) throw Error('合成的网格未通过检查，本批未写入。\n' + issues.join('\n'));
  return { snapshot: updated.length ? grid.finish() : snapshot, updated };
}
