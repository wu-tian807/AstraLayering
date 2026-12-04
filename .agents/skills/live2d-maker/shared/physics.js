import { createPointDeformer, lattice, refine } from './nine-axis-model.js';

const rad = Math.PI / 180;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const unit = ([x, y]) => { const length = Math.hypot(x, y); return [x / length, y / length]; };
const smooth = t => t * t * (3 - 2 * t);
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const defaults = { ParamAngleX: [-30, 0, 30], ParamAngleY: [-25, 0, 25], ParamAngleZ: [-15, 0, 15] };
const jointChannel = Symbol('unscaled pendulum angles');

function parameterRanges(doc) {
  const ranges = new Map(Object.entries(defaults).map(([id, [min, center, max]]) => [id, { min, center, max }]));
  for (const { id, min, max, default: center = 0 } of doc?.parameters ?? []) ranges.set(id, { min, center, max });
  return ranges;
}

export function resolvePhysicsOutput(groups, group, reference) {
  if (typeof reference !== 'string') return;
  const local = group.outputs.find(output => output.id === reference);
  if (local) return { group, output: local };
  const slash = reference.lastIndexOf('/');
  if (slash < 0) return;
  const source = groups.find(candidate => candidate.id === reference.slice(0, slash));
  const output = source?.outputs.find(o => o.id === reference.slice(slash + 1));
  if (output) return { group: source, output };
}

