import { channelFields, validateRig } from './validate.js';
import {
  accumulateBlendedWarp,
  accumulateBlendedWarpBbox,
  accumulateTermWarp,
  accumulateTermWarpBbox,
  buildRegularMeshTopology,
  buildRestLattice,
  prepareGroupMask,
  resolveRenderDensity,
  warpDivisions,
  warpPointUV,
  worldWarpGrid,
} from './uv-grid.js';
import { blendAxis, findFormGroup } from './parameter-catalog.js';
import { paintHierarchy } from './paint.js';
import { evaluateGlues } from './glue.js';
import { createPhysicsRuntime } from './physics.js';

let scratchA = new Float64Array(0);
let scratchB = new Float64Array(0);
let zeroOffsets = new Float32Array(0);
function ensureScratch(len) {
  if (scratchA.length < len) {
    scratchA = new Float64Array(len);
    scratchB = new Float64Array(len);
    zeroOffsets = new Float32Array(len);
  }
}

// Pre-blend active control-point lattices that share identical (cols, rows) dimensions
// ONLY when blending the control grid is cheaper than sampling each term directly at `targetVerts`.
function planTermEval(terms, targetVerts, pool) {
  const buckets = new Map();
  const direct = [];
  for (const [form, weight] of terms) {
    if (!form.points || weight === 0) continue;
    const pts = form.points;
    const ctrlVerts = (form.cols + 1) * (form.rows + 1);
    const len = 2 * ctrlVerts;
    // Pre-blending a control lattice takes ~1 linear FMA/vertex vs ~12x for bilinear warp lookup.
    if (ctrlVerts > targetVerts * 10) {
      direct.push({ cols: form.cols, rows: form.rows, pts, weight });
      continue;
    }
    const key = (form.cols << 16) | form.rows;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { cols: form.cols, rows: form.rows, count: 1, sumW: weight, firstPts: pts, sumP: null };
      buckets.set(key, bucket);
    } else {
      if (!bucket.sumP) {
        let sumP = pool?.get(key);
        if (!sumP || sumP.length !== len) {
          sumP = new Float64Array(len);
          pool?.set(key, sumP);
        }
        const w0 = bucket.sumW, p0 = bucket.firstPts;
        for (let i = 0; i < len; i++) sumP[i] = w0 * p0[i];
        bucket.sumP = sumP;
      }
      const sumP = bucket.sumP;
      for (let i = 0; i < len; i++) sumP[i] += weight * pts[i];
      bucket.sumW += weight;
      bucket.count++;
    }
  }
  return { buckets, direct };
}

function applyPlannedUV(planned, uvs, quad, base, accum, len, sameCols, sameRows) {
  for (const item of planned.direct) {
    if (item.cols === sameCols && item.rows === sameRows) {
      const pts = item.pts, w = item.weight;
      for (let i = 0; i < len; i++) accum[i] += w * (pts[i] - base[i]);
    } else {
      accumulateTermWarp(item.pts, item.cols, item.rows, uvs, quad, item.weight, base, accum, len);
    }
  }
  for (const bucket of planned.buckets.values()) {
    if (bucket.count === 1) {
      if (bucket.cols === sameCols && bucket.rows === sameRows) {
        const pts = bucket.firstPts, w = bucket.sumW;
        for (let i = 0; i < len; i++) accum[i] += w * (pts[i] - base[i]);
      } else {
        accumulateTermWarp(bucket.firstPts, bucket.cols, bucket.rows, uvs, quad, bucket.sumW, base, accum, len);
      }
    } else if (bucket.cols === sameCols && bucket.rows === sameRows) {
      const sumP = bucket.sumP, sw = bucket.sumW;
      for (let i = 0; i < len; i++) accum[i] += sumP[i] - sw * base[i];
    } else {
      accumulateBlendedWarp(bucket.sumP, bucket.cols, bucket.rows, uvs, quad, bucket.sumW, base, accum, len);
    }
  }
}

function applyPlannedBbox(planned, left, top, invW, invH, quad, base, accum, len) {
  for (const item of planned.direct) {
    accumulateTermWarpBbox(item.pts, item.cols, item.rows, left, top, invW, invH, quad, item.weight, base, accum, len);
  }
  for (const bucket of planned.buckets.values()) {
    if (bucket.count === 1) {
      accumulateTermWarpBbox(bucket.firstPts, bucket.cols, bucket.rows, left, top, invW, invH, quad, bucket.sumW, base, accum, len);
    } else {
      accumulateBlendedWarpBbox(bucket.sumP, bucket.cols, bucket.rows, left, top, invW, invH, quad, bucket.sumW, base, accum, len);
    }
  }
}

