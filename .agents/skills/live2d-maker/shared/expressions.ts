import { createFormGroup, resolveGroup, validateSnapshot } from './deformer/mutate.js';
import type { BindingAxis, ParameterBinding, ParameterSpec, StepSnapshot } from './deformer/types.js';
import { facialTongueLayers } from './facial-rig.ts';

/** 表情差分的独立 section 标识；位于五官验收之后。 */
export const expressionsSection = 'expressions';

/** 五官验收后的可选表情阶段。 */
export const expressionsSteps = [
  'step01_preparation',
  'step02_artwork',
  'step03_binding',
  'step04_verify',
] as const;
export type ExpressionsStep = typeof expressionsSteps[number];

/** 表情参数范围；替换眼使用离散步进，其余为 0–1 强度。 */
export const expressionParameterSpecs: readonly (ParameterSpec & { name: string })[] = [
  { id: 'ParamCheek', name: '脸红', min: 0, max: 1, default: 0 },
  { id: 'ParamTear', name: '含泪', min: 0, max: 1, default: 0 },
  { id: 'ParamTearFlow', name: '落泪', min: 0, max: 1, default: 0 },
  { id: 'ParamAngerMark', name: '生气符号', min: 0, max: 1, default: 0 },
  { id: 'ParamSweat', name: '流汗', min: 0, max: 1, default: 0 },
  { id: 'ParamQuestion', name: '问号', min: 0, max: 1, default: 0 },
  { id: 'ParamDarkFace', name: '黑脸', min: 0, max: 1, default: 0 },
  { id: 'ParamStar', name: '周围星光', min: 0, max: 1, default: 0 },
  { id: 'ParamEyeStyle', name: '眼部替换', min: 0, max: 6, default: 0 },
];

/** 表情参数 ID 集合，用于面板与导出筛选。 */
export const expressionParameterIds: ReadonlySet<string> = new Set(expressionParameterSpecs.map(spec => spec.id));

/** 两组独立差分。 */
export const expressionFormGroups = {
  face: 'expression-face',
  eyeStyle: 'expression-eye-style',
} as const;

/** 单轴差分绑定定义；一条绑定只驱动一个参数。 */
export type ExpressionBindingPlan = {
  id: string;
  label: string;
  source: string;
  parameterId: string;
  /** 参数关键值，必须包含默认值。 */
  keys: readonly number[];
  /** 参数默认值对应的 keyform 姿势名。 */
  rest: string;
  /** 除 rest 外需要制作的姿势；每个姿势都应产生可见变化。 */
  poses: readonly string[];
  interpolation?: 'linear' | 'step';
  /** 该绑定属于最小验收范围时列出必须制作的姿势；任选其一即可。 */
  requiredPoses?: readonly string[];
};

const axis = (parameterId: string, keys: readonly number[], interpolation: 'linear' | 'step' = 'linear'): BindingAxis =>
  ({ parameterId, keys: [...keys], interpolation, outOfRange: 'clamp' });

