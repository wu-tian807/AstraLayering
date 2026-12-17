import { POSE_AXES, STANDARD_PARAM_IDS } from '../deformer/parameter-catalog.js';
import type { PhysicsGroupDef, StepSnapshot } from '../deformer/types.js';

/** 所有头身动态驱动输入参数（由 body-drives 预置，普通步骤不视为可自由改写的本地物理通道）。 */
export const POSE_DRIVER_PARAM_IDS: ReadonlySet<string> = new Set(
  Object.values(POSE_AXES).flatMap(group => Object.values(group).flatMap(axis => axis.driver ? [axis.driver] : [])),
);

/** 归一化本地关键形名，使 "head-physics" 与 "forms/head-physics.json" 等价匹配；跨步骤路径保持原样。 */
export function normalizeFormKey(source: string): string {
  const normalized = source.replace(/\\/g, '/');
  return normalized.startsWith('forms/') && normalized.endsWith('.json') && normalized.indexOf('/', 6) === -1
    ? normalized.slice(6, -5)
    : normalized;
}

/** 判断某关键形 source 是否在当前步骤允许写入的静态白名单中（未配置白名单时不限制）。 */
export function isWritableForm(writableForms: readonly string[] | undefined, source: string): boolean {
  if (writableForms === undefined) return true;
  const key = normalizeFormKey(source);
  return writableForms.some(entry => normalizeFormKey(entry) === key);
}

/** 收集被“非本步可写关键形”、vtube 或 expressions 静态引用的外部受保护参数。 */
export function externalReferencedParams(
  snapshot: StepSnapshot,
  writableForms: readonly string[] | undefined,
): Set<string> {
  const referenced = new Set<string>();
  for (const binding of snapshot.parameters.bindings) {
    if (isWritableForm(writableForms, binding.source)) continue;
    for (const axis of binding.axes) referenced.add(axis.parameterId);
    for (const constraint of binding.constraints ?? []) referenced.add(constraint.parameterId);
  }
  for (const setting of snapshot.vtube?.ParameterSettings ?? []) {
    referenced.add(setting.OutputLive2D);
  }
  for (const exp of snapshot.expressionDocs?.values() ?? []) {
    for (const param of exp.Parameters) referenced.add(param.Id);
  }
  return referenced;
}

/** 判断参数在静态单快照规则下是否归属外部/受保护资产（不依赖任何上游历史对比）。 */
export function isProtectedParameter(
  snapshot: StepSnapshot,
  paramId: string,
  writableForms: readonly string[] | undefined,
  editableParameters?: readonly string[],
): boolean {
  if (editableParameters !== undefined) return !editableParameters.includes(paramId);
  if (STANDARD_PARAM_IDS.has(paramId) || POSE_DRIVER_PARAM_IDS.has(paramId)) return true;
  return externalReferencedParams(snapshot, writableForms).has(paramId);
}

/**
 * 仅依据当前快照的绑定归属与标准姿势轴，静态区分“已有外部物理组”与“本步可写容器归属的本地物理组”。
 * 不依赖任何上游步骤快照对比。
 */
export function classifyPhysicsGroups(
  snapshot: StepSnapshot,
  writableForm: string,
): { existingGroupIds: string[]; localGroupIds: string[]; readOnlyForms: string[] } {
  const writableKey = normalizeFormKey(writableForm);
  const groups = snapshot.physics?.groups ?? [];
  const bindingSourcesByParam = new Map<string, Set<string>>();
  for (const binding of snapshot.parameters.bindings) {
    for (const axis of binding.axes) {
      let set = bindingSourcesByParam.get(axis.parameterId);
      if (!set) {
        set = new Set<string>();
        bindingSourcesByParam.set(axis.parameterId, set);
      }
      set.add(binding.source);
    }
  }
  const existingGroupIds: string[] = [];
  const localGroupIds: string[] = [];
  const readOnlyForms = new Set<string>();
  for (const group of groups) {
    const isExternal = group.outputs.some(output => {
      if (STANDARD_PARAM_IDS.has(output.param) || POSE_DRIVER_PARAM_IDS.has(output.param)) return true;
      const sources = bindingSourcesByParam.get(output.param);
      if (!sources?.size) return false;
      let external = false;
      for (const source of sources) {
        if (normalizeFormKey(source) !== writableKey) {
          external = true;
          readOnlyForms.add(source);
        }
      }
      return external;
    });
    if (isExternal) existingGroupIds.push(group.id);
    else localGroupIds.push(group.id);
  }
  return { existingGroupIds, localGroupIds, readOnlyForms: [...readOnlyForms] };
}

/** 判断物理组是否为头身姿势驱动组（输入来自 POSE_DRIVER_PARAM_IDS）。 */
export function isPoseDriveGroup(group: PhysicsGroupDef): boolean {
  return group.inputs.some(input => POSE_DRIVER_PARAM_IDS.has(input.param));
}