const WHITE = [1, 1, 1], BLACK = [0, 0, 0];
const unit = value => Math.min(1, Math.max(0, value));
const own = (record, id) => record && Object.hasOwn(record, id) ? record[id] : undefined;

function normalizeParameters(specs, requested) {
  for (const [id, value] of Object.entries(requested)) {
    if (!Number.isFinite(value)) throw new RangeError('Expected a finite parameter ' + id);
  }
  return Object.fromEntries(specs.map(({ id, min, max, default: fallback, repeat }) => {
    let v = own(requested, id) ?? fallback;
    if (!repeat) v = Math.max(min, Math.min(max, v));
    else if (v < min || v >= max) {
      const span = max - min;
      let offset = v - min;
      if (Math.abs(offset / span) >= Number.MAX_SAFE_INTEGER) offset = (v % span) - (min % span);
      const remainder = offset % span;
      v = min + (remainder < 0 ? remainder + span : remainder);
      if (v < min || v >= max) v = min;
    }
    return [id, v];
  }));
}

// Authoring and rendering use the same wrap, clamp and physics rules.
export function frameParameters({ parameters, physics }, params = {}) {
  const values = normalizeParameters(parameters.parameters, params);
  if (!physics) return values;
  const solved = createPhysicsRuntime(physics, parameters).stabilize(values);
  return normalizeParameters(parameters.parameters, solved);
}

function segment(keys, value) {
  if (value <= keys[0]) return [0, 0];
  if (value >= keys.at(-1)) return [keys.length - 1, 0];
  let lo = 0, hi = keys.length - 1;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (value < keys[mid]) hi = mid;
    else lo = mid;
  }
  return [lo, (value - keys[lo]) / (keys[hi] - keys[lo])];
}

function select({ axes, constraints }, values) {
  let strength = 1;
  for (const c of constraints ?? []) {
    const [i, t] = segment(c.keys, values[c.parameterId]);
    const w = t ? (1 - t) * c.weights[i] + t * c.weights[i + 1] : c.weights[i];
    strength = Math.min(strength, w);
  }
  let enabled = true, stride = 1;
  const slots = [{ index: 0, weight: 1 }];
  for (const axis of axes) {
    const v = values[axis.parameterId], keys = axis.keys;
    if ((axis.outOfRange ?? 'disable') === 'disable' && (v < keys[0] || v > keys.at(-1))) enabled = false;
    const [key, t] = segment(keys, v);
    const count = slots.length;
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      slot.index += stride * key;
      if (axis.interpolation !== 'step' && t > 0) {
        slots.push({ index: slot.index + stride, weight: slot.weight * t });
        slot.weight *= 1 - t;
      }
    }
    stride *= keys.length;
  }
  return { enabled, strength, slots, values };
}

// A sleeve and a hand may share one visibility axis but have different pose
// axes. Factor only complete hidden slices, as in Cubism's exported masks.
// A diagonal or other inseparable visibility grid keeps its joint weight.
function opacityGates(axes, visible, ids) {
  let stride = 1;
  const gates = [];
  for (const axis of axes) {
    const on = axis.keys.map(() => false);
    const index = i => Math.floor(i / stride) % on.length;
    for (let i = 0; i < visible.length; i++) if (visible[i]) on[index(i)] = true;
    if (on.includes(false)) {
      const key = JSON.stringify([axis.parameterId, axis.keys, axis.interpolation, on]);
      if (!ids.has(key)) ids.set(key, ids.size);
      gates.push({ axis, on, stride, id: ids.get(key) });
    }
    stride *= on.length;
  }
  const joint = visible.some((v, i) => !v && gates.every(g => g.on[Math.floor(i / g.stride) % g.on.length]));
  return joint ? null : gates;
}

function orderedForms({ axes, keyforms }, read) {
  const poses = [];
  for (const [tuple, key] of Object.entries(keyforms)) {
    let index = 0, stride = 1;
    for (const [axis, value] of tuple.split(',').entries()) {
      index += Number(value) * stride;
      stride *= axes[axis].keys.length;
    }
    poses[index] = key === 'rest' ? undefined : read(key);
  }
  return poses;
}