export const expressionBindingPlans: readonly ExpressionBindingPlan[] = [
  {
    id: 'cheek', label: '脸红', source: expressionFormGroups.face, parameterId: 'ParamCheek',
    keys: [0, 1], rest: 'rest', poses: ['cheek'], requiredPoses: ['cheek'],
  },
  {
    id: 'tear-hold', label: '含泪', source: expressionFormGroups.face, parameterId: 'ParamTear',
    keys: [0, 1], rest: 'rest', poses: ['tear-hold'], requiredPoses: ['tear-hold'],
  },
  {
    id: 'tear-flow', label: '落泪', source: expressionFormGroups.face, parameterId: 'ParamTearFlow',
    keys: [0, 1], rest: 'rest', poses: ['tear-flow'], requiredPoses: ['tear-flow'],
  },
  {
    id: 'anger-mark', label: '生气符号', source: expressionFormGroups.face, parameterId: 'ParamAngerMark',
    keys: [0, 1], rest: 'rest', poses: ['anger-mark'], requiredPoses: ['anger-mark'],
  },
  {
    id: 'sweat', label: '流汗', source: expressionFormGroups.face, parameterId: 'ParamSweat',
    keys: [0, 1], rest: 'rest', poses: ['sweat'], requiredPoses: ['sweat'],
  },
  {
    id: 'question', label: '问号', source: expressionFormGroups.face, parameterId: 'ParamQuestion',
    keys: [0, 1], rest: 'rest', poses: ['question'], requiredPoses: ['question'],
  },
  {
    id: 'dark-face', label: '黑脸', source: expressionFormGroups.face, parameterId: 'ParamDarkFace',
    keys: [0, 1], rest: 'rest', poses: ['dark-face'], requiredPoses: ['dark-face'],
  },
  {
    id: 'star', label: '星星', source: expressionFormGroups.face, parameterId: 'ParamStar',
    keys: [0, 1], rest: 'rest', poses: ['star-sparkle'], interpolation: 'step',
    requiredPoses: ['star-sparkle'],
  },
  {
    id: 'eye-style', label: '眼部替换', source: expressionFormGroups.eyeStyle, parameterId: 'ParamEyeStyle',
    keys: [0, 1, 2, 3, 4, 5, 6], rest: 'rest', interpolation: 'step',
    poses: ['eye-style-money', 'eye-style-dollar', 'eye-style-heart', 'eye-style-dizzy',
      'star-pupil', 'eye-style-comic-tear'],
    requiredPoses: ['eye-style-money', 'eye-style-dollar', 'eye-style-heart', 'eye-style-dizzy',
      'star-pupil', 'eye-style-comic-tear'],
  },
];

/** 全部绑定与必需姿势；step03、step04 和导出都以此为准。 */
export const requiredBindings: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  expressionBindingPlans.map(plan => [plan.id, plan.requiredPoses ?? plan.poses]));

/** 兼容旧调用方：最小样例即全部必需绑定，不再允许缺项通过。 */
export const minimalRequiredBindings = requiredBindings;

/** 对照参考图必须完成的 15 个预设；step04 与导出缺一即阻断。 */
export const referencePresetIds = [
  'tongue-out', 'cry-hold', 'cry-flow', 'angry', 'blush', 'speechless', 'question', 'dark-face',
  'star-sparkle', 'star-eyes', 'money-eyes', 'dollar-eyes', 'heart-eyes', 'dizzy-eyes',
  'comic-tears',
] as const;

/** 表情类别；基础情绪只复用五官参数。 */
export type ExpressionCategory = 'expression' | 'eye';

/** 替换眼的素材类型与闭眼行为。 */
export const eyeStyleDefinitions = {
  money: { replacement: 'iris', blink: 'follow' },
  dollar: { replacement: 'iris', blink: 'follow' },
  heart: { replacement: 'iris', blink: 'follow' },
  dizzy: { replacement: 'iris', blink: 'follow' },
  'comic-tear': { replacement: 'overlay', blink: 'follow' },
} as const;

/** 一个可触发的表情预设。 */
export type ExpressionPreset = {
  id: string;
  label: string;
  category: ExpressionCategory;
  params: Record<string, number>;
  requires: readonly string[];
  /** 除绑定已制作外还要求的具体姿势。 */
  requiresPoses?: Record<string, readonly string[]>;
  /** 替换眼类型；其他表情为空。 */
  eyeStyle?: { replacement: 'iris' | 'overlay'; blink: string };
  fadeIn: number;
  fadeOut: number;
  hotkey?: string;
  /** 运行时可用性；写入 expressions.json，导出时跳过不可用项。 */
  available?: boolean;
  missing?: string[];
};

/** 表情互斥组；同一时间只保留一个成员。 */
export type ExpressionGroup = { id: string; mode: 'exclusive'; members: readonly string[] };

export type ExpressionCatalog = {
  version: 1;
  kind: 'expressions';
  presets: ExpressionPreset[];
  groups: ExpressionGroup[];
  hotkeys: Record<string, string>;
};

const preset = (id: string, label: string, category: ExpressionCategory, params: Record<string, number>,
  requires: readonly string[] = [], extra: Partial<ExpressionPreset> = {}): ExpressionPreset =>
  ({ id, label, category, params, requires, fadeIn: 0.2, fadeOut: 0.25, ...extra });

