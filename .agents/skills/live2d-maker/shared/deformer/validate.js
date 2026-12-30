import { assertGridCapacity } from './uv-grid.js';
import { findFormGroup, POSE_AXIS_IDS } from './parameter-catalog.js';

export class DeformerValidationError extends Error {
  constructor(code, path, message) {
    super(path + ': ' + message);
    this.name = 'DeformerValidationError';
    this.code = code;
    this.path = path;
  }
}

function fail(code, path, message) {
  throw new DeformerValidationError(code, path, message);
}

function object(value, path) {
  if (!value || typeof value !== 'object' ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail('TYPE', path, 'expected a JSON object');
  }
  return value;
}

function shape(required, optional = {}, extra) {
  return (value, path) => {
    const keys = Object.keys(object(value, path));
    for (const key of Object.keys(required)) {
      if (!keys.includes(key)) fail('REQUIRED', path + '.' + key, 'missing required field');
    }
    return Object.fromEntries(keys.map(key => {
      const field = path + '.' + key;
      const check = Object.hasOwn(required, key) ? required[key] : Object.hasOwn(optional, key) ? optional[key] : extra;
      if (!check) fail('UNKNOWN_FIELD', field, 'unexpected field');
      return [key, check(value[key], field)];
    }));
  };
}

function text(value, path) {
  if (typeof value !== 'string') fail('TYPE', path, 'expected a string');
  return value;
}
function id(value, path) {
  if (!text(value, path).trim()) fail('EMPTY_ID', path, 'expected a nonempty identifier');
  return value;
}
function record(check) {
  return (value, path) => Object.fromEntries(Object.keys(object(value, path)).map(key => {
    const field = path + '[' + JSON.stringify(key) + ']';
    id(key, field);
    return [key, check(value[key], field)];
  }));
}
function list(check) {
  return (value, path) => {
    if (!Array.isArray(value)) fail('TYPE', path, 'expected an array');
    const items = [];
    const length = value.length;
    for (let i = 0; i < length; i++) {
      const field = path + '[' + i + ']';
      if (!Object.hasOwn(value, i)) fail('REQUIRED', field, 'missing array element');
      items.push(check(value[i], field));
    }
    return items;
  };
}
function oneOf(...values) {
  return (value, path) => {
    if (!values.includes(value)) fail('ENUM', path, 'expected one of ' + values.join(', '));
    return value;
  };
}
function finite(value, path) {
  if (!Number.isFinite(value)) fail('NUMBER', path, 'expected a finite number');
  return value;
}
function range(min, max) {
  return (value, path) => {
    finite(value, path);
    if (value < min || value > max) fail('RANGE', path, 'expected a value in [' + min + ', ' + max + ']');
    return value;
  };
}
function positive(value, path) {
  if (finite(value, path) <= 0) fail('RANGE', path, 'expected a positive value');
  return value;
}
function integer(value, path) {
  if (!Number.isSafeInteger(value)) fail('INTEGER', path, 'expected a safe integer');
  return value;
}
function dimension(value, path) {
  return positive(integer(value, path), path);
}
function tuple(size, check) {
  return (value, path) => {
    if (!Array.isArray(value) || value.length !== size) fail('LENGTH', path, 'expected ' + size + ' coordinates');
    return list(check)(value, path);
  };
}
function unique(seen, key, path) {
  if (seen.has(key)) fail('DUPLICATE', path, 'duplicate identifier ' + key);
  seen.add(key);
}
function identified(check) {
  return (value, path) => {
    const ids = new Set();
    return list((item, field) => {
      const result = check(item, field);
      unique(ids, result.id, field + '.id');
      return result;
    })(value, path);
  };
}
function requireRef(table, key, path) {
  if (!table.has(key)) fail('REFERENCE', path, 'unknown identifier ' + key);
}
const bool = oneOf(true, false);
const unit = range(0, 1);
const vec2 = tuple(2, finite);
const color = tuple(3, finite);
const uv = tuple(2, unit);
const parentId = (value, path) => value === null ? null : id(value, path);

