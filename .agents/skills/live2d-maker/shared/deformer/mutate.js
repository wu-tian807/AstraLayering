import { DeformerValidationError, validateDeformerTree, validateFormGroup, validateParameters,
  validatePhysics, validateSnapshot, validateVTube } from './validate.js';
import { buildRestLattice, evaluateWarpPoint, inverseWarpPoint, resampleGrid, worldWarpGrid } from './uv-grid.js';
import { evaluateRig, frameParameters, geometryTerms, localPlan, meshDensity, rotationPose } from './evaluate.js';
import { appendParameters, findFormGroup, requireAuthoringParameters } from './parameter-catalog.js';

function fail(code, path, message) {
  throw new DeformerValidationError(code, path, message);
}

function byId(items, id) {
  const item = items.find(item => item.id === id);
  if (!item) fail('REFERENCE', id, 'unknown identifier');
  return item;
}

function own(record, key) {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function upsert(items, value) {
  return items.some(item => item.id === value.id)
    ? items.map(item => item.id === value.id ? value : item) : [...items, value];
}

function without(record, id) {
  const copy = { ...record };
  delete copy[id];
  return copy;
}

function at(items, index, path) {
  if (!Number.isInteger(index) || index < 0 || index >= items.length) fail('RANGE', path, 'index out of range');
  return items[index];
}

function finish(snapshot, patch) {
  requireAuthoringParameters(snapshot.parameters);
  const result = { ...snapshot, ...patch };
  validateSnapshot(result);
  return result;
}

function createDeformer(tree, def, kind, options) {
  if (def.kind !== kind) fail('TYPE', 'kind', 'expected ' + kind);
  return validateDeformerTree({ ...tree, deformers: [...tree.deformers, def] }, options);
}
export function createWarp(tree, def, options) { return createDeformer(tree, def, 'warp', options); }
export function createRotation(tree, def, options) { return createDeformer(tree, def, 'rotation', options); }

export function setLayerOverride(tree, layerId, override, options) {
  return validateDeformerTree({ ...tree, layerOverrides: { ...tree.layerOverrides, [layerId]: override } }, options);
}
export function removeLayerOverride(tree, layerId) {
  return validateDeformerTree({ ...tree, layerOverrides: without(tree.layerOverrides, layerId) });
}
export function setGlue(tree, glue, options) {
  return validateDeformerTree({ ...tree, glues: upsert(tree.glues ?? [], glue) }, options);
}

export function createFormGroup(id, poses = {}) {
  return validateFormGroup({ version: 1, kind: 'form-group', id, poses });
}
export function setNodePose(group, poseName, nodeId, pose) {
  return validateFormGroup({ ...group, poses: { ...group.poses,
    [poseName]: { ...own(group.poses, poseName), [nodeId]: pose },
  } });
}
export function removeNodePose(group, poseName, nodeId) {
  const entries = without(own(group.poses, poseName), nodeId);
  const poses = Object.keys(entries).length ? { ...group.poses, [poseName]: entries } : without(group.poses, poseName);
  return validateFormGroup({ ...group, poses });
}
/** A Warp owns its grid. Only paint-layer forms carry their own dimensions. */
export function editLattice(snapshot, id, previous = {}, requested = {}) {
  const def = snapshot.deformers.deformers.find(node => node.id === id);
  if (def?.kind === 'warp') {
    if (requested.cols !== undefined || requested.rows !== undefined) {
      fail('GRID', id, 'Warp owns its divisions. Omit cols and rows when editing a pose.');
    }
    const [cols, rows] = def.divisions;
    return { bbox: def.bbox, quad: def.quad ?? true, cols, rows, size: {}, points: previous.points };
  }
  const bbox = snapshot.layers.find(layer => layer.uuid === id && layer.nodeType === 'paintlayer')?.bbox;
  if (!bbox || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) fail('GRID', id, 'expected a Warp or paint layer with non-empty bounds');
  const mesh = own(snapshot.deformers.layerOverrides, id)?.mesh;
  const cols = requested.cols ?? previous.cols ?? mesh?.[0] ?? 2;
  const rows = requested.rows ?? previous.rows ?? mesh?.[1] ?? 2;
  const points = previous.cols === cols && previous.rows === rows ? previous.points : undefined;
  return { bbox, quad: true, cols, rows, size: { cols, rows }, points };
}

export function resampleNodePose(group, poseName, nodeId, toCols, toRows, options) {
  const pose = own(own(group.poses, poseName), nodeId);
  if (!pose?.points) fail('GRID', poseName, 'expected a lattice on ' + nodeId);
  if (pose.cols === undefined) fail('GRID', nodeId, 'resample the entire Warp with scope "warp"');
  const points = Array.from(resampleGrid(pose.points, pose.cols, pose.rows, toCols, toRows, options));
  return setNodePose(group, poseName, nodeId, { ...pose, points, cols: toCols, rows: toRows });
}

export function resolveGroup(forms, source, { createLocal = false } = {}) {
  if (typeof source !== 'string' || !source.trim()) fail('SOURCE', 'forms', 'expected a form source');
  const group = findFormGroup(forms, source);
  if (group === null) fail('REFERENCE', source, 'ambiguous form group');
  if (!group && createLocal) {
    const id = source.startsWith('forms/') && source.endsWith('.json') ? source.slice(6, -5) : source;
    if (id && id !== '.' && id !== '..' && !/[\\/\0]/.test(id) && !/^[A-Za-z]:/.test(id)) return createFormGroup(id);
  }
  if (!group) fail('REFERENCE', source, 'missing form group');
  return group;
}

// Aliases of a single source retain their original identity relationship.
function editGroups(forms, edit) {
  const replacements = new Map(), result = new Map();
  for (const [source, group] of forms) {
    if (!replacements.has(group)) replacements.set(group, edit(group));
    result.set(source, replacements.get(group));
  }
  return result;
}
function editTarget(forms, id, edit) {
  return editGroups(forms, group => {
    let poses = group.poses;
    for (const [name, entries] of Object.entries(group.poses)) {
      if (!Object.hasOwn(entries, id)) continue;
      const pose = edit(entries[id]);
      if (pose === entries[id]) continue;
      if (poses === group.poses) poses = { ...poses };
      poses[name] = pose === undefined ? without(entries, id) : { ...entries, [id]: pose };
    }
    return poses === group.poses ? group : { ...group, poses };
  });
}

function checkCascade(cascade, id) {
  if (cascade !== true) fail('REFERENCE', id, 'target is still referenced');
}
function removeTarget({ forms, parameters }, id, cascade) {
  if (Object.hasOwn(parameters.objects, id)) {
    checkCascade(cascade, id);
    parameters = { ...parameters, objects: without(parameters.objects, id) };
  }
  return { parameters, forms: editTarget(forms, id, () => { checkCascade(cascade, id); }) };
}
export function removeDeformer(snapshot, id, { cascade } = {}) {
  const tree = snapshot.deformers;
  const { parent } = byId(tree.deformers, id);
  const deformers = tree.deformers.filter(d => d.id !== id).map(node => {
    if (node.parent !== id && node.mirror !== id) return node;
    checkCascade(cascade, id);
    const next = { ...node };
    if (node.parent === id) next.parent = parent;
    if (node.mirror === id) delete next.mirror;
    return next;
  });
  const parents = { ...tree.parents };
  for (const [layer, p] of Object.entries(parents)) {
    if (p !== id) continue;
    checkCascade(cascade, id);
    if (parent === null) delete parents[layer];
    else parents[layer] = parent;
  }
  return finish(snapshot, { deformers: { ...tree, deformers, ...(tree.parents && { parents }) },
    ...removeTarget(snapshot, id, cascade) });
}
export function removeGlue(snapshot, id, { cascade } = {}) {
  const tree = snapshot.deformers;
  byId(tree.glues ?? [], id);
  return finish(snapshot, { deformers: { ...tree, glues: tree.glues.filter(g => g.id !== id) },
    ...removeTarget(snapshot, id, cascade) });
}

export function defineParameter(doc, spec) {
  return validateParameters(appendParameters(doc, [spec]));
}
export function updateParameterRange(doc, id, patch) {
  requireAuthoringParameters(doc);
  const spec = byId(doc.parameters, id);
  if (Object.hasOwn(patch, 'id')) fail('UNKNOWN_FIELD', 'patch.id', 'parameter ID is fixed');
  return validateParameters({ ...doc, parameters: upsert(doc.parameters, { ...spec, ...patch }) });
}
export function removeParameter(snapshot, id) {
  const doc = snapshot.parameters;
  byId(doc.parameters, id);
  return finish(snapshot, { parameters: { ...doc, parameters: doc.parameters.filter(p => p.id !== id) } });
}
export function setPhysicsGroup(doc, group, parameterDoc) {
  return validatePhysics({ ...doc, groups: upsert(doc.groups, group) }, parameterDoc);
}
export function removePhysicsGroup(doc, id) {
  return validatePhysics({ ...doc, groups: doc.groups.filter(g => g.id !== id) });
}
export function setVTubeParameterSetting(doc, setting, { index, parameterDoc } = {}) {
  const settings = [...doc.ParameterSettings];
  if (index === undefined) settings.push(setting);
  else {
    at(settings, index, 'ParameterSettings');
    settings[index] = setting;
  }
  return validateVTube({ ...doc, ParameterSettings: settings }, parameterDoc);
}
export function removeVTubeParameterSetting(doc, index) {
  at(doc.ParameterSettings, index, 'ParameterSettings');
  return validateVTube({ ...doc, ParameterSettings: doc.ParameterSettings.filter((_, i) => i !== index) });
}

export function equalJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equalJson(a[k], b[k]));
}