// Only legacy bindings discover their owners by scanning named poses.
function legacyTracks(bindings, lookup, only, add) {
  for (const b of bindings) {
    const group = lookup(b.source);
    const poses = orderedForms(b, name => own(group, name));
    const ids = only === undefined ? new Set(poses.flatMap(p => Object.keys(p ?? {}))) : [only];
    for (const id of ids) {
      add(id, b, poses.map(p => own(p, id)), b.mode === 'blend', own(poses[b.baseKeyIndex], id));
    }
  }
}

export function localPlan(parameters, forms, only) {
  const tracks = new Map(), grids = new Map(), curves = [], indices = new Map();
  const lookup = source => findFormGroup(forms, source)?.poses;
  function add(id, curve, poses, blend = false, base) {
    const channels = new Set();
    for (const form of new Set(poses)) {
      if (!form) continue;
      for (const [channel, fields] of Object.entries(channelFields)) {
        if (fields.some(field => Object.hasOwn(form, field))) channels.add(channel);
      }
      if (form.points) {
        if (!grids.has(id)) grids.set(id, new Set());
        grids.get(id).add(form);
      }
    }
    if (!channels.size) return;
    if (!indices.has(curve)) indices.set(curve, curves.push(curve) - 1);
    if (!tracks.has(id)) tracks.set(id, []);
    tracks.get(id).push({ curve: indices.get(curve), channels, poses, blend, base });
  }
  if (parameters.version === 1) legacyTracks(parameters.bindings, lookup, only, add);
  else for (const id of only === undefined ? Object.keys(parameters.objects) : [only]) {
    const object = own(parameters.objects, id);
    if (!object) continue;
    if (object.grid) {
      const group = lookup(object.grid.source);
      add(id, object.grid, orderedForms(object.grid, key => own(own(group, key), id)));
    }
    for (const [parameterId, shape] of Object.entries(object.blendShapes ?? {})) {
      const group = lookup(shape.source);
      const axis = blendAxis(parameterId, shape);
      const forms = shape.deltas.map(({ pose }) => own(own(group, pose), id));
      forms.splice(axis.keys.indexOf(0), 0, undefined);
      add(id, { axes: [axis], constraints: shape.constraints }, forms, true);
    }
  }
  return { tracks, grids, curves };
}

// Keep original form references for fitting and reparenting. Both operations
// need the same key weights as preview, including signed deltas.
export function geometryTerms({ parameters, forms }, id, values) {
  const { tracks, curves } = localPlan(parameters, forms, id);
  const local = tracks.get(id) ?? [];
  const { geometry } = mixChannels({ tracks: local }, curves.map(c => select(c, values))).mixes;
  const authored = parameters.version === 2 ? new Set(local.flatMap(t => t.poses).filter(Boolean)) : undefined;
  return { terms: [...(geometry?.terms ?? [])].filter(([, w]) => w !== 0), first: geometry?.first, authored };
}

export function topologicalOrder(defs) {
  const nodes = new Map(defs.map(d => [d.id, d]));
  const done = new Set(), result = [];
  for (const def of defs) {
    const chain = [];
    let node = def;
    while (node && !done.has(node.id)) {
      done.add(node.id);
      chain.push(node);
      node = nodes.get(node.parent);
    }
    while (chain.length) result.push(chain.pop());
  }
  return result;
}

export function meshDensity(forms, mesh) {
  const { cols, rows } = resolveRenderDensity(forms ?? []);
  return mesh ? { cols: Math.max(cols, mesh[0]), rows: Math.max(rows, mesh[1]) } : { cols, rows };
}

function prepareGrid(bbox, forms, quad = true, mesh = null) {
  const { cols, rows } = meshDensity(forms, mesh);
  const topology = buildRegularMeshTopology(cols, rows);
  // Keep rational vertex UVs at double precision for sampling large canvases.
  const sampleUVs = new Float64Array(topology.uvs.length);
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const i = 2 * (row * (cols + 1) + col);
      sampleUVs[i] = col / cols;
      sampleUVs[i + 1] = row / rows;
    }
  }
  return { bbox, cols, rows, quad, ...topology, sampleUVs, rest: buildRestLattice(bbox, cols, rows) };
}

// Each channel has one primary baseline and any number of additive tracks.
// Coefficients refer to original forms. Missing fields contribute their rest value.
function addTerm(mix, form, weight) {
  if (form && weight) mix.terms.set(form, (mix.terms.get(form) ?? 0) + weight);
}

