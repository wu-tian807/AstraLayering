// 标准参数只定义身份和展示顺序。实际范围、物理角色和面捕关系以当前快照为准。
// 保持五官制作时的写入顺序，工作台按 section 展示。
const face = [
  { section: 'eyes', id: 'ParamEyeLOpen', name: '左眼开合', description: '左眼由闭合到睁开的程度。', min: 0, max: 1, default: 1 },
  { section: 'eyes', id: 'ParamEyeROpen', name: '右眼开合', description: '右眼由闭合到睁开的程度。', min: 0, max: 1, default: 1 },
  { section: 'gaze', id: 'ParamEyeBallX', name: '视线 X', description: '双眼视线的水平偏转。', min: -1, max: 1, default: 0 },
  { section: 'gaze', id: 'ParamEyeBallY', name: '视线 Y', description: '双眼视线的垂直偏转。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLY', name: '左眉高度', description: '左眉整体高度。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRY', name: '右眉高度', description: '右眉整体高度。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLAngle', name: '左眉角度', description: '左眉眉头与眉尾的相对高低。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRAngle', name: '右眉角度', description: '右眉眉头与眉尾的相对高低。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowLForm', name: '左眉形状', description: '左眉弧度与局部表情形态。', min: -1, max: 1, default: 0 },
  { section: 'brows', id: 'ParamBrowRForm', name: '右眉形状', description: '右眉弧度与局部表情形态。', min: -1, max: 1, default: 0 },
  { section: 'mouth', id: 'ParamMouthOpenY', name: '嘴部开合', description: '上下唇的开合程度。', min: 0, max: 1, default: 0 },
  { section: 'mouth', id: 'ParamMouthForm', name: '嘴部形状', description: '嘴角与唇弧的表情变化。', min: -1, max: 1, default: 0 },
  { section: 'eyes', id: 'ParamEyeLSmile', name: '左眼微笑', description: '左眼微笑时眼睑和眼角的变化。', min: 0, max: 1, default: 0 },
  { section: 'eyes', id: 'ParamEyeRSmile', name: '右眼微笑', description: '右眼微笑时眼睑和眼角的变化。', min: 0, max: 1, default: 0 },
];
export const facialParameterSpecs = face.map(({ section, ...spec }) => spec);
export const FACE_PARAM_GROUPS = Object.entries({ eyes: '眼部', gaze: '视线', brows: '眉毛', mouth: '嘴部' })
  .map(([id, label]) => ({ id, label, ids: face.filter(p => p.section === id).map(p => p.id) }));
export const FACE_PARAM_IDS = new Set(FACE_PARAM_GROUPS.flatMap(group => group.ids));

// 标准姿态轴只定义 Live2D 官方主轴。实际范围、物理角色和面捕关系以当前快照为准。
export const POSE_AXES = {
  head: {
    X: { id: 'ParamAngleX', label: 'X 转头', description: '左右转头，负值朝画面左侧，正值朝右侧。' },
    Y: { id: 'ParamAngleY', label: 'Y 俯仰', description: '头部俯仰，负值低头，正值抬头。' },
    Z: { id: 'ParamAngleZ', label: 'Z 歪头', description: '头部绕颈部支点左右歪头。' },
  },
  body: {
    X: { id: 'ParamBodyAngleX', label: 'X 转身', description: '身体绕竖轴左右转身。' },
    Y: { id: 'ParamBodyAngleY', label: 'Y 俯仰', description: '胸肩与领口随躯干前后俯仰。' },
    Z: { id: 'ParamBodyAngleZ', label: 'Z 侧倾', description: '身体向左右侧倾。' },
  },
  position: {
    PosX: { id: 'ParamBodyPosX', label: 'X 角色横移', description: '角色整体在画面中左右挪动。' },
    PosZ: { id: 'ParamBodyPosZ', label: 'Z 日常远近', description: '角色相对镜头的轻微远近透视，从原位向负方向靠近，向正方向退远。' },
  },
};

export const PARAMETER_GROUPS = {
  face: '五官', head: '头部九轴', body: '身体九轴', position: '身体位置', vtube: 'VTuber 参数', other: '其他',
};
export const BREATH_PARAM_SPEC = { id: 'ParamBreath', name: '呼吸', min: 0, max: 1, default: 0 };
const definitions = new Map();
export const POSE_AXIS_IDS = new Set();
for (const { id, description } of face) definitions.set(id, { group: 'face', description });
for (const [group, axes] of Object.entries(POSE_AXES)) {
  for (const { id, description } of Object.values(axes)) {
    definitions.set(id, { group, description });
    POSE_AXIS_IDS.add(id);
  }
}
definitions.set(BREATH_PARAM_SPEC.id, { group: 'body', description: '独立的呼吸起伏。' });

export function parameterDescription(spec) {
  return spec.description ?? definitions.get(spec.id)?.description;
}
export const STANDARD_PARAM_IDS = new Set(definitions.keys());