/** 只控制差分图层，保留实时五官参数。 */
export const expressionPresets: readonly ExpressionPreset[] = [
  // 吐舌只触发五官阶段注册的 ParamTongue，表情阶段不重复制作舌层形变。
  preset('tongue-out', '吐舌', 'expression', { ParamTongue: 1 }),
  preset('cry-hold', '含泪', 'expression', { ParamTear: 1 }, ['tear-hold']),
  preset('cry-flow', '落泪', 'expression', { ParamTear: 1, ParamTearFlow: 1 }, ['tear-hold', 'tear-flow']),
  preset('angry', '生气', 'expression', { ParamAngerMark: 1 }, ['anger-mark']),
  preset('blush', '脸红', 'expression', { ParamCheek: 1 }, ['cheek']),
  preset('speechless', '无语流汗', 'expression', { ParamSweat: 1 }, ['sweat']),
  preset('question', '问号', 'expression', { ParamQuestion: 1 }, ['question']),
  preset('dark-face', '黑脸', 'expression', { ParamDarkFace: 1 }, ['dark-face']),
  preset('star-sparkle', '星星 1 · 周围闪光', 'expression', { ParamStar: 1 }, ['star'],
    { requiresPoses: { star: ['star-sparkle'] } }),
  preset('star-eyes', '星星 2 · 星形瞳孔', 'eye', { ParamEyeStyle: 5 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['star-pupil'] }, eyeStyle: { replacement: 'iris', blink: 'follow' } }),
  preset('money-eyes', '人民币眼', 'eye', { ParamEyeStyle: 1 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['eye-style-money'] }, eyeStyle: eyeStyleDefinitions.money }),
  preset('dollar-eyes', '美元眼', 'eye', { ParamEyeStyle: 2 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['eye-style-dollar'] }, eyeStyle: eyeStyleDefinitions.dollar }),
  preset('heart-eyes', '爱心眼', 'eye', { ParamEyeStyle: 3 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['eye-style-heart'] }, eyeStyle: eyeStyleDefinitions.heart }),
  preset('dizzy-eyes', '晕晕眼', 'eye', { ParamEyeStyle: 4 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['eye-style-dizzy'] }, eyeStyle: eyeStyleDefinitions.dizzy }),
  preset('comic-tears', '泪目', 'eye', { ParamEyeStyle: 6 }, ['eye-style'],
    { requiresPoses: { 'eye-style': ['eye-style-comic-tear'] }, eyeStyle: eyeStyleDefinitions['comic-tear'] }),
].map((item, index) => ({
  ...item, hotkey: 'Shift+' + ('123456789QWERTY'[index].match(/\d/) ? 'Digit' : 'Key') + '123456789QWERTY'[index],
  ...(item.category === 'eye' ? { fadeIn: 0, fadeOut: 0 } : {}),
}));

/** 表情互斥组：替换眼同时只能选一个样式。 */
export const expressionGroups: readonly ExpressionGroup[] = [
  { id: 'tears', mode: 'exclusive', members: ['cry-hold', 'cry-flow', 'comic-tears'] },
  { id: 'eye-style', mode: 'exclusive', members: expressionPresets.filter(item => item.category === 'eye').map(item => item.id) },
];

/**
 * 按组 ID 读取表情关键形组，兼容绑定的本地标识与跨步后的拥有者路径。
 * @param forms 快照关键形表
 * @param id 组 ID
 */
export function expressionFormGroup(forms: StepSnapshot['forms'], id: string) {
  return resolveGroup(forms, id);
}

/** 读取参数定义；缺失时返回 undefined。 */
function parameterSpec(snapshot: StepSnapshot, id: string): ParameterSpec | undefined {
  return snapshot.parameters.parameters.find(spec => spec.id === id);
}

/** 判断一个 form 姿势是否有可观察的变化（几何、透明度或显隐）。 */
function poseHasChange(form: import('./deformer/types.js').NodePoseForm | undefined): boolean {
  if (!form) return false;
  return Boolean(form.points?.length || form.rotation || form.visible !== undefined
    || form.opacity !== undefined || form.drawOrder !== undefined || form.multiplyColor || form.screenColor);
}

/**
 * 读取绑定实际可到达且已制作的姿势。
 * 只统计该绑定 keyform 引用的、由非默认参数值驱动的姿势，
 * 避免共享 form group 中其他绑定制作的同名姿势被误判为已完成。
 */