export function removeSlice(grid, axisIndex, keyIndex) {
  const axis = grid.axes[axisIndex];
  const axes = grid.axes.with(axisIndex, { ...axis, keys: axis.keys.toSpliced(keyIndex, 1) });
  const shift = tuple => tuple.with(axisIndex, tuple[axisIndex] - Number(tuple[axisIndex] > keyIndex));
  const keyforms = {};
  for (const [slot, name] of Object.entries(grid.keyforms)) {
    const tuple = slot.split(',').map(Number);
    if (tuple[axisIndex] !== keyIndex) keyforms[shift(tuple).join(',')] = name;
  }
  return { axes, keyforms };
}

function targetInfo(snapshot, id) {
  const def = snapshot.deformers.deformers.find(d => d.id === id);
  const layer = snapshot.layers.find(l => l.uuid === id);
  const glue = snapshot.deformers.glues?.find(g => g.id === id);
  if (!def && !layer && !glue) fail('REFERENCE', id, 'unknown target');
  return { def, layer, glue, parent: def ? def.parent : own(snapshot.deformers.parents, id) ?? null };
}
function originOf(rotation, pivot) {
  return rotation?.origin ?? pivot.map((v, i) => v + (rotation?.translate?.[i] ?? 0));
}
function lerp(a, b, t) {
  return a === b ? a : (1 - t) * a + t * b;
}

