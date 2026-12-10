import { validateDeformerTree, validateFormGroup, validateParameters } from './validate.js';
import { buildRegularMeshTopology, buildRestLattice, resolveRenderDensity, warpPoints, warpPointUV } from './uv-grid.js';
import { evaluateGlues } from './glue.js';
import { createPhysicsRuntime } from './physics.js';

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

function select(binding, values) {
  let strength = 1;
  for (const c of binding.constraints ?? []) {
    const [i, t] = segment(c.keys, values[c.parameterId]);
    const w = t ? (1 - t) * c.weights[i] + t * c.weights[i + 1] : c.weights[i];
    strength = Math.min(strength, w);
  }
  let enabled = true, stride = 1;
  const slots = [{ index: 0, weight: 1 }];
  for (const axis of binding.axes) {
    const v = values[axis.parameterId], keys = axis.keys;
    if (axis.outOfRange === 'disable' && (v < keys[0] || v > keys.at(-1))) enabled = false;
    const [key, t] = segment(keys, v);
    const count = slots.length;
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      slot.index += stride * key;
      if (axis.interpolation === 'linear' && t > 0) {
        slots.push({ index: slot.index + stride, weight: slot.weight * t });
        slot.weight *= 1 - t;
      }
    }
    stride *= keys.length;
  }
  return { enabled, strength, slots };
}

const channelFields = {
  geometry: ['points', 'rotation'], visible: ['visible'], opacity: ['opacity'],
  drawOrder: ['drawOrder'], color: ['multiplyColor', 'screenColor'], glueIntensity: ['glueIntensity'],
};

function indexBindings(bindings, groups) {
  const byId = new Map(Array.from(groups.values(), g => [g.id, g]));
  const tracks = new Map(), grids = new Map();
  for (const [bindingIndex, binding] of bindings.entries()) {
    const source = binding.source;
    const group = groups.get(source) ?? (source.includes('/') ? groups.get(source.slice(6, -5)) : byId.get(source));
    const poses = [];
    for (const [tuple, name] of Object.entries(binding.keyforms)) {
      let index = 0, stride = 1;
      for (const [axis, key] of tuple.split(',').entries()) {
        index += Number(key) * stride;
        stride *= binding.axes[axis].keys.length;
      }
      poses[index] = name === 'rest' ? undefined : group.poses[name];
    }
    const targets = new Map();
    for (const pose of new Set(poses)) {
      for (const [id, form] of Object.entries(pose ?? {})) {
        if (!targets.has(id)) targets.set(id, new Set());
        for (const [channel, fields] of Object.entries(channelFields)) {
          if (fields.some(field => Object.hasOwn(form, field))) targets.get(id).add(channel);
        }
        if (form.points) {
          if (!grids.has(id)) grids.set(id, new Set());
          grids.get(id).add(form);
        }
      }
    }
    for (const [id, channels] of targets) {
      if (!channels.size) continue;
      if (!tracks.has(id)) tracks.set(id, []);
      tracks.get(id).push({
        bindingIndex, channels, poses, blend: binding.mode === 'blend',
        base: own(poses[binding.baseKeyIndex], id),
      });
    }
  }
  return { tracks, grids };
}

