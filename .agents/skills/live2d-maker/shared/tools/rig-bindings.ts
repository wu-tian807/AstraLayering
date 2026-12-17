import { resolveGroup } from '../deformer/mutate.js';
import type { ParameterBinding, StepSnapshot } from '../deformer/types.js';
import { layerPaths } from './rig-context.ts';

export type BindingSummary = {
  id: string;
  source: string;
  mode: ParameterBinding['mode'];
  axes: string[];
  shape: number[];
  constraints?: string[];
  keyforms: number;
};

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

/** 构造一条绑定的紧凑原生摘要；constraints 独立列出，不计入 axes 网格维度 shape。 */
export function summarizeBinding(binding: ParameterBinding): BindingSummary {
  const constraints = binding.constraints?.length
    ? [...new Set(binding.constraints.map(item => item.parameterId))]
    : undefined;
  return {
    id: binding.id,
    source: binding.source,
    mode: binding.mode,
    axes: binding.axes.map(axis => axis.parameterId),
    shape: binding.axes.map(axis => axis.keys.length),
    ...(constraints ? { constraints } : {}),
    keyforms: Object.keys(binding.keyforms).length,
  };
}