function bbox(value, path) {
  const [left, top, right, bottom] = tuple(4, finite)(value, path);
  positive(right - left, path);
  positive(bottom - top, path);
  return [left, top, right, bottom];
}
const nodeFields = { id, parent: parentId };
const nodeOptions = { name: text, mirror: id };
const warp = shape({ ...nodeFields, kind: oneOf('warp'), bbox }, { ...nodeOptions, quad: bool });
const rotation = shape({ ...nodeFields, kind: oneOf('rotation'), pivot: vec2 }, { ...nodeOptions, baseAngle: finite });
const layerOverride = shape({}, {
  doubleSided: bool, textureRepeat: bool, mirror: id, mesh: tuple(2, dimension),
  blendMode: oneOf('normal', 'multiply', 'add'), clip: shape({ by: list(id) }, { invert: bool }),
});
const pair = shape({ id, uvA: uv, uvB: uv, weightA: unit, weightB: unit });
const glue = shape({ id, meshA: id, meshB: id, intensity: unit, pairs: identified(pair) });
const tree = shape({
  version: oneOf(3), kind: oneOf('deformer-tree'),
  deformers: identified((value, path) => {
    const kind = oneOf('rotation', 'warp')(object(value, path).kind, path + '.kind');
    return kind === 'warp' ? warp(value, path) : rotation(value, path);
  }),
}, { axis: finite, parents: record(id), layerOverrides: record(layerOverride), glues: identified(glue) });

function layerCatalog(layers, paintOnly = false) {
  if (layers === undefined) return;
  const ids = new Set();
  for (const layer of layers) {
    if (typeof layer === 'string') ids.add(layer);
    else if (!paintOnly || !layer.nodeType || layer.nodeType === 'paintlayer') ids.add(layer.uuid);
  }
  return ids;
}

export function validateDeformerTree(doc, { layers } = {}) {
  const result = tree(doc, '$');
  const nodes = new Map(result.deformers.map((node, i) => [node.id, { node, path: '$.deformers[' + i + '].parent' }]));
  const targets = new Set(nodes.keys());
  const catalog = layerCatalog(layers);
  const glues = result.glues ?? [];
  for (const [i, g] of glues.entries()) unique(targets, g.id, '$.glues[' + i + '].id');
  if (catalog) {
    for (const layer of catalog) {
      if (targets.has(layer)) fail('CONFLICT', '$', layer + ' is both a native layer and a deformer or Glue');
    }
  }
  function checkLayer(layer, path) {
    if (targets.has(layer)) fail('CONFLICT', path, layer + ' is a deformer or Glue');
    if (catalog) requireRef(catalog, layer, path);
  }
  for (const [i, node] of result.deformers.entries()) {
    if (node.mirror !== undefined) requireRef(nodes, node.mirror, '$.deformers[' + i + '].mirror');
  }
  for (const [i, g] of glues.entries()) {
    checkLayer(g.meshA, '$.glues[' + i + '].meshA');
    checkLayer(g.meshB, '$.glues[' + i + '].meshB');
  }
  const done = new Set();
  for (const { node } of nodes.values()) {
    const chain = new Set();
    let current = node.id;
    while (current !== null && !done.has(current)) {
      const entry = nodes.get(current);
      chain.add(current);
      current = entry.node.parent;
      if (current !== null) requireRef(nodes, current, entry.path);
      if (chain.has(current)) fail('CYCLE', entry.path, 'parent cycle through ' + current);
    }
    for (const visited of chain) done.add(visited);
  }
  for (const [layer, parent] of Object.entries(result.parents ?? {})) {
    const path = '$.parents[' + JSON.stringify(layer) + ']';
    checkLayer(layer, path);
    requireRef(nodes, parent, path);
  }
  for (const [layer, override] of Object.entries(result.layerOverrides ?? {})) {
    const path = '$.layerOverrides[' + JSON.stringify(layer) + ']';
    checkLayer(layer, path);
    if (override.mirror !== undefined) checkLayer(override.mirror, path + '.mirror');
    if (override.mesh !== undefined) {
      try {
        assertGridCapacity(override.mesh[0], override.mesh[1]);
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        fail('GRID', path + '.mesh', error.message);
      }
    }
    for (const [i, clip] of (override.clip?.by ?? []).entries()) {
      const field = path + '.clip.by[' + i + ']';
      if (clip === layer) fail('CONFLICT', field, 'layer cannot clip itself');
      checkLayer(clip, field);
    }
  }
  return result;
}