export function validatePhysics(physicsDoc, nineAxisDoc) {
  const require = (ok, field) => { if (!ok) throw Error(`物理：${field} 无效`); };
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const string = value => typeof value === 'string' && !!value.trim();
  const number = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const optional = (value, check) => value === undefined || check(value);
  const bool = value => optional(value, v => typeof v === 'boolean');
  const point = p => Array.isArray(p) && p.length === 2 && p.every(v => number(v, -1e6, 1e6));
  const direction = p => point(p) && Math.abs(Math.hypot(...p) - 1) < 1e-5;
  const ranges = parameterRanges(nineAxisDoc);
  const parts = nineAxisDoc && new Map(nineAxisDoc.parts.map(part => [part.id, part]));
  require(object(physicsDoc) && physicsDoc.version === 1 && physicsDoc.kind === 'physics', 'kind / version');
  const { fps = 60 } = physicsDoc;
  require(fps === 60, 'fps');
  require(Array.isArray(physicsDoc.groups), 'groups');
  const { gravity = [0, 1], wind = [0, 0] } = physicsDoc;
  require(point(gravity) && point(wind), 'gravity / wind');
  const ids = new Set(), bound = new Set();
  const groups = physicsDoc.groups.map((g, i) => {
    const field = `groups[${i}]`;
    require(object(g) && string(g.id) && !ids.has(g.id) && string(g.name) && bool(g.enabled), field);
    require(optional(g.gravity, point) && optional(g.wind, point), `${g.id}.gravity / wind`);
    ids.add(g.id);
    require(Array.isArray(g.inputs), `${g.id}.inputs`);
    const inputs = g.inputs.map((input, j) => {
      const label = `${g.id}.inputs[${j}]`;
      require(object(input) && string(input.param) && ['x', 'y', 'angle'].includes(input.type) && number(input.weight, 0, 1) && bool(input.reflect), label);
      const normalization = input.normalization ?? ranges.get(input.param);
      if (input.normalization !== undefined || normalization || nineAxisDoc) {
        require(object(normalization) && input.normalization !== null &&
          ['min', 'center', 'max'].every(key => number(normalization[key], -1e6, 1e6)) &&
          normalization.min <= normalization.center && normalization.center <= normalization.max && normalization.min < normalization.max,
        `${label}.normalization`);
      }
      return { ...input, ...(normalization ? { normalization: { ...normalization } } : {}) };
    });
    require(Array.isArray(g.pendulum) && g.pendulum.length > 0, `${g.id}.pendulum`);
    const pendulum = g.pendulum.map((p, j) => {
      require(object(p) && number(p.length, 0.01, 1e4) && number(p.mobility, 0, 1) &&
        number(p.delay, 0.01, 10) && number(p.acceleration, 0.01, 10), `${g.id}.pendulum[${j}]`);
      return { ...p };
    });
    require(Array.isArray(g.outputs), `${g.id}.outputs`);
    const channels = new Set();
    const outputs = g.outputs.map((o, j) => {
      require(object(o) && string(o.id) && !channels.has(o.id) && Number.isInteger(o.vertex) && number(o.vertex, 1, pendulum.length) &&
        number(o.scale, 0, 1e3) && number(o.weight, 0, 1) && bool(o.reflect) &&
        o.axis === undefined && optional(o.type, type => ['angle', 'x', 'y'].includes(type)), `${g.id}.outputs[${j}]`);
      channels.add(o.id);
      return { ...o };
    });
    require(Array.isArray(g.primitives), `${g.id}.primitives`);
    return { id: g.id, name: g.name, enabled: g.enabled ?? true, inputs, pendulum, outputs, primitives: g.primitives,
      ...(g.gravity === undefined ? {} : { gravity: [...g.gravity] }), ...(g.wind === undefined ? {} : { wind: [...g.wind] }) };
  });
  for (const g of groups) {
    g.primitives = g.primitives.map((p, j) => {
      const label = `${g.id}.primitives[${j}]`;
      require(object(p) && string(p.partId) && !bound.has(p.partId) && bool(p.followShadows), label);
      const part = parts?.get(p.partId);
      if (parts) require(part && part.material !== 'transparent' && part.role !== 'mask' && !part.shadow, `${label}.partId (${p.partId})`);
      bound.add(p.partId);
      require(p.type === 'sway' || p.type === 'rigid', `${label}.type`);
      const first = resolvePhysicsOutput(groups, g, p.outputX);
      require((p.outputX === undefined || first) && optional(p.outputY, ref => resolvePhysicsOutput(groups, g, ref)) &&
        optional(p.verticalAmplitude, v => number(v, 0, 1e3)), label);
      if (p.type === 'rigid') {
        require(point(p.anchor), `${label}.anchor`);
        require(Number.isFinite(p.maxAngle) && p.maxAngle > 0 && p.maxAngle <= 180, `${label}.maxAngle`);
      } else {
        const line = Array.isArray(p.anchor) && p.anchor.length === 2 && p.anchor.every(point);
        const transverse = line && direction(p.direction) && (p.anchor[1][0] - p.anchor[0][0]) * p.direction[1] - (p.anchor[1][1] - p.anchor[0][1]) * p.direction[0];
        require((point(p.anchor) || Math.abs(transverse) > 1e-5) && direction(p.direction) && number(p.fixedRatio, 0, .7) &&
          Number.isInteger(p.segments) && number(p.segments, 1, 3) && number(p.maxAngle, 0, 180) &&
          (first?.output.vertex ?? 1) + p.segments - 1 <= (first?.group ?? g).pendulum.length, label);
      }
      return { ...structuredClone(p), followShadows: p.followShadows ?? true };
    });
  }
  return { version: 1, kind: 'physics', fps, gravity: [...gravity], wind: [...wind], groups };
}

function inputValues(group, params) {
  let x = 0, y = 0, angle = 0;
  for (const input of group.inputs) {
    const { min, center, max } = input.normalization;
    const value = clamp(Number.isFinite(params[input.param]) ? params[input.param] : center, min, max);
    const d = value - center, weight = input.weight * (input.reflect ? -1 : 1);
    if (input.type === 'angle') angle += d * rad * weight;
    else if (d) {
      const normalized = d / (d > 0 ? max - center : center - min);
      if (input.type === 'x') x += normalized * weight;
      else y += normalized * weight;
    }
  }
  return { x: clamp(x, -1, 1), y: clamp(y, -1, 1), angle: clamp(angle, -Math.PI, Math.PI) };
}

const sameInput = (a, b) => a.x === b.x && a.y === b.y && a.angle === b.angle;

function forceAt([gx, gy], [wx, wy], angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const x = c * gx + s * gy + wx, y = -s * gx + c * gy + wy, length = Math.hypot(x, y);
  return { x, y, direction: length > 1e-9 ? [x / length, y / length] : [s, c] };
}