function gridSamples(forms, bbox, def, mesh) {
  if (def?.kind === 'warp') {
    const points = forms.map(f => f.points?.flat() ?? buildRestLattice(bbox, ...def.divisions));
    return { points };
  }
  const { cols, rows } = mesh;
  const points = forms.map(f => f.points
    ? resampleGrid(f.points, f.cols, f.rows, cols, rows)
    : buildRestLattice(bbox, cols, rows));
  return { cols, rows, points };
}

// Authoring only. All three shapes are local to the same parent. Never add a
// world-space delta or copy appearance, visibility, or draw order from a slice.
export function combineLocalGeometry(snapshot, id, a, b, rest, meshDensity = densityLookup(snapshot)) {
  const { def, layer } = targetInfo(snapshot, id);
  const forms = [a, b, rest];
  if (def?.kind === 'rotation') {
    const rotations = forms.map(form => form.rotation ?? {});
    if (rotations.some(r => r.reflectX || r.reflectY)) {
      fail('INTERPOLATION', id, 'reflections require a manually authored corner');
    }
    const [p, q, r] = rotations.map(value => originOf(value, def.pivot));
    const [x, y, base] = rotations;
    return { rotation: {
      origin: [p[0] + q[0] - r[0], p[1] + q[1] - r[1]],
      angle: (x.angle ?? 0) + (y.angle ?? 0) - (base.angle ?? 0),
      scale: (x.scale ?? 1) * (y.scale ?? 1) / (base.scale ?? 1),
    } };
  }
  const bbox = def?.bbox ?? layer?.bbox;
  if (!bbox) fail('GRID', id, 'missing rest bounds');
  const { points: [p, q, r], ...size } = gridSamples(forms, bbox, def, layer && meshDensity(id));
  return { ...size, points: Array.from(p, (v, i) => v + q[i] - r[i]) };
}

