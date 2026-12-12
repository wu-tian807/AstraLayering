import { createFormGroup, validateSnapshot } from './deformer/mutate.js';
import type { BindingAxis, ParameterBinding, ParameterSpec, StepSnapshot } from './deformer/types.js';

/** 五官绑定的独立 section 标识。 */
export const facialRigSection = 'facial-rig' as const;

export const facialEyeRounds: Readonly<Record<string, readonly string[]>> = {
  initial: ['eye-l-open'],
  right: ['eye-r-open'],
  gaze: ['eye-ball-x', 'eye-ball-y'],
};

/** 五官绑定的步骤顺序：准备、眼、眉、嘴、笑眼、验收。 */
export const facialRigSteps = [
  'step01_preparation',
  'step02_eyes',
  'step03_brows',
  'step04_mouth',
  'step05_smile',
  'step06_verify',
] as const;
export type FacialRigStep = typeof facialRigSteps[number];

/** 需要完成的制作阶段；preparation 只写入参数与空绑定。 */
export type FacialRigStage = 'preparation' | 'eyes' | 'brows' | 'mouth' | 'smile' | 'all';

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
} as const;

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
  {
    id: 'mouth-shape', label: '嘴部开合与形状', source: facialFormGroups.mouth, stage: 'mouth',
    axes: [openAxis('ParamMouthOpenY'), signed3('ParamMouthForm')],
    keyforms: {
      '0,0': 'mouth-closed-frown', '0,1': 'rest', '0,2': 'mouth-closed-smile',
      '1,0': 'mouth-open-frown', '1,1': 'mouth-open-natural', '1,2': 'mouth-open-smile',
    },
    poses: ['mouth-closed-frown', 'mouth-closed-smile', 'mouth-open-frown', 'mouth-open-natural', 'mouth-open-smile'],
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
  if (!Number.isFinite(mouthRest) || mouthRest <= 0 || mouthRest >= 1) throw Error('嘴部中性开合须为 0 或介于 0 与 1 之间');
  return facialBindingPlans.map(plan => plan.stage === 'mouth' ? {
    ...plan,
    axes: [signedAxis('ParamMouthOpenY', [0, mouthRest, 1]), plan.axes[1]],
    keyforms: {
      '0,0': 'mouth-closed-frown', '0,1': 'mouth-closed-neutral', '0,2': 'mouth-closed-smile',
      '1,0': 'mouth-neutral-frown', '1,1': 'rest', '1,2': 'mouth-neutral-smile',
      '2,0': 'mouth-open-frown', '2,1': 'mouth-open-natural', '2,2': 'mouth-open-smile',
    },
    poses: [...plan.poses, 'mouth-closed-neutral', 'mouth-neutral-frown', 'mouth-neutral-smile'],
  } : plan);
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
    if (!bindings.some(binding => binding.id === plan.id)) {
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
 * 判断边界键是否按顺序包含在实际键中。
 * 允许 agent 在边界之间追加中间关键形，但不能删除或移动边界键。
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
export function assertFacialContract(snapshot: StepSnapshot, mouthRest = facialMouthRest(snapshot)): void {
  const specs = new Map(snapshot.parameters.parameters.map(spec => [spec.id, spec]));
  for (const spec of facialParameterSpecs) {
    const current = specs.get(spec.id);
    if (!current) throw Error(`缺少五官参数 ${spec.id}，请先完成 step01_preparation`);
    const expectedDefault = spec.id === 'ParamMouthOpenY' ? mouthRest : spec.default;
    if (current.min !== spec.min || current.max !== spec.max || current.default !== expectedDefault) {
      throw Error(`五官参数 ${spec.id} 的范围被改写`);
    }
  }
  const bindings = new Map(snapshot.parameters.bindings.map(binding => [binding.id, binding]));
  for (const plan of plansWithMouthRest(mouthRest)) {
    const binding = bindings.get(plan.id);
    if (!binding) throw Error(`缺少五官绑定 ${plan.id}`);
    if (binding.mode !== 'blend' || binding.source !== plan.source) {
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