function mixChannels(plan, selections) {
  const mixes = {};
  let enabled = true;
  for (const track of plan.tracks) {
    const { slots, strength, enabled: inRange } = selections[track.curve];
    if (strength <= 0) continue;
    if (track.blend && !inRange) continue;
    if (!track.blend) enabled &&= inRange;
    for (const channel of track.channels) {
      const mix = mixes[channel] ??= { terms: new Map(), maxWeight: -1, hasFirst: false, hide: false };
      for (const { index, weight } of slots) {
        const form = track.poses[index];
        const w = weight * strength;
        if (track.blend) {
          if (form === track.base) continue;
          addTerm(mix, track.base, -w);
          if (channel === 'visible' && form?.visible === false && track.base?.visible !== false && w >= 0.5) {
            mix.hide = true;
          }
        } else {
          if (!mix.hasFirst) {
            mix.hasFirst = true;
            mix.first = form;
          }
          if (weight > mix.maxWeight) {
            mix.maxWeight = weight;
            mix.dominant = form;
          }
        }
        addTerm(mix, form, w);
      }
    }
  }
  return { mixes, enabled };
}

function sample(mix, rest, read) {
  let value = rest;
  if (mix) {
    for (const [form, w] of mix.terms) {
      if (w !== 0) value += ((read(form) ?? rest) - rest) * w;
    }
  }
  return value;
}

function fillLocalPositions(grid, mix, pool, dst) {
  const rest = grid.rest;
  const len = rest.length;
  for (let i = 0; i < len; i++) dst[i] = rest[i];
  if (!mix) return false;
  const planned = planTermEval(mix.terms, len >> 1, pool);
  if (!planned.direct.length && !planned.buckets.size) return false;
  applyPlannedUV(planned, grid.sampleUVs, grid.quad, zeroOffsets, dst, len, grid.cols, grid.rows);
  return true;
}

function rotationPose(def, mix) {
  const origin = def.pivot.map((p, c) => sample(mix, p, f =>
    f.rotation?.origin?.[c] ?? p + (f.rotation?.translate?.[c] ?? 0)));
  const angle = Math.max(-3600, Math.min(3600, sample(mix, 0, f => f.rotation?.angle)));
  const scale = Math.max(1e-4, Math.min(100, sample(mix, 1, f => f.rotation?.scale)));
  return {
    origin, angle, scale,
    reflectX: mix?.first?.rotation?.reflectX ?? false, reflectY: mix?.first?.rotation?.reflectY ?? false,
  };
}

function evaluateLocal(plan, selections) {
  const { mixes, enabled } = mixChannels(plan, selections);
  if (plan.glue) {
    return { intensity: enabled ? unit(sample(mixes.glueIntensity, plan.glue.intensity, f => f.glueIntensity)) : 0 };
  }
  const layer = plan.layer;
  const appearance = {
    enabled, visible: !mixes.visible?.hide && (mixes.visible?.dominant?.visible ?? layer?.effectiveVisible ?? true),
    opacity: unit(sample(mixes.opacity, layer?.effectiveOpacity ?? 1, f => f.opacity)),
    multiplyColor: WHITE.map((v, i) => unit(sample(mixes.color, v, f => f.multiplyColor?.[i]))),
    screenColor: BLACK.map((v, i) => unit(sample(mixes.color, v, f => f.screenColor?.[i]))),
  };
  if (mixes.opacity) for (const track of plan.tracks) {
    if (!track.visibleKeys) continue;
    const { slots, strength, values } = selections[track.curve];
    if (strength !== 1 || slots.length < 2) continue;
    if (track.gates) {
      for (const { axis, on, id } of track.gates) {
        if (axis.interpolation !== 'linear') continue;
        const [i, t] = segment(axis.keys, values[axis.parameterId]);
        if (t && on[i] !== on[i + 1]) (appearance.opacityFades ??= new Map()).set(id, on[i] ? 1 - t : t);
      }
    } else {
      const weight = slots.reduce((sum, slot) => sum + (track.visibleKeys[slot.index] ? slot.weight : 0), 0);
      if (weight > 0 && weight < 1) (appearance.opacityFades ??= new Map()).set(track.jointId, weight);
    }
  }
  return {
    appearance,
    geometryMix: mixes.geometry,
    rotation: plan.def?.kind === 'rotation' && rotationPose(plan.def, mixes.geometry),
    drawOrder: layer && sample(mixes.drawOrder, layer.order * 100, f => f.drawOrder),
  };
}