const rotationPose = shape({}, {
  origin: vec2, translate: vec2, angle: finite, scale: finite, reflectX: bool, reflectY: bool,
});
const poseFields = shape({}, {
  cols: dimension, rows: dimension,
  points: (value, path) => {
    if (!Array.isArray(value)) fail('TYPE', path, 'expected lattice points');
    return value; // Check capacity and length before copying the point array.
  },
  rotation: rotationPose, visible: bool, opacity: unit, drawOrder: finite,
  multiplyColor: color, screenColor: color, glueIntensity: unit,
});
function nodePose(value, path) {
  const pose = poseFields(value, path);
  if (pose.points !== undefined || pose.cols !== undefined || pose.rows !== undefined) {
    if (!pose.points || !pose.cols || !pose.rows) fail('GRID', path, 'a lattice needs cols, rows and points');
    try {
      assertGridCapacity(pose.cols, pose.rows);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      fail('GRID', path, error.message);
    }
    const count = (pose.cols + 1) * (pose.rows + 1);
    const pairs = Array.isArray(pose.points[0]);
    const length = pairs ? count : 2 * count;
    if (pose.points.length !== length) fail('LENGTH', path + '.points', 'expected lattice length ' + length);
    if (pairs) {
      pose.points = list(vec2)(pose.points, path + '.points');
    } else {
      const src = pose.points;
      const out = new Array(length);
      for (let i = 0; i < length; i++) {
        if (!Object.hasOwn(src, i)) fail('REQUIRED', path + '.points[' + i + ']', 'missing array element');
        const v = src[i];
        if (!Number.isFinite(v)) fail('NUMBER', path + '.points[' + i + ']', 'expected a finite number');
        out[i] = v;
      }
      pose.points = out;
    }
  }
  return pose;
}
const group = shape({ version: oneOf(1), kind: oneOf('form-group'), id, poses: record(record(nodePose)) });

export function validateFormGroup(doc) {
  const result = group(doc, '$');
  if (Object.hasOwn(result.poses, 'rest')) fail('RESERVED', '$.poses.rest', 'rest is the implicit neutral pose');
  return result;
}

const parameterFields = { id, min: finite, max: finite, default: finite };
const metadata = { name: text, description: text, repeat: bool };
const legacyParameter = shape(parameterFields, metadata);
const typedParameter = shape({ ...parameterFields, kind: oneOf('ordinary', 'blend_shape') }, metadata);
function parameterSpec(value, path, parse = legacyParameter) {
  const spec = parse(value, path);
  positive(spec.max - spec.min, path + '.max');
  range(spec.min, spec.max)(spec.default, path + '.default');
  if (spec.kind === 'blend_shape') {
    if (POSE_AXIS_IDS.has(spec.id)) fail('PARAMETER_KIND', path, spec.id + ' is an ordinary pose parameter');
    if (spec.default !== 0) fail('DEFAULT', path, spec.id + ' requires a zero BlendShape base');
  }
  return spec;
}
function orderedKeys(value, path) {
  const keys = list(finite)(value, path);
  if (!keys.length) fail('LENGTH', path, 'expected at least one key');
  for (let i = 1; i < keys.length; i++) {
    if (keys[i] <= keys[i - 1]) fail('ORDER', path + '[' + i + ']', 'keys must strictly increase');
  }
  return keys;
}
const axis = shape({ parameterId: id, keys: orderedKeys }, {
  interpolation: oneOf('linear', 'step'), outOfRange: oneOf('disable', 'clamp'),
});
const constraint = shape({ parameterId: id, keys: orderedKeys, weights: list(range(0, Infinity)) });
const gridFields = { source: id, axes: list(axis), keyforms: record(id) };
const binding = shape({ id, ...gridFields, mode: oneOf('primary', 'blend') }, {
  baseKeyIndex: integer, constraints: list(constraint),
});
const parameters = shape({
  version: oneOf(1), kind: oneOf('parameters'), parameters: identified(parameterSpec), bindings: identified(binding),
});
const objectParameters = shape({
  version: oneOf(2), kind: oneOf('parameters'),
  parameters: identified((value, path) => parameterSpec(value, path, typedParameter)),
  objects: record(shape({}, {
    grid: shape(gridFields),
    blendShapes: record(shape({
      source: id, deltas: list(shape({ value: finite, pose: id })),
    }, { constraints: list(constraint) })),
  })),
});