export class PhysicsSimulation {
  constructor(physicsDoc, nineAxisDoc) {
    this.document = validatePhysics(physicsDoc, nineAxisDoc);
    for (const g of this.document.groups) for (const input of g.inputs) {
      if (!input.normalization) throw Error(`物理：${input.param} 缺少标准化范围`);
    }
    this.rig = nineAxisDoc && createRig(nineAxisDoc, this.document);
    this.stepDt = 1 / this.document.fps;
    this.states = this.document.groups.map(group => {
      let span = 0;
      const gravity = group.gravity ?? this.document.gravity, wind = group.wind ?? this.document.wind;
      const rest = forceAt(gravity, wind, 0).direction;
      return { group, gravity, wind, rest, restAngle: Math.atan2(-rest[0], rest[1]), used: this.rig?.usedChannels.get(group.id),
        particles: [{ span: 0 }, ...group.pendulum.map(p => ({
        length: p.length, span: span += p.length,
        drag: Math.exp(-(2 + 12 * (1 - p.mobility)) * this.stepDt),
        force: 150 * p.acceleration / p.delay,
      }))] };
    });
    this.reset();
  }
  placeAtRest(state, direction) {
    const input = state.input, [gx, gy] = direction;
    state.settledDirection = direction;
    for (const p of state.particles) Object.assign(p, { x: input.x + gx * p.span, y: input.y + gy * p.span, vx: 0, vy: 0 });
  }
  reset(params = {}) {
    this.elapsed = 0;
    this.active = false;
    for (const state of this.states) {
      state.input = inputValues(state.group, params);
      state.peak = Object.create(null);
      this.placeAtRest(state, forceAt(state.gravity, state.wind, state.input.angle).direction);
    }
    this.updateOutputs();
  }
  resetMotion() {
    this.elapsed = 0;
    for (const state of this.states) {
      state.peak = Object.create(null);
      for (const p of state.particles) p.vx = p.vy = 0;
    }
    this.updateOutputs();
  }
  needsStep(params) {
    return this.active || this.states.some(s => s.group.enabled && !sameInput(s.input, inputValues(s.group, params)));
  }
  step(dt, params = {}) {
    if (!Number.isFinite(dt) || dt <= 0 || !this.needsStep(params)) return false;
    const maxSteps = 8;
    this.elapsed += Math.min(dt, this.stepDt * maxSteps);
    const count = Math.min(maxSteps, Math.floor(this.elapsed / this.stepDt + 1e-9));
    if (!count) return false;
    this.elapsed = Math.max(0, this.elapsed - count * this.stepDt);
    const drives = this.states.filter(s => s.group.enabled).map(state => ({ state, from: state.input, to: inputValues(state.group, params) }));
    for (let i = 0; i < count; i++) {
      const t = (i + 1) / count;
      let moving = false;
      for (const { state, from, to } of drives) {
        const next = (a, b) => t === 1 ? b : a + (b - a) * t;
        state.input = { x: next(from.x, to.x), y: next(from.y, to.y), angle: next(from.angle, to.angle) };
        if (this.integrate(state)) moving = true;
      }
      this.active = moving;
      this.updateOutputs();
    }
    return true;
  }
  integrate(state) {
    const input = state.input, { x: fx, y: fy, direction } = forceAt(state.gravity, state.wind, input.angle);
    const [gx, gy] = direction;
    state.settledDirection = null;
    const dt = this.stepDt, chain = state.particles, hasForce = Math.hypot(fx, fy) > 1e-9;
    chain[0].x = input.x; chain[0].y = input.y;
    let moving = false;
    for (let j = 1; j < chain.length; j++) {
      const p = chain[j], parent = chain[j - 1], { x, y, length } = p;
      // Predict in Cartesian space, then constrain the child to the parent's
      // circle. A separately moving root transmits inertia through the chain.
      const wx = x - parent.x + (p.vx * p.drag + fx * p.force * dt) * dt;
      const wy = y - parent.y + (p.vy * p.drag + fy * p.force * dt) * dt;
      const distance = Math.hypot(wx, wy);
      p.x = parent.x + length * (distance > 1e-9 ? wx / distance : gx);
      p.y = parent.y + length * (distance > 1e-9 ? wy / distance : gy);
      p.vx = clamp((p.x - x) / dt, -120 * p.span, 120 * p.span);
      p.vy = clamp((p.y - y) / dt, -120 * p.span, 120 * p.span);
      const error = Math.hypot(p.x - input.x - gx * p.span, p.y - input.y - gy * p.span);
      if ((hasForce && error > 1e-4 * Math.max(1, length)) || Math.hypot(p.vx, p.vy) > 1e-3 * Math.max(1, length)) moving = true;
    }
    if (!moving && hasForce) this.placeAtRest(state, direction);
    return moving;
  }
  updateOutputs() {
    let changed = false;
    for (const state of this.states) {
      const { particles, rest, restAngle, settledDirection, used } = state;
      const angles = particles.slice(1).map((p, i) => settledDirection
        ? Math.atan2(-settledDirection[0], settledDirection[1])
        : Math.atan2(particles[i].x - p.x, p.y - particles[i].y));
      const relative = angles.map((angle, i) => state.group.enabled ? wrapAngle(angle - (i ? angles[i - 1] : restAngle)) : 0);
      state.angles = angles;
      const outputs = Object.fromEntries(state.group.outputs.map(o => {
        const p = particles[o.vertex], parent = particles[o.vertex - 1];
        let sample = relative[o.vertex - 1];
        // Use the exact rest direction after settling to avoid cancellation error when the root is translated.
        if (o.type === 'x' || o.type === 'y') {
          const axis = o.type === 'x' ? 0 : 1;
          sample = settledDirection ? (settledDirection[axis] - rest[axis]) * p.length
            : p[o.type] - parent[o.type] - rest[axis] * p.length;
        }
        const value = state.group.enabled ? sample * o.scale * o.weight * (o.reflect ? -1 : 1) : 0;
        state.peak[o.id] = Math.max(state.peak[o.id] ?? 0, Math.abs(value) * 100);
        const result = clamp(value, -1, 1) || 0;
        if (used?.has(o.id) && result !== state.outputs?.[o.id]) changed = true;
        return [o.id, result];
      }));
      state.outputs = outputs;
      const previous = state.frameOutputs?.[jointChannel];
      if (relative.some((value, i) => used?.has(i + 1) && value !== previous?.[i])) changed = true;
      state.frameOutputs = { ...outputs, [jointChannel]: relative };
    }
    if (changed || !this.frame) this.frame = this.rig && createFrame(this.rig, new Map(this.states.map(s => [s.group.id, s.frameOutputs])));
  }
  evaluator() { return this.frame; }
  snapshot() {
    const groups = this.states.map(({ group, particles, angles, outputs, peak }) => ({
      id: group.id, nodes: particles.map(({ x, y }) => [x, y]), angles: angles.map(angle => angle / rad),
      outputs: { ...outputs }, maxOutputPercent: { ...peak },
    }));
    return { fps: this.document.fps, settled: !this.active, groups };
  }
}