export function interpolatePose(snapshot, id, left, right, t, meshDensity) {
  const { def, layer, glue } = targetInfo(snapshot, id);
  const pose = {};
  if (left.points || right.points) {
    const bbox = def?.bbox ?? layer?.bbox;
    if (!bbox) fail('GRID', id, 'missing rest bounds');
    const { points: [a, b], ...size } = gridSamples([left, right], bbox, def, layer && meshDensity(id));
    Object.assign(pose, size, { points: Array.from(a, (x, i) => lerp(x, b[i], t)) });
  }
  if (left.rotation || right.rotation) {
    const a = left.rotation ?? {}, b = right.rotation ?? {}, rotation = {};
    if (a.origin || b.origin || a.translate || b.translate) {
      const from = originOf(a, def.pivot), to = originOf(b, def.pivot);
      rotation.origin = from.map((v, i) => lerp(v, to[i], t));
    }
    for (const [key, rest] of [['scale', 1], ['angle', 0]]) {
      if (key in a || key in b) rotation[key] = lerp(a[key] ?? rest, b[key] ?? rest, t);
    }
    for (const key of ['reflectX', 'reflectY']) if (key in a || key in b) rotation[key] = a[key] ?? false;
    pose.rotation = rotation;
  }
  const defaults = { opacity: layer?.effectiveOpacity ?? 1, drawOrder: (layer?.order ?? 0) * 100, glueIntensity: glue?.intensity };
  for (const [key, rest] of Object.entries(defaults)) {
    if (key in left || key in right) pose[key] = lerp(left[key] ?? rest, right[key] ?? rest, t);
  }
  for (const [key, rest] of [['multiplyColor', 1], ['screenColor', 0]]) {
    if (key in left || key in right) pose[key] = [0, 1, 2].map(i => lerp(left[key]?.[i] ?? rest, right[key]?.[i] ?? rest, t));
  }
  if ('visible' in left || 'visible' in right) {
    const rest = layer?.effectiveVisible ?? true;
    const a = left.visible ?? rest;
    const b = right.visible ?? rest;
    if (a !== b) {
      fail('INTERPOLATION', id + '.visible', 'subdivision would move the visibility transition');
    }
    pose.visible = t > 0.5 ? b : a;
  }
  return pose;
}

function referencedForms(snapshot, id) {
  return localPlan(snapshot.parameters, snapshot.forms, id).grids.get(id);
}

// Insertion and corner synthesis both resample a whole table. Resolve the
// render grid once per mesh for this snapshot, independent of traversal order.
export function densityLookup(snapshot) {
  const densities = new Map();
  return node => {
    if (!densities.has(node)) densities.set(node, meshDensity(referencedForms(snapshot, node)));
    return densities.get(node);
  };
}
export function insertion(axis, keyValue, spec) {
  const id = axis.parameterId;
  if (!Number.isFinite(keyValue) || keyValue < spec.min || keyValue > spec.max) fail('RANGE', id, 'key outside parameter range');
  if (axis.keys.includes(keyValue)) fail('DUPLICATE', id, 'axis already contains key');
  const { keys } = axis;
  let index = keys.findIndex(k => k > keyValue);
  if (index < 0) index = keys.length;
  const lo = Math.max(0, index - 1), hi = Math.min(keys.length - 1, index);
  if (lo === hi && (axis.outOfRange ?? 'disable') === 'disable') {
    fail('INTERPOLATION', id, 'extending a disabled interval would change binding activation');
  }
  const t = hi === lo || axis.interpolation === 'step' ? 0 : (keyValue - keys[lo]) / (keys[hi] - keys[lo]);
  return { index, lo, hi, t, keys: keys.toSpliced(index, 0, keyValue) };
}