function topologicalOrder(defs) {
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

function prepareGrid(bbox, forms, quad = true) {
  const { cols, rows } = resolveRenderDensity(forms ?? []);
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
    const { slots, strength, enabled: inRange } = selections[track.bindingIndex];
    if (strength <= 0) continue;
    if (track.blend && !inRange) continue;
    if (!track.blend) enabled &&= inRange;
    for (const channel of track.channels) {
      const mix = mixes[channel] ??= { terms: new Map(), maxWeight: -1, hasFirst: false, hide: false };
      for (const { index, weight } of slots) {
        const form = own(track.poses[index], plan.id);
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

function positions(grid, mix) {
  if (!mix) return grid.rest.slice();
  const result = Float64Array.from(grid.rest);
  for (const [form, weight] of mix.terms) {
    if (!form.points || weight === 0) continue;
    const posed = warpPoints(form.points, form.cols, form.rows, grid.sampleUVs, grid.quad);
    for (let i = 0; i < result.length; i++) result[i] += weight * (posed[i] - grid.rest[i]);
  }
  return Float32Array.from(result);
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
  return {
    appearance,
    geometryMix: mixes.geometry,
    points: plan.grid && !plan.def && positions(plan.grid, mixes.geometry),
    rotation: plan.def?.kind === 'rotation' && rotationPose(plan.def, mixes.geometry),
    drawOrder: layer && sample(mixes.drawOrder, layer.order * 100, f => f.drawOrder),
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

function transformPoints(points, parent) {
  if (!parent || parent.identity) return points;
  if (parent.transformBatch) return parent.transformBatch(points);
  for (let i = 0; i < points.length; i += 2) points.set(parent.point(points[i], points[i + 1]), i);
  return points;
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

function rotationTransform(def, pose, parent) {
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
  const [a, b, c, d] = matrix;
  return {
    matrix,
    inheritedScale,
    vectorPoint(dx, dy) { return [a * dx + b * dy, c * dx + d * dy]; },
    point(x, y) {
      const dx = x - def.pivot[0], dy = y - def.pivot[1];
      return [a * dx + b * dy + world[0], c * dx + d * dy + world[1]];
    },
  };
}

// Nested Warps compose continuously as parent(local(p)) so cross-density forms
// and coarse child Warps never lose parent curvature. A future .moc3 exporter
// targeting Cubism's control-point-only Warp nesting must subdivide any child
// Warp coarser than its parent (or bake into ArtMesh).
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
      return { identity: true, inheritedScale, point: (x, y) => [x, y], appearance: local.appearance };
    }
    const grid = plan.grid;
    const [left, top, right, bottom] = grid.bbox;
    const invW = 1 / (right - left), invH = 1 / (bottom - top);
    const localPoint = (x, y) => {
      if (!terms.length) return [x, y];
      const u = (x - left) * invW, v = (y - top) * invH;
      let ox = x, oy = y;
      for (const [form, weight] of terms) {
        const [px, py] = warpPointUV(form.points, form.cols, form.rows, u, v, grid.quad);
        ox += weight * (px - x);
        oy += weight * (py - y);
      }
      return [ox, oy];
    };
    const transformBatch = points => {
      let out;
      if (!terms.length) {
        out = points.slice();
      } else {
        const uvs = new Float64Array(points.length);
        for (let i = 0; i < points.length; i += 2) {
          uvs[i] = (points[i] - left) * invW;
          uvs[i + 1] = (points[i + 1] - top) * invH;
        }
        const accum = Float64Array.from(points);
        for (const [form, weight] of terms) {
          const posed = warpPoints(form.points, form.cols, form.rows, uvs, grid.quad);
          for (let i = 0; i < accum.length; i++) accum[i] += weight * (posed[i] - points[i]);
        }
        out = Float32Array.from(accum);
      }
      return transformPoints(out, parent);
    };
    return {
      grid,
      inheritedScale,
      appearance: local.appearance,
      transformBatch,
      point(x, y) {
        const p = localPoint(x, y);
        return parent && !parent.identity ? parent.point(p[0], p[1]) : p;
      },
    };
  }
  const pose = local.rotation;
  const rest = neutralParent && pose.angle === 0 && pose.scale === 1 && !pose.reflectX && !pose.reflectY &&
    pose.origin.every((v, i) => v === plan.def.pivot[i]);
  if (rest) return { identity: true, inheritedScale: 1, point: (x, y) => [x, y], appearance: local.appearance };
  return { ...rotationTransform(plan.def, local.rotation, parent), appearance: local.appearance };
}

function drawable(plan, local, parent, includeHidden) {
  inherit(local.appearance, parent?.appearance);
  local.appearance.visible &&= local.appearance.opacity > 0;
  const { layer, override, grid } = plan;
  const { enabled, visible } = local.appearance;
  const positions = enabled && visible || includeHidden
    ? transformPoints(local.points, parent) : new Float32Array(grid.uvs.length);
  const clip = override?.clip ?? (layer.alphaInherit && layer.alphaInheritedFrom.length
    ? { by: layer.alphaInheritedFrom } : undefined);
  return {
    id: plan.id, ...local.appearance, drawOrder: local.drawOrder,
    positions, uvs: grid.uvs.slice(), indices: grid.indices.slice(),
    blendMode: override?.blendMode ?? (layer.blendMode === 'other' ? 'normal' : layer.blendMode),
    doubleSided: override?.doubleSided ?? false, textureRepeat: override?.textureRepeat ?? false,
    ...(clip && { clip: { ...clip, by: [...clip.by] } }),
  };
}

function prepareEvaluator(snapshot, singleFrame) {
  const { layers } = snapshot;
  const tree = validateDeformerTree(snapshot.deformers, { layers });
  const forms = new Map(), checked = new Map();
  for (const [key, doc] of snapshot.forms) {
    if (!checked.has(doc)) checked.set(doc, validateFormGroup(doc));
    forms.set(key, checked.get(doc));
  }
  const parameters = validateParameters(snapshot.parameters, { deformerTree: tree, formGroups: forms, layers });
  const runtime = snapshot.physics && createPhysicsRuntime(snapshot.physics, parameters);
  const { tracks, grids } = indexBindings(parameters.bindings, forms);
  const nodes = topologicalOrder(tree.deformers).map(def => ({
    id: def.id, def, tracks: tracks.get(def.id) ?? [],
    grid: def.kind === 'warp' && prepareGrid(def.bbox, grids.get(def.id), def.quad),
  }));
  const meshes = [];
  for (const layer of layers) {
    const bbox = layer.bbox;
    if (layer.nodeType !== 'paintlayer' || !bbox || bbox[2] <= bbox[0] || bbox[3] <= bbox[1]) continue;
    const id = layer.uuid;
    meshes.push({
      id, layer: { ...layer, alphaInheritedFrom: [...layer.alphaInheritedFrom] },
      parent: own(tree.parents, id), override: own(tree.layerOverrides, id),
      grid: prepareGrid([...bbox], grids.get(id)), tracks: tracks.get(id) ?? [],
    });
  }
  const glues = tree.glues ?? [];
  const seams = glues.map(glue => ({ id: glue.id, glue, tracks: tracks.get(glue.id) ?? [] }));
  const plans = [...nodes, ...meshes, ...seams];

  return {
    stabilize(params = {}) {
      const values = normalizeParameters(parameters.parameters, params);
      return runtime ? runtime.stabilize(values) : values;
    },
    resetPhysics(params = {}) {
      const values = normalizeParameters(parameters.parameters, params);
      return runtime ? runtime.reset(values) : values;
    },
    evaluate(params = {}, { dt, applyPhysics = true, includeHiddenGeometry = false, physicsRuntime } = {}) {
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

      // 2. Select each binding once, then sample each target's local channels.
      const selections = parameters.bindings.map(b => select(b, values));
      const locals = new Map(plans.map(plan => [plan.id, evaluateLocal(plan, selections)]));

      // 3. Every deformer maps directly from its rest canvas to world space.
      const worlds = new Map();
      for (const plan of nodes) {
        worlds.set(plan.id, worldTransform(plan, locals.get(plan.id), worlds.get(plan.def.parent)));
      }

      // 4. Apply each mesh's immediate parent to its local vertices exactly once.
      const drawables = meshes.map(plan =>
        drawable(plan, locals.get(plan.id), worlds.get(plan.parent), includeHiddenGeometry));

      // 5. Pull seam pairs in world space after all meshes are available.
      evaluateGlues(new Map(drawables.map(d => [d.id, d])), glues, {
        intensityByGlueId: new Map(seams.map(plan => [plan.id, locals.get(plan.id).intensity])),
        includeHidden: includeHiddenGeometry,
      });
      drawables.sort((a, b) => a.drawOrder - b.drawOrder);
      return { parameters: values, drawables };
    },
  };
}

export function createRigEvaluator(snapshot) {
  return prepareEvaluator(snapshot, false);
}

export function evaluateRig(snapshot, params, options) {
  return prepareEvaluator(snapshot, true).evaluate(params, options);
}