const expandPoint = ([x, y], [dx, dy], length) => [x + dx * length, y + dy * length];

function boundsAlong([x0, y0, x1, y1], [ox, oy], [dx, dy]) {
  const base = (x0 - ox) * dx + (y0 - oy) * dy, w = (x1 - x0) * dx, h = (y1 - y0) * dy;
  return [base + Math.min(0, w) + Math.min(0, h), base + Math.max(0, w) + Math.max(0, h)];
}

function poseBinding(binding, deform) {
  const { part, primitive: p } = binding;
  if (p.type === 'rigid') return { origin: deform(part, new Float32Array(p.anchor)) };
  const line = Array.isArray(p.anchor[0]) ? p.anchor : null;
  const origin = line ? line[0] : p.anchor;
  const axis = p.direction;
  const [start, end] = boundsAlong(part.bbox, origin, axis);
  const side = [-axis[1], axis[0]];
  const [v0, v1] = boundsAlong(part.bbox, origin, side);
  const posed = deform(part, new Float32Array([...origin, ...expandPoint(origin, axis, Math.max(1, (end - start) / 4)),
    ...expandPoint(origin, axis, end), ...expandPoint(origin, side, v0), ...expandPoint(origin, side, v1), ...(line ? line[1] : [])]));
  const [x, y, px, py, ex, ey, ax, ay, bx, by, lx, ly] = posed;
  const [dx, dy] = Math.hypot(px - x, py - y) > 1e-6 ? unit([px - x, py - y]) : axis;
  const project = (u, v) => (u - x) * dx + (v - y) * dy;
  const across = (u, v) => -(u - x) * dy + (v - y) * dx;
  // A slanted root gives each strand its own start along the common axis.
  const width = line ? across(lx, ly) : 0;
  return { origin: [x, y], line: line ? [lx, ly] : null, dx, dy, end: project(ex, ey),
    halfWidth: Math.max(Math.abs(across(ax, ay)), Math.abs(across(bx, by))),
    rootSlope: Math.abs(width) > 1e-5 ? project(lx, ly) / width : 0, rootWidth: width };
}

