import {
  fail, object, shape, text, id, record, list, oneOf,
  finite, range, positive, integer, dimension, tuple, unique, identified,
  requireRef, bool, layerCatalog,
} from './model-schema.js';
import { assertGridCapacity } from './uv-grid.js';
import { findFormGroup, POSE_AXIS_IDS } from './parameter-catalog.js';
import { parameterReader } from './model-reader.js';
export { DeformerValidationError, channelFields } from './model-schema.js';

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
function gridSize(size, path) {
  try {
    assertGridCapacity(...size);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    fail('GRID', path, error.message);
  }
  return size;
}
const divisions = (value, path) => gridSize(tuple(2, dimension)(value, path), path);
const rotation = shape({ ...nodeFields, kind: oneOf('rotation'), pivot: vec2 }, { ...nodeOptions, baseAngle: finite });
const layerOverride = shape({}, {
  doubleSided: bool, textureRepeat: bool, mirror: id, mesh: divisions,
  blendMode: oneOf('normal', 'multiply', 'add'), clip: shape({ by: list(id) }, { invert: bool }),
});
const pair = shape({ id, uvA: uv, uvB: uv, weightA: unit, weightB: unit });
const glue = shape({ id, meshA: id, meshB: id, intensity: unit, pairs: identified(pair) });
function treeReader(geometry) {
  const warp = shape({ ...nodeFields, kind: oneOf('warp'), bbox, ...geometry }, { ...nodeOptions, quad: bool });
  return shape({
    version: oneOf(3), kind: oneOf('deformer-tree'),
    deformers: identified((value, path) => {
      const kind = oneOf('rotation', 'warp')(object(value, path).kind, path + '.kind');
      return kind === 'warp' ? warp(value, path) : rotation(value, path);
    }),
  }, { axis: finite, parents: record(id), layerOverrides: record(layerOverride), glues: identified(glue) });
}
const tree = treeReader({ divisions });
const legacyTree = treeReader({});

export function validateDeformerTree(doc, { layers } = {}) {
  return checkTree(tree(doc, '$'), layers);
}