function authoredPoses(snapshot: StepSnapshot, bindingId: string): Set<string> {
  const binding = snapshot.parameters.bindings.find(item => item.id === bindingId);
  if (!binding) return new Set();
  let group;
  try { group = expressionFormGroup(snapshot.forms, binding.source); }
  catch { return new Set(); }
  const spec = binding.axes[0] ? parameterSpec(snapshot, binding.axes[0].parameterId) : undefined;
  const reachable = new Set<string>();
  for (const [slot, pose] of Object.entries(binding.keyforms)) {
    const key = binding.axes[0]?.keys[Number(slot)];
    if (key === undefined) continue;
    // 默认键上的 rest 不算制作；其他键引用的姿势才可被参数驱动。
    if (spec && Math.abs(key - spec.default) < 1e-9) continue;
    reachable.add(pose);
  }
  return new Set(Object.entries(group.poses)
    .filter(([pose, targets]) => reachable.has(pose) && Object.values(targets).some(poseHasChange))
    .map(([pose]) => pose));
}

/** 判断绑定是否完成契约要求的全部姿势；不再接受“任一姿势”通过。 */
export function bindingAuthored(snapshot: StepSnapshot, plan: ExpressionBindingPlan): boolean {
  const authored = authoredPoses(snapshot, plan.id);
  const required = plan.requiredPoses ?? plan.poses;
  return required.every(pose => authored.has(pose));
}

/**
 * 判断五官吐舌绑定是否已经制作可用的原舌与外舌关键形。
 * @param snapshot 表情继承的累计快照
 * @returns 参数、绑定与关键形是否齐备
 */
function facialTongueAuthored(snapshot: StepSnapshot): boolean {
  const binding = snapshot.parameters.bindings.find(entry => entry.id === 'mouth-tongue'
    || entry.axes.some(axis => axis.parameterId === 'ParamTongue'));
  if (!binding) return false;
  const tongueAxis = binding.axes.findIndex(axis => axis.parameterId === 'ParamTongue');
  const openAxis = binding.axes.findIndex(axis => axis.parameterId === 'ParamMouthOpenY');
  if (tongueAxis < 0) return false;
  const { source, outer } = facialTongueLayers(snapshot.layers);
  if (!source || !outer) return false;
  const group = resolveGroup(snapshot.forms, binding.source);
  const poses = new Set<string>();
  for (const [slot, pose] of Object.entries(binding.keyforms)) {
    if (pose === 'rest') continue;
    const indices = slot.split(',').map(Number);
    const tongue = binding.axes[tongueAxis].keys[indices[tongueAxis]];
    if (!(tongue > 0)) continue;
    if (openAxis >= 0 && !(binding.axes[openAxis].keys[indices[openAxis]] > 0)) continue;
    poses.add(pose);
  }
  if (!poses.size) return false;
  return [...poses].every(pose => {
    const targets = group.poses[pose];
    return Boolean(targets?.[source.uuid]?.points?.length && targets?.[outer.uuid]?.points?.length);
  });
}

/** 一个预设的可用性与缺失原因；导出与面板共用同一判断。 */
export function presetAvailability(snapshot: StepSnapshot, item: ExpressionPreset): { available: boolean; missing: string[] } {
  const missing: string[] = [];
  for (const [id, value] of Object.entries(item.params)) {
    const spec = parameterSpec(snapshot, id);
    if (!spec) missing.push(`缺少参数 ${id}`);
    else if (!Number.isFinite(value) || value < spec.min || value > spec.max) missing.push(`参数 ${id} 超出范围`);
  }
  for (const bindingId of item.requires) {
    const binding = snapshot.parameters.bindings.find(entry => entry.id === bindingId);
    if (!binding) { missing.push(`缺少绑定 ${bindingId}`); continue; }
    const plan = expressionBindingPlans.find(entry => entry.id === bindingId);
    if (!plan) { missing.push(`未登记的绑定 ${bindingId}`); continue; }
    const poses = authoredPoses(snapshot, bindingId);
    const required = item.requiresPoses?.[bindingId] ?? plan.requiredPoses ?? plan.poses;
    const absent = required.filter(pose => !poses.has(pose));
    if (absent.length) missing.push(`缺少姿势 ${absent.join(' / ')}`);
  }
  // 吐舌由五官阶段制作；表情阶段只检查继承的舌层、绑定与联合关键形是否齐备。
  if ('ParamTongue' in item.params) {
    const { source, outer } = facialTongueLayers(snapshot.layers);
    if (!source) missing.push('缺少原舌');
    else if (!outer) missing.push('缺少外舌副本');
    else if (!snapshot.parameters.bindings.some(entry => entry.axes.some(axis => axis.parameterId === 'ParamTongue'))) {
      missing.push('缺少五官吐舌绑定');
    } else if (!facialTongueAuthored(snapshot)) missing.push('缺少吐舌联合关键形');
  }
  return { available: missing.length === 0, missing };
}