export function insertSlice(grid, axisIndex, { index, lo, hi, keys }, synthesize) {
  const axes = grid.axes.with(axisIndex, { ...grid.axes[axisIndex], keys }), keyforms = {};
  const shift = tuple => tuple.with(axisIndex, tuple[axisIndex] + Number(tuple[axisIndex] >= index));
  for (const [slot, name] of Object.entries(grid.keyforms)) {
    const tuple = slot.split(',').map(Number);
    keyforms[shift(tuple).join(',')] = name;
    if (tuple[axisIndex] === lo) {
      keyforms[tuple.with(axisIndex, index).join(',')] = synthesize(name, grid.keyforms[tuple.with(axisIndex, hi).join(',')]);
    }
  }
  return { axes, keyforms };
}

const identity = {
  point: p => p, inverse: p => p, angle: () => 0, scale: 1,
};
function angleFromUp(dx, dy) {
  return Math.atan2(dx, -dy) * 180 / Math.PI;
}
function rotationSpace(def, terms, parent) {
  const { origin, angle: localAngle, scale: localScale, reflectX, reflectY } = rotationPose(def, terms);
  if (parent === identity && !reflectX && !reflectY && !localAngle && localScale === 1 && equalJson(origin, def.pivot)) return identity;
  const world = parent.point(origin), scale = parent.scale * localScale;
  const base = (def.baseAngle ?? 0) * Math.PI / 180;
  const radians = (localAngle + parent.angle(origin)) * Math.PI / 180 + base;
  const sx = reflectX ? -scale : scale, sy = reflectY ? -scale : scale;
  const cos = Math.cos(radians), sin = Math.sin(radians), cb = Math.cos(base), sb = Math.sin(base);
  const a = cos * sx * cb + sin * sy * sb, b = cos * sx * sb - sin * sy * cb;
  const c = sin * sx * cb - cos * sy * sb, d = sin * sx * sb + cos * sy * cb;
  const det = a * d - b * c;
  return {
    scale, angle: () => angleFromUp(-b, -d),
    point([x, y]) {
      const dx = x - def.pivot[0], dy = y - def.pivot[1];
      return [world[0] + a * dx + b * dy, world[1] + c * dx + d * dy];
    },
    inverse([x, y]) {
      const dx = x - world[0], dy = y - world[1];
      return [def.pivot[0] + (d * dx - b * dy) / det, def.pivot[1] + (a * dy - c * dx) / det];
    },
  };
}

function warpSpace(def, { terms, keyed }, parent) {
  let shapes = terms.filter(([f]) => f.points);
  const { bbox, quad = true, divisions } = def;
  if (divisions && quad && keyed && parent.warp) {
    const cage = worldWarpGrid(def, shapes, (x, y) => parent.point([x, y]));
    shapes = [[cage, 1]];
    parent = parent.scale === 1 ? identity : { ...identity, scale: parent.scale };
  }
  const local = ([x, y]) => {
    let px = x, py = y;
    for (const [f, w] of shapes) {
      const [tx, ty] = evaluateWarpPoint(bbox, f.points, divisions?.[0] ?? f.cols, divisions?.[1] ?? f.rows, x, y, quad);
      px += (tx - x) * w;
      py += (ty - y) * w;
    }
    return [px, py];
  };
  function neutral(f) {
    const coords = Array.isArray(f.points[0]) ? f.points.flat() : f.points;
    const [cols, rows] = divisions ?? [f.cols, f.rows];
    for (let row = 0, i = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        if (coords[i++] !== bbox[0] + (col / cols) * (bbox[2] - bbox[0]) ||
            coords[i++] !== bbox[1] + (row / rows) * (bbox[3] - bbox[1])) return false;
      }
    }
    return true;
  }
  const localIdentity = shapes.every(([f]) => neutral(f));
  if (localIdentity && parent === identity) return identity;
  const point = p => parent.point(localIdentity ? p : local(p));
  let cage;
  function inverseLocal(p) {
    cage ??= shapes.length === 1 && shapes[0][1] === 1
      ? shapes[0][0]
      : worldWarpGrid(def, shapes);
    const [cols, rows] = divisions ?? [cage.cols, cage.rows];
    return inverseWarpPoint(bbox, cage.points, cols, rows, ...p, { quad });
  }
  return {
    point, warp: true, scale: parent.scale,
    inverse(world) { const p = parent.inverse(world); return localIdentity ? p : inverseLocal(p); },
    angle(origin) {
      const world = point(origin);
      let distance = (bbox[3] - bbox[1]) * 0.1;
      for (let i = 0; i < 16; i++, distance *= 0.1) for (const dy of [-distance, distance]) {
        const tip = point([origin[0], origin[1] + dy]);
        const dx = (tip[0] - world[0]) / -dy, vy = (tip[1] - world[1]) / -dy;
        if (dx || vy) return angleFromUp(dx, vy);
      }
      return 0;
    },
  };
}

