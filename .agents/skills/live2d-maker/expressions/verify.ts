import {
  assertExpressionsContract, bindingAuthored, buildExpressionCatalog,
  expressionBindingPlans, expressionFormGroups, expressionParameterSpecs, requiredBindings, validateExpressionCatalog,
  type ExpressionDiagnostic, type ExpressionCatalog,
} from '../shared/expressions.ts';
import { facialTongueLayers } from '../shared/facial-rig.ts';
import { expressionFormGroup } from '../shared/expressions.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';

/** 一步表情制作的验收结果，写入 validation.json。 */
export type ExpressionsReport = {
  version: 1;
  stage: 'binding' | 'expressions' | 'all';
  expressions?: { total: number; available: number; unavailable: string[] };
  diagnostics: ExpressionDiagnostic[];
};

/**
 * 绑定步骤的验收：契约未改写，且全部绑定与必需姿势都已实际制作。
 * 缺失任何参考表情姿势都会阻断。
 * @param snapshot step03 的累计快照
 */
export function verifyBindingStep(snapshot: StepSnapshot): ExpressionsReport {
  assertExpressionsContract(snapshot);
  const diagnostics: ExpressionDiagnostic[] = [];
  // 舌层形变和闭口收回由五官阶段负责，表情阶段出现舌层改写即阻断。
  const tongues = facialTongueLayers(snapshot.layers);
  const tongueIds = new Set([tongues.source?.uuid, tongues.outer?.uuid].filter(Boolean) as string[]);
  for (const source of Object.values(expressionFormGroups)) {
    let poses: Record<string, Record<string, { points?: unknown[]; visible?: boolean; opacity?: number; drawOrder?: number }>> = {};
    try { poses = expressionFormGroup(snapshot.forms, source).poses as typeof poses; } catch { /* 缺失组按空处理 */ }
    for (const [pose, targets] of Object.entries(poses)) {
      for (const [id, patch] of Object.entries(targets)) {
        if (!tongueIds.has(id)) continue;
        if (patch.points?.length || patch.visible !== undefined || patch.opacity !== undefined || patch.drawOrder !== undefined) {
          diagnostics.push({ severity: 'error', code: 'TONGUE_DEFORMATION_DUPLICATED', objectId: id,
            message: `表情姿势 ${pose} 不能改写舌层；吐舌由五官 ParamTongue 联合关键形控制` });
        }
      }
    }
  }
  let wet: Record<string, { visible?: boolean; opacity?: number }> = {};
  try { wet = expressionFormGroup(snapshot.forms, 'expression-eye-style').poses['eye-style-comic-tear'] ?? {}; } catch { /* 缺失组按空处理 */ }
  for (const [id, patch] of Object.entries(wet)) {
    if (patch.visible === false || patch.opacity === 0) {
      diagnostics.push({ severity: 'error', code: 'TEARS_HIDE_EYES', objectId: id,
        message: '泪目需要保留原眼，只叠加泪光与泪珠，不可隐藏原有部件' });
    }
  }
  for (const [id, poses] of Object.entries(requiredBindings)) {
    const plan = snapshot.parameters.bindings.find(binding => binding.id === id);
    if (!plan) {
      diagnostics.push({ severity: 'error', code: 'MISSING_BINDING', message: '缺少表情绑定：' + id, objectId: id });
      continue;
    }
    if (!bindingAuthored(snapshot, {
      ...minimalBindingPlan(id), requiredPoses: poses,
    })) {
      diagnostics.push({ severity: 'error', code: 'REQUIRED_ASSET_MISSING',
        message: `缺少 ${id} 的必需姿势：${poses.join(' / ')}`, objectId: id });
    }
  }
  return { version: 1, stage: 'binding', diagnostics };
}

/** 由共享契约取出一条绑定的完整定义。 */
function minimalBindingPlan(id: string) {
  const plan = expressionBindingPlans.find(item => item.id === id);
  if (!plan) throw Error('最小验收绑定未登记：' + id);
  return plan;
}

/**
 * 汇总表情差分的验收结果。
 * @param snapshot 最终累计快照
 * @param catalog 表情目录
 */
export function verifyExpressions(snapshot: StepSnapshot, catalog: ExpressionCatalog): ExpressionsReport {
  const diagnostics = validateExpressionCatalog(snapshot, catalog);
  const unavailableExpressions = catalog.presets.filter(item => !item.available).map(item => item.id);
  for (const id of unavailableExpressions) {
    const preset = catalog.presets.find(item => item.id === id);
    diagnostics.push({ severity: 'warning', code: 'EXPRESSION_UNAVAILABLE',
      message: `表情 ${preset?.label ?? id} 未导出：${(preset?.missing ?? []).join('、')}`, objectId: id });
  }
  return {
    version: 1,
    stage: 'all',
    expressions: { total: catalog.presets.length, available: catalog.presets.length - unavailableExpressions.length, unavailable: unavailableExpressions },
    diagnostics,
  };
}

/** 生成表情差分目录，供写盘和验收共用。 */
export function buildCatalogs(snapshot: StepSnapshot) {
  const expressions = buildExpressionCatalog(snapshot);
  return { expressions };
}

/**
 * 合并 VTube Studio 参数设置，保留已有映射和用户按键。
 * 只为尚未输出的参数补默认映射；同一输出已有不同输入时报告冲突。
 * @param document 上游 vtube.json
 * @param parameterIds 本 section 新增参数
 * @returns 合并后的文档与冲突列表
 */
export function mergeVTubeParameters(document: Record<string, unknown> | undefined,
  parameterIds: Iterable<string>): { document: Record<string, unknown>; conflicts: string[] } {
  const base = document && typeof document === 'object' ? structuredClone(document) : { Version: '1.0', ParameterSettings: [] };
  const settings = Array.isArray(base.ParameterSettings) ? base.ParameterSettings as Record<string, unknown>[] : [];
  const conflicts: string[] = [];
  for (const id of parameterIds) {
    const existing = settings.find(setting => setting.OutputLive2D === id);
    if (existing) {
      if (existing.Input !== id) conflicts.push(`${id} 已映射到输入 ${String(existing.Input)}，保留原映射`);
      continue;
    }
    const { min, max } = expressionParameterSpecs.find(spec => spec.id === id) ?? { min: 0, max: 1 };
    settings.push({
      Name: id, Input: id, OutputLive2D: id, InputRangeLower: min, InputRangeUpper: max,
      OutputRangeLower: min, OutputRangeUpper: max, ClampInput: true, ClampOutput: true, Smoothing: 2,
    });
  }
  return { document: { ...base, ParameterSettings: settings }, conflicts };
}