/**
 * 生成表情目录并按当前快照标记可用性。
 * @param snapshot 累计快照
 * @returns 可写入 expressions.json 的目录
 */
export function buildExpressionCatalog(snapshot: StepSnapshot): ExpressionCatalog {
  const presets = expressionPresets.map(item => {
    const state = presetAvailability(snapshot, item);
    return { ...item, available: state.available, missing: state.missing };
  });
  const groups = expressionGroups.map(group => ({
    ...group, members: group.members.filter(id => presets.some(item => item.id === id)),
  }));
  const hotkeys = Object.fromEntries(presets.filter(item => item.hotkey).map(item => [item.hotkey!, item.id]));
  return { version: 1, kind: 'expressions', presets, groups, hotkeys };
}

/**
 * 在上游快照上只补齐表情参数定义。
 * 表情绑定与可编辑关键形由绑定步骤单独创建并拥有。
 * @param upstream 已通过验收的上游快照
 * @returns 追加表情参数后的新快照
 */
export function seedExpressionParameters(upstream: StepSnapshot): StepSnapshot {
  const existingSpecs = new Map(upstream.parameters.parameters.map(spec => [spec.id, spec]));
  const addedSpecs: ParameterSpec[] = [];
  for (const template of expressionParameterSpecs) {
    const existing = existingSpecs.get(template.id);
    if (existing) {
      if (existing.min !== template.min || existing.max !== template.max || existing.default !== template.default) {
        throw Error(`表情参数 ${template.id} 已存在但范围不一致，请清理旧数据或换用未制作表情的任务`);
      }
      continue;
    }
    addedSpecs.push({ id: template.id, name: template.name, min: template.min, max: template.max, default: template.default });
  }
  if (!addedSpecs.length) return validateSnapshot(upstream);
  return validateSnapshot({
    ...upstream,
    parameters: { ...upstream.parameters, parameters: [...upstream.parameters.parameters, ...addedSpecs] },
  });
}

/**
 * 在上游快照上补齐表情参数、空姿势与差分绑定。
 * 已存在且一致的条目原样保留，使准备步骤可以重复执行。
 * @param upstream 已通过验收的上游快照
 * @returns 追加表情契约后的新快照
 */
export function seedExpressions(upstream: StepSnapshot): StepSnapshot {
  const base = seedExpressionParameters(upstream);
  const forms = new Map(base.forms);
  const bindings: ParameterBinding[] = [...base.parameters.bindings];
  for (const plan of expressionBindingPlans) {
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
    const index = bindings.findIndex(binding => binding.id === plan.id);
    if (index < 0) {
      bindings.push({
        id: plan.id, source: plan.source, mode: 'blend',
        axes: [axis(plan.parameterId, plan.keys, plan.interpolation)],
        keyforms: seedKeyforms(plan),
      });
      continue;
    }
    // 旧任务可能只有 [0,1] 开关。保留已有 keyform，补齐新增边界键，
    // 使抬臂、摆腕、接触和保持能沿新轴到达。
    const existing = bindings[index] as ParameterBinding, [current] = existing.axes;
    if (existing.source !== plan.source || existing.mode !== 'blend'
      || current.parameterId !== plan.parameterId || current.interpolation !== (plan.interpolation ?? 'linear')) {
      throw Error(`表情绑定 ${plan.id} 已存在但结构不一致，请清理旧数据或换用未制作表情的任务`);
    }
    const missingKeys = plan.keys.filter(key => !current.keys.some(value => Math.abs(value - key) <= 1e-9));
    if (!missingKeys.length) continue;
    const keys = [...current.keys, ...missingKeys].sort((a, b) => a - b);
    const inherited = new Map(current.keys.map((key, slot) => [key, existing.keyforms[String(slot)]]));
    const keyforms: Record<string, string> = {};
    for (const [slot, key] of keys.entries()) {
      const poseSlot = plan.keys.findIndex(value => Math.abs(value - key) <= 1e-9) - 1;
      keyforms[String(slot)] = inherited.get(key)
        ?? (poseSlot >= 0 ? plan.poses[poseSlot] : plan.rest);
    }
    bindings[index] = { ...existing, axes: [{ ...current, keys }], keyforms };
  }

  return validateSnapshot({
    ...base,
    forms,
    parameters: { ...base.parameters, bindings },
  });
}

