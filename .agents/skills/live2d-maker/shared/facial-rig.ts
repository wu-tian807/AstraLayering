import { createFormGroup, validateSnapshot } from './deformer/mutate.js';
import type { BindingAxis, ParameterBinding, ParameterSpec, StepSnapshot } from './deformer/types.js';

/** 五官绑定的独立 section 标识。 */
export const facialRigSection = 'facial-rig' as const;

export const facialEyeRounds: Readonly<Record<string, readonly string[]>> = {
  initial: ['eye-l-open'],
  right: ['eye-r-open'],
  gaze: ['eye-ball-x', 'eye-ball-y'],
};

/** 五官绑定的步骤顺序：画稿补全、隐藏非基础图案、基础嘴形（step03）、二阶嘴部（step04），其余旧步骤暂迁至 step91–step95。 */
export const facialRigSteps = [
  'step01_artwork',
  'step02_clean-overlays',
  'step03_mouth',
  'step04_mouth-extra',
  'step91_legacy-preparation',
  'step92_legacy-eyes',
  'step93_legacy-brows',
  'step94_legacy-smile',
  'step95_legacy-verify',
] as const;
export type FacialRigStep = typeof facialRigSteps[number];

/** 需要完成的制作阶段；preparation 只写入参数与空绑定。 */
export type FacialRigStage = 'preparation' | 'eyes' | 'brows' | 'mouth' | 'mouthExtra' | 'smile' | 'all';

/** 五官参数固定范围。ID 与 Cubism 标准参数一致，便于 SDK 直接识别。 */
export const facialParameterSpecs: readonly (ParameterSpec & { name: string })[] = [
  { id: 'ParamEyeLOpen', name: '左眼开合', min: 0, max: 1, default: 1 },
  { id: 'ParamEyeROpen', name: '右眼开合', min: 0, max: 1, default: 1 },
  { id: 'ParamEyeBallX', name: '视线 X', min: -1, max: 1, default: 0 },
  { id: 'ParamEyeBallY', name: '视线 Y', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowLY', name: '左眉高度', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowRY', name: '右眉高度', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowLAngle', name: '左眉角度', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowRAngle', name: '右眉角度', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowLForm', name: '左眉形状', min: -1, max: 1, default: 0 },
  { id: 'ParamBrowRForm', name: '右眉形状', min: -1, max: 1, default: 0 },
  { id: 'ParamMouthOpenY', name: '嘴部开合', min: 0, max: 1, default: 0 },
  { id: 'ParamMouthForm', name: '嘴部形状', min: -1, max: 1, default: 0 },
  { id: 'ParamMouthX', name: '嘴部左右', min: -1, max: 1, default: 0 },
  { id: 'ParamCheekPuff', name: '鼓腮', min: 0, max: 1, default: 0 },
  { id: 'ParamEyeLSmile', name: '左眼微笑', min: 0, max: 1, default: 0 },
  { id: 'ParamEyeRSmile', name: '右眼微笑', min: 0, max: 1, default: 0 },
];

/** 五官参数 ID 集合。 */
export const facialParameterIds: ReadonlySet<string> = new Set(facialParameterSpecs.map(spec => spec.id));

/** 五官绑定使用的 form group；直接写成裸 ID，保存为 forms/<ID>.json。 */
export const facialFormGroups = {
  eyeLeft: 'facial-eye-left',
  eyeRight: 'facial-eye-right',
  eyeBall: 'facial-eye-ball',
  browLeft: 'facial-brow-left',
  browRight: 'facial-brow-right',
  mouth: 'facial-mouth',
  mouthExtra: 'facial-mouth-extra',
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

/** 首版与第二阶段共 14 个参数；每个参数只由一条 blend 绑定驱动。 */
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
  {
    id: 'mouth-x', label: '嘴部左右（歪嘴）', source: facialFormGroups.mouthExtra, stage: 'mouthExtra',
    axes: [signed3('ParamMouthX')],
    keyforms: { '0': 'mouth-x-left', '1': 'rest', '2': 'mouth-x-right' },
    poses: ['mouth-x-left', 'mouth-x-right'],
  },
  {
    id: 'cheek-puff', label: '鼓腮', source: facialFormGroups.mouthExtra, stage: 'mouthExtra',
    axes: [openAxis('ParamCheekPuff')],
    keyforms: { '0': 'rest', '1': 'cheek-puff' },
    poses: ['cheek-puff'],
  },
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

function plansWithMouthRest(mouthRest: number): readonly FacialBindingPlan[] {
  if (mouthRest === 0) return facialBindingPlans;
  const mouthPlan = buildMouthPlan(mouthRest);
  return facialBindingPlans.map(plan => plan.stage === 'mouth' ? mouthPlan : plan);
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
  const mouthParamIds = new Set(['ParamMouthOpenY', 'ParamMouthForm']);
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
  const existingGroup = forms.get(mouthPlan.source);
  if (existingGroup) {
    const poses = { ...existingGroup.poses };
    let changed = false;
    for (const pose of mouthPlan.poses) {
      if (Object.hasOwn(poses, pose)) continue;
      poses[pose] = {};
      changed = true;
    }
    if (changed) forms.set(mouthPlan.source, createFormGroup(existingGroup.id, poses));
  } else {
    forms.set(mouthPlan.source, createFormGroup(mouthPlan.source,
      Object.fromEntries(mouthPlan.poses.map(pose => [pose, {}]))));
  }
  const bindings: ParameterBinding[] = [...upstream.parameters.bindings];
  if (!bindings.some(binding => binding.id === mouthPlan.id)) {
    bindings.push({
      id: mouthPlan.id,
      source: mouthPlan.source,
      mode: 'blend',
      axes: mouthPlan.axes.map(axis => ({ ...axis, keys: [...axis.keys] })),
      keyforms: { ...mouthPlan.keyforms },
    });
  }
  return validateSnapshot({
    ...upstream,
    forms,
    parameters: { ...upstream.parameters, parameters: [...upstream.parameters.parameters, ...addedSpecs], bindings },
  });
}

/**
 * 仅在上游快照上补齐二阶嘴部参数（ParamMouthX 歪嘴、ParamCheekPuff 鼓腮）、blend 绑定与空姿势组（step04_mouth-extra 专用）。
 * 幂等可重复执行；不触碰 step03_mouth 的 4×4 嘴形，也不改动 vtube.json。
 */
export function seedFacialMouthExtra(upstream: StepSnapshot): StepSnapshot {
  const extraPlans = facialBindingsForStage('mouthExtra');
  const extraParamIds = new Set(['ParamMouthX', 'ParamCheekPuff']);
  const existingSpecs = new Map(upstream.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  for (const spec of facialParameterSpecs) {
    if (!extraParamIds.has(spec.id)) continue;
    const existing = existingSpecs.get(spec.id);
    if (existing) {
      if (existing.min !== spec.min || existing.max !== spec.max || existing.default !== spec.default) {
        throw Error(`二阶嘴部参数 ${spec.id} 已存在但范围不一致，请清理旧数据或换用未制作五官的任务`);
      }
      continue;
    }
    addedSpecs.push({ id: spec.id, name: spec.name, min: spec.min, max: spec.max, default: spec.default });
  }
  const forms = new Map(upstream.forms);
  const bindings: ParameterBinding[] = [...upstream.parameters.bindings];
  for (const plan of extraPlans) {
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