function checkGrid(b, path, specs, ordinary) {
  if (!b.axes.length) fail('LENGTH', path + '.axes', 'expected at least one axis');
  const seen = new Set();
  let combinations = 1;
  for (const [i, a] of b.axes.entries()) {
    const field = path + '.axes[' + i + ']';
    unique(seen, a.parameterId, field + '.parameterId');
    requireRef(specs, a.parameterId, field + '.parameterId');
    const spec = specs.get(a.parameterId);
    if (ordinary && spec.kind !== 'ordinary') fail('PARAMETER_KIND', field, a.parameterId + ' is not an ordinary axis');
    a.keys.forEach((key, j) => range(spec.min, spec.max)(key, field + '.keys[' + j + ']'));
    combinations *= a.keys.length;
    a.interpolation ??= 'linear';
    a.outOfRange ??= 'disable';
  }
  const slots = Object.keys(b.keyforms);
  // Canonical, in-bounds, distinct tuples plus cardinality prove full coverage
  // without expanding an untrusted Cartesian product.
  for (const slot of slots) {
    const indices = slot.split(',');
    if (indices.length !== b.axes.length || indices.some((n, i) =>
      !/^(0|[1-9]\d*)$/.test(n) || Number(n) >= b.axes[i].keys.length)) {
      fail('KEYFORM_INDEX', path + '.keyforms[' + JSON.stringify(slot) + ']', 'invalid axis-index tuple');
    }
  }
  if (slots.length !== combinations) fail('COVERAGE', path + '.keyforms', 'incomplete Cartesian keyforms');
  if (b.baseKeyIndex !== undefined || b.constraints !== undefined) {
    if (b.mode !== 'blend') fail('MODE', path, 'baseKeyIndex and constraints require blend mode');
    if (b.baseKeyIndex !== undefined) range(0, combinations - 1)(b.baseKeyIndex, path + '.baseKeyIndex');
  }
  checkDefaultSlots(b, specs, path);
}

function checkConstraints(constraints, path, specs, driver) {
  const controllers = new Set();
  for (const [i, c] of (constraints ?? []).entries()) {
    const field = path + '.constraints[' + i + ']';
    requireRef(specs, c.parameterId, field + '.parameterId');
    const spec = specs.get(c.parameterId);
    c.keys.forEach((key, j) => range(spec.min, spec.max)(key, field + '.keys[' + j + ']'));
    if (c.keys.length !== c.weights.length) fail('LENGTH', field + '.weights', 'expected one weight per key');
    if (driver !== undefined) {
      unique(controllers, c.parameterId, field);
      if (c.parameterId === driver || c.weights.some(w => w > 1)) {
        fail('CONSTRAINT', field, 'use a different parameter and weights in [0,1]');
      }
    }
  }
}

// Each axis contributes at most two positive weights. Inspect the already
// validated tuples so this check never allocates another Cartesian product.
function defaultAxisSlots(axis, value) {
  const { keys } = axis;
  const hi = keys.findIndex(key => key >= value);
  if (hi >= 0 && keys[hi] === value) return { exact: true, weights: new Map([[hi, 1]]) };
  if (hi <= 0) {
    if (axis.outOfRange === 'disable') return null;
    return { weights: new Map([[hi === 0 ? 0 : keys.length - 1, 1]]) };
  }
  const t = axis.interpolation === 'step' ? 0 : (value - keys[hi - 1]) / (keys[hi] - keys[hi - 1]);
  return { weights: new Map([[hi - 1, 1 - t], [hi, t]]) };
}

function checkDefaultSlots(b, specs, path) {
  const active = b.axes.map(a => defaultAxisSlots(a, specs.get(a.parameterId).default));
  if (active.some(axis => !axis) || active.every(axis => axis.exact)) return;
  let count = 0, activeIndex, allRest = true;
  for (const [slot, pose] of Object.entries(b.keyforms)) {
    const indices = slot.split(',').map(Number);
    let weight = 1, index = 0, stride = 1;
    for (const [i, key] of indices.entries()) {
      weight *= active[i].weights.get(key) ?? 0;
      if (weight === 0) break;
      // Cubism flattens key indices with the first axis varying fastest.
      index += key * stride;
      stride *= b.axes[i].keys.length;
    }
    if (weight > 0) {
      count++;
      activeIndex = index;
      if (pose !== 'rest') allRest = false;
    }
  }
  if (!allRest && !(b.mode === 'blend' && count === 1 && activeIndex === b.baseKeyIndex)) {
    fail('DEFAULT', path + '.keyforms', 'non-neutral binding at the parameter defaults');
  }
}