/** 判断边界键是否按顺序包含在实际键中。 */
function containsBoundaryKeys(actual: readonly number[], boundary: readonly number[]): boolean {
  let cursor = 0;
  for (const key of boundary) {
    while (cursor < actual.length && actual[cursor] !== key) cursor++;
    if (cursor >= actual.length) return false;
    cursor++;
  }
  return true;
}

/**
 * 校验表情参数与绑定契约未被改写。
 * 参数范围、默认值、绑定模式与边界键固定；边界之间可追加关键形。
 * @param snapshot 当前快照
 * @throws 当参数范围、绑定轴或边界 keyform 与契约不一致时
 */
export function assertExpressionsContract(snapshot: StepSnapshot): void {
  const specs = new Map(snapshot.parameters.parameters.map(spec => [spec.id, spec]));
  for (const expected of expressionParameterSpecs) {
    const current = specs.get(expected.id);
    if (!current) throw Error(`缺少表情参数 ${expected.id}，请先完成 step01_preparation`);
    if (current.min !== expected.min || current.max !== expected.max || current.default !== expected.default) {
      throw Error(`表情参数 ${expected.id} 的范围或默认值被改写`);
    }
  }
  const bindings = new Map(snapshot.parameters.bindings.map(binding => [binding.id, binding]));
  for (const plan of expressionBindingPlans) {
    const binding = bindings.get(plan.id);
    if (!binding) throw Error(`缺少表情绑定 ${plan.id}`);
    let group;
    try { group = expressionFormGroup(snapshot.forms, binding.source); }
    catch { group = undefined; }
    if (binding.mode !== 'blend' || !group || group.id !== plan.source) {
      throw Error(`表情绑定 ${plan.id} 的模式或来源被改写`);
    }
    if (binding.axes.length !== 1) throw Error(`表情绑定 ${plan.id} 的轴数量被改写`);
    const [current] = binding.axes;
    if (current.parameterId !== plan.parameterId || !containsBoundaryKeys(current.keys, plan.keys)
      || (current.interpolation ?? 'linear') !== (plan.interpolation ?? 'linear')
      || (current.outOfRange ?? 'disable') !== 'clamp') {
      throw Error(`表情绑定 ${plan.id} 的轴 ${plan.parameterId} 被改写`);
    }
    for (const [slot, pose] of Object.entries(seedKeyforms(plan))) {
      const value = plan.keys[Number(slot)];
      const index = current.keys.indexOf(value);
      if (index < 0 || binding.keyforms[String(index)] !== pose) {
        throw Error(`表情绑定 ${plan.id} 的边界 keyform ${value}（${pose}）被改写`);
      }
    }
  }
}

/** 契约规定的 keyform 映射；与 seedExpressions 使用同一规则。 */
export function seedKeyforms(plan: ExpressionBindingPlan): Record<string, string> {
  return Object.fromEntries(plan.keys.map((key, index) => [
    String(index), key === 0 ? plan.rest : plan.poses[index - 1],
  ]));
}

/** 表情差分参数可叠加；离散替换和五官参数（如 ParamTongue）使用绝对值。 */
export function expressionBlend(parameterId: string): 'Add' | 'Overwrite' {
  return parameterId !== 'ParamEyeStyle' && parameterId !== 'ParamStar' &&
    expressionParameterSpecs.some(spec => spec.id === parameterId) ? 'Add' : 'Overwrite';
}

/**
 * 表情导出为 Cubism exp3 文档。
 * @param item 已可用的预设
 * @returns .exp3.json 内容
 */