// Sample the supplied local tracks before parent opacity and colors are
// inherited. An exporter can isolate an additive track from ordinary keys.
export function localAppearance({ parameters, forms }, id, layer) {
  const { tracks, curves } = localPlan(parameters, forms, id);
  const plan = { id, layer, tracks: tracks.get(id) ?? [] };
  return params => {
    const values = normalizeParameters(parameters.parameters, params);
    const { opacity, multiplyColor, screenColor } =
      evaluateLocal(plan, curves.map(c => select(c, values))).appearance;
    return { opacity, multiplyColor, screenColor };
  };
}

function inherit(child, parent) {
  if (!parent) return;
  child.enabled &&= parent.enabled;
  child.visible &&= parent.visible;
  child.opacity *= parent.opacity;
  for (let i = 0; i < 3; i++) {
    child.multiplyColor[i] *= parent.multiplyColor[i];
    const a = child.screenColor[i], b = parent.screenColor[i];
    child.screenColor[i] = a + b - a * b;
  }
}

class IdentityWorld {
  constructor(inheritedScale, appearance) {
    this.identity = true;
    this.inheritedScale = inheritedScale;
    this.appearance = appearance;
  }
  point(x, y) { return [x, y]; }
}

class RotationWorld {
  constructor(def, pose, parent, appearance) {
    const world = parent ? parent.point(...pose.origin) : pose.origin;
    const inheritedScale = (parent?.inheritedScale ?? 1) * pose.scale;
    const parentAdj = parentAngleDegrees(parent, pose.origin, world);
    const base = (def.baseAngle ?? 0) * Math.PI / 180;
    const angle = (pose.angle + parentAdj) * Math.PI / 180 + base;
    const sx = pose.reflectX ? -inheritedScale : inheritedScale;
    const sy = pose.reflectY ? -inheritedScale : inheritedScale;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    // Control points are authored in rest-canvas coordinates. Express their
    // offsets in the pivot's rest axes before applying the posed rotation.
    const matrix = composeMatrix([cos * sx, -sin * sy, sin * sx, cos * sy],
      [Math.cos(base), Math.sin(base), -Math.sin(base), Math.cos(base)]);
    this.identity = false;
    this.matrix = matrix;
    this.a = matrix[0]; this.b = matrix[1]; this.c = matrix[2]; this.d = matrix[3];
    this.px0 = def.pivot[0]; this.py0 = def.pivot[1];
    this.wx = world[0]; this.wy = world[1];
    this.inheritedScale = inheritedScale;
    this.appearance = appearance;
  }
  vectorPoint(dx, dy) { return [this.a * dx + this.b * dy, this.c * dx + this.d * dy]; }
  point(x, y) {
    const dx = x - this.px0, dy = y - this.py0;
    return [this.a * dx + this.b * dy + this.wx, this.c * dx + this.d * dy + this.wy];
  }
  transformBuf(src, _dst, len) {
    const { a, b, c, d, px0, py0, wx, wy } = this;
    for (let i = 0; i < len; i += 2) {
      const dx = src[i] - px0, dy = src[i + 1] - py0;
      src[i] = a * dx + b * dy + wx;
      src[i + 1] = c * dx + d * dy + wy;
    }
    return src;
  }
}

class WarpWorld {
  constructor(plan, terms, parent, appearance) {
    this.identity = false;
    this.grid = plan.grid;
    this.pool = plan.pool;
    this.childVerts = plan.childVerts;
    this.terms = terms;
    this.parent = parent;
    this.inheritedScale = parent?.inheritedScale ?? 1;
    this.appearance = appearance;
    const [left, top, right, bottom] = plan.grid.bbox;
    this.left = left; this.top = top;
    this.invW = 1 / (right - left); this.invH = 1 / (bottom - top);
    this.planned = null;
  }
  point(x, y) {
    let ox = x, oy = y;
    if (this.terms.length) {
      const u = (x - this.left) * this.invW, v = (y - this.top) * this.invH;
      const quad = this.grid.quad;
      for (const [form, weight] of this.terms) {
        const [px, py] = warpPointUV(form.points, form.cols, form.rows, u, v, quad);
        ox += weight * (px - x);
        oy += weight * (py - y);
      }
    }
    return this.parent && !this.parent.identity ? this.parent.point(ox, oy) : [ox, oy];
  }
  transformBuf(src, dst, len) {
    let cur = src, alt = dst;
    let node = this;
    while (node && !node.identity) {
      if (node.terms) {
        if (node.terms.length) {
          node.planned ??= planTermEval(node.terms, node.childVerts, node.pool);
          for (let i = 0; i < len; i++) alt[i] = cur[i];
          applyPlannedBbox(node.planned, node.left, node.top, node.invW, node.invH, node.grid.quad, cur, alt, len);
          const tmp = cur; cur = alt; alt = tmp;
        }
        node = node.parent;
      } else {
        cur = node.transformBuf(cur, alt, len);
        break;
      }
    }
    return cur;
  }
}