function collectChannels(keys, channels) {
  for (const channel of channels) {
    if (!channel) continue;
    if (!keys.has(channel.group)) keys.set(channel.group, new Set());
    keys.get(channel.group).add(channel.id);
  }
}

function createRig(doc, physicsDoc) {
  const parts = new Map(doc.parts.map(p => [p.id, p])), direct = new Map(), inherited = new Map();
  const groups = physicsDoc.groups, usedChannels = new Map();
  const add = (id, binding) => {
    if (!inherited.has(id)) inherited.set(id, []);
    inherited.get(id).push(binding);
  };
  for (const g of groups) {
    if (!g.enabled) continue;
    for (const p of g.primitives) {
      const first = resolvePhysicsOutput(groups, g, p.outputX);
      const source = first?.group ?? g;
      const channels = Array.from({ length: p.type === 'rigid' ? 1 : p.segments }, (_, i) => {
        if (!source.enabled) return;
        const vertex = (first?.output.vertex ?? 1) + i;
        const channel = (!i && first?.output) || source.outputs.find(o => o.vertex === vertex && (!o.type || o.type === 'angle'));
        return { group: source.id, id: channel?.id ?? vertex };
      });
      const vertical = resolvePhysicsOutput(groups, g, p.outputY);
      const lift = vertical?.group.enabled ? { group: vertical.group.id, id: vertical.output.id } : undefined;
      collectChannels(usedChannels, [...channels, lift]);
      const binding = { part: parts.get(p.partId), group: g.id, primitive: p, channels, lift };
      direct.set(p.partId, binding);
      if (p.followShadows) for (const part of doc.parts) if (part.shadow?.casters.includes(p.partId)) add(part.id, binding);
    }
  }
  return { direct, inherited, usedChannels, poses: new WeakMap() };
}

function posedBinding(rig, deform, binding) {
  let pose = rig.poses.get(deform);
  if (!pose) { pose = new Map(); rig.poses.set(deform, pose); }
  if (!pose.has(binding)) pose.set(binding, poseBinding(binding, deform));
  return pose.get(binding);
}

function swayTransform(p, pose, angles, lift) {
  const { origin: [ox, oy], dx, dy, end, rootSlope, rootWidth, line, halfWidth } = pose;
  const count = angles.length, n = 24 * count;
  const maxCurvature = 1.5 * count * Math.max(...angles.map((angle, i) => Math.abs(angle - (angles[i - 1] ?? 0))));
  // Wide curtains preserve their lateral offset. On narrow point-anchored
  // strands, limit how much of the tangent rotation the cross-section takes.
  const sectionTurn = line ? 0 : Math.min(1, Math.max(1, end) * (1 - p.fixedRatio) / (2 * halfWidth * maxCurvature));
  const angleAt = t => {
    const i = Math.min(count - 1, Math.floor(t * count));
    const a = i === 0 ? 0 : angles[i - 1];
    return a + (angles[i] - a) * smooth(t * count - i);
  };
  // Arc length in units of the free portion of the strand.
  const along = new Float64Array(n + 1), side = new Float64Array(n + 1);
  for (let i = 1; i <= n; i++) {
    const a = angleAt((i - .5) / n);
    along[i] = along[i - 1] + Math.cos(a) / n;
    side[i] = side[i - 1] + Math.sin(a) / n;
  }
  return (x, y, out, i) => {
    const ax = x - ox, ay = y - oy;
    const u = ax * dx + ay * dy, v = -ax * dy + ay * dx;
    const root = clamp(v, Math.min(0, rootWidth), Math.max(0, rootWidth)) * rootSlope;
    const length = Math.max(1, end - root), fixed = root + length * p.fixedRatio;
    if (u <= fixed) return;
    const free = length * (1 - p.fixedRatio), progress = (u - fixed) / free;
    const t = Math.min(1, progress), k = Math.min(n - 1, Math.floor(t * n));
    const fractional = t - k / n, mid = angleAt(k / n + fractional / 2);
    const a = angleAt(t), cos = Math.cos(a), sin = Math.sin(a);
    const tangent = fractional * Math.cos(mid) + (progress - t) * cos;
    const normal = fractional * Math.sin(mid) + (progress - t) * sin;
    const sectionAngle = a * sectionTurn;
    const movedU = fixed + free * (along[k] + tangent) - v * Math.sin(sectionAngle);
    const movedV = free * (side[k] + normal) + v * Math.cos(sectionAngle);
    out[i] = ox + dx * movedU - dy * movedV;
    out[i + 1] = oy + dy * movedU + dx * movedV + lift * smooth(t);
  };
}

