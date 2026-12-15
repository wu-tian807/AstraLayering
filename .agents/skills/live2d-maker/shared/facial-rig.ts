import { facialParameterSpecs, FACE_PARAM_IDS as facialParameterIds } from './deformer/parameter-catalog.js';
import { createFormGroup, resolveGroup, validateSnapshot } from './deformer/mutate.js';
import type { BindingAxis, ParameterBinding, ParameterSpec, StepSnapshot } from './deformer/types.js';

/** 五官绑定的独立 section 标识。 */
export const facialRigSection = 'facial-rig' as const;

export const facialEyeRounds: Readonly<Record<string, readonly string[]>> = {
  initial: ['eye-l-open'],
  right: ['eye-r-open'],
  gaze: ['eye-ball-x', 'eye-ball-y'],
};

/** 五官绑定的步骤顺序：画稿补全、隐藏非基础图案、嘴部（step03）、眉毛（step04），其余旧步骤暂迁至 step91–step95。 */
export const facialRigSteps = [
  'step01_artwork',
  'step02_clean-overlays',
  'step03_mouth',
  'step04_brows',
  'step91_legacy-preparation',
  'step92_legacy-eyes',
  'step94_legacy-smile',
  'step95_legacy-verify',
] as const;
export type FacialRigStep = typeof facialRigSteps[number];

/** 需要完成的制作阶段；preparation 只写入参数与空绑定。 */
export type FacialRigStage = 'preparation' | 'eyes' | 'brows' | 'mouth' | 'smile' | 'all';

export { facialParameterSpecs, facialParameterIds };

/** 五官绑定使用的 form group；直接写成裸 ID，保存为 forms/<ID>.json。 */
export const facialFormGroups = {
  eyeLeft: 'facial-eye-left',
  eyeRight: 'facial-eye-right',
  eyeBall: 'facial-eye-ball',
  browLeft: 'facial-brow-left',
  browRight: 'facial-brow-right',
  mouth: 'facial-mouth',
  specialOverlays: 'facial-special-overlays',
} as const;

/** 基础五官准备阶段识别并默认隐藏的特殊表情图案类别（不含原画常驻底妆腮红）。 */
export type FacialSpecialKind = 'blush' | 'tear' | 'sweat' | 'anger' | 'gloom' | 'specialEye' | 'tongueOut' | 'symbol';

export type FacialSpecialSpec = {
  kind: FacialSpecialKind;
  parameterId: string;
  name: string;
};

export const facialSpecialSpecs: Readonly<Record<FacialSpecialKind, FacialSpecialSpec>> = {
  blush: { kind: 'blush', parameterId: 'ParamFacialBlush', name: '脸红显隐' },
  tear: { kind: 'tear', parameterId: 'ParamFacialTear', name: '眼泪显隐' },
  sweat: { kind: 'sweat', parameterId: 'ParamFacialSweat', name: '汗滴显隐' },
  anger: { kind: 'anger', parameterId: 'ParamFacialAnger', name: '生气符号显隐' },
  gloom: { kind: 'gloom', parameterId: 'ParamFacialGloom', name: '黑脸阴影显隐' },
  specialEye: { kind: 'specialEye', parameterId: 'ParamFacialSpecialEye', name: '特殊眼符号显隐' },
  tongueOut: { kind: 'tongueOut', parameterId: 'ParamFacialTongueOut', name: '外舌头显隐' },
  symbol: { kind: 'symbol', parameterId: 'ParamFacialSymbol', name: '表情符号显隐' },
};

/** 一条顺应 Cubism 叠加语义的 blend 绑定定义。 */
export type FacialBindingPlan = {
  id: string;
  label: string;
  source: string;
  stage: Exclude<FacialRigStage, 'preparation' | 'all'>;
  axes: BindingAxis[];
  keyforms: Record<string, string>;
  /** 除 rest 外必须实际制作几何的姿势名。 */
  poses: readonly string[];
};

/** 线性、越界钳制的单参数轴。 */
function signedAxis(parameterId: string, keys: readonly number[]): BindingAxis {
  return { parameterId, keys: [...keys], interpolation: 'linear', outOfRange: 'clamp' };
}