// Match zipzi-core's rotation_parent_angle: probe along the local -Y axis and
// extract only the angular change in degrees (scale is inherited separately).
function parentAngleDegrees(parent, origin, world) {
  if (!parent || parent.identity) return 0;
  if (parent.vectorPoint) {
    const tip = parent.vectorPoint(0, -1);
    if (tip[0] === 0 && tip[1] === 0) return 0;
    return Math.atan2(tip[0], -tip[1]) * (180 / Math.PI);
  }
  let distance = (parent.grid.bbox[3] - parent.grid.bbox[1]) * 0.1;
  for (let i = 0; i < 16; i++, distance *= 0.1) {
    for (const sign of [-1, 1]) {
      const dy = sign * distance;
      const end = parent.point(origin[0], origin[1] + dy);
      const vx = (end[0] - world[0]) / (-dy), vy = (end[1] - world[1]) / (-dy);
      if (vx !== 0 || vy !== 0) return Math.atan2(vx, -vy) * (180 / Math.PI);
    }
  }
  return 0;
}

function composeMatrix([a, b, c, d], [e, f, g, h]) {
  return [a * e + b * g, a * f + b * h, c * e + d * g, c * f + d * h];
}

// Legacy projects compose continuous fields. A v2 child under a Warp
// inherits its parent at control points, just as the exported cage does.
function worldTransform(plan, local, parent) {
  inherit(local.appearance, parent?.appearance);
  const neutralParent = !parent || parent.identity;
  if (plan.grid) {
    const terms = [];
    if (local.geometryMix) {
      for (const [form, weight] of local.geometryMix.terms) {
        if (form.points && weight !== 0) terms.push([form, weight]);
      }
    }
    const inheritedScale = parent?.inheritedScale ?? 1;
    if (neutralParent && !terms.length) {
      return new IdentityWorld(inheritedScale, local.appearance);
    }
    const density = plan.divisions;
    if (density && (parent?.grid || terms.some(([f]) => f.cols !== density.cols || f.rows !== density.rows))) {
      const cage = worldWarpGrid(plan.grid.bbox, plan.grid.quad, density, terms,
        (x, y) => parent ? parent.point(x, y) : [x, y]);
      const world = new WarpWorld(plan, [[cage, 1]], undefined, local.appearance);
      world.inheritedScale = inheritedScale;
      return world;
    }
    return new WarpWorld(plan, terms, parent, local.appearance);
  }
  const pose = local.rotation;
  const rest = neutralParent && pose.angle === 0 && pose.scale === 1 && !pose.reflectX && !pose.reflectY &&
    pose.origin.every((v, i) => v === plan.def.pivot[i]);
  if (rest) return new IdentityWorld(1, local.appearance);
  return new RotationWorld(plan.def, local.rotation, parent, local.appearance);
}