// A path selects exactly one task source. A bare group ID must be unambiguous.
function formResolver(groups, validate = true) {
  const byId = new Map();
  for (const g of groups.values()) {
    if (byId.has(g.id) && byId.get(g.id) !== g) byId.set(g.id, null);
    else byId.set(g.id, g);
  }
  const checked = new Map();
  return (source, path) => {
    if (!source.includes('/') && byId.get(source) === null) {
      fail('REFERENCE', path, 'ambiguous form source ' + source);
    }
    const g = findFormGroup(groups, source);
    if (!g) fail('REFERENCE', path, 'unknown or ambiguous form source ' + source);
    if (!validate) return g;
    if (!checked.has(g)) checked.set(g, validateFormGroup(g));
    return checked.get(g);
  };
}
function checkSource(source, path) {
  const parts = source.split('/');
  if (source.includes('\\') || /^[A-Za-z]:/.test(source) || parts.some(p => !p || p === '.' || p === '..') ||
      (parts.length > 1 && (parts.at(-2) !== 'forms' || !/^.+\.json$/.test(parts.at(-1))))) {
    fail('SOURCE', path, 'expected a group ID or task-relative forms file');
  }
}

export const channelFields = {
  geometry: ['points', 'rotation'], visible: ['visible'], opacity: ['opacity'], drawOrder: ['drawOrder'],
  color: ['multiplyColor', 'screenColor'], glueIntensity: ['glueIntensity'],
};
const appearance = ['visible', 'opacity', 'multiplyColor', 'screenColor'];
const latticeFields = ['cols', 'rows', 'points'];
const allowedFields = {
  glue: new Set(['glueIntensity']),
  warp: new Set([...latticeFields, ...appearance]),
  rotation: new Set(['rotation', ...appearance]),
  mesh: new Set([...latticeFields, ...appearance, 'drawOrder']),
};

function checkTargetFields(kind, fields, node, path) {
  for (const field of Object.keys(fields)) {
    if (!allowedFields[kind].has(field)) fail('TARGET_TYPE', path, kind + ' target ' + node + ' cannot write ' + field);
  }
}

// Draft poses are editable before any binding references them.
export function validatePoseTarget(snapshot, node, fields) {
  const kind = snapshot.deformers.deformers.find(d => d.id === node)?.kind ??
    (snapshot.deformers.glues?.some(g => g.id === node) ? 'glue' :
      snapshot.layers.some(l => l.uuid === node && l.nodeType === 'paintlayer') ? 'mesh' : undefined);
  if (!kind) fail('REFERENCE', node, 'unknown or non-drawable form target');
  checkTargetFields(kind, fields, node, node);
}