const openAxis = (id: string) => signedAxis(id, [0, 1]);
const signed3 = (id: string) => signedAxis(id, [-1, 0, 1]);

/** 吐舌绑定的嘴部开合取样键；包含验收对照的 0、0.25、0.5、0.7、1 与模型中性开度。 */
export function facialTongueOpenKeys(mouthRest = 0): number[] {
  const keys = new Set([0, 0.25, 0.5, 0.7, 1]);
  if (Number.isFinite(mouthRest) && mouthRest >= 0 && mouthRest <= 1) keys.add(mouthRest);
  return [...keys].sort((a, b) => a - b);
}

/** 把开合数值转换为稳定的姿势名片段。 */
function tongueOpenTag(open: number): string {
  return String(open).replace('.', '_');
}

/**
 * 生成吐舌与嘴部开合的联合关键形定义。
 * 舌面强度 0 或闭口时映射到 rest，其余组合各对应一个需要实际制作的姿势。
 * @param mouthRest 原画中性嘴部开合
 * @returns 吐舌绑定契约
 */
export function facialTongueBinding(mouthRest = 0): FacialBindingPlan {
  const tongueKeys = [0, 0.5, 1];
  const openKeys = facialTongueOpenKeys(mouthRest);
  const keyforms: Record<string, string> = {};
  const poses: string[] = [];
  for (const [ti, tongue] of tongueKeys.entries()) {
    for (const [oi, open] of openKeys.entries()) {
      if (tongue === 0 || open === 0) {
        keyforms[`${ti},${oi}`] = 'rest';
        continue;
      }
      const pose = `mouth-tongue-${tongue === 0.5 ? 'half' : 'full'}-${tongueOpenTag(open)}`;
      keyforms[`${ti},${oi}`] = pose;
      poses.push(pose);
    }
  }
  return {
    id: 'mouth-tongue', label: '吐舌与嘴部开合', source: facialFormGroups.mouth, stage: 'mouth',
    axes: [signedAxis('ParamTongue', tongueKeys), signedAxis('ParamMouthOpenY', openKeys)],
    keyforms, poses,
  };
}

/** 原舌与外舌副本层识别：名称精确匹配原舌，外舌副本单独命名。 */
const sourceTongueName = /(?:^|[\\/])(?:tongue|舌头|舌)$/i;
const outerTongueName = /(?:^|[\\/])(?:tongue[ _-]?out(?:er)?|外舌头?|吐舌)$/i;

/**
 * 从图层目录识别五官原舌与外舌副本。
 * @param layers 当前累计快照或画稿解析出的图层
 * @returns 找到的原舌与外舌副本图层
 */
export function facialTongueLayers<L extends { uuid: string; name: string; nodeType: string }>(
  layers: readonly L[],
): { source?: L; outer?: L } {
  const paint = layers.filter(layer => layer.nodeType === 'paintlayer');
  const source = paint.find(layer => sourceTongueName.test(layer.name) && !outerTongueName.test(layer.name));
  const outer = paint.find(layer => /(?:^|[\\/])(?:tongue[ _-]?out|外舌头?|吐舌)$/i.test(layer.name))
    ?? paint.find(layer => outerTongueName.test(layer.name));
  return { ...(source ? { source } : {}), ...(outer ? { outer } : {}) };
}

/**
 * 判断五官吐舌绑定是否已经制作可用的原舌与外舌关键形。
 * @param snapshot 表情继承的累计快照
 * @returns 参数、绑定与关键形是否齐备
 */
