import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { resolveGroup } from '../shared/deformer/mutate.js';
import {
  assertFacialContract, facialBindingsForStage, facialMouthRest, facialTongueLayers,
  type FacialBindingPlan, type FacialRigStage,
} from '../shared/facial-rig.ts';
import type { EvaluatedDrawable, NodePoseForm, StepSnapshot } from '../shared/deformer/types.js';
import { openingLayers } from './preparation.ts';

/** 验收诊断；warning 不阻断，error 由调用方转为检查失败。 */
export type FacialDiagnostic = { severity: 'info' | 'warning' | 'error'; code: string; message: string; objectId?: string };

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

function bindingSource(snapshot: StepSnapshot, plan: FacialBindingPlan): string {
  return snapshot.parameters.bindings.find(binding => binding.id === plan.id)?.source ?? plan.source;
}

/** 收集一条绑定在 keyform 中实际引用的目标节点。 */
function bindingTargets(snapshot: StepSnapshot, plan: FacialBindingPlan): Set<string> {
  const group = resolveGroup(snapshot.forms, bindingSource(snapshot, plan)), targets = new Set<string>();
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
  for (const layer of snapshot.layers) {
    link(layer.parentUuid, layer.uuid);
    link(snapshot.deformers.parents?.[layer.uuid] ?? null, layer.uuid);
  }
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

type Frame = ReadonlyMap<string, EvaluatedDrawable>;

function frameAt(evaluator: ReturnType<typeof createRigEvaluator>, params: Record<string, number>): Frame {
  const frame = evaluator.evaluate(params, { applyPhysics: false, includeHiddenGeometry: true });
  return new Map(frame.drawables.map(drawable => [drawable.id, drawable]));
}

/** 比较同一组图层在两个姿态下的最大顶点位移。 */
function maxDelta(a: Frame, b: Frame, ids: ReadonlySet<string>): number {
  let max = 0;
  for (const id of ids) {
    const left = a.get(id)?.positions, right = b.get(id)?.positions;
    if (!left || !right) continue;
    const length = Math.min(left.length, right.length);
    for (let i = 0; i < length; i++) max = Math.max(max, Math.abs(left[i] - right[i]));
  }
  return max;
}

/** Check opacity while the eye is still open. Shape and lash contact are checked in the render. */
function checkBlinkOpacity(snapshot: StepSnapshot, plan: FacialBindingPlan, ids: ReadonlySet<string>,
  rest: Frame, frame: Frame, open: number) {
  for (const layer of snapshot.layers) {
    if (!ids.has(layer.uuid) || !(openingLayers.sclera.test(layer.name) || /iris|sclera|pupil|虹膜|眼白|瞳孔/i.test(layer.name))) continue;
    const original = rest.get(layer.uuid), current = frame.get(layer.uuid);
    if (!original?.visible || original.opacity <= 0) continue;
    if (!current?.visible || current.opacity < original.opacity * 0.9) {
      throw Error(`${plan.label}在开合值 ${open} 时让 ${layer.name} 淡出。请用眼睑与开口裁切遮住眼内素材，保留仍可见区域的不透明度。`);
    }
  }
}

/** Check opacity on mouth interior / teeth / tongue so lips close via clipping mask rather than opacity fade. */
function checkMouthOpacity(snapshot: StepSnapshot, plan: FacialBindingPlan, ids: ReadonlySet<string>,
  rest: Frame, frame: Frame, params: Record<string, number>) {
  for (const layer of snapshot.layers) {
    if (!ids.has(layer.uuid)) continue;
    const original = rest.get(layer.uuid), current = frame.get(layer.uuid);
    if (!original?.visible || original.opacity <= 0) continue;
    if (current && current.visible && current.opacity > 0.01 && current.opacity < original.opacity * 0.9) {
      throw Error(`${plan.label}在参数 ${JSON.stringify(params)} 下让 ${layer.name} 变成半透明（${current.opacity.toFixed(2)}）。请用口腔蒙版与上下唇遮挡收口，不要靠降低透明度藏牙或藏口腔。`);
    }
  }
}

/** 由 keyform 下标元组构造参数取值。 */
function parametersFor(plan: FacialBindingPlan, tuple: readonly number[]): Record<string, number> {
  return Object.fromEntries(plan.axes.map((axis, index) => [axis.parameterId, axis.keys[tuple[index]]]));
}

/** 把控制点统一展开为数值数组，兼容嵌套与扁平表示。 */
function flatPoints(points: NodePoseForm['points']): readonly number[] {
  if (!points?.length) return [];
  return Array.isArray(points[0]) ? (points as number[][]).flat() : points as number[];
}

/**
 * 检查原舌与外舌副本的联合形变、互补显隐和闭口复位。
 * @param snapshot 当前累计快照
 * @param plans 本轮需要验收的绑定
 */
function checkTongueDeformation(snapshot: StepSnapshot, plans: readonly FacialBindingPlan[],
  getFrame: (params: Record<string, number>) => Frame): FacialDiagnostic[] {
  const diagnostics: FacialDiagnostic[] = [];
  if (!plans.some(plan => plan.stage === 'mouth')) return diagnostics;
  const pair = facialTongueLayers(snapshot.layers);
  if (!pair.source) return diagnostics;
  if (!pair.outer) return diagnostics;
  const cloned = /(?:^|[\\/])tongue[ _-]?outer$/i.test(pair.outer.name);
  if (!plans.some(plan => plan.id === 'mouth-tongue')) {
    diagnostics.push({ severity: 'warning', code: 'TONGUE_ASSET_MISSING', message: '缺少原舌素材，吐舌不可用' });
    return diagnostics;
  }
  const inner = pair.source.uuid, outer = pair.outer.uuid;
  for (const plan of plans.filter(item => item.stage === 'mouth')) {
    const group = resolveGroup(snapshot.forms, bindingSource(snapshot, plan));
    for (const [pose, targets] of Object.entries(group.poses)) {
      const a = targets[inner], b = targets[outer];
      if (!a && !b) continue;
      if (cloned && Boolean(a?.points) !== Boolean(b?.points)) {
        throw Error(`嘴部姿势 ${pose} 需要同时为原舌与外舌提供同源几何`);
      }
      if (cloned && a?.points && b?.points) {
        const left = flatPoints(a.points), right = flatPoints(b.points);
        if (a.cols !== b.cols || a.rows !== b.rows || left.length !== right.length
          || left.some((value, index) => Math.abs(value - right[index]) > 1e-4)) {
          throw Error(`嘴部姿势 ${pose} 的原舌与外舌几何不一致`);
        }
      }
      if (plan.id === 'mouth-tongue' && plan.poses.includes(pose)) {
        if (!a || !b?.points || (cloned && !a.points)) throw Error(`吐舌姿势 ${pose} 缺少舌层形变或显隐`);
        if (!(a.visible === false || a.opacity === 0)) throw Error(`吐舌姿势 ${pose} 必须隐藏口内原舌`);
        if (b.visible !== true || b.opacity === 0) throw Error(`吐舌姿势 ${pose} 必须显示外舌副本`);
      }
    }
  }
  const framesEqual = (left: Frame, right: Frame, ids: readonly string[]) => ids.every(id => {
    const a = left.get(id), b = right.get(id);
    if (!a || !b) return !a && !b;
    if (a.visible !== b.visible || Math.abs(a.opacity - b.opacity) > 1e-6
      || a.positions.length !== b.positions.length) return false;
    for (let i = 0; i < a.positions.length; i++) if (Math.abs(a.positions[i] - b.positions[i]) > 1e-4) return false;
    return true;
  });
  const closedBase = getFrame({ ParamMouthOpenY: 0, ParamTongue: 0 });
  const closedTongue = getFrame({ ParamMouthOpenY: 0, ParamTongue: 1 });
  if (!framesEqual(closedBase, closedTongue, [inner, outer])) {
    throw Error('吐舌在闭口时必须完全收回并恢复原口型');
  }
  const rest = facialMouthRest(snapshot);
  const open = rest > 0 ? rest : 0.5;
  const out = getFrame({ ParamMouthOpenY: open, ParamTongue: 1 });
  const outInner = out.get(inner), outOuter = out.get(outer);
  if (!outInner || !outOuter) throw Error('吐舌关键形缺少原舌或外舌副本');
  if (outInner.visible || outInner.opacity > 1e-6) throw Error('吐舌时口内原舌应隐藏，避免与外舌双影');
  if (!outOuter.visible || outOuter.opacity < 1 - 1e-6) throw Error('吐舌时外舌副本应完全显示');
  if (!cloned) return diagnostics;
  if (outInner.positions.length !== outOuter.positions.length) throw Error('吐舌时原舌与外舌网格密度不一致');
  for (let i = 0; i < outInner.positions.length; i++) {
    if (Math.abs(outInner.positions[i] - outOuter.positions[i]) > 1e-4) {
      throw Error('吐舌时原舌与外舌副本必须保持同源形变，避免舌根断开');
    }
  }
  return diagnostics;
}

/**
 * 逐条绑定比较极值姿态与默认姿态，返回每个姿势的顶点位移。
 * @throws 当姿势缺少几何、目标为空或数值不收敛时
 */
function verifyBinding(snapshot: StepSnapshot, plan: FacialBindingPlan, rest: Frame,
  getFrame: (params: Record<string, number>) => Frame): FacialBindingReport {
  const group = resolveGroup(snapshot.forms, bindingSource(snapshot, plan));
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
  const effects: Record<string, number> = {};
  for (const [slot, pose] of Object.entries(plan.keyforms)) {
    if (pose === 'rest') continue;
    const tuple = slot.split(',').map(Number);
    const delta = maxDelta(rest, getFrame(parametersFor(plan, tuple)), ids);
    effects[pose] = delta;
    if (delta <= EPSILON) {
      throw Error(`${plan.label}（${plan.id}）的姿势 ${pose} 在参数 ${JSON.stringify(parametersFor(plan, tuple))} 下没有可测量的形变`);
    }
  }
  if (plan.id === 'eye-l-open' || plan.id === 'eye-r-open') {
    for (const open of [0.25, 0.5, 0.75]) {
      checkBlinkOpacity(snapshot, plan, ids, rest, getFrame({ [plan.axes[0].parameterId]: open }), open);
    }
  }
  if (plan.id === 'mouth-shape') {
    for (const open of [0.15, 0.25, 0.6, 1]) {
      for (const form of [-1, -0.35, 0, 1]) {
        const params = { ParamMouthOpenY: open, ParamMouthForm: form };
        checkMouthOpacity(snapshot, plan, ids, rest, getFrame(params), params);
      }
    }
  }
  return { id: plan.id, poses: [...plan.poses], authored, effects };
}

/**
 * 验收五官快照。
 * @param snapshot 当前累计快照
 * @param stage preparation 只检查契约，其余阶段同时检查对应部位的形变
 * @returns 可写入 validation.json 的报告
 */
export function verifyFacialRig(snapshot: StepSnapshot, stage: FacialRigStage = 'all',
  plans = facialBindingsForStage(stage, facialMouthRest(snapshot))): FacialRigReport {
  assertFacialContract(snapshot, facialMouthRest(snapshot), stage);
  const diagnostics: FacialDiagnostic[] = [];
  const tongue = facialTongueLayers(snapshot.layers);
  if (plans.some(plan => plan.stage === 'mouth') && (!tongue.source || !tongue.outer)) {
    diagnostics.push({ severity: 'warning', code: 'TONGUE_ASSET_MISSING', message: '缺少原舌或外舌素材，吐舌不可用；普通五官可继续交付' });
  }
  // 缺少原舌时不要求吐舌联合关键形；存在原舌时必须完成并验收。
  const effective = plans.filter(plan => plan.id !== 'mouth-tongue' || Boolean(tongue.source && tongue.outer))
    .map(plan => {
      if (plan.stage !== 'mouth' && plan.stage !== 'brows') return plan;
      const binding = snapshot.parameters.bindings.find(entry => entry.id === plan.id)!;
      const poses = [...new Set(Object.values(binding.keyforms).filter(name => name !== 'rest'))];
      return { ...plan, axes: binding.axes, keyforms: binding.keyforms, poses };
    });
  const evaluator = effective.length ? createRigEvaluator(snapshot) : undefined;
  const getFrame = (params: Record<string, number>): Frame => evaluator ? frameAt(evaluator, params) : new Map();
  const rest = getFrame({});
  const bindings = effective.map(plan => verifyBinding(snapshot, plan, rest, getFrame));
  if (evaluator) diagnostics.push(...checkTongueDeformation(snapshot, effective, getFrame));
  return {
    stage,
    parameters: snapshot.parameters.parameters
      .map(spec => spec.id)
      .filter(id => planIds.has(id)),
    bindings,
    diagnostics,
  };
}

/** Add tracking only for outputs without a user-defined mapping. */
export function facialTracking(snapshot: StepSnapshot) {
  const document = snapshot.vtube ?? { Version: '1.0', ParameterSettings: [] };
  const settings = [...document.ParameterSettings];
  const channels = [
    ['EyeOpenLeft', 'ParamEyeLOpen', 0, 0], ['EyeOpenRight', 'ParamEyeROpen', 0, 0],
    ['EyeLeftX', 'ParamEyeBallX', -1, -1], ['EyeLeftY', 'ParamEyeBallY', -1, -1],
    ['BrowLeftY', 'ParamBrowLY', 0, -1], ['BrowRightY', 'ParamBrowRY', 0, -1],
    ['MouthOpen', 'ParamMouthOpenY', 0, 0], ['MouthSmile', 'ParamMouthForm', 0, 0],
    ['MouthSmile', 'ParamEyeLSmile', 0, 0], ['MouthSmile', 'ParamEyeRSmile', 0, 0],
  ] as const;
  for (const [input, output, inputMin, outputMin] of channels) {
    if (settings.some(setting => setting.OutputLive2D === output)) continue;
    settings.push({
      Name: output, Input: input, OutputLive2D: output, InputRangeLower: inputMin, InputRangeUpper: 1,
      OutputRangeLower: outputMin, OutputRangeUpper: 1, ClampInput: true, ClampOutput: true, Smoothing: 2,
    });
  }
  return { ...document, ParameterSettings: settings };
}
