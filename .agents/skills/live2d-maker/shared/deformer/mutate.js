import { DeformerValidationError, validateDeformerTree, validateFormGroup, validateParameterState,
  validatePhysics, validateMotionDocument, validateMotion3Document, validateExpressionDocument,
  validateExpression3Document, validateVTube } from './validate.js';
import { assertGridCapacity, buildRestLattice, evaluateWarpPoint, inverseWarpPoint, resampleGrid,
  resolveRenderDensity, warpDivisions, warpExtrapBasis, worldWarpGrid } from './uv-grid.js';
import { evaluateRig } from './evaluate.js';
import { parameterForDocument } from './parameter-catalog.js';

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

// Internal shared boundary for snapshot I/O and multi-document edits.
export function validateSnapshot(snapshot) {
  if (!Array.isArray(snapshot.canvas) || snapshot.canvas.length !== 2 ||
      !snapshot.canvas.every(n => Number.isFinite(n) && n > 0)) fail('RANGE', 'canvas', 'expected two positive dimensions');
  const { layers } = snapshot;
  const deformers = validateDeformerTree(snapshot.deformers, { layers });
  const checked = new Map(), forms = new Map();
  for (const [source, group] of snapshot.forms) {
    if (!checked.has(group)) checked.set(group, validateFormGroup(group));
    forms.set(source, checked.get(group));
  }
  const parameters = validateParameterState(snapshot.parameters, { formGroups: forms, deformerTree: deformers, layers });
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

function finish(snapshot, patch) {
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
export function resampleNodePose(group, poseName, nodeId, toCols, toRows, options) {
  const pose = own(own(group.poses, poseName), nodeId);
  if (!pose?.points) fail('GRID', poseName, 'expected a lattice on ' + nodeId);
  const points = Array.from(resampleGrid(pose.points, pose.cols, pose.rows, toCols, toRows, options));
  return setNodePose(group, poseName, nodeId, { ...pose, points, cols: toCols, rows: toRows });
}

export function resolveGroup(forms, source, { createLocal = false } = {}) {
  if (typeof source !== 'string' || !source.trim()) fail('SOURCE', 'forms', 'expected a form source');
  let group = forms.get(source);
  if (!group && !source.includes('/')) {
    const matching = new Set(Array.from(forms.values()).filter(g => g.id === source));
    if (matching.size > 1) fail('REFERENCE', source, 'ambiguous form group');
    group = matching.values().next().value;
  }
  if (!group && /^forms\/[^/]+\.json$/.test(source)) group = forms.get(source.slice(6, -5));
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
  const forms = editTarget(snapshot.forms, id, () => { checkCascade(cascade, id); });
  return finish(snapshot, { deformers: { ...tree, deformers, ...(tree.parents && { parents }) }, forms });
}
export function removeGlue(snapshot, id, { cascade } = {}) {
  const tree = snapshot.deformers;
  byId(tree.glues ?? [], id);
  const forms = editTarget(snapshot.forms, id, pose => {
    if (pose.glueIntensity !== undefined) checkCascade(cascade, id);
    return undefined;
  });
  return finish(snapshot, { deformers: { ...tree, glues: tree.glues.filter(g => g.id !== id) }, forms });
}

export function defineParameter(doc, spec) {
  return validateParameterState({ ...doc, parameters: [...doc.parameters, parameterForDocument(doc, spec)] });
}
export function updateParameterRange(doc, id, patch) {
  const spec = byId(doc.parameters, id);
  if (Object.hasOwn(patch, 'id')) fail('UNKNOWN_FIELD', 'patch.id', 'parameter ID is fixed');
  if (Object.hasOwn(patch, 'kind') && patch.kind !== spec.kind &&
      doc.bindings.some(b => b.axes.some(a => a.parameterId === id))) {
    fail('PARAMETER_KIND', id, 'cannot change the type of a keyed parameter');
  }
  return validateParameterState({ ...doc, parameters: upsert(doc.parameters, { ...spec, ...patch }) });
}
export function removeParameter(snapshot, id) {
  const doc = snapshot.parameters;
  byId(doc.parameters, id);
  return finish(snapshot, { parameters: { ...doc, parameters: doc.parameters.filter(p => p.id !== id) } });
}
export function setBinding(doc, binding, options) {
  return validateParameterState({ ...doc, bindings: upsert(doc.bindings, binding) }, options);
}
export function removeBinding(doc, id) {
  return validateParameterState({ ...doc, bindings: doc.bindings.filter(b => b.id !== id) });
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

function decodeSlot(index, axes) {
  return axes.map(a => {
    const coordinate = index % a.keys.length;
    index = Math.floor(index / a.keys.length);
    return coordinate;
  });
}
function encodeSlot(tuple, axes) {
  return tuple.reduceRight((index, key, i) => index * axes[i].keys.length + key, 0);
}
function replaceSlots(snapshot, b, axes, keyforms, mapBase, forms = snapshot.forms) {
  const binding = { ...b, axes, keyforms };
  if (b.baseKeyIndex !== undefined) {
    const old = decodeSlot(b.baseKeyIndex, b.axes);
    binding.baseKeyIndex = encodeSlot(mapBase(old), axes);
  }
  return finish(snapshot, { forms, parameters: { ...snapshot.parameters, bindings: upsert(snapshot.parameters.bindings, binding) } });
}
export function expandBindingAxis(snapshot, id, axis, { defaultKeyIndex } = {}) {
  const doc = snapshot.parameters, b = byId(doc.bindings, id);
  const spec = byId(doc.parameters, axis.parameterId);
  if (b.axes.some(a => a.parameterId === axis.parameterId)) fail('DUPLICATE', id, 'axis already present');
  const selected = defaultKeyIndex ?? Math.max(0, axis.keys.indexOf(spec.default));
  at(axis.keys, selected, 'defaultKeyIndex');
  const keyforms = {};
  for (const [tuple, name] of Object.entries(b.keyforms)) {
    for (let i = 0; i < axis.keys.length; i++) keyforms[tuple + ',' + i] = name;
  }
  const next = replaceSlots(snapshot, b, [...b.axes, structuredClone(axis)], keyforms, tuple => [...tuple, selected]);
  // Duplicating a corner along a linear axis can split a blend visibility
  // weight, and a disabled interval can switch off an otherwise active track.
  if (!axis.keys.includes(frameParameters(snapshot)[axis.parameterId])) {
    const before = evaluateRig(snapshot, {}, { includeHiddenGeometry: true });
    const after = evaluateRig(next, {}, { includeHiddenGeometry: true });
    for (let i = 0; i < before.drawables.length; i++) {
      const a = before.drawables[i], c = after.drawables[i];
      if (a.id !== c.id || a.visible !== c.visible || a.enabled !== c.enabled ||
          materialDifference(a.opacity, c.opacity) || materialDifference(a.drawOrder, c.drawOrder) ||
          ['positions', 'multiplyColor', 'screenColor'].some(key => a[key].some((v, j) => materialDifference(v, c[key][j])))) {
        fail('DEFAULT', axis.parameterId, 'axis expansion changes the frame at the parameter defaults');
      }
    }
  }
  return next;
}
export function removeKeyform(snapshot, id, axisIndex, keyIndex) {
  const b = byId(snapshot.parameters.bindings, id), axis = at(b.axes, axisIndex, 'axisIndex');
  at(axis.keys, keyIndex, 'keyIndex');
  if (axis.keys.length === 1) fail('LENGTH', id, 'cannot remove the last axis key');
  if (b.baseKeyIndex !== undefined && decodeSlot(b.baseKeyIndex, b.axes)[axisIndex] === keyIndex) {
    fail('REFERENCE', id, 'slice contains the blend base');
  }
  const axes = b.axes.with(axisIndex, { ...axis, keys: axis.keys.toSpliced(keyIndex, 1) });
  const shift = tuple => tuple.with(axisIndex, tuple[axisIndex] - Number(tuple[axisIndex] > keyIndex));
  const keyforms = {};
  for (const [slot, name] of Object.entries(b.keyforms)) {
    const tuple = slot.split(',').map(Number);
    if (tuple[axisIndex] !== keyIndex) keyforms[shift(tuple).join(',')] = name;
  }
  return replaceSlots(snapshot, b, axes, keyforms, shift);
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
function gcd(a, b) { return b === 0 ? a : gcd(b, a % b); }
function lcm(a, b) { return a / gcd(a, b) * b; }

// A continuous Warp may have knots from several lattices. Start with render
// density and refine only if the original cells cannot be reproduced there.
function gridSamples(forms, bbox, quad, continuous, density = resolveRenderDensity(forms)) {
  function sample({ cols, rows }) {
    const points = forms.map(f => f.points
      ? resampleGrid(f.points, f.cols, f.rows, cols, rows, { quad, exact: continuous })
      : buildRestLattice(bbox, cols, rows));
    return { cols, rows, points };
  }
  try { return sample(density); }
  catch (error) {
    if (!continuous || !(error instanceof RangeError)) throw error;
    const grids = forms.filter(f => f.points);
    const cols = grids.reduce((n, f) => lcm(n, f.cols), 1);
    const rows = grids.reduce((n, f) => lcm(n, f.rows), 1);
    assertGridCapacity(cols, rows);
    return sample({ cols, rows });
  }
}

// Outside each edge the evaluator joins actual boundary vertices to an affine
// outer rim with triangles. Changing edge density changes those diagonals.
function checkExteriorSubdivision(form, cols, rows, id) {
  if (!form.points || (cols === form.cols && rows === form.rows)) return;
  const { dpdu, dpdv } = warpExtrapBasis(form.points, form.cols, form.rows);
  const points = form.points.flat(), stride = form.cols + 1;
  function edge(start, step, count, vector) {
    for (let j = 0, vertex = start; j < count; j++, vertex += step) {
      for (let c = 0; c < 2; c++) {
        const a = points[2 * vertex + c], b = points[2 * (vertex + step) + c];
        if (Math.abs((b - a) - vector[c] / count) > 1e-10 * Math.max(1, Math.abs(a), Math.abs(b))) {
          fail('INTERPOLATION', id, 'different Warp edge densities cannot reproduce the exterior triangles');
        }
      }
    }
  }
  if (cols !== form.cols) {
    edge(0, 1, form.cols, dpdu);
    edge(form.rows * stride, 1, form.cols, dpdu);
  }
  if (rows !== form.rows) {
    edge(0, stride, form.rows, dpdv);
    edge(form.cols, stride, form.rows, dpdv);
  }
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
  const { cols, rows, points: [p, q, r] } = gridSamples(forms, bbox, def?.quad ?? true,
    def?.kind === 'warp', layer ? meshDensity(id) : undefined);
  if (def?.kind === 'warp') for (const form of forms) checkExteriorSubdivision(form, cols, rows, id);
  return { cols, rows, points: Array.from(p, (v, i) => v + q[i] - r[i]) };
}

function interpolatePose(snapshot, id, left, right, t, binding, meshDensity, base) {
  const { def, layer, glue } = targetInfo(snapshot, id);
  const pose = {};
  if (left.points || right.points) {
    const bbox = def?.bbox ?? layer?.bbox;
    if (!bbox) fail('GRID', id, 'missing rest bounds');
    const { cols, rows, points: [a, b] } = gridSamples([left, right], bbox, def?.quad ?? true,
      def?.kind === 'warp', layer ? meshDensity(id) : undefined);
    if (def?.kind === 'warp') {
      checkExteriorSubdivision(left, cols, rows, id);
      checkExteriorSubdivision(right, cols, rows, id);
    }
    Object.assign(pose, { cols, rows, points: Array.from(a, (x, i) => lerp(x, b[i], t)) });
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
    const a = left.visible ?? (binding.mode === 'blend' ? true : rest);
    const b = right.visible ?? (binding.mode === 'blend' ? true : rest);
    if (a !== b && !(binding.mode === 'blend' && base?.visible === false)) {
      fail('INTERPOLATION', id + '.visible', 'subdivision would move the visibility transition');
    }
    pose.visible = t > 0.5 ? b : a;
  }
  return pose;
}

function referencedForms(snapshot, id) {
  const result = new Set();
  for (const binding of snapshot.parameters.bindings) {
    const g = resolveGroup(snapshot.forms, binding.source);
    for (const name of new Set(Object.values(binding.keyforms))) {
      const form = own(own(g.poses, name), id);
      if (form?.points) result.add(form);
    }
  }
  return result;
}
// Insertion and corner synthesis both resample a whole table. Resolve the
// render grid once per mesh for this snapshot, independent of traversal order.
export function densityLookup(snapshot) {
  const densities = new Map();
  return node => {
    if (!densities.has(node)) densities.set(node, resolveRenderDensity(referencedForms(snapshot, node)));
    return densities.get(node);
  };
}
export function insertKeyform(snapshot, id, axisIndex, keyValue, { posePrefix = id + '_key' } = {}) {
  const b = byId(snapshot.parameters.bindings, id), axis = at(b.axes, axisIndex, 'axisIndex');
  const spec = byId(snapshot.parameters.parameters, axis.parameterId);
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
  const axes = b.axes.with(axisIndex, { ...axis, keys: keys.toSpliced(index, 0, keyValue) });
  const group = resolveGroup(snapshot.forms, b.source), poses = { ...group.poses }, keyforms = {};
  const meshDensity = densityLookup(snapshot);
  const baseName = b.baseKeyIndex === undefined ? 'rest' : b.keyforms[decodeSlot(b.baseKeyIndex, b.axes).join(',')];
  const base = own(group.poses, baseName);
  const fractionalHideWeight = b.mode === 'blend' && (b.axes.some((a, i) =>
    i !== axisIndex && a.keys.length > 1 && a.interpolation !== 'step') ||
    b.constraints?.some(c => c.weights.some(w => w < 1)));
  let serial = 0;
  function synthesize(left, right) {
    // Even a constant interval needs a separately editable pose after insertion.
    const copy = t === 0 || left === right;
    const a = own(group.poses, left) ?? {}, c = own(group.poses, right) ?? {};
    // Blend hides use each individual corner weight >= 0.5. Subdivision can
    // cross that threshold even between two copies of the very same pose.
    if (fractionalHideWeight) {
      for (const [id, pose] of [...Object.entries(a), ...Object.entries(c)]) {
        if (pose.visible === false && own(base, id)?.visible !== false) {
          fail('INTERPOLATION', id + '.visible', 'subdivision changes the blend visibility weights');
        }
      }
    }
    let name;
    do { name = posePrefix + '_' + (++serial); } while (Object.hasOwn(poses, name));
    poses[name] = copy ? structuredClone(a) : Object.fromEntries(Array.from(new Set([...Object.keys(a), ...Object.keys(c)]), node =>
      [node, interpolatePose(snapshot, node, own(a, node) ?? {}, own(c, node) ?? {}, t, b, meshDensity, own(base, node))]));
    return name;
  }
  const shift = tuple => tuple.with(axisIndex, tuple[axisIndex] + Number(tuple[axisIndex] >= index));
  for (const [slot, name] of Object.entries(b.keyforms)) {
    const tuple = slot.split(',').map(Number);
    keyforms[shift(tuple).join(',')] = name;
    if (tuple[axisIndex] === lo) {
      keyforms[tuple.with(axisIndex, index).join(',')] = synthesize(name, b.keyforms[tuple.with(axisIndex, hi).join(',')]);
    }
  }
  const forms = serial ? editGroups(snapshot.forms, g => g === group ? { ...g, poses } : g) : snapshot.forms;
  return replaceSlots(snapshot, b, axes, keyforms, shift, forms);
}

function interval(keys, value) {
  const upper = keys.findIndex(k => k > value);
  if (upper === 0) return [0, 0];
  if (upper < 0) return [keys.length - 1, 0];
  return [upper - 1, (value - keys[upper - 1]) / (keys[upper] - keys[upper - 1])];
}

function geometryTerms(snapshot, id, values) {
  const weights = new Map();
  const authored = snapshot.parameters.version === 2 ? new Set() : undefined;
  const add = (form, w) => { if (form && w) weights.set(form, (weights.get(form) ?? 0) + w); };
  let first;
  for (const b of snapshot.parameters.bindings) {
    const group = resolveGroup(snapshot.forms, b.source);
    const entry = name => own(own(group.poses, name), id);
    const names = Object.values(b.keyforms);
    if (authored) for (const name of names) {
      const form = entry(name);
      if (form && Object.keys(form).length) authored.add(form);
    }
    if (!names.some(name => entry(name)?.points || entry(name)?.rotation)) continue;
    const blend = b.mode === 'blend';
    if (blend && b.axes.some(axis => (axis.outOfRange ?? 'disable') === 'disable' &&
        (values[axis.parameterId] < axis.keys[0] || values[axis.parameterId] > axis.keys.at(-1)))) continue;
    let strength = 1;
    for (const c of b.constraints ?? []) {
      const [i, t] = interval(c.keys, values[c.parameterId]);
      strength = Math.min(strength, t ? lerp(c.weights[i], c.weights[i + 1], t) : c.weights[i]);
    }
    const base = b.baseKeyIndex === undefined ? undefined : entry(b.keyforms[decodeSlot(b.baseKeyIndex, b.axes).join(',')]);
    const segments = b.axes.map(axis => {
      const [i, t] = interval(axis.keys, values[axis.parameterId]);
      return [i, axis.interpolation === 'step' ? 0 : t];
    });
    if (!blend) first = entry(b.keyforms[segments.map(([i]) => i).join(',')]);
    for (const [slot, name] of Object.entries(b.keyforms)) {
      const weight = slot.split(',').reduce((w, key, i) => {
        const [lo, t] = segments[i];
        return w * (+key === lo ? 1 - t : +key === lo + 1 ? t : 0);
      }, strength);
      add(entry(name), weight);
      if (blend) add(base, -weight);
    }
  }
  return { terms: [...weights].filter(([, w]) => w !== 0), first, authored };
}

const identity = {
  point: p => p, inverse: p => p, angle: () => 0, scale: 1,
};
function angleFromUp(dx, dy) {
  return Math.atan2(dx, -dy) * 180 / Math.PI;
}
function sampledRotation(def, { first, terms }) {
  const sample = (rest, read) => terms.reduce((v, [f, w]) => v + ((read(f.rotation) ?? rest) - rest) * w, rest);
  const origin = def.pivot.map((p, c) => sample(p, r => originOf(r, def.pivot)[c]));
  const localAngle = Math.min(3600, Math.max(-3600, sample(0, r => r?.angle)));
  const localScale = Math.min(100, Math.max(1e-4, sample(1, r => r?.scale)));
  const { reflectX, reflectY } = first?.rotation ?? {};
  return { origin, angle: localAngle, scale: localScale, reflectX, reflectY };
}
function rotationSpace(def, terms, parent) {
  const { origin, angle: localAngle, scale: localScale, reflectX, reflectY } = sampledRotation(def, terms);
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

function warpSpace(def, { terms, authored }, parent) {
  let shapes = terms.filter(([f]) => f.points);
  const { bbox, quad = true } = def;
  const density = quad && authored?.size && warpDivisions(authored);
  if (density && (parent.warp || shapes.some(([f]) => f.cols !== density.cols || f.rows !== density.rows))) {
    const cage = worldWarpGrid(bbox, quad, density, shapes, (x, y) => parent.point([x, y]));
    shapes = [[cage, 1]];
    parent = parent.scale === 1 ? identity : { ...identity, scale: parent.scale };
  }
  const local = ([x, y]) => {
    let px = x, py = y;
    for (const [f, w] of shapes) {
      const [tx, ty] = evaluateWarpPoint(bbox, f.points, f.cols, f.rows, x, y, quad);
      px += (tx - x) * w;
      py += (ty - y) * w;
    }
    return [px, py];
  };
  function neutral(f) {
    const coords = Array.isArray(f.points[0]) ? f.points.flat() : f.points;
    for (let row = 0, i = 0; row <= f.rows; row++) {
      for (let col = 0; col <= f.cols; col++) {
        if (coords[i++] !== bbox[0] + (col / f.cols) * (bbox[2] - bbox[0]) ||
            coords[i++] !== bbox[1] + (row / f.rows) * (bbox[3] - bbox[1])) return false;
      }
    }
    return true;
  }
  const localIdentity = shapes.every(([f]) => neutral(f));
  if (localIdentity && parent === identity) return identity;
  const point = p => parent.point(localIdentity ? p : local(p));
  let lattice;
  function inverseLocal(p) {
    if (!lattice) {
      if (shapes.length === 1 && shapes[0][1] === 1) lattice = shapes[0][0];
      else {
        const forms = shapes.map(([f]) => f);
        const { cols, rows } = resolveRenderDensity(forms);
        const points = [];
        for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) {
          points.push(local([bbox[0] + (bbox[2] - bbox[0]) * (x / cols), bbox[1] + (bbox[3] - bbox[1]) * (y / rows)]));
        }
        lattice = { cols, rows, points };
      }
    }
    let q = inverseWarpPoint(bbox, lattice.points, lattice.cols, lattice.rows, ...p, { quad });
    if (lattice === shapes[0][0]) return q;
    // Different exterior triangulations can put the sampled-grid inverse
    // just across a cell boundary. Refine against the original mixed field.
    const tolerance = 1e-10 * Math.max(1, Math.hypot(...p));
    for (let i = 0; i < 32; i++) {
      const hit = local(q), dx = hit[0] - p[0], dy = hit[1] - p[1];
      const err = Math.hypot(dx, dy);
      if (err <= tolerance) return q;
      const hx = Math.max(1, Math.abs(q[0]), bbox[2] - bbox[0]) * 1e-7;
      const hy = Math.max(1, Math.abs(q[1]), bbox[3] - bbox[1]) * 1e-7;
      const x = local([q[0] + hx, q[1]]), y = local([q[0], q[1] + hy]);
      const a = (x[0] - hit[0]) / hx, b = (y[0] - hit[0]) / hy;
      const c = (x[1] - hit[1]) / hx, d = (y[1] - hit[1]) / hy;
      const det = a * d - b * c;
      if (!Number.isFinite(det) || det === 0) break;
      const stepX = (d * dx - b * dy) / det, stepY = (a * dy - c * dx) / det;
      let accepted = false;
      for (let alpha = 1; alpha >= 1 / 1024; alpha /= 2) {
        const candidate = [q[0] - alpha * stepX, q[1] - alpha * stepY];
        const nextHit = local(candidate);
        if (Math.hypot(nextHit[0] - p[0], nextHit[1] - p[1]) < err) {
          q = candidate;
          accepted = true;
          break;
        }
      }
      if (!accepted) break;
    }
    fail('INVERSE', def.id, 'inverse does not reproduce the requested point');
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

function frameParameters(snapshot, params) {
  // Use the evaluator's own normalization, wrap and single-frame physics solve.
  // Only parameter outputs are needed, so omit mesh and binding evaluation.
  return evaluateRig({ ...snapshot, layers: [], forms: new Map(),
    deformers: { kind: 'deformer-tree', version: 3, deformers: [] },
    parameters: { ...snapshot.parameters, bindings: [] },
  }, params).parameters;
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
        terms.authored?.add(override.form);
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
      worldSpace ||= entry.def?.kind === 'rotation' || (entry.def?.kind === 'warp' && snapshot.parameters.version === 2);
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
  const before = sampledRotation(def, geometryTerms(old, def.id, values));
  const desired = convertGeometry({ rotation: before }, def, from, to).rotation;
  const mix = geometryTerms(next, def.id, values), actual = sampledRotation(def, mix);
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
  const { cols, rows } = resolveRenderDensity(referencedForms(next, layer.uuid));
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