export function expressionDocument(item: ExpressionPreset) {
  return {
    Type: 'Live2D Expression',
    FadeInTime: item.fadeIn,
    FadeOutTime: item.fadeOut,
    Parameters: Object.entries(item.params).map(([Id, Value]) => ({ Id, Value, Blend: expressionBlend(Id) })),
  };
}

/** 诊断项；error 阻断验收，warning 记录缺失能力。 */
export type ExpressionDiagnostic = {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  objectId?: string;
};

/**
 * 校验表情目录：参数范围、绑定引用、必需项与互斥组。
 * 15 个参考预设和所有必需绑定姿势缺一即报错，避免用参数存在冒充素材完成。
 * @param snapshot 累计快照
 * @param catalog expressions.json
 * @param requiredBindingPoses 必须完成的绑定，默认取全部差分绑定
 * @param requiredPresets 必须完成的预设 ID，默认取 15 个参考预设
 */
export function validateExpressionCatalog(snapshot: StepSnapshot, catalog: ExpressionCatalog,
  requiredBindingPoses: Readonly<Record<string, readonly string[]>> = requiredBindings,
  requiredPresets: readonly string[] = referencePresetIds): ExpressionDiagnostic[] {
  assertExpressionsContract(snapshot);
  const diagnostics: ExpressionDiagnostic[] = [];
  const ids = new Set<string>();
  const hotkeys = new Map<string, string>();
  for (const item of catalog.presets) {
    if (ids.has(item.id)) diagnostics.push({ severity: 'error', code: 'DUPLICATE_EXPRESSION', message: '表情预设 ID 重复：' + item.id, objectId: item.id });
    ids.add(item.id);
    if (item.hotkey) {
      const owner = hotkeys.get(item.hotkey);
      if (owner) diagnostics.push({ severity: 'error', code: 'HOTKEY_CONFLICT', message: `快捷键 ${item.hotkey} 同时绑定 ${owner} 与 ${item.id}`, objectId: item.id });
      else hotkeys.set(item.hotkey, item.id);
    }
    const state = presetAvailability(snapshot, item);
    if (item.available !== state.available) {
      diagnostics.push({ severity: 'error', code: 'EXPRESSION_AVAILABILITY_STALE', message: `表情 ${item.id} 的可用性记录已过期`, objectId: item.id });
    }
    for (const [id, value] of Object.entries(item.params)) {
      const spec = parameterSpec(snapshot, id);
      const severity = item.available ? 'error' : 'warning';
      if (!spec) diagnostics.push({ severity, code: 'MISSING_PARAMETER', message: `表情 ${item.id} 引用不存在的参数 ${id}`, objectId: item.id });
      else if (!Number.isFinite(value) || value < spec.min || value > spec.max) {
        diagnostics.push({ severity, code: 'PARAMETER_RANGE', message: `表情 ${item.id} 的参数 ${id} 超出范围`, objectId: item.id });
      }
    }
    for (const bindingId of item.requires) {
      if (!expressionBindingPlans.some(plan => plan.id === bindingId)) {
        diagnostics.push({ severity: 'error', code: 'UNKNOWN_BINDING', message: `表情 ${item.id} 引用未登记的绑定 ${bindingId}`, objectId: item.id });
      }
    }
    for (const bindingId of Object.keys(item.requiresPoses ?? {})) {
      if (!item.requires.includes(bindingId)) {
        diagnostics.push({ severity: 'error', code: 'UNKNOWN_REQUIREMENT', message: `表情 ${item.id} 的姿势要求未登记到绑定 ${bindingId}`, objectId: item.id });
      }
    }
    if (!state.available && !item.available) {
      diagnostics.push({ severity: 'warning', code: 'EXPRESSION_ASSET_MISSING', message: `表情 ${item.label} 缺少素材：${state.missing.join('、')}`, objectId: item.id });
    }
  }
  for (const presetId of requiredPresets) {
    const preset = catalog.presets.find(item => item.id === presetId);
    if (!preset) {
      diagnostics.push({ severity: 'error', code: 'REQUIRED_EXPRESSION_MISSING', message: `缺少参考预设 ${presetId}`, objectId: presetId });
      continue;
    }
    const state = presetAvailability(snapshot, preset);
    if (!state.available) {
      // 缺少原舌只让吐舌不可用；其余 14 项表情仍可验收并明确报告缺失。
      const onlyTongueAsset = presetId === 'tongue-out'
        && state.missing.length > 0 && state.missing.every(reason => /缺少原舌|缺少外舌副本/.test(reason));
      diagnostics.push({
        severity: onlyTongueAsset ? 'warning' : 'error',
        code: onlyTongueAsset ? 'TONGUE_UNAVAILABLE' : 'REQUIRED_EXPRESSION_MISSING',
        message: onlyTongueAsset
          ? `吐舌不可用：${state.missing.join('、')}；其余表情继续交付`
          : `参考预设 ${preset.label} 未完成：${state.missing.join('、')}`,
        objectId: presetId,
      });
    }
  }
  for (const [bindingId, poses] of Object.entries(requiredBindingPoses)) {
    const plan = expressionBindingPlans.find(item => item.id === bindingId);
    if (!plan) {
      diagnostics.push({ severity: 'error', code: 'UNKNOWN_BINDING', message: '必需绑定未登记：' + bindingId, objectId: bindingId });
      continue;
    }
    const authored = authoredPoses(snapshot, bindingId);
    const absent = poses.filter(pose => !authored.has(pose));
    if (absent.length) {
      diagnostics.push({ severity: 'error', code: 'REQUIRED_ASSET_MISSING',
        message: `${plan.label}缺少必需姿势：${absent.join(' / ')}`, objectId: bindingId });
    }
  }
  for (const group of catalog.groups) {
    if (group.mode !== 'exclusive') {
      diagnostics.push({ severity: 'error', code: 'INVALID_GROUP', message: '互斥组模式无效：' + group.id, objectId: group.id });
    }
    for (const member of group.members) {
      if (!ids.has(member)) diagnostics.push({ severity: 'error', code: 'MISSING_GROUP_MEMBER', message: `互斥组 ${group.id} 引用不存在的表情 ${member}`, objectId: group.id });
    }
  }
  // 必需互斥组必须实际包含所有可用成员，切换时才能先释放旧样式。
  for (const required of expressionGroups) {
    const group = catalog.groups.find(item => item.id === required.id);
    if (!group) {
      diagnostics.push({ severity: 'error', code: 'MISSING_GROUP', message: `缺少表情互斥组 ${required.id}`, objectId: required.id });
      continue;
    }
    for (const member of required.members) {
      const preset = catalog.presets.find(item => item.id === member);
      if (preset?.available && !group.members.includes(member)) {
        diagnostics.push({ severity: 'error', code: 'GROUP_MEMBER_MISSING', message: `互斥组 ${group.id} 缺少可用成员 ${member}`, objectId: member });
      }
    }
  }
  for (const [key, id] of Object.entries(catalog.hotkeys ?? {})) {
    if (!ids.has(id)) diagnostics.push({ severity: 'error', code: 'HOTKEY_TARGET', message: `快捷键 ${key} 引用不存在的表情 ${id}`, objectId: key });
  }
  return diagnostics;
}

export function overviewSvg(catalog: ExpressionCatalog): string {
  const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const rows = catalog.presets.map((item, index) =>
    `<text x="24" y="${72 + index * 26}" class="preset${item.available ? '' : ' missing'}">${esc(item.label)} · ${esc(item.id)}</text>`
    + `<text x="360" y="${72 + index * 26}" class="detail">${esc(Object.entries(item.params).map(([id, value]) => id + '=' + value).join('  '))}</text>`
    + `<text x="720" y="${72 + index * 26}" class="detail">${item.available ? '可用' : '缺失：' + esc((item.missing ?? []).join('、'))}</text>`);
  const height = 96 + catalog.presets.length * 26;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="${height}" viewBox="0 0 1280 ${height}">`
    + '<style>text{font-family:sans-serif;font-size:13px}.title{font-size:18px;font-weight:700}.preset{fill:#222}.missing{fill:#a33}.detail{fill:#555;font-size:12px}</style>'
    + '<rect width="100%" height="100%" fill="#fff"/>'
    + '<text x="24" y="34" class="title">表情差分总览</text>'
    + '<text x="24" y="56" class="detail">红色为缺少素材或绑定的预设；实际效果需在工作台或播放器复验。</text>'
    + rows.join('')
    + '</svg>';
}