function spacesAt(snapshot, values, termsAt = id => geometryTerms(snapshot, id, values)) {
  const defs = new Map(snapshot.deformers.deformers.map(d => [d.id, d])), cache = new Map([[null, identity]]);
  return function space(id) {
    const pending = [];
    let parent = id;
    while (!cache.has(parent)) {
      const def = defs.get(parent);
      if (!def) fail('REFERENCE', parent, 'missing deformer');
      pending.push(def);
      parent = def.parent;
    }
    for (const def of pending.reverse()) {
      const terms = termsAt(def.id);
      const compose = def.kind === 'warp' ? warpSpace : rotationSpace;
      const parentSpace = cache.get(def.parent);
      cache.set(def.id, compose(def, terms, parentSpace));
    }
    return cache.get(id);
  };
}

/** Point transforms for authoring, using the same parameter resolution and
 * composed warp/rotation semantics as the renderer (before Glue). */
export function rigGeometry(snapshot, params, override) {
  const values = frameParameters(snapshot, params), termsById = new Map();
  function termsAt(id) {
    if (!termsById.has(id)) {
      const terms = geometryTerms(snapshot, id, values);
      if (id === override?.id) {
        terms.terms = [[override.form, 1]];
        terms.first = override.form;
        terms.keyed = true;
      }
      termsById.set(id, terms);
    }
    return termsById.get(id);
  }
  const space = spacesAt(snapshot, values, termsAt);
  const targets = new Map([
    ...snapshot.layers.map(layer => [layer.uuid, { layer, parent: own(snapshot.deformers.parents, layer.uuid) ?? null }]),
    ...snapshot.deformers.deformers.map(def => [def.id, { def, parent: def.parent }]),
  ]);
  function target(id) {
    if (!targets.has(id)) fail('REFERENCE', id, 'unknown geometry target');
    return targets.get(id);
  }
  function bboxOf(entry, id) {
    if (entry.def) return entry.def.bbox;
    if (entry.layer.nodeType !== 'paintlayer' || !entry.layer.bbox) {
      fail('TARGET_TYPE', id, 'expected a paint layer with bounds');
    }
    return entry.layer.bbox;
  }
  function localPoint(id, entry, rest) {
    const bbox = bboxOf(entry, id), result = [...rest];
    for (const [form, weight] of termsAt(id).terms) {
      if (!form.points) continue;
      const hit = evaluateWarpPoint(bbox, form.points, form.cols, form.rows, ...rest, entry.def?.quad);
      for (let axis = 0; axis < 2; axis++) result[axis] += (hit[axis] - rest[axis]) * weight;
    }
    return result;
  }
  function point(id, rest) {
    const entry = target(id);
    return entry.def ? space(id).point(rest) : space(entry.parent).point(localPoint(id, entry, rest));
  }
  function pointBefore(id, ancestor, rest) {
    let current = id, local = rest, worldSpace = false;
    while (current !== ancestor && current !== null) {
      const entry = target(current);
      worldSpace ||= entry.def?.kind === 'rotation' || entry.def?.kind === 'warp';
      if (!worldSpace) local = localPoint(current, entry, local);
      current = entry.parent;
    }
    if (current === null) fail('REFERENCE', id, 'trace source is not a descendant of ' + ancestor);
    // Rotations and posed child cages act in world space. Recover the
    // preimage through the ancestor's actual transform for fitting.
    return worldSpace ? space(ancestor).inverse(point(id, rest)) : local;
  }
  return {
    point, parentSpace: id => space(target(id).parent), deformerSpace: space, pointBefore,
    terms: id => termsAt(id).terms,
  };
}

