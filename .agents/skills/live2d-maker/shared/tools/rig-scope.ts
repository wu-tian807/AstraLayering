import { POSE_AXES } from '../deformer/parameter-catalog.js';
import type { PhysicsGroupDef } from '../deformer/types.js';

/** 所有头身动态驱动输入参数（由 body-drives 预置）。 */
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

/** 判断物理组是否为头身姿势驱动组（输入来自 POSE_DRIVER_PARAM_IDS）。 */
export function isPoseDriveGroup(group: PhysicsGroupDef): boolean {
  return group.inputs.some(input => POSE_DRIVER_PARAM_IDS.has(input.param));
}