function checkTree(result, layers) {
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
function nodePose(value, path, node, owners) {
  const pose = poseFields(value, path);
  const warp = owners?.get(node)?.divisions;
  const hasSize = pose.cols !== undefined || pose.rows !== undefined;
  if (hasSize && warp) fail('GRID', path, 'Warp ' + node + ' owns its divisions; omit cols and rows on the form');
  if (hasSize && (!pose.points || !pose.cols || !pose.rows)) fail('GRID', path, 'a mesh lattice needs cols, rows and points');
  if (pose.points) {
    // Standalone groups can be built before their target tree is assembled.
    const size = hasSize ? gridSize([pose.cols, pose.rows], path) : warp;
    if (owners && !size) fail('GRID', path, 'expected cols and rows on the lattice');
    const pairs = Array.isArray(pose.points[0]);
    if (size) {
      const [cols, rows] = size;
      const count = (cols + 1) * (rows + 1);
      if (pose.points.length !== (pairs ? count : 2 * count)) {
        fail('LENGTH', path + '.points', 'expected ' + count + ' control points for ' + cols + 'x' + rows);
      }
    }
    if (pairs) {
      pose.points = list(vec2)(pose.points, path + '.points');
    } else {
      const src = pose.points;
      const out = new Array(src.length);
      for (let i = 0; i < src.length; i++) {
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
export function validateFormGroup(doc, owners) {
  const entry = (value, path, key) => nodePose(value, path, key, owners);
  const group = shape({ version: oneOf(1), kind: oneOf('form-group'), id, poses: record(record(entry)) });
  const result = group(doc, '$');
  if (Object.hasOwn(result.poses, 'rest')) fail('RESERVED', '$.poses.rest', 'rest is the implicit neutral pose');
  return result;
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
// Snapshot editing and preview validate one private copy of each form file.
// Bare IDs and task-relative aliases still point to the same group.
export function validateRig(snapshot) {
  const { layers } = snapshot;
  const readTree = parameterReader(snapshot.parameters).controlLattices ? tree : legacyTree;
  const deformers = checkTree(readTree(snapshot.deformers, '$'), layers);
  const owners = new Map(deformers.deformers.map(node => [node.id, node]));
  const forms = new Map(), checked = new Map();
  for (const [source, group] of snapshot.forms) {
    if (!checked.has(group)) checked.set(group, validateFormGroup(group, owners));
    forms.set(source, checked.get(group));
  }
  const parameters = checkParameters(snapshot.parameters, deformers, layers, formResolver(forms, false));
  return { deformers, forms, parameters };
}

// Internal shared boundary for snapshot I/O and multi-document edits.
export function validateSnapshot(snapshot) {
  if (!Array.isArray(snapshot.canvas) || snapshot.canvas.length !== 2 ||
      !snapshot.canvas.every(n => Number.isFinite(n) && n > 0)) fail('RANGE', 'canvas', 'expected two positive dimensions');
  const { deformers, forms, parameters } = validateRig(snapshot);
  const motions = snapshot.motions === undefined ? undefined : validateMotionDocument(snapshot.motions);
  const animations = new Map();
  if (!motions && snapshot.animations?.size) fail('REFERENCE', 'animations', 'missing motions manifest');
  for (const { source } of motions?.motions ?? []) {
    if (animations.has(source)) continue;
    const doc = snapshot.animations?.get(source);
    if (!doc) fail('REFERENCE', source, 'missing motion3 document');
    animations.set(source, validateMotion3Document(doc, parameters));
  }
  const expressions = snapshot.expressions === undefined ? undefined : validateExpressionDocument(snapshot.expressions);
  const expressionDocs = new Map();
  if (!expressions && snapshot.expressionDocs?.size) fail('REFERENCE', 'expressionDocs', 'missing expressions manifest');
  for (const { source } of expressions?.expressions ?? []) {
    if (expressionDocs.has(source)) continue;
    const doc = snapshot.expressionDocs?.get(source);
    if (!doc) fail('REFERENCE', source, 'missing exp3 document');
    expressionDocs.set(source, validateExpression3Document(doc, parameters));
  }
  return { ...snapshot, deformers, forms, parameters,
    ...(motions && { motions, animations }),
    ...(expressions && { expressions, expressionDocs }),
    ...(snapshot.physics !== undefined && { physics: validatePhysics(snapshot.physics, parameters) }),
    ...(snapshot.vtube !== undefined && { vtube: validateVTube(snapshot.vtube, parameters) }),
  };
}

// Decode the workbench wire representation through the same format reader
// as disk snapshots. Do not retain state when another project is opened.
export function readDisplayModel({ layers, deformers, parameters, forms }) {
  return validateRig({ layers, deformers, parameters, forms: new Map(Object.entries(forms ?? {})) });
}

export function validateParameters(doc, { formGroups, deformerTree, layers } = {}) {
  return checkParameters(doc, deformerTree, layers, formGroups && formResolver(formGroups));
}

function checkParameters(doc, deformerTree, layers, resolve) {
  const targetKinds = deformerTree && new Map(deformerTree.deformers.map(d => [d.id, d.kind]));
  for (const g of deformerTree?.glues ?? []) targetKinds.set(g.id, 'glue');
  return parameterReader(doc).validate(doc, resolve, targetKinds, layers, POSE_AXIS_IDS);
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
function smoothing(value, path) {
  if (finite(value, path) < 0) fail('RANGE', path, '须为非负有限数值');
  return value;
}
const movement = shape({}, { Use: bool, X: finite, Y: finite, Z: finite,
  SmoothingX: smoothing, SmoothingY: smoothing, SmoothingZ: smoothing }, copyMetadata);
const vtube = shape({ ParameterSettings: list(vtubeSetting) },
  { Version: text, Name: text, ModelPositionMovement: movement }, copyMetadata);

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
