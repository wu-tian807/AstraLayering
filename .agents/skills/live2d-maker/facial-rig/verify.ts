import { evaluateRig } from '../shared/deformer/evaluate.js';
import { resolveGroup } from '../shared/deformer/mutate.js';
import {
  assertFacialContract, facialBindingsForStage, type FacialBindingPlan, type FacialRigStage,
} from '../shared/facial-rig.ts';
import type { NodePoseForm, StepSnapshot } from '../shared/deformer/types.js';

/** 验收诊断；warning 不阻断，error 由调用方转为检查失败。 */
export type FacialDiagnostic = { severity: 'info' | 'warning'; code: string; message: string; objectId?: string };

/** 单条绑定的制作与效果记录。 */
export type FacialBindingReport = {
  id: string;
  poses: string[];
  authored: string[];
  /** 各极值姿势相对默认姿态的最大顶点位移，单位为画布像素。 */
  effects: Record<string, number>;
};

/** 一次五官验收的完整结果，写入 validation.json。 */
export type FacialRigReport = {
  stage: FacialRigStage;
  parameters: string[];
  bindings: FacialBindingReport[];
  diagnostics: FacialDiagnostic[];
};

const EPSILON = 1e-3;

/** 五官参数 ID 集合，用于报告。 */
const planIds = new Set(facialBindingsForStage('all').flatMap(plan => plan.axes.map(axis => axis.parameterId)));

/** 姿势是否包含可用的几何形变。仅改透明度的姿势不计入五官动作。 */
function poseHasGeometry(form: NodePoseForm | undefined): boolean {
  if (!form) return false;
  return Boolean(form.points?.length || form.rotation);
}

/** 收集一条绑定在 keyform 中实际引用的目标节点。 */
function bindingTargets(snapshot: StepSnapshot, plan: FacialBindingPlan): Set<string> {
  const group = resolveGroup(snapshot.forms, plan.source), targets = new Set<string>();
  for (const pose of plan.poses) {
    for (const [id, form] of Object.entries(group.poses[pose] ?? {})) {
      if (poseHasGeometry(form)) targets.add(id);
    }
  }
  return targets;
}

/** 展开目标节点及其所有子变形器和图层。 */
function affectedLayers(snapshot: StepSnapshot, targets: Iterable<string>): Set<string> {
  const children = new Map<string, string[]>();
  const link = (parent: string | null, id: string) => {
    if (!parent) return;
    const list = children.get(parent) ?? [];
    list.push(id);
    children.set(parent, list);
  };
  for (const def of snapshot.deformers.deformers) link(def.parent, def.id);
  for (const layer of snapshot.layers) link(layer.parentUuid, layer.uuid);
  const layers = new Set(snapshot.layers.map(layer => layer.uuid));
  const visited = new Set<string>(), stack = [...targets], result = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (layers.has(id)) result.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return result;
}

/** 在给定参数下按图层收集顶点坐标。 */
function positionsAt(snapshot: StepSnapshot, params: Record<string, number>): Map<string, Float32Array> {
  const frame = evaluateRig(snapshot, params, { applyPhysics: false, includeHiddenGeometry: true });
  return new Map(frame.drawables.map(drawable => [drawable.id, drawable.positions]));
}

/** 比较同一组图层在两个姿态下的最大顶点位移。 */
function maxDelta(a: Map<string, Float32Array>, b: Map<string, Float32Array>, ids: ReadonlySet<string>): number {
  let max = 0;
  for (const id of ids) {
    const left = a.get(id), right = b.get(id);
    if (!left || !right) continue;
    const length = Math.min(left.length, right.length);
    for (let i = 0; i < length; i++) max = Math.max(max, Math.abs(left[i] - right[i]));
  }
  return max;
}

/** 由 keyform 下标元组构造参数取值。 */
function parametersFor(plan: FacialBindingPlan, tuple: readonly number[]): Record<string, number> {
  return Object.fromEntries(plan.axes.map((axis, index) => [axis.parameterId, axis.keys[tuple[index]]]));
}

/**
 * 逐条绑定比较极值姿态与默认姿态，返回每个姿势的顶点位移。
 * @throws 当姿势缺少几何、目标为空或数值不收敛时
 */