function rigidTransform([px, py], angle, lift) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return (x, y, out, i) => {
    const dx = x - px, dy = y - py;
    out[i] = px + c * dx - s * dy;
    out[i + 1] = py + s * dx + c * dy + lift;
  };
}

function primitiveState(binding, outputs) {
  const p = binding.primitive;
  const read = channel => {
    if (!channel) return 0;
    const values = outputs.get(channel.group);
    return Object.hasOwn(values ?? {}, channel.id) ? clamp(values[channel.id], -1, 1) : 0;
  };
  const limit = p.maxAngle * rad;
  let direction = 0;
  const angles = binding.channels.map(channel => {
    direction += typeof channel?.id === 'number'
      ? outputs.get(channel.group)?.[jointChannel]?.[channel.id - 1] ?? 0 : read(channel) * limit;
    return clamp(direction, -limit, limit);
  });
  const lift = read(binding.lift) * (p.verticalAmplitude ?? 0);
  return { angles, lift };
}

function primitiveTransform(binding, pose, outputs) {
  const { angles, lift } = primitiveState(binding, outputs);
  if (lift || angles.some(Boolean)) {
    const p = binding.primitive;
    return p.type === 'rigid' ? rigidTransform(pose.origin, angles[0], lift) : swayTransform(p, pose, angles, lift);
  }
}

function createFrame(rig, outputs) {
  const frames = new WeakMap();
  const bindings = (id, casterId) => {
    const direct = rig.direct.get(casterId ?? id);
    return direct && (!casterId || direct.primitive.followShadows) ? [direct] : rig.inherited.get(id);
  };
  return {
    affects: (id, casterId) => !!bindings(id, casterId),
    states: () => [...rig.direct.values()].map(b => {
      const { angles, lift } = primitiveState(b, outputs);
      return { partId: b.part.id, groupId: b.group, angles: angles.map(angle => angle / rad), lift };
    }),
    anchors: (deform, guides = false) => [...rig.direct.values()].map(b => {
      const pose = posedBinding(rig, deform, b);
      const result = { partId: b.part.id, groupId: b.group, type: b.primitive.type, points: pose.line ? [...pose.origin, ...pose.line] : [...pose.origin] };
      if (!guides || b.primitive.type !== 'sway') return result;
      const { origin: [ox, oy], dx, dy, end, rootSlope, rootWidth, halfWidth, line } = pose;
      const at = (u, v) => [ox + dx * u - dy * v, oy + dy * u + dx * v];
      const boundary = v => {
        const root = clamp(v, Math.min(0, rootWidth), Math.max(0, rootWidth)) * rootSlope;
        return at(root + Math.max(1, end - root) * b.primitive.fixedRatio, v);
      };
      return { ...result, direction: [...pose.origin, ...at(Math.max(1, end) / 3, 0)],
        fixed: line ? [...boundary(0), ...boundary(rootWidth)] : [...boundary(-halfWidth), ...boundary(halfWidth)] };
    }),
    apply(id, points, deform, casterId, out) {
      const list = bindings(id, casterId);
      if (!list) return points;
      let transforms = frames.get(deform);
      if (!transforms) { transforms = new Map(); frames.set(deform, transforms); }
      let result = points;
      for (const b of list) {
        if (!transforms.has(b)) transforms.set(b, primitiveTransform(b, posedBinding(rig, deform, b), outputs));
        const transform = transforms.get(b);
        if (!transform) continue;
        if (result === points) {
          result = out ?? new Float32Array(points.length);
          result.set(points);
        }
        for (let i = 0; i < points.length; i += 2) transform(result[i], result[i + 1], result, i);
      }
      return result;
    },
  };
}

