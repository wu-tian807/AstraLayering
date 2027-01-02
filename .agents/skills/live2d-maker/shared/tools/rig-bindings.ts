import { objectAxes } from '../deformer/parameter-catalog.js';
import { completeAxisKeys, gridSize } from '../deformer/parameter-grid.ts';
import type { ObjectForms, ObjectSnapshot } from '../deformer/types.js';
import { layerPaths } from './rig-context.ts';

/** 建立图层 UUID 与变形器 ID 到可读路径的统一映射。 */
export function targetPathMap(snapshot: ObjectSnapshot): Map<string, string> {
  const paths = layerPaths(snapshot);
  for (const deformer of snapshot.deformers.deformers) {
    if (!paths.has(deformer.id)) paths.set(deformer.id, deformer.id);
  }
  return paths;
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
export function parameterTargets(snapshot: ObjectSnapshot) {
  const index = new Map<string, Set<string>>();
  for (const [id, object] of Object.entries(snapshot.parameters.objects)) {
    for (const param of objectParameterIds(object)) {
      if (!index.has(param)) index.set(param, new Set());
      index.get(param)!.add(id);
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
export function bindingCosts(snapshot: ObjectSnapshot, ids: Iterable<string>) {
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