function verifyBinding(snapshot: StepSnapshot, plan: FacialBindingPlan): FacialBindingReport {
  const group = resolveGroup(snapshot.forms, plan.source);
  const authored = plan.poses.filter(pose =>
    Object.values(group.poses[pose] ?? {}).some(form => poseHasGeometry(form)));
  const missing = plan.poses.filter(pose => !authored.includes(pose));
  if (missing.length) {
    throw Error(`${plan.label}（${plan.id}）缺少几何关键形：${missing.join('、')}。请在该绑定的 form group 中制作后再交付。`);
  }
  const targets = bindingTargets(snapshot, plan);
  if (!targets.size) throw Error(`${plan.label}（${plan.id}）没有绑定任何变形器或图层`);
  const ids = affectedLayers(snapshot, targets);
  if (!ids.size) throw Error(`${plan.label}（${plan.id}）的目标节点没有可渲染图层`);
  const rest = positionsAt(snapshot, {});
  const effects: Record<string, number> = {};
  for (const [slot, pose] of Object.entries(plan.keyforms)) {
    if (pose === 'rest') continue;
    const tuple = slot.split(',').map(Number);
    const delta = maxDelta(rest, positionsAt(snapshot, parametersFor(plan, tuple)), ids);
    effects[pose] = delta;
    if (delta <= EPSILON) {
      throw Error(`${plan.label}（${plan.id}）的姿势 ${pose} 在参数 ${JSON.stringify(parametersFor(plan, tuple))} 下没有可测量的形变`);
    }
  }
  return { id: plan.id, poses: [...plan.poses], authored, effects };
}

/**
 * 校验嘴部二维组合与“开合 + 形状”分别叠加的差异。
 * Cubism 的 BlendShape 导出会按参数分别采样，这里提前量化组合偏差。
 */
function mouthCombinationDiagnostic(snapshot: StepSnapshot): FacialDiagnostic[] {
  const plan = facialBindingsForStage('mouth')[0];
  const ids = affectedLayers(snapshot, bindingTargets(snapshot, plan));
  if (!ids.size) return [];
  const base = positionsAt(snapshot, {});
  const open = positionsAt(snapshot, { ParamMouthOpenY: 1, ParamMouthForm: 0 });
  const smile = positionsAt(snapshot, { ParamMouthOpenY: 0, ParamMouthForm: 1 });
  const both = positionsAt(snapshot, { ParamMouthOpenY: 1, ParamMouthForm: 1 });
  let max = 0;
  for (const id of ids) {
    const a = base.get(id), b = open.get(id), c = smile.get(id), d = both.get(id);
    if (!a || !b || !c || !d) continue;
    for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(d[i] - (b[i] + c[i] - a[i])));
  }
  return max > 1
    ? [{
      severity: 'warning', code: 'FACIAL_MOUTH_COMBINATION',
      message: `微笑张嘴组合与“开合＋形状”分别叠加存在 ${max.toFixed(2)} px 偏差；导出为 BlendShape 时会按参数分开采样，请在 Cubism 中复核该象限。`,
    }] : [];
}

/**
 * 验收五官快照。
 * @param snapshot 当前累计快照
 * @param stage preparation 只检查契约，其余阶段同时检查对应部位的形变
 * @returns 可写入 validation.json 的报告
 */
export function verifyFacialRig(snapshot: StepSnapshot, stage: FacialRigStage = 'all'): FacialRigReport {
  assertFacialContract(snapshot);
  const diagnostics: FacialDiagnostic[] = [];
  const bindings = stage === 'preparation' ? [] : facialBindingsForStage(stage).map(plan => verifyBinding(snapshot, plan));
  if (stage !== 'preparation' && facialBindingsForStage(stage).some(plan => plan.stage === 'mouth')) {
    diagnostics.push(...mouthCombinationDiagnostic(snapshot));
  }
  return {
    stage,
    parameters: snapshot.parameters.parameters
      .map(spec => spec.id)
      .filter(id => planIds.has(id)),
    bindings,
    diagnostics,
  };
}
