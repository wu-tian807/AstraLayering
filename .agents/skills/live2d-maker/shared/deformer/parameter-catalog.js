// 标准参数只定义身份和展示顺序。实际范围、物理角色和面捕关系以当前快照为准。
// 保持五官制作时的写入顺序，工作台按 section 展示。
const face = [
  { section: 'eyes', id: 'ParamEyeLOpen', name: '左眼开合', min: 0, max: 1, default: 1 },
  { section: 'eyes', id: 'ParamEyeROpen', name: '右眼开合', min: 0, max: 1, default: 1 },
  { section: 'gaze', id: 'ParamEyeBallX', name: '视线 X', min: -1, max: 1, default: 0 },
  { section: 'gaze', id: 'ParamEyeBallY', name: '视线 Y', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLY', name: '左眉高度', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRY', name: '右眉高度', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLAngle', name: '左眉角度', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRAngle', name: '右眉角度', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLForm', name: '左眉形状', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRForm', name: '右眉形状', min: -1, max: 1, default: 0 },
  { section: 'mouth', id: 'ParamMouthOpenY', name: '嘴部开合', min: 0, max: 1, default: 0 },
  { section: 'mouth', id: 'ParamMouthForm', name: '嘴部形状', min: -1, max: 1, default: 0 },
  { section: 'eyes', id: 'ParamEyeLSmile', name: '左眼微笑', min: 0, max: 1, default: 0 },
  { section: 'eyes', id: 'ParamEyeRSmile', name: '右眼微笑', min: 0, max: 1, default: 0 },
];
export const facialParameterSpecs = face.map(({ section, ...spec }) => spec);
export const FACE_PARAM_GROUPS = Object.entries({ eyes: '眼部', gaze: '视线', brows: '眉毛', mouth: '嘴部' })
  .map(([id, label]) => ({ id, label, ids: face.filter(p => p.section === id).map(p => p.id) }));
export const FACE_PARAM_IDS = new Set(FACE_PARAM_GROUPS.flatMap(group => group.ids));

// 姿势与驱动是一对标准 ID。驱动是否已经存在、姿势是否变成输出，分别查快照。
export const POSE_AXES = {
  head: {
    X: { id: 'ParamAngleX', driver: 'ParamHeadInputX', label: 'X 转头' },
    Y: { id: 'ParamAngleY', driver: 'ParamHeadInputY', label: 'Y 俯仰' },
    Z: { id: 'ParamAngleZ', driver: 'ParamHeadInputZ', label: 'Z 歪头' },
  },
  body: {
    X: { id: 'ParamBodyAngleX', driver: 'ParamBodyInputX', label: 'X 转身' },
    Y: { id: 'ParamBodyAngleY', driver: 'ParamBodyInputY', label: 'Y 俯仰' },
    Z: { id: 'ParamBodyAngleZ', driver: 'ParamBodyInputZ', label: 'Z 侧倾' },
  },
  position: {
    PosX: { id: 'ParamBodyPosX', driver: 'ParamBodyPosInputX', label: 'X 左右平移' },
    PosY: { id: 'ParamBodyPosY', driver: 'ParamBodyPosInputY', label: 'Y 上下平移' },
    Distance: { id: 'ParamBodyDistance', driver: 'ParamBodyDistanceInput', label: '前后倾' },
  },
};

export const PARAMETER_GROUPS = {
  face: '五官', head: '头部九轴', body: '身体九轴', position: '身体位置', vtube: 'VTuber 参数', other: '其他',
};
export const BREATH_PARAM_SPEC = { id: 'ParamBreath', name: '呼吸', min: 0, max: 1, default: 0 };
const definitions = new Map();
for (const id of FACE_PARAM_IDS) definitions.set(id, { group: 'face' });
for (const [group, axes] of Object.entries(POSE_AXES)) {
  for (const { id, driver } of Object.values(axes)) definitions.set(id, { group, driver });
  for (const { driver } of Object.values(axes)) {
    const role = group !== 'position' ? '九轴输入'
      : driver === POSE_AXES.position.Distance.driver ? '前倾输入' : '平移输入';
    definitions.set(driver, { group, role });
  }
}
definitions.set(BREATH_PARAM_SPEC.id, { group: 'body' });
export const STANDARD_PARAM_IDS = new Set(definitions.keys());

