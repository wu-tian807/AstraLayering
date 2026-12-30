import { resolveGroup } from '../deformer/mutate.js';
import { completeAxisKeys, gridSize } from '../deformer/parameter-grid.ts';
import type { ParameterBinding, StepSnapshot } from '../deformer/types.js';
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
  const seen = new Set<string>();
  const result: string[] = [];
  for (const axis of binding.axes) {
    if (!seen.has(axis.parameterId)) { seen.add(axis.parameterId); result.push(axis.parameterId); }
  }
  for (const constraint of binding.constraints ?? []) {
    if (!seen.has(constraint.parameterId)) { seen.add(constraint.parameterId); result.push(constraint.parameterId); }
  }
  return result;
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
export function bindingTargetsByNode(snapshot: StepSnapshot): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const binding of snapshot.parameters.bindings) {
    for (const id of bindingTargetIds(snapshot, binding)) {
      const set = map.get(id) ?? new Set<string>();
      set.add(binding.id);
      map.set(id, set);
    }
  }
  return map;
}

/** Use the project's authoring vocabulary for receipts and catalog pointers. */
export function summarizeBindings(bindings: readonly ParameterBinding[], version: 1 | 2, compact = false) {
  const pointer = (b: ParameterBinding) => ({ id: b.id, ...(!compact && { source: b.source }) });
  const controls = (b: ParameterBinding) => b.constraints?.length
    ? { constraints: [...new Set(b.constraints.map(c => c.parameterId))] } : {};
  const grid = (b: ParameterBinding) => ({
    ...pointer(b), axes: b.axes.map(a => a.parameterId), shape: b.axes.map(a => a.keys.length),
    ...(!compact && { keyforms: Object.keys(b.keyforms).length }),
  });
  if (version === 1) return { bindings: bindings.map(b => ({ ...grid(b), mode: b.mode, ...controls(b) })) };
  return {
    grids: bindings.filter(b => b.mode === 'primary').map(grid),
    blendShapes: bindings.filter(b => b.mode === 'blend').map(b => ({
      ...pointer(b), parameterId: b.axes[0].parameterId, deltas: b.axes[0].keys.length - 1, ...controls(b),
    })),
  };
}

/** Count local and inherited axes separately. Flattening is a comparison,
 * not a prediction that the exporter will actually bake this hierarchy. */
export function bindingCosts(snapshot: StepSnapshot, ids: Iterable<string>) {
  if (snapshot.parameters.version !== 2) return undefined;
  const index = bindingTargetsByNode(snapshot);
  const specs = new Map(snapshot.parameters.parameters.map(p => [p.id, p]));
  const bindings = new Map(snapshot.parameters.bindings.map(b => [b.id, b]));
  const parents = new Map(snapshot.deformers.deformers.map(d => [d.id, d.parent]));
  for (const [id, parent] of Object.entries(snapshot.deformers.parents ?? {})) parents.set(id, parent);
  function table(nodes: string[]) {
    const byId = new Map<string, { keys: Set<number>; disable: boolean }>();
    for (const node of nodes) for (const id of index.get(node) ?? []) {
      for (const axis of bindings.get(id)!.axes) {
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
    return { targetId, direct: table([targetId]), inheritedFrom: ancestors.filter(id => index.has(id)),
      flattened: table([targetId, ...ancestors]) };
  });
}