function drawable(plan, local, parent, includeHidden, readonlyBuffers) {
  inherit(local.appearance, parent?.appearance);
  local.appearance.visible &&= local.appearance.opacity > 0;
  const { layer, override, grid } = plan;
  const { enabled, visible } = local.appearance;
  let positions, groupMasks;
  const show = enabled && visible || includeHidden;
  if (show || plan.masks) {
    const hasParent = parent && !parent.identity;
    if (!local.geometryMix && !hasParent && !plan.masks) {
      positions = readonlyBuffers ? grid.rest : grid.rest.slice();
    } else {
      const len = grid.rest.length;
      ensureScratch(len);
      const localChanged = fillLocalPositions(grid, local.geometryMix, plan.pool, scratchA);
      if (plan.masks) {
        groupMasks = new Map();
        const points = localChanged ? scratchA.subarray(0, len) : grid.rest;
        for (const [id, layout] of plan.masks) {
          const geometry = layout(points);
          const p = geometry.positions;
          if (hasParent) for (let i = 0; i < p.length; i += 2) [p[i], p[i + 1]] = parent.point(p[i], p[i + 1]);
          groupMasks.set(id, geometry);
        }
      }
      if (!show) positions = new Float32Array(len);
      else if (!localChanged && !hasParent) {
        positions = readonlyBuffers ? grid.rest : grid.rest.slice();
      } else {
        const finalBuf = hasParent ? parent.transformBuf(scratchA, scratchB, len) : scratchA;
        positions = new Float32Array(len);
        for (let i = 0; i < len; i++) positions[i] = finalBuf[i];
      }
    }
  } else {
    positions = new Float32Array(grid.uvs.length);
  }
  const clip = override?.clip ?? (layer.alphaInherit && layer.alphaInheritedFrom.length
    ? { by: layer.alphaInheritedFrom } : undefined);
  return {
    id: plan.id, ...local.appearance, drawOrder: local.drawOrder,
    positions, ...(groupMasks && { groupMasks }),
    uvs: readonlyBuffers ? grid.uvs : grid.uvs.slice(),
    indices: readonlyBuffers ? grid.indices : grid.indices.slice(),
    blendMode: override?.blendMode ?? (layer.blendMode === 'other' ? 'normal' : layer.blendMode),
    doubleSided: override?.doubleSided ?? false, textureRepeat: override?.textureRepeat ?? false,
    ...(clip && { clip: { ...clip, by: [...clip.by] } }),
  };
}