// The registry is searchable before a model uses any of its parameters.
// Only actual snapshot entries participate in simulation and mapping.
export function standardParameterIds(group) {
  const ids = {};
  for (const [id, definition] of definitions) {
    if (!group || group === definition.group) (ids[definition.group] ??= []).push(id);
  }
  return ids;
}

// Apply model limits after the mapping's own range, direction and smoothing.
// Repeat parameters wrap modulo their span instead of clamping at the boundary.
export function clampParameter(spec, value) {
  if (!spec.repeat) return Math.max(spec.min, Math.min(spec.max, value));
  if (value >= spec.min && value <= spec.max) return value;
  const span = spec.max - spec.min;
  if (!(span > 0)) return spec.min;
  let offset = value - spec.min;
  if (Math.abs(offset / span) >= Number.MAX_SAFE_INTEGER) offset = (value % span) - (spec.min % span);
  const remainder = offset % span;
  const wrapped = spec.min + (remainder < 0 ? remainder + span : remainder);
  return wrapped < spec.min || wrapped >= spec.max ? spec.min : wrapped;
}

export function physicsOutputIds(physics) {
  return new Set(physics?.groups.flatMap(group => group.outputs.map(output => output.param)));
}

// 一条中间通道可以同时是上游的输出和下游的输入，不能作为外部驱动。
export function buildParameterCatalog({ parameters, physics, vtube }, lockedIds = []) {
  const locked = new Set(lockedIds);
  const outputs = physicsOutputIds(physics);
  const inputTypes = new Map();
  for (const group of physics?.groups ?? []) {
    for (const input of group.inputs) {
      if (!inputTypes.has(input.param)) inputTypes.set(input.param, input.type);
    }
  }
  const byId = new Map();
  for (const spec of parameters.parameters) {
    const id = spec.id;
    const reason = outputs.has(id) ? '物理输出' : locked.has(id) ? '本轮锁定' : undefined;
    byId.set(id, {
      spec, ...(definitions.get(id) ?? { group: 'other' }), reason,
      physicsInput: !reason ? inputTypes.get(id) : undefined, mappings: [],
    });
  }
  // 已知参数按枚举顺序，其他参数保留模型中的顺序。
  const entries = [];
  for (const id of definitions.keys()) if (byId.has(id)) entries.push(byId.get(id));
  for (const entry of byId.values()) if (entry.group === 'other') entries.push(entry);
  const groups = Object.entries(PARAMETER_GROUPS)
    .filter(([key]) => key !== 'vtube')
    .map(([key, label]) => ({ key, label, items: entries.filter(entry => entry.group === key) }))
    .filter(group => group.items.length);
  const settings = [];
  const signals = new Map();
  const inactive = [];
  for (const setting of vtube?.ParameterSettings ?? []) {
    const entry = byId.get(setting.OutputLive2D);
    if (!entry || entry.reason) {
      inactive.push({ input: setting.Input, target: setting.OutputLive2D, reason: entry?.reason ?? '目标不存在' });
      continue;
    }
    settings.push(setting);
    if (!signals.has(setting.Input)) signals.set(setting.Input, []);
    signals.get(setting.Input).push(setting);
    entry.mappings.push(setting);
  }
  const view = (label, include) => {
    const selected = groups.map(group => ({ ...group, items: group.items.filter(include) }))
      .filter(group => group.items.length);
    return { label, groups: selected, count: selected.reduce((total, group) => total + group.items.length, 0) };
  };
  const views = {
    inputs: view('可控输入', entry => !entry.reason),
    outputs: view('物理输出', entry => outputs.has(entry.spec.id)),
    all: { label: '全部', groups, count: entries.length },
  };
  const inputs = views.inputs.groups.flatMap(group => group.items);
  return { groups, views, byId, inputs, outputs, settings, signals, inactive };
}
