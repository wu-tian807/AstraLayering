import { objectAxes } from '../deformer/parameter-catalog.js';
import { resolveGroup } from '../deformer/mutate.js';
import { completeAxisKeys, gridSize } from '../deformer/parameter-grid.ts';
import type { LegacyParameters, ObjectForms, ParameterBinding, StepSnapshot } from '../deformer/types.js';
import { layerPaths } from './rig-context.ts';

/** 建立图层 UUID 与变形器 ID 到可读路径的统一映射。 */
export function targetPathMap(snapshot: StepSnapshot): Map<string, string> {
  const paths = layerPaths(snapshot);
  for (const deformer of snapshot.deformers.deformers) {
    if (!paths.has(deformer.id)) paths.set(deformer.id, deformer.id);
  }
  return paths;
}

/** 返回一条绑定依赖的全部参数 ID（含 axes 与 constraints，按出现顺序去重）。 */
export function bindingParameterIds(binding: ParameterBinding): string[] {
  return [...new Set([...binding.axes, ...binding.constraints ?? []].map(a => a.parameterId))];
}

/** 返回一条绑定在非 rest 姿势中实际写入的全部图层/变形器目标 ID。 */
export function bindingTargetIds(snapshot: StepSnapshot, binding: ParameterBinding): string[] {
  let group;
  try { group = resolveGroup(snapshot.forms, binding.source); }
  catch { return []; }
  const targets = new Set<string>();
  for (const poseName of new Set(Object.values(binding.keyforms))) {
    if (poseName === 'rest') continue;
    for (const id of Object.keys(group.poses[poseName] ?? {})) targets.add(id);
  }
  return [...targets];
}

/** 建立每个图层/变形器目标被哪些绑定写入的反查表。 */
export function bindingTargetsByNode(snapshot: StepSnapshot, doc: LegacyParameters): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const binding of doc.bindings) {
    for (const id of bindingTargetIds(snapshot, binding)) {
      const set = map.get(id) ?? new Set<string>();
      set.add(binding.id);
      map.set(id, set);
    }
  }
  return map;
}

export function summarizeBindings(bindings: readonly ParameterBinding[], compact = false) {
  return { bindings: bindings.map(b => ({
    id: b.id, mode: b.mode, axes: b.axes.map(a => a.parameterId), shape: b.axes.map(a => a.keys.length),
    ...(!compact && { source: b.source, keyforms: Object.keys(b.keyforms).length }),
    ...(b.constraints?.length && { constraints: [...new Set(b.constraints.map(c => c.parameterId))] }),
  })) };
}

export function objectParameterIds({ grid, blendShapes }: ObjectForms) {
  const ids = new Set(grid?.axes.map(a => a.parameterId));
  for (const [id, shape] of Object.entries(blendShapes ?? {})) {
    ids.add(id);
    for (const c of shape.constraints ?? []) ids.add(c.parameterId);
  }
  return ids;
}

/** Direct drivers and weight controllers for the parameter and physics inspectors. */
export function parameterTargets(snapshot: StepSnapshot) {
  const doc = snapshot.parameters;
  const index = new Map<string, { bindings: ParameterBinding[]; targetIds: Set<string> }>();
  function entry(id: string) {
    if (!index.has(id)) index.set(id, { bindings: [], targetIds: new Set() });
    return index.get(id)!;
  }
  if (doc.version === 2) {
    for (const [id, object] of Object.entries(doc.objects)) {
      for (const param of objectParameterIds(object)) entry(param).targetIds.add(id);
    }
  } else for (const binding of doc.bindings) {
    const ids = bindingTargetIds(snapshot, binding);
    for (const param of bindingParameterIds(binding)) {
      const use = entry(param);
      use.bindings.push(binding);
      for (const id of ids) use.targetIds.add(id);
    }
  }
  return index;
}

export function summarizeObject({ grid, blendShapes }: ObjectForms) {
  return {
    ...(grid && { grid: { source: grid.source, axes: grid.axes.map(a => a.parameterId), shape: grid.axes.map(a => a.keys.length) } }),
    ...(blendShapes && { blendShapes: Object.fromEntries(Object.entries(blendShapes).map(([id, shape]) => [id, {
      source: shape.source, deltas: shape.deltas.length,
      ...(shape.constraints?.length && { constraints: shape.constraints.map(c => c.parameterId) }),
    }])) }),
  };
}

/** Count local and inherited axes separately. Flattening is a comparison,
 * not a prediction that the exporter will actually bake this hierarchy. */
export function bindingCosts(snapshot: StepSnapshot, ids: Iterable<string>) {
  if (snapshot.parameters.version !== 2) return undefined;
  const { objects } = snapshot.parameters;
  const specs = new Map(snapshot.parameters.parameters.map(p => [p.id, p]));
  const parents = new Map(snapshot.deformers.deformers.map(d => [d.id, d.parent]));
  for (const [id, parent] of Object.entries(snapshot.deformers.parents ?? {})) parents.set(id, parent);
  function table(nodes: string[]) {
    const byId = new Map<string, { keys: Set<number>; disable: boolean }>();
    for (const node of nodes) {
      if (!Object.hasOwn(objects, node)) continue;
      for (const axis of objectAxes(objects[node])) {
        const item = byId.get(axis.parameterId) ?? { keys: new Set<number>(), disable: false };
        item.disable ||= axis.outOfRange !== 'clamp';
        for (const key of axis.keys) item.keys.add(key);
        byId.set(axis.parameterId, item);
      }
    }
    const ordinary = [], blendShapes = [];
    for (const [id, { keys, disable }] of byId) {
      const spec = specs.get(id)!;
      const full = completeAxisKeys(keys, spec.min, spec.default, spec.max, disable);
      if (full.length < 2) continue;
      if (spec.kind === 'blend_shape') blendShapes.push({ id, deltas: full.length - 1 });
      else ordinary.push({ id, keys: full });
    }
    const count = ordinary.length ? gridSize(ordinary) : 0;
    return { ordinary: Object.fromEntries(ordinary.map(a => [a.id, a.keys.length])),
      keyforms: Number.isFinite(count) ? count : 'overflow', blendShapes };
  }
  return Array.from(new Set(ids), targetId => {
    const ancestors: string[] = [];
    for (let parent = parents.get(targetId); parent; parent = parents.get(parent)) ancestors.push(parent);
    return { targetId, direct: table([targetId]), inheritedFrom: ancestors.filter(id => Object.hasOwn(objects, id)),
      flattened: table([targetId, ...ancestors]) };
  });
}