function prepareEvaluator(snapshot, singleFrame) {
  const { layers } = snapshot;
  const { deformers: tree, parameters, forms } = validateRig(snapshot);
  const { tracks, grids, curves } = localPlan(parameters, forms);
  // Pack only referenced geometry, once per form in the validated copy.
  for (const group of grids.values()) for (const node of group) {
    const points = node.points;
    node.points = Float32Array.from(Array.isArray(points[0]) ? points.flat() : points);
  }
  const runtime = snapshot.physics && createPhysicsRuntime(snapshot.physics, parameters);
  const nodes = topologicalOrder(tree.deformers).map(def => ({
    id: def.id, def, tracks: tracks.get(def.id) ?? [], pool: new Map(), childVerts: 0,
    grid: def.kind === 'warp' && prepareGrid(def.bbox, grids.get(def.id), def.quad),
    divisions: parameters.version === 2 && def.kind === 'warp' && def.quad !== false && tracks.has(def.id)
      ? warpDivisions(grids.get(def.id) ?? []) : undefined,
  }));
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const gateIds = new Map();
  const meshes = [];
  for (const layer of layers) {
    const bbox = layer.bbox;
    if (layer.nodeType !== 'paintlayer' || !bbox || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) continue;
    const id = layer.uuid;
    const parent = own(tree.parents, id);
    const override = own(tree.layerOverrides, id);
    const grid = prepareGrid([...bbox], grids.get(id), true, override?.mesh ?? null);
    // Resample mesh offsets, not absolute coordinates. On different grid
    // densities, interpolating a Float32 rest lattice and then subtracting
    // another lattice injects movement even inside fully pinned cells.
    for (const form of grids.get(id) ?? []) {
      const rest = buildRestLattice(bbox, form.cols, form.rows);
      for (let i = 0; i < rest.length; i++) form.points[i] -= rest[i];
    }
    const verts = grid.rest.length >> 1;
    let cur = parent;
    while (cur) {
      const node = nodeById.get(cur);
      if (!node) break;
      node.childVerts += verts;
      cur = node.def.parent;
    }
    // A partially transparent material isn't necessarily transitioning.
    // Only track opacity controls with an actual hidden endpoint.
    for (const track of tracks.get(id) ?? []) {
      if (!track.channels.has('opacity')) continue;
      const visible = track.poses.map(pose => (pose?.opacity ?? layer.effectiveOpacity) > 0);
      if (visible.includes(false) && visible.includes(true)) {
        track.visibleKeys = visible;
        track.gates = opacityGates(curves[track.curve].axes, visible, gateIds);
        if (!track.gates) {
          const key = JSON.stringify([track.curve, visible]);
          if (!gateIds.has(key)) gateIds.set(key, gateIds.size);
          track.jointId = gateIds.get(key);
        }
      }
    }
    meshes.push({
      id, layer: { ...layer, alphaInheritedFrom: [...layer.alphaInheritedFrom] },
      parent, override, pool: new Map(),
      grid, tracks: tracks.get(id) ?? [],
    });
  }
  const glues = tree.glues ?? [];
  if (parameters.version === 2) {
    const byId = new Map(meshes.map(m => [m.id, m]));
    const glued = new Set(glues.flatMap(g => [g.meshA, g.meshB]));
    for (const { masks, anchor } of paintHierarchy(layers).groups.values()) {
      const plan = byId.get(anchor?.uuid);
      if (!plan || glued.has(plan.id)) continue;
      for (const { uuid, bbox, maskBounds } of masks) {
        if (!bbox || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) continue;
        (plan.masks ??= new Map()).set(uuid, prepareGroupMask(maskBounds ?? bbox, anchor.bbox, plan.grid.uvs, bbox));
      }
    }
  }
  const seams = glues.map(glue => ({ id: glue.id, glue, tracks: tracks.get(glue.id) ?? [] }));
  const plans = [...nodes, ...meshes, ...seams];

  return {
    gridSizes() {
      const sizes = new Map();
      for (const plan of plans) if (plan.grid) {
        const { cols, rows } = plan.divisions ?? plan.grid;
        sizes.set(plan.id, { cols, rows });
      }
      return sizes;
    },
    stabilize(params = {}) {
      const values = normalizeParameters(parameters.parameters, params);
      return runtime ? runtime.stabilize(values) : values;
    },
    resetPhysics(params = {}) {
      const values = normalizeParameters(parameters.parameters, params);
      return runtime ? runtime.reset(values) : values;
    },
    evaluate(params = {}, { dt, applyPhysics = true, includeHiddenGeometry = false, physicsRuntime, readonlyBuffers = false } = {}) {
      // 1. Resolve parameters, publishing angular outputs before selecting keyforms.
      if (dt !== undefined && (!Number.isFinite(dt) || dt < 0)) throw new RangeError('Expected a finite nonnegative dt');
      let values = normalizeParameters(parameters.parameters, params);
      const solver = physicsRuntime ?? runtime;
      if (solver && applyPhysics) {
        if (singleFrame && !physicsRuntime) {
          const steady = solver.stabilize(values);
          values = dt === undefined ? steady : solver.step(values, dt);
        } else {
          values = solver.step(values, dt ?? 0);
        }
        values = normalizeParameters(parameters.parameters, values);
      }

      // 2. Select each curve once, then sample each target's local channels.
      const selections = curves.map(c => select(c, values));
      const locals = new Map(plans.map(plan => [plan.id, evaluateLocal(plan, selections)]));

      // 3. Every deformer maps directly from its rest canvas to world space.
      const worlds = new Map();
      for (const plan of nodes) {
        worlds.set(plan.id, worldTransform(plan, locals.get(plan.id), worlds.get(plan.def.parent)));
      }

      // 4. Apply each mesh's immediate parent to its local vertices exactly once.
      const drawables = meshes.map(plan =>
        drawable(plan, locals.get(plan.id), worlds.get(plan.parent), includeHiddenGeometry, readonlyBuffers && !glues.length));

      // 5. Pull seam pairs in world space after all meshes are available.
      if (glues.length) {
        evaluateGlues(new Map(drawables.map(d => [d.id, d])), glues, {
          intensityByGlueId: new Map(seams.map(plan => [plan.id, locals.get(plan.id).intensity])),
          includeHidden: includeHiddenGeometry,
        });
      }
      drawables.sort((a, b) => a.drawOrder - b.drawOrder);
      return { parameters: values, drawables };
    },
  };
}

export function createRigEvaluator(snapshot) {
  return prepareEvaluator(snapshot, false);
}

// In WebGL the native paint stack applies group opacity and inherited alpha.
// Keep explicit model clips, but don't bake the KRA ancestors into each mesh too.
export function createPaintEvaluator(snapshot) {
  const layers = snapshot.layers.map(layer => ({ ...layer, effectiveOpacity: layer.opacity, alphaInheritedFrom: [] }));
  return createRigEvaluator({ ...snapshot, layers });
}

export function evaluateRig(snapshot, params, options) {
  return prepareEvaluator(snapshot, true).evaluate(params, options);
}