function convertGeometry(pose, def, from, to) {
  if (from === to) return pose;
  if (pose.points) {
    const convert = p => {
      const hit = to.inverse(from.point(p));
      return hit.map((v, i) => Math.abs(v - p[i]) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v), Math.abs(p[i])) ? p[i] : v);
    };
    const pairs = Array.isArray(pose.points[0]);
    if (pairs) return { ...pose, points: pose.points.map(convert) };
    const points = [];
    for (let i = 0; i < pose.points.length; i += 2) points.push(...convert([pose.points[i], pose.points[i + 1]]));
    return { ...pose, points };
  }
  if (!pose.rotation) return pose;
  if (def?.kind !== 'rotation') fail('TARGET_TYPE', 'rotation', 'expected rotation target');
  const r = pose.rotation, old = originOf(r, def.pivot), origin = to.inverse(from.point(old));
  const angle = (r.angle ?? 0) + from.angle(old) - to.angle(origin);
  const scale = (r.scale ?? 1) * from.scale / to.scale;
  if (!(scale >= 1e-4 && scale <= 100) || !(Math.abs(angle) <= 3600)) {
    fail('RANGE', def.id, 'resulting local rotation exceeds representable Cubism bounds');
  }
  const rotation = { ...r, origin, angle, scale };
  delete rotation.translate;
  return { ...pose, rotation };
}

export function setNodePoseWorld(snapshot, source, name, id, worldPose, { params } = {}) {
  validateSnapshot(snapshot);
  const { def, parent } = targetInfo(snapshot, id);
  const group = resolveGroup(snapshot.forms, source);
  // Accept the rotation value directly as well as the full node envelope.
  let pose = worldPose;
  if (def?.kind === 'rotation') {
    const fields = ['origin', 'translate', 'angle', 'scale', 'reflectX', 'reflectY'];
    if (fields.some(k => Object.hasOwn(worldPose, k))) {
      if ('rotation' in worldPose) fail('TYPE', id, 'ambiguous rotation fields');
      pose = { ...worldPose, rotation: {} };
      for (const field of fields) if (Object.hasOwn(pose, field)) {
        pose.rotation[field] = pose[field];
        delete pose[field];
      }
    }
  }
  const space = parent === null ? identity : spacesAt(snapshot, frameParameters(snapshot, params))(parent);
  const updated = setNodePose(group, name, id, convertGeometry(pose, def, identity, space));
  return finish(snapshot, { forms: editGroups(snapshot.forms, g => g === group ? updated : g) });
}

// A rest contribution or non-affine parent does not commute with keyform
// interpolation. Correct the active authored sample by its actual coefficient.
function adjustActivePose(snapshot, id, terms, field, adjust) {
  const candidates = terms.filter(([pose]) => pose[field]);
  candidates.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (!candidates.length) fail('REPRESENTATION', id, 'the active geometry is implicit rest and has no writable keyform');
  const [selected, weight] = candidates[0], replacement = adjust(selected, weight);
  return editTarget(snapshot.forms, id, pose => pose === selected ? replacement : pose);
}

function materialDifference(a, b) {
  return Math.abs(a - b) > 1e-6 + 3e-7 * Math.max(Math.abs(a), Math.abs(b));
}