export function facialTongueAuthored(snapshot: StepSnapshot): boolean {
  const binding = snapshot.parameters.bindings.find(entry => entry.id === 'mouth-tongue'
    || entry.axes.some(axis => axis.parameterId === 'ParamTongue'));
  if (!binding) return false;
  const tongueAxis = binding.axes.findIndex(axis => axis.parameterId === 'ParamTongue');
  const openAxis = binding.axes.findIndex(axis => axis.parameterId === 'ParamMouthOpenY');
  if (tongueAxis < 0 || openAxis < 0) return false;
  const { source, outer } = facialTongueLayers(snapshot.layers);
  if (!source || !outer) return false;
  const group = resolveGroup(snapshot.forms, binding.source);
  const poses = new Set<string>();
  for (const [slot, pose] of Object.entries(binding.keyforms)) {
    const indices = slot.split(',').map(Number);
    const tongue = binding.axes[tongueAxis].keys[indices[tongueAxis]];
    if (!(tongue > 0) || !(binding.axes[openAxis].keys[indices[openAxis]] > 0)) {
      if (pose !== 'rest') return false;
      continue;
    }
    if (pose === 'rest') return false;
    poses.add(pose);
  }
  if (!poses.size) return false;
  return [...poses].every(pose => {
    const targets = group.poses[pose];
    const inner = targets?.[source.uuid], outside = targets?.[outer.uuid];
    return Boolean(outside?.points?.length && outside.visible && outside.opacity !== 0 && (inner?.visible === false || inner?.opacity === 0));
  });
}

/** 判断图层是否为原舌或外舌副本，供表情阶段排除重复舌形变。 */
export function isFacialTongueLayerName(name: string): boolean {
  return sourceTongueName.test(name) || outerTongueName.test(name);
}

/** 4×4 精细二维嘴形的标准横轴（嘴形）与纵轴（开合）关键点。 */
export const facialMouthFormKeys = [-1, -0.35, 0, 1] as const;
export const facialMouthOpenBaseKeys = [0, 0.25, 0.6, 1] as const;

const mouthGridNames: readonly (readonly [string, string, string, string])[] = [
  ['mouth-closed-frown', 'mouth-closed-pout', 'mouth-closed-neutral', 'mouth-closed-smile'],
  ['mouth-parted-frown', 'mouth-parted-u', 'mouth-parted-neutral', 'mouth-parted-i'],
  ['mouth-half-frown', 'mouth-half-o', 'mouth-half-e', 'mouth-half-smile'],
  ['mouth-open-frown', 'mouth-open-o', 'mouth-open-a', 'mouth-open-smile'],
];

function buildMouthPlan(mouthRest: number): FacialBindingPlan {
  if (!Number.isFinite(mouthRest) || mouthRest < 0 || mouthRest >= 1) {
    throw Error('嘴部中性开合须为 0 或介于 0 与 1 之间');
  }
  const openKeys = mouthRest === 0 || mouthRest === 0.25
    ? [...facialMouthOpenBaseKeys]
    : mouthRest < 0.6
      ? [0, mouthRest, 0.6, 1]
      : [0, 0.25, mouthRest, 1];
  const restRow = openKeys.indexOf(mouthRest);
  const restCol = facialMouthFormKeys.indexOf(0);
  const keyforms: Record<string, string> = {};
  const poses: string[] = [];
  for (let r = 0; r < openKeys.length; r++) {
    for (let c = 0; c < facialMouthFormKeys.length; c++) {
      const slot = `${r},${c}`;
      if (r === restRow && c === restCol) {
        keyforms[slot] = 'rest';
      } else {
        const pose = mouthGridNames[r][c];
        keyforms[slot] = pose;
        poses.push(pose);
      }
    }
  }
  return {
    id: 'mouth-shape',
    label: '嘴部开合与形状',
    source: facialFormGroups.mouth,
    stage: 'mouth',
    axes: [signedAxis('ParamMouthOpenY', openKeys), signedAxis('ParamMouthForm', facialMouthFormKeys)],
    keyforms,
    poses,
  };
}