// Offline callers can evaluate authored output extrema without advancing time.
export function createPhysicsEvaluator(nineAxisDoc, physicsDoc, channels) {
  return createFrame(createRig(nineAxisDoc, validatePhysics(physicsDoc, nineAxisDoc)), new Map(Object.entries(channels)));
}

function* extremeValues(ids, signs = [], i = 0) {
  if (i === ids.length) {
    const out = Object.create(null), angles = [];
    ids.forEach((id, j) => {
      if (typeof id === 'number') angles[id - 1] = signs[j] * Math.PI;
      else out[id] = signs[j];
    });
    yield { ...out, [jointChannel]: angles };
    return;
  }
  for (const sign of [-1, 1]) { signs[i] = sign; yield* extremeValues(ids, signs, i + 1); }
}

export function checkPhysicsGeometry(doc, physicsDoc, { poses, subdivision = 3 } = {}) {
  const config = validatePhysics(physicsDoc, doc), rig = createRig(doc, config);
  const ranges = parameterRanges(doc), x = ranges.get('ParamAngleX'), y = ranges.get('ParamAngleY');
  poses ??= [x.min, x.center, x.max].flatMap(x => [y.min, y.center, y.max].map(y => [x, y]));
  const samples = doc.parts.filter(p => rig.direct.has(p.id) || rig.inherited.has(p.id)).map(p => ({
    p, rest: refine(lattice(p), p.cols, p.rows, subdivision), cols: p.cols * subdivision, rows: p.rows * subdivision,
  }));
  for (const [x, y] of poses) {
    const deform = createPointDeformer(doc, x, y);
    for (const { p, rest, cols, rows } of samples) {
      const list = rig.inherited.get(p.id) ?? [rig.direct.get(p.id)];
      const rigid = list.every(b => b.primitive.type === 'rigid');
      const keys = new Map();
      for (const b of list) collectChannels(keys, [...b.channels, b.lift]);
      const entries = [...keys];
      const values = new Map(), base = deform(p, rest);
      function check(i) {
        if (i < entries.length) {
          const [group, ids] = entries[i];
          for (const extremes of extremeValues([...ids])) { values.set(group, extremes); check(i + 1); }
          return;
        }
        const pts = createFrame(rig, values).apply(p.id, base, deform);
        const label = `物理：${p.id} 在 X=${x}、Y=${y}`;
        if (!pts.every(Number.isFinite)) throw Error(`${label} 存在非有限坐标`);
        const cross = (points, a, b, c) => (points[b] - points[a]) * (points[c + 1] - points[a + 1]) -
          (points[b + 1] - points[a + 1]) * (points[c] - points[a]);
        // Physics owns new folds, including the other triangle of an already concave cell.
        const folds = (a, b, c) => cross(base, a, b, c) > 0 && cross(pts, a, b, c) <= 0;
        const checkLength = (a, b) => {
          // Limit the comparison error to Float32 rounding at the stored coordinates.
          const tolerance = 4 * 2 ** -23 * Math.max(1, Math.abs(pts[a]), Math.abs(pts[a + 1]), Math.abs(pts[b]), Math.abs(pts[b + 1]));
          const before = Math.hypot(base[b] - base[a], base[b + 1] - base[a + 1]);
          const after = Math.hypot(pts[b] - pts[a], pts[b + 1] - pts[a + 1]);
          if (!(Math.abs(before - after) <= tolerance)) throw Error(`${label} 的刚体网格边长发生变化`);
        };
        for (let j = 0; j < rows; j++) for (let k = 0; k < cols; k++) {
          const a = 2 * (j * (cols + 1) + k), b = a + 2, c = a + 2 * (cols + 1), d = c + 2;
          if (folds(a, b, c) || folds(b, d, c)) throw Error(`${label} 的网格折叠（${j},${k}）`);
          if (rigid) {
            checkLength(a, b); checkLength(a, c); checkLength(b, c);
            checkLength(b, d); checkLength(c, d);
          }
        }
      }
      check(0);
    }
  }
  return true;
}