function checkTargets(b, form, owners, targetKinds, layers, path) {
  for (const pose of new Set(Object.values(b.keyforms))) {
    if (pose === 'rest') continue;
    if (!Object.hasOwn(form.poses, pose)) fail('REFERENCE', path + '.keyforms', 'missing pose ' + pose + ' in ' + b.source);
    for (const [node, fields] of Object.entries(form.poses[pose])) {
      if (targetKinds || layers) {
        const kind = targetKinds ? (targetKinds.get(node) ?? 'mesh') : (layers.has(node) ? 'mesh' : undefined);
        if (kind === 'mesh' && layers) requireRef(layers, node, path + '.keyforms');
        if (kind) checkTargetFields(kind, fields, node, path + '.keyforms.' + pose);
      }
      if (b.mode !== 'primary') continue;
      if (!owners.has(node)) owners.set(node, new Map());
      const claimed = owners.get(node);
      for (const [channel, keys] of Object.entries(channelFields)) {
        if (!keys.some(key => Object.hasOwn(fields, key))) continue;
        const owner = claimed.get(channel);
        if (owner !== undefined && owner !== b.id) {
          fail('PRIMARY_CONFLICT', path + '.keyforms', node + '.' + channel + ' already driven by ' + owner);
        }
        claimed.set(channel, b.id);
      }
    }
  }
}
function checkObject(node, { grid, blendShapes }, specs, resolve, kinds, layers) {
  const path = '$.objects[' + JSON.stringify(node) + ']';
  const kind = kinds?.get(node) ?? (layers?.has(node) ? 'mesh' : undefined);
  if (kinds && layers && !kind) fail('REFERENCE', path, 'unknown object ' + node);
  function checkForms(source, names, field, additive) {
    checkSource(source, field + '.source');
    if (!resolve) return;
    const group = resolve(source, field + '.source');
    for (const name of new Set(names)) {
      if (name === 'rest') continue;
      if (!Object.hasOwn(group.poses, name)) fail('REFERENCE', field, 'missing pose ' + name + ' in ' + source);
      const pose = group.poses[name];
      if (!Object.hasOwn(pose, node)) continue;
      const fields = pose[node];
      if (kind) checkTargetFields(kind, fields, node, field);
      if (additive && (fields.visible !== undefined || fields.glueIntensity !== undefined ||
          fields.rotation?.reflectX || fields.rotation?.reflectY)) {
        fail('BLEND_CHANNEL', field, 'switches, reflections and Glue require ordinary keys');
      }
    }
  }
  if (grid) {
    checkGrid(grid, path + '.grid', specs, true);
    checkForms(grid.source, Object.values(grid.keyforms), path + '.grid', false);
  }
  for (const [driver, shape] of Object.entries(blendShapes ?? {})) {
    const field = path + '.blendShapes[' + JSON.stringify(driver) + ']';
    requireRef(specs, driver, field);
    const spec = specs.get(driver);
    if (spec.kind !== 'blend_shape') fail('PARAMETER_KIND', field, driver + ' requires a dedicated blend_shape parameter');
    let previous = -Infinity;
    for (const { value } of shape.deltas) {
      range(spec.min, spec.max)(value, field);
      if (value === 0) fail('DEFAULT', field, 'zero is always rest');
      if (value <= previous) fail('ORDER', field, 'delta keys must strictly increase');
      previous = value;
    }
    checkConstraints(shape.constraints, field, specs, driver);
    checkForms(shape.source, shape.deltas.map(d => d.pose), field, true);
  }
}

// Snapshot editing and preview validate one private copy of each form file.
// Bare IDs and task-relative aliases still point to the same group.
export function validateRig(snapshot) {
  const { layers } = snapshot;
  const deformers = validateDeformerTree(snapshot.deformers, { layers });
  const forms = new Map(), checked = new Map();
  for (const [source, group] of snapshot.forms) {
    if (!checked.has(group)) checked.set(group, validateFormGroup(group));
    forms.set(source, checked.get(group));
  }
  const parameters = checkParameters(snapshot.parameters, deformers, layers, formResolver(forms, false));
  return { deformers, forms, parameters };
}

export function validateParameters(doc, { formGroups, deformerTree, layers } = {}) {
  return checkParameters(doc, deformerTree, layers, formGroups && formResolver(formGroups));
}

function checkParameters(doc, deformerTree, layers, resolve) {
  const result = (doc?.version === 2 ? objectParameters : parameters)(doc, '$');
  const specs = new Map(result.parameters.map(p => [p.id, p]));
  const targetKinds = deformerTree && new Map(deformerTree.deformers.map(d => [d.id, d.kind]));
  for (const g of deformerTree?.glues ?? []) targetKinds.set(g.id, 'glue');
  const catalog = layerCatalog(layers, result.version === 2);
  if (result.version === 2) {
    for (const [node, object] of Object.entries(result.objects)) {
      checkObject(node, object, specs, resolve, targetKinds, catalog);
    }
  } else {
    const owners = new Map();
    for (const [i, b] of result.bindings.entries()) {
      const path = '$.bindings[' + i + ']';
      checkSource(b.source, path + '.source');
      checkGrid(b, path, specs, false);
      checkConstraints(b.constraints, path, specs);
      if (resolve) checkTargets(b, resolve(b.source, path + '.source'), owners, targetKinds, catalog, path);
    }
  }
  return result;
}