/** 五官共 15 个参数，嘴部开合同时参与口型和吐舌绑定。 */
export const facialBindingPlans: readonly FacialBindingPlan[] = [
  {
    id: 'eye-l-open', label: '左眼开合', source: facialFormGroups.eyeLeft, stage: 'eyes',
    axes: [openAxis('ParamEyeLOpen')],
    keyforms: { '1': 'rest', '0': 'eye-l-closed' },
    poses: ['eye-l-closed'],
  },
  {
    id: 'eye-r-open', label: '右眼开合', source: facialFormGroups.eyeRight, stage: 'eyes',
    axes: [openAxis('ParamEyeROpen')],
    keyforms: { '1': 'rest', '0': 'eye-r-closed' },
    poses: ['eye-r-closed'],
  },
  {
    id: 'eye-ball-x', label: '视线 X', source: facialFormGroups.eyeBall, stage: 'eyes',
    axes: [signed3('ParamEyeBallX')],
    keyforms: { '0': 'eye-ball-left', '1': 'rest', '2': 'eye-ball-right' },
    poses: ['eye-ball-left', 'eye-ball-right'],
  },
  {
    id: 'eye-ball-y', label: '视线 Y', source: facialFormGroups.eyeBall, stage: 'eyes',
    axes: [signed3('ParamEyeBallY')],
    keyforms: { '0': 'eye-ball-down', '1': 'rest', '2': 'eye-ball-up' },
    poses: ['eye-ball-down', 'eye-ball-up'],
  },
  {
    id: 'brow-l-height', label: '左眉高度', source: facialFormGroups.browLeft, stage: 'brows',
    axes: [signed3('ParamBrowLY')],
    keyforms: { '0': 'brow-l-down', '1': 'rest', '2': 'brow-l-up' },
    poses: ['brow-l-down', 'brow-l-up'],
  },
  {
    id: 'brow-l-angle', label: '左眉角度', source: facialFormGroups.browLeft, stage: 'brows',
    axes: [signed3('ParamBrowLAngle')],
    keyforms: { '0': 'brow-l-inner-down', '1': 'rest', '2': 'brow-l-outer-down' },
    poses: ['brow-l-inner-down', 'brow-l-outer-down'],
  },
  {
    id: 'brow-l-form', label: '左眉形状', source: facialFormGroups.browLeft, stage: 'brows',
    axes: [signed3('ParamBrowLForm')],
    keyforms: { '0': 'brow-l-frown', '1': 'rest', '2': 'brow-l-arch' },
    poses: ['brow-l-frown', 'brow-l-arch'],
  },
  {
    id: 'brow-r-height', label: '右眉高度', source: facialFormGroups.browRight, stage: 'brows',
    axes: [signed3('ParamBrowRY')],
    keyforms: { '0': 'brow-r-down', '1': 'rest', '2': 'brow-r-up' },
    poses: ['brow-r-down', 'brow-r-up'],
  },
  {
    id: 'brow-r-angle', label: '右眉角度', source: facialFormGroups.browRight, stage: 'brows',
    axes: [signed3('ParamBrowRAngle')],
    keyforms: { '0': 'brow-r-inner-down', '1': 'rest', '2': 'brow-r-outer-down' },
    poses: ['brow-r-inner-down', 'brow-r-outer-down'],
  },
  {
    id: 'brow-r-form', label: '右眉形状', source: facialFormGroups.browRight, stage: 'brows',
    axes: [signed3('ParamBrowRForm')],
    keyforms: { '0': 'brow-r-frown', '1': 'rest', '2': 'brow-r-arch' },
    poses: ['brow-r-frown', 'brow-r-arch'],
  },
  buildMouthPlan(0),
  facialTongueBinding(0),
  {
    id: 'eye-l-smile', label: '左眼微笑', source: facialFormGroups.eyeLeft, stage: 'smile',
    axes: [openAxis('ParamEyeLSmile')],
    keyforms: { '0': 'rest', '1': 'eye-l-smile' },
    poses: ['eye-l-smile'],
  },
  {
    id: 'eye-r-smile', label: '右眼微笑', source: facialFormGroups.eyeRight, stage: 'smile',
    axes: [openAxis('ParamEyeRSmile')],
    keyforms: { '0': 'rest', '1': 'eye-r-smile' },
    poses: ['eye-r-smile'],
  },
];

/** 按阶段返回需要完成的绑定。 */
export function facialMouthRest(snapshot: StepSnapshot): number {
  return snapshot.parameters.parameters.find(spec => spec.id === 'ParamMouthOpenY')?.default ?? 0;
}

/**
 * 按原画中性开度展开嘴部绑定。
 * 嘴形绑定补出中性行，吐舌绑定按同一开度重新生成联合关键形。
 * @param mouthRest 原画中性嘴部开合
 * @returns 含嘴部动态键位的全部五官绑定
 */
function plansWithMouthRest(mouthRest: number): readonly FacialBindingPlan[] {
  if (mouthRest === 0) return facialBindingPlans;
  const mouthPlan = buildMouthPlan(mouthRest);
  return facialBindingPlans.map(plan => plan.id === 'mouth-tongue' ? facialTongueBinding(mouthRest)
    : plan.id === 'mouth-shape' ? mouthPlan : plan);
}