// Shapes omit their fixed neutral key. Sampling and display include it.
export function blendAxis(parameterId, { deltas }) {
  const keys = [0, ...deltas.map(d => d.value)].sort((a, b) => a - b);
  return { parameterId, keys, interpolation: 'linear', outOfRange: 'clamp' };
}

export function* objectAxes({ grid, blendShapes }) {
  if (grid) yield* grid.axes;
  for (const [id, shape] of Object.entries(blendShapes ?? {})) yield blendAxis(id, shape);
}

// A legacy grid reads every object in its named poses.
export function* gridEntries(doc) {
  if (doc.version === 2) {
    for (const [id, { grid }] of Object.entries(doc.objects)) if (grid) yield [id, grid];
  } else {
    for (const binding of doc.bindings ?? []) yield [undefined, binding];
  }
}

export function* objectTables({ grid, blendShapes }) {
  if (grid) yield grid;
  yield* Object.values(blendShapes ?? {});
}

export function poseNames(table) {
  return table.keyforms ? Object.values(table.keyforms) : table.deltas.map(d => d.pose);
}

export function* formTables(doc) {
  if (doc.version === 1) yield* doc.bindings;
  else for (const object of Object.values(doc.objects)) yield* objectTables(object);
}

// A path selects exactly one file. A bare ID can also refer to a group
// loaded under its path. Null denotes two different owners of that ID.
export function findFormGroup(forms, source) {
  const exact = forms.get(source);
  if (exact) return exact;
  if (source.includes('/')) return /^forms\/[^/]+\.json$/.test(source) ? forms.get(source.slice(6, -5)) : undefined;
  let found;
  for (const group of forms.values()) if (group.id === source) {
    if (found && found !== group) return null;
    found = group;
  }
  return found;
}

export function formSources(doc) {
  return new Set(Array.from(formTables(doc), table => table.source));
}

// Later stages must not upgrade a v1 model implicitly.
export function appendParameters(doc, specs) {
  const added = specs.map(spec => doc.version === 2 ? { kind: 'ordinary', ...spec } : { ...spec });
  return { ...doc, parameters: [...doc.parameters, ...added] };
}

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
  const poseDrivers = new Map();
  for (const group of physics?.groups ?? []) {
    for (const input of group.inputs) {
      if (!inputTypes.has(input.param)) inputTypes.set(input.param, input.type);
    }
    const driver = group.inputs.find(input => !outputs.has(input.param) && !locked.has(input.param))?.param;
    if (driver) {
      for (const output of group.outputs) {
        if (POSE_AXIS_IDS.has(output.param) && !poseDrivers.has(output.param)) poseDrivers.set(output.param, driver);
      }
    }
  }
  const byId = new Map();
  for (const spec of parameters.parameters) {
    const id = spec.id;
    const reason = outputs.has(id) ? '物理输出' : locked.has(id) ? '本轮锁定' : undefined;
    const driver = poseDrivers.get(id);
    byId.set(id, {
      spec, ...(definitions.get(id) ?? { group: 'other' }), ...(driver ? { driver } : {}),
      description: parameterDescription(spec), reason, keys: new Map(), grids: new Map(), axes: [],
      physicsInput: !reason ? inputTypes.get(id) : undefined, mappings: [],
    });
  }
  function index(id, axis, grid) {
    const entry = byId.get(axis.parameterId);
    if (!entry) return;
    if (grid) entry.grids.set(id, grid);
    entry.axes.push(axis);
    for (const key of axis.keys) {
      if (!entry.keys.has(key)) entry.keys.set(key, []);
      entry.keys.get(key).push(id);
    }
  }
  for (const [id, grid] of gridEntries(parameters)) {
    for (const axis of grid.axes) index(id ?? grid.id, axis, grid);
  }
  for (const [id, object] of Object.entries(parameters.objects ?? {})) {
    for (const [driver, shape] of Object.entries(object.blendShapes ?? {})) index(id, blendAxis(driver, shape));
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
  const rawPos = vtube?.ModelPositionMovement;
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const positionMovement = {
    Use: rawPos?.Use === true,
    X: num(rawPos?.X),
    Y: num(rawPos?.Y),
    Z: num(rawPos?.Z),
    SmoothingX: Math.max(0, num(rawPos?.SmoothingX)),
    SmoothingY: Math.max(0, num(rawPos?.SmoothingY)),
    SmoothingZ: Math.max(0, num(rawPos?.SmoothingZ)),
  };
  if (positionMovement.Use) {
    for (const [axis, signal] of [['X', 'FacePositionX'], ['Y', 'FacePositionY'], ['Z', 'FacePositionZ']]) {
      if (positionMovement[axis] !== 0 && !signals.has(signal)) signals.set(signal, []);
    }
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
  return { groups, views, byId, inputs, outputs, settings, signals, inactive, positionMovement };
}