function compensateRotation(old, next, def, values, from, to) {
  const before = rotationPose(def, geometryTerms(old, def.id, values));
  const desired = convertGeometry({ rotation: before }, def, from, to).rotation;
  const mix = geometryTerms(next, def.id, values), actual = rotationPose(def, mix);
  const delta = desired.origin.map((v, i) => v - actual.origin[i]);
  if (![...delta, desired.angle - actual.angle, desired.scale - actual.scale].some(d => Math.abs(d) > 1e-10)) return next.forms;
  return adjustActivePose(next, def.id, mix.terms, 'rotation', (pose, weight) => {
    const r = pose.rotation;
    const origin = originOf(r, def.pivot).map((v, i) => v + delta[i] / weight);
    return { ...pose, rotation: { ...r, origin, angle: (r.angle ?? 0) + (desired.angle - actual.angle) / weight,
      scale: (r.scale ?? 1) + (desired.scale - actual.scale) / weight } };
  });
}

// Measure the pre-Glue vertices even for hidden meshes. Removing the parent's
// appearance must not turn an all-zero hidden buffer into a geometry edit.
function geometryFrame(snapshot, params) {
  const deformers = { ...snapshot.deformers, glues: snapshot.deformers.glues?.map(g => ({ ...g, pairs: [] })) ?? [] };
  return evaluateRig({ ...snapshot, deformers }, params, { includeHiddenGeometry: true }).drawables;
}
function compensateMesh(next, layer, values, to, params, before) {
  const mesh = before.find(d => d.id === layer.uuid);
  if (!mesh) return next.forms;
  const bare = { ...next, deformers: { ...next.deformers, parents: without(next.deformers.parents, layer.uuid) } };
  const evaluated = geometryFrame(bare, params).find(d => d.id === layer.uuid);
  const corrections = [];
  let changed = false;
  for (let i = 0; i < mesh.positions.length; i += 2) {
    const desired = to.inverse([mesh.positions[i], mesh.positions[i + 1]]);
    for (let c = 0; c < 2; c++) {
      const actual = evaluated.positions[i + c];
      changed ||= materialDifference(desired[c], actual);
      corrections.push(desired[c] - actual);
    }
  }
  if (!changed) return next.forms;
  const { cols, rows } = meshDensity(referencedForms(next, layer.uuid), own(next.deformers.layerOverrides, layer.uuid)?.mesh);
  return adjustActivePose(next, layer.uuid, geometryTerms(next, layer.uuid, values).terms, 'points', (pose, weight) => {
    const grid = resampleGrid(pose.points, pose.cols, pose.rows, cols, rows);
    return { ...pose, cols, rows, points: Array.from(grid, (v, i) => v + corrections[i] / weight) };
  });
}

export function reparent(snapshot, id, newParentId, { preserveWorld = true, params } = {}) {
  const tree = snapshot.deformers, { def, layer, parent } = targetInfo(snapshot, id);
  if (!def && !layer) fail('TARGET_TYPE', id, 'expected a deformer or native layer');
  const changed = def ? { ...tree, deformers: upsert(tree.deformers, { ...def, parent: newParentId }) } :
    { ...tree, parents: newParentId === null ? without(tree.parents, id) : { ...tree.parents, [id]: newParentId } };
  validateDeformerTree(changed, { layers: snapshot.layers });
  if (!preserveWorld || parent === newParentId) return finish(snapshot, { deformers: changed });
  validateSnapshot(snapshot);
  const values = frameParameters(snapshot, params), space = spacesAt(snapshot, values);
  const from = space(parent), to = space(newParentId);
  if (from === to) return finish(snapshot, { deformers: changed });
  const before = geometryFrame(snapshot, params);
  const next = { ...snapshot, deformers: changed, forms: editTarget(snapshot.forms, id, pose => convertGeometry(pose, def, from, to)) };
  if (layer) next.forms = compensateMesh(next, layer, values, to, params, before);
  if (def?.kind === 'rotation') next.forms = compensateRotation(snapshot, next, def, values, from, to);
  const after = new Map(geometryFrame(next, params).map(d => [d.id, d.positions]));
  for (const d of before) {
    const positions = after.get(d.id);
    if (d.positions.some((v, i) => materialDifference(v, positions[i]))) {
      fail('REPRESENTATION', id, 'authored lattices cannot preserve world vertices on ' + d.id);
    }
  }
  return finish(snapshot, { deformers: changed, forms: next.forms });
}