export function facialBindingsForStage(stage: FacialRigStage, mouthRest = 0): readonly FacialBindingPlan[] {
  const plans = plansWithMouthRest(mouthRest);
  return stage === 'all' ? plans : plans.filter(plan => plan.stage === stage);
}

/** 当前阶段允许改写的 form group；其余五官 form 应保持只读。 */
export function facialSourcesForStage(stage: FacialRigStage): readonly string[] {
  return [...new Set(facialBindingsForStage(stage).map(plan => plan.source))];
}

/** 当前阶段允许改写的参数 ID；其余参数由上游或其他阶段负责。 */
export function facialParametersForStage(stage: FacialRigStage): readonly string[] {
  return [...new Set(facialBindingsForStage(stage).flatMap(plan => plan.axes.map(axis => axis.parameterId)))];
}

/**
 * 生成步骤级写入范围：只开放本阶段的 form 与参数，其余全部冻结。
 * @param snapshot 步骤继承的累计快照
 * @param stage 当前制作阶段
 */
export function facialStageScope(snapshot: StepSnapshot, stage: FacialRigStage) {
  const sources = new Set(facialSourcesForStage(stage));
  const bindings = new Set(facialBindingsForStage(stage).map(plan => plan.id));
  return {
    writableForms: [...sources],
    allowedParameters: [...facialParametersForStage(stage)],
    protectedBindingIds: snapshot.parameters.bindings.map(binding => binding.id).filter(id => !bindings.has(id)),
    protectedFormSources: [...snapshot.forms.keys()].filter(source => !sources.has(source)),
  };
}

/** 返回某个参数由哪些绑定使用，用于提示与校验。 */
export function facialParameterBindings(parameterId: string): readonly FacialBindingPlan[] {
  return facialBindingPlans.filter(plan => plan.axes.some(axis => axis.parameterId === parameterId));
}

/**
 * 仅在上游快照上补齐嘴部 4×4 精细二维参数、blend 绑定与空姿势组（step03_mouth 专用）。
 * 幂等可重复执行；不触碰眼/眉/笑眼参数，也不改动 vtube.json。
 */