const percent = range(0, 100);
const physicsRange = shape({ minimum: finite, maximum: finite, default: finite });
function normalizedRange(value, path) {
  const r = physicsRange(value, path);
  range(r.minimum, r.maximum)(r.default, path + '.default');
  finite(r.maximum - r.default, path + '.maximum');
  finite(r.default - r.minimum, path + '.minimum');
  return r;
}
const physicsGroup = shape({
  id, normalization: shape({ position: normalizedRange, angle: normalizedRange }),
  inputs: list(shape({ param: id, type: oneOf('x', 'y', 'angle'), weight: percent }, { reflect: bool })),
  vertices: list(shape({ position: vec2, mobility: unit, delay: range(0, Infinity), acceleration: range(0, Infinity), radius: range(0, Infinity) })),
  outputs: list(shape({ param: id, vertexIndex: integer, type: oneOf('angle'), scale: finite, weight: percent }, { reflect: bool })),
}, { name: text });
const physics = shape({ version: oneOf(2), kind: oneOf('physics3'), groups: identified(physicsGroup) }, {
  fps: (value, path) => value === undefined ? 60 : range(0, Infinity)(value, path), gravity: vec2, wind: vec2,
});

export function validatePhysics(doc, parameterDoc) {
  const result = physics(doc, '$');
  const ids = parameterDoc && new Set(parameterDoc.parameters.map(p => p.id));
  for (const [i, g] of result.groups.entries()) {
    const path = '$.groups[' + i + ']';
    const weights = { x: 0, y: 0, angle: 0 };
    if (g.vertices.length < 2) fail('LENGTH', path + '.vertices', 'expected at least two vertices');
    for (let j = 1; j < g.vertices.length; j++) {
      positive(g.vertices[j].radius, path + '.vertices[' + j + '].radius');
    }
    for (const [j, input] of g.inputs.entries()) {
      const field = path + '.inputs[' + j + ']';
      if (ids) requireRef(ids, input.param, field + '.param');
      weights[input.type] += input.weight;
      if (weights[input.type] > 100 + 1e-9) fail('WEIGHT_SUM', field + '.weight', input.type + ' input weights exceed 100');
    }
    for (const [j, output] of g.outputs.entries()) {
      const field = path + '.outputs[' + j + ']';
      if (ids) requireRef(ids, output.param, field + '.param');
      range(1, g.vertices.length - 1)(output.vertexIndex, field + '.vertexIndex');
    }
  }
  return { fps: 60, gravity: [0, 1], wind: [0, 0], ...result };
}

const settingFields = shape({
  Input: id, OutputLive2D: id, InputRangeLower: finite, InputRangeUpper: finite,
  OutputRangeLower: finite, OutputRangeUpper: finite,
}, {
  Folder: text, Name: text, ClampInput: bool, ClampOutput: bool, UseBlinking: bool, UseBreathing: bool,
  Smoothing: range(0, Infinity), Minimized: bool,
});
function vtubeSetting(value, path) {
  const s = settingFields(value, path);
  if (s.InputRangeLower === s.InputRangeUpper) fail('RANGE', path + '.InputRangeUpper', 'expected nonzero input span');
  finite(s.InputRangeUpper - s.InputRangeLower, path + '.InputRangeUpper');
  finite(s.OutputRangeUpper - s.OutputRangeLower, path + '.OutputRangeUpper');
  return s;
}

function copyMetadata(value, path) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return finite(value, path);
  if (Array.isArray(value)) return list(copyMetadata)(value, path);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.keys(object(value, path)).map(key => [key, copyMetadata(value[key], path + '.' + key)]));
  }
  fail('TYPE', path, 'expected a JSON value');
}
const vtube = shape({ ParameterSettings: list(vtubeSetting) }, { Version: text, Name: text }, copyMetadata);

export function validateVTube(doc, parameterDoc) {
  const result = vtube(doc, '$');
  if (parameterDoc) {
    const ids = new Set(parameterDoc.parameters.map(p => p.id));
    result.ParameterSettings.forEach((s, i) => requireRef(ids, s.OutputLive2D, '$.ParameterSettings[' + i + '].OutputLive2D'));
  }
  return result;
}