export function seedFacialMouth(upstream: StepSnapshot, mouthRest = facialMouthRest(upstream)): StepSnapshot {
  const mouthPlan = buildMouthPlan(mouthRest);
  const tonguePlan = facialTongueBinding(mouthRest);
  const mouthParamIds = new Set(facialParametersForStage('mouth'));
  const existingSpecs = new Map(upstream.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  for (const template of facialParameterSpecs) {
    if (!mouthParamIds.has(template.id)) continue;
    const spec = template.id === 'ParamMouthOpenY' ? { ...template, default: mouthRest } : template;
    const existing = existingSpecs.get(spec.id);
    if (existing) {
      if (existing.min !== spec.min || existing.max !== spec.max || existing.default !== spec.default) {
        throw Error(`嘴部参数 ${spec.id} 已存在但范围不一致，请清理旧数据或换用未制作五官的任务`);
      }
      continue;
    }
    addedSpecs.push({ id: spec.id, name: spec.name, min: spec.min, max: spec.max, default: spec.default });
  }
  const forms = new Map(upstream.forms);
  const poseNames = [...mouthPlan.poses, ...tonguePlan.poses];
  const existingGroup = forms.get(mouthPlan.source);
  if (existingGroup) {
    const poses = { ...existingGroup.poses };
    let changed = false;
    for (const pose of poseNames) {
      if (Object.hasOwn(poses, pose)) continue;
      poses[pose] = {};
      changed = true;
    }
    if (changed) forms.set(mouthPlan.source, createFormGroup(existingGroup.id, poses));
  } else {
    forms.set(mouthPlan.source, createFormGroup(mouthPlan.source,
      Object.fromEntries(poseNames.map(pose => [pose, {}]))));
  }
  const bindings: ParameterBinding[] = [...upstream.parameters.bindings];
  for (const plan of [mouthPlan, tonguePlan]) {
    if (bindings.some(binding => binding.id === plan.id)) continue;
    bindings.push({
      id: plan.id,
      source: plan.source,
      mode: 'blend',
      axes: plan.axes.map(axis => ({ ...axis, keys: [...axis.keys] })),
      keyforms: { ...plan.keyforms },
    });
  }
  return validateSnapshot({
    ...upstream,
    forms,
    parameters: { ...upstream.parameters, parameters: [...upstream.parameters.parameters, ...addedSpecs], bindings },
  });
}

/**
 * 仅在上游快照上补齐眉毛六轴参数（ParamBrowLY/RY、Angle、Form）、blend 绑定与空姿势组（step04_brows 专用）。
 * 幂等可重复执行；保留上游嘴部 4×4 关键形，不触碰眼/笑眼参数，也不改动 vtube.json。
 */
export function seedFacialBrows(upstream: StepSnapshot): StepSnapshot {
  const browPlans = facialBindingsForStage('brows');
  const browParamIds = new Set(facialParametersForStage('brows'));
  const existingSpecs = new Map(upstream.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  for (const template of facialParameterSpecs) {
    if (!browParamIds.has(template.id)) continue;
    const existing = existingSpecs.get(template.id);
    if (existing) {
      if (existing.min !== template.min || existing.max !== template.max || existing.default !== template.default) {
        throw Error(`眉部参数 ${template.id} 已存在但范围不一致，请清理旧数据或换用未制作五官的任务`);
      }
      continue;
    }
    addedSpecs.push({ id: template.id, name: template.name, min: template.min, max: template.max, default: template.default });
  }
  const forms = new Map(upstream.forms);
  const bindings: ParameterBinding[] = [...upstream.parameters.bindings];
  for (const plan of browPlans) {
    const existingGroup = forms.get(plan.source);
    if (existingGroup) {
      const poses = { ...existingGroup.poses };
      let changed = false;
      for (const pose of plan.poses) {
        if (Object.hasOwn(poses, pose)) continue;
        poses[pose] = {};
        changed = true;
      }
      if (changed) forms.set(plan.source, createFormGroup(existingGroup.id, poses));
    } else {
      forms.set(plan.source, createFormGroup(plan.source,
        Object.fromEntries(plan.poses.map(pose => [pose, {}]))));
    }
    if (!bindings.some(binding => binding.id === plan.id)) {
      bindings.push({
        id: plan.id,
        source: plan.source,
        mode: 'blend',
        axes: plan.axes.map(axis => ({ ...axis, keys: [...axis.keys] })),
        keyforms: { ...plan.keyforms },
      });
    }
  }
  return validateSnapshot({
    ...upstream,
    forms,
    parameters: { ...upstream.parameters, parameters: [...upstream.parameters.parameters, ...addedSpecs], bindings },
  });
}

/**
 * 在上游快照上补齐五官参数、blend 绑定与空姿势组。
 * 已存在且一致的定义原样保留，使准备步骤可以重复执行。
 * @param upstream 已通过校验的上游 rig 快照
 * @returns 追加五官契约后的新快照
 */
export function seedFacialRig(upstream: StepSnapshot, mouthRest = facialMouthRest(upstream)): StepSnapshot {
  const existingSpecs = new Map(upstream.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  for (const template of facialParameterSpecs) {
    const spec = template.id === 'ParamMouthOpenY' ? { ...template, default: mouthRest } : template;
    const existing = existingSpecs.get(spec.id);
    if (existing) {
      if (existing.min !== spec.min || existing.max !== spec.max || existing.default !== spec.default) {
        throw Error(`五官参数 ${spec.id} 已存在但范围不一致，请清理旧数据或换用未制作五官的任务`);
      }
      continue;
    }
    addedSpecs.push({ id: spec.id, name: spec.name, min: spec.min, max: spec.max, default: spec.default });
  }

  const forms = new Map(upstream.forms);
  const bindings: ParameterBinding[] = [...upstream.parameters.bindings];
  for (const plan of plansWithMouthRest(mouthRest)) {
    const existingBinding = bindings.find(binding => binding.id === plan.id);
    if (existingBinding && forms.has(existingBinding.source)) continue;
    const group = forms.get(plan.source);
    if (group) {
      const poses = { ...group.poses };
      let changed = false;
      for (const pose of plan.poses) {
        if (Object.hasOwn(poses, pose)) continue;
        poses[pose] = {};
        changed = true;
      }
      if (changed) forms.set(plan.source, createFormGroup(group.id, poses));
    } else {
      forms.set(plan.source, createFormGroup(plan.source,
        Object.fromEntries(plan.poses.map(pose => [pose, {}]))));
    }
    if (!existingBinding) {
      bindings.push({
        id: plan.id, source: plan.source, mode: 'blend',
        axes: plan.axes.map(axis => ({ ...axis, keys: [...axis.keys] })),
        keyforms: { ...plan.keyforms },
      });
    }
  }

  return validateSnapshot({
    ...upstream,
    forms,
    parameters: { ...upstream.parameters, parameters: [...upstream.parameters.parameters, ...addedSpecs], bindings },
  });
}

/**
 * 为原画中已存在的特殊表情图案（脸红、眼泪、汗滴、生气、黑脸、特殊眼符号等）
 * 建立 0..1 显隐开关参数与默认隐藏（default=0 -> opacity: 0）的 blend 绑定。
 * 没有特殊表情图案时原样返回快照；重复执行幂等。
 */
export function seedFacialSpecialOverlays(
  snapshot: StepSnapshot,
  overlays: readonly { uuid: string; kind: FacialSpecialKind }[],
): StepSnapshot {
  if (!overlays.length) return snapshot;
  const byKind = new Map<FacialSpecialKind, string[]>();
  for (const overlay of overlays) {
    const list = byKind.get(overlay.kind) ?? [];
    if (!list.includes(overlay.uuid)) list.push(overlay.uuid);
    byKind.set(overlay.kind, list);
  }

  const existingSpecs = new Map(snapshot.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  const bindings: ParameterBinding[] = [...snapshot.parameters.bindings];
  const forms = new Map(snapshot.forms);
  const existingGroup = forms.get(facialFormGroups.specialOverlays);
  const poses = { ...(existingGroup?.poses ?? {}) };

  for (const kind of Object.keys(facialSpecialSpecs) as FacialSpecialKind[]) {
    const uuids = byKind.get(kind);
    if (!uuids?.length) continue;
    const spec = facialSpecialSpecs[kind];
    const existing = existingSpecs.get(spec.parameterId);
    if (existing) {
      if (existing.min !== 0 || existing.max !== 1 || existing.default !== 0) {
        throw Error(`特殊表情开关参数 ${spec.parameterId} 已存在但范围不一致`);
      }
    } else {
      addedSpecs.push({ id: spec.parameterId, name: spec.name, min: 0, max: 1, default: 0 });
    }

    const hiddenPose = `${kind}-hidden`;
    const shownPose = `${kind}-shown`;
    const hiddenEntries = { ...(poses[hiddenPose] ?? {}) };
    const shownEntries = { ...(poses[shownPose] ?? {}) };
    for (const uuid of uuids) {
      hiddenEntries[uuid] = { ...(hiddenEntries[uuid] ?? {}), visible: false, opacity: 0 };
      shownEntries[uuid] = { ...(shownEntries[uuid] ?? {}), visible: true, opacity: 1 };
    }
    poses[hiddenPose] = hiddenEntries;
    poses[shownPose] = shownEntries;

    const bindingId = `special-${kind}`;
    if (!bindings.some(binding => binding.id === bindingId)) {
      bindings.push({
        id: bindingId,
        source: facialFormGroups.specialOverlays,
        mode: 'primary',
        axes: [openAxis(spec.parameterId)],
        keyforms: { '0': hiddenPose, '1': shownPose },
      });
    }
  }

  forms.set(facialFormGroups.specialOverlays, createFormGroup(facialFormGroups.specialOverlays, poses));
  return validateSnapshot({
    ...snapshot,
    forms,
    parameters: {
      ...snapshot.parameters,
      parameters: [...snapshot.parameters.parameters, ...addedSpecs],
      bindings,
    },
  });
}

/**
 * 判断边界键是否按顺序包含在实际键中。
 * 拟合可在开合轴上补齐中间关键形，已有边界键的位置保持不变。
 */
function containsBoundaryKeys(actual: readonly number[], boundary: readonly number[]): boolean {
  let cursor = 0;
  for (const key of boundary) {
    while (cursor < actual.length && actual[cursor] !== key) cursor++;
    if (cursor >= actual.length) return false;
    cursor++;
  }
  return true;
}

/** 把契约的键下标换算成当前绑定的键下标元组。 */
function bindingSlot(planAxes: readonly BindingAxis[], bindingAxes: readonly BindingAxis[], slot: string): string {
  return slot.split(',').map((entry, index) => {
    const value = planAxes[index].keys[Number(entry)];
    const position = bindingAxes[index].keys.indexOf(value);
    if (position < 0) throw Error(`五官绑定缺少边界键 ${value}`);
    return position;
  }).join(',');
}

/**
 * 校验五官参数与绑定契约未被改写。
 * 参数范围、默认值、绑定模式与边界键固定；边界之间的中间关键形可以追加。
 * @param snapshot 当前快照
 * @throws 当参数范围、绑定轴或边界 keyform 与固定契约不一致时
 */
export function assertFacialContract(snapshot: StepSnapshot, mouthRest = facialMouthRest(snapshot), stage: FacialRigStage = 'all'): void {
  const plans = stage === 'preparation' ? plansWithMouthRest(mouthRest) : facialBindingsForStage(stage, mouthRest);
  const requiredParamIds = stage === 'all' || stage === 'preparation'
    ? facialParameterIds
    : new Set(plans.flatMap(plan => plan.axes.map(axis => axis.parameterId)));
  const specs = new Map(snapshot.parameters.parameters.map(spec => [spec.id, spec]));
  for (const spec of facialParameterSpecs) {
    if (!requiredParamIds.has(spec.id)) continue;
    const current = specs.get(spec.id);
    if (!current) throw Error(`缺少五官参数 ${spec.id}`);
    const expectedDefault = spec.id === 'ParamMouthOpenY' ? mouthRest : spec.default;
    if (current.min !== spec.min || current.max !== spec.max || current.default !== expectedDefault) {
      throw Error(`五官参数 ${spec.id} 的范围被改写`);
    }
  }
  const bindings = new Map(snapshot.parameters.bindings.map(binding => [binding.id, binding]));
  for (const plan of plans) {
    const binding = bindings.get(plan.id);
    if (!binding) throw Error(`缺少五官绑定 ${plan.id}`);
    if (binding.mode !== 'blend' || (binding.source !== plan.source && !binding.source.endsWith(`/forms/${plan.source}.json`))) {
      throw Error(`五官绑定 ${plan.id} 的模式或来源被改写`);
    }
    if (binding.axes.length !== plan.axes.length) throw Error(`五官绑定 ${plan.id} 的轴数量被改写`);
    if (plan.stage === 'mouth' || plan.stage === 'brows') {
      // 自由制作步骤允许交换轴、细分采样点和重命名姿势。按参数 ID 核对控制范围。
      for (const expected of plan.axes) {
        const axis = binding.axes.find(item => item.parameterId === expected.parameterId);
        const spec = specs.get(expected.parameterId)!;
        if (!axis || axis.keys[0] !== spec.min || axis.keys.at(-1) !== spec.max) {
          throw Error(`五官绑定 ${plan.id} 的轴 ${expected.parameterId} 未覆盖参数范围`);
        }
      }
      continue;
    }
    for (const [index, axis] of binding.axes.entries()) {
      const expected = plan.axes[index];
      if (axis.parameterId !== expected.parameterId
        || !containsBoundaryKeys(axis.keys, expected.keys)
        || (axis.interpolation ?? 'linear') !== 'linear' || (axis.outOfRange ?? 'disable') !== 'clamp') {
        throw Error(`五官绑定 ${plan.id} 的轴 ${expected.parameterId} 被改写`);
      }
    }
    for (const [slot, pose] of Object.entries(plan.keyforms)) {
      const actual = bindingSlot(plan.axes, binding.axes, slot);
      if (binding.keyforms[actual] !== pose) {
        throw Error(`五官绑定 ${plan.id} 的边界 keyform ${slot}（${pose}）被改写`);
      }
    }
  }
}