// A motion ID also becomes a file name in a portable runtime package.
function motionId(value, path) {
  if (!/^[\p{L}\p{N}_.-]+$/u.test(id(value, path)) || value === '.' || value === '..') {
    fail('SOURCE', path, 'expected a motion file identifier');
  }
  return value;
}
export function animationSource(source, path = 'source') {
  const parts = id(source, path).split('/');
  if (parts.length === 1) return motionId(source, path);
  if (parts.at(-2) !== 'animations' || !parts.at(-1).endsWith('.motion3.json') ||
      parts.some(p => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) {
    fail('SOURCE', path, 'expected an ID or relative animations/*.motion3.json');
  }
  motionId(parts.at(-1).slice(0, -'.motion3.json'.length), path);
  return source;
}
const fade = range(0, Infinity);
const motionRef = shape({ id: motionId, source: animationSource, role: oneOf('idle', 'trigger') },
  { name: text, loop: bool, fadeIn: fade, fadeOut: fade, blend: oneOf('override', 'add') });
const manifest = shape({ version: oneOf(1), kind: oneOf('motions'), motions: identified(motionRef) });
export function validateMotionDocument(doc) {
  return manifest(doc, '$');
}

const fades = { FadeInTime: finite, FadeOutTime: finite };
const motion3 = shape({
  Version: oneOf(3),
  Meta: shape({
    Duration: positive, Fps: positive, Loop: bool, AreBeziersRestricted: bool,
  }, fades, copyMetadata),
  Curves: list(shape({
    Target: oneOf('Parameter', 'PartOpacity', 'Model'), Id: id, Segments: list(finite),
  }, fades, copyMetadata)),
}, { UserData: list(shape({ Time: finite, Value: text })) }, copyMetadata);

// Cubism counts both Bezier handles as points, and the first point of each curve.
export function motionCounts(curves, events = []) {
  let points = curves.length, segments = 0;
  for (const [index, { Segments: data }] of curves.entries()) {
    const path = '$.Curves[' + index + '].Segments';
    if (data.length < 2) fail('LENGTH', path, 'missing initial point');
    let time = data[0];
    for (let i = 2; i < data.length;) {
      const type = data[i++];
      if (![0, 1, 2, 3].includes(type)) fail('ENUM', path, 'unknown segment type');
      const n = type === 1 ? 3 : 1;
      if (i + 2 * n > data.length) fail('LENGTH', path, 'incomplete segment');
      // Only keyframe endpoints define the timeline. Bezier handles can cross.
      i += 2 * n;
      const end = data[i - 2];
      if (end < time) fail('RANGE', path, 'decreasing segment time');
      time = end;
      points += n;
      segments++;
    }
  }
  return { CurveCount: curves.length, TotalSegmentCount: segments, TotalPointCount: points,
    UserDataCount: events.length, TotalUserDataSize: events.reduce((n, e) => n + new TextEncoder().encode(e.Value).length, 0) };
}

export function validateMotion3Document(doc, parameters) {
  const result = motion3(doc, '$');
  Object.assign(result.Meta, motionCounts(result.Curves, result.UserData));
  if (parameters) {
    const ids = new Set(parameters.parameters.map(p => p.id));
    for (const curve of result.Curves) {
      if (curve.Target === 'Parameter') requireRef(ids, curve.Id, '$.Curves.Id');
    }
  }
  return result;
}

export function expressionSource(source, path = 'source') {
  const parts = id(source, path).split('/');
  if (parts.length === 1) return motionId(source, path);
  if (parts.at(-2) !== 'expressions' || !parts.at(-1).endsWith('.exp3.json') ||
      parts.some(p => !p || p === '.' || p === '..' || /[\\:\0]/.test(p))) {
    fail('SOURCE', path, 'expected an ID or relative expressions/*.exp3.json');
  }
  motionId(parts.at(-1).slice(0, -'.exp3.json'.length), path);
  return source;
}
const expressionRef = shape({ id: motionId, source: expressionSource },
  { name: text, defaultActive: bool, fadeIn: fade, fadeOut: fade });
const expressionManifest = shape({ version: oneOf(1), kind: oneOf('expressions'), expressions: identified(expressionRef) });
export function validateExpressionDocument(doc) {
  return expressionManifest(doc, '$');
}

const expressionParameter = shape({ Id: id, Value: finite }, { Blend: oneOf('Add', 'Overwrite', 'Multiply') }, copyMetadata);
const expression3 = shape({
  Type: oneOf('Live2D Expression'),
  Parameters: list(expressionParameter),
}, { FadeInTime: finite, FadeOutTime: finite, IsModelCustomizationExpression: bool }, copyMetadata);
export function validateExpression3Document(doc, parameters) {
  const result = expression3(doc, '$');
  if (parameters) {
    const ids = new Set(parameters.parameters.map(p => p.id));
    result.Parameters.forEach((p, i) => requireRef(ids, p.Id, '$.Parameters[' + i + '].Id'));
  }
  return result;
}
