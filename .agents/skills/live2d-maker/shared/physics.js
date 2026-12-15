import { createPointDeformer, lattice, refine } from './nine-axis-model.js';

const rad = Math.PI / 180;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const unit = ([x, y]) => { const length = Math.hypot(x, y); return [x / length, y / length]; };
const smooth = t => t * t * (3 - 2 * t);
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const defaults = { ParamAngleX: [-30, 0, 30], ParamAngleY: [-25, 0, 25], ParamAngleZ: [-15, 0, 15] };
export const jointChannel = Symbol('unscaled pendulum angles');
export const verticalChannel = Symbol('built-in vertical spring');
export const squashChannel = Symbol('built-in squash');
export const CUSHION_ANGLE = 15;
const DEFAULT_JELLY_FIXED_RATIO = 0.18;
const DEFAULT_SWAY_FLARE = 1.8;
const ROTATIONAL_INERTIA = 0.45;
const WORLD_X_GAIN = 2.1;
const WORLD_Y_LEGACY_GAIN = 1.6;
const WORLD_Y_SPRING_GAIN = 3.2;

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
  const ids = new Set();
  const groups = physicsDoc.groups.map((g, i) => {
    const field = `groups[${i}]`;
    require(object(g) && string(g.id) && !ids.has(g.id) && string(g.name) && bool(g.enabled), field);
    require(optional(g.gravity, point) && optional(g.wind, point), `${g.id}.gravity / wind`);
    ids.add(g.id);
    require(Array.isArray(g.inputs), `${g.id}.inputs`);
    const inputs = g.inputs.map((input, j) => {
      const label = `${g.id}.inputs[${j}]`;
      require(object(input) && string(input.param) && ['x', 'y', 'angle'].includes(input.type) && number(input.weight, 0, 1) && bool(input.reflect) &&
        optional(input.scale, v => number(v, 0, Infinity)), label);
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
      require(object(p) && Number.isFinite(p.length) && p.length > 0 && number(p.mobility, 0, 1) &&
        Number.isFinite(p.delay) && p.delay > 0 && number(p.acceleration, 0, Infinity), `${g.id}.pendulum[${j}]`);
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
      require(object(p) && string(p.partId) && bool(p.followShadows), label);
      const part = parts?.get(p.partId);
      if (parts) require(part && part.material !== 'transparent' && part.role !== 'mask' && !part.shadow, `${label}.partId (${p.partId})`);
      if (p.type === 'cushion') {
        require(point(p.center), `${label}.center`);
        require(point(p.radius) && p.radius.every(v => v > 0), `${label}.radius`);
        require(optional(p.rotation, Number.isFinite), `${label}.rotation`);
        require(optional(p.amplitude, a => point(a) && a.every(v => v >= 0)), `${label}.amplitude`);
        require(optional(p.squash, v => number(v, 0, Infinity)), `${label}.squash`);
        return { type: p.type, partId: p.partId, maxAngle: CUSHION_ANGLE, center: [...p.center], radius: [...p.radius],
          rotation: p.rotation ?? 0, amplitude: p.amplitude ? [...p.amplitude] : p.radius.map(v => v * .1),
          squash: p.squash ?? .1, followShadows: p.followShadows ?? true };
      }
      require(p.type === 'sway' || p.type === 'rigid' || p.type === 'jelly', `${label}.type`);
      const first = resolvePhysicsOutput(groups, g, p.outputX);
      require((p.outputX === undefined || first) && optional(p.outputY, ref => resolvePhysicsOutput(groups, g, ref)) &&
        optional(p.verticalAmplitude, v => number(v, 0, Infinity)) &&
        optional(p.flare, v => number(v, 0, Infinity)), label);
      if (p.type === 'rigid') {
        require(point(p.anchor), `${label}.anchor`);
        require(Number.isFinite(p.maxAngle) && p.maxAngle > 0, `${label}.maxAngle`);
      } else if (p.type === 'jelly') {
        require(point(p.anchor), `${label}.anchor`);
        require(optional(p.fixedRatio, v => number(v, 0, 1)), `${label}.fixedRatio`);
        require(number(p.maxAngle, 0, Infinity), `${label}.maxAngle`);
        require(number(p.squash, 0, Infinity), `${label}.squash`);
      } else {
        const line = Array.isArray(p.anchor) && p.anchor.length === 2 && p.anchor.every(point);
        const transverse = line && direction(p.direction) && (p.anchor[1][0] - p.anchor[0][0]) * p.direction[1] - (p.anchor[1][1] - p.anchor[0][1]) * p.direction[0];
        require((point(p.anchor) || Math.abs(transverse) > 1e-5) && direction(p.direction) && number(p.fixedRatio, 0, 1) && p.fixedRatio < 1 &&
          Number.isInteger(p.segments) && p.segments >= 1 &&
          optional(p.ends, ends => Array.isArray(ends) && ends.length === p.segments && ends.at(-1) === 1 &&
            ends.every((v, i) => number(v, 0, 1) && v > (ends[i - 1] ?? 0))) &&
          optional(p.response, gains => Array.isArray(gains) && gains.length === p.segments && gains.every(v => Number.isFinite(v))) && number(p.maxAngle, 0, Infinity) &&
          (first?.output.vertex ?? 1) + p.segments - 1 <= (first?.group ?? g).pendulum.length, label);
      }
      return { ...structuredClone(p), followShadows: p.followShadows ?? true };
    });
  }
  return { version: 1, kind: 'physics', fps, gravity: [...gravity], wind: [...wind], groups };
}

function inputValues(group, params, motion, firstLength = 1, gravity = [0, 1]) {
  let x = 0, y = 0, angle = 0;
  let xScaleSum = 0, yScaleSum = 0, rollWeight = 0, hasY = false;
  for (const input of group.inputs) {
    const { min, center, max } = input.normalization;
    const value = clamp(Number.isFinite(params[input.param]) ? params[input.param] : center, min, max);
    const d = value - center, weight = input.weight * (input.reflect ? -1 : 1);
    if (input.type === 'angle') {
      angle += d * rad * weight;
      if (input.param === 'ParamAngleZ') rollWeight += weight;
    } else {
      const scale = input.scale ?? 1;
      const normalized = d ? d / (d > 0 ? max - center : center - min) : 0;
      if (input.type === 'x') {
        xScaleSum += Math.abs(weight * scale);
        x += normalized * weight * scale;
      } else {
        hasY = true;
        yScaleSum += Math.abs(weight * scale);
        y += normalized * weight * scale;
      }
    }
  }
  const xLimit = Math.max(1, xScaleSum), yLimit = Math.max(1, yScaleSum);
  x = clamp(x, -xLimit, xLimit);
  y = clamp(y, -yLimit, yLimit);
  // Built-in vertical spring tracks downward root displacement (+Y in canvas):
  // nodding down (ParamAngleY < 0 -> y < 0) moves root downward (+springY).
  let springY = -y;
  if (motion) {
    const mxWorld = Number.isFinite(motion.x) ? clamp(motion.x, -4, 4) : 0;
    const myWorld = Number.isFinite(motion.y) ? clamp(motion.y, -4, 4) : 0;
    const ma = Number.isFinite(motion.angle) ? clamp(motion.angle, -90, 90) : 0;
    // Rotate world mount translation into head-local axes using combined world roll
    // (head ParamAngleZ + mount rotation) so vertical Body Y rebounds stay aligned.
    const headZ = Number.isFinite(params.ParamAngleZ) ? params.ParamAngleZ : 0;
    const worldRoll = (headZ + ma) * rad;
    const cos = Math.cos(worldRoll), sin = Math.sin(worldRoll);
    const mx = cos * mxWorld + sin * myWorld;
    const my = -sin * mxWorld + cos * myWorld;
    const verticalGravity = Math.abs(gravity[1]) >= Math.abs(gravity[0]);
    if (verticalGravity) {
      x += mx * firstLength * WORLD_X_GAIN;
      angle += ma * rad * clamp(rollWeight, -1, 1);
    } else if (hasY) {
      y += my * firstLength * WORLD_Y_LEGACY_GAIN;
    }
    springY += my * WORLD_Y_SPRING_GAIN;
  }
  return { x, y, springY, angle: clamp(angle, -Math.PI, Math.PI) };
}

const sameInput = (a, b) => a.x === b.x && a.y === b.y && a.springY === b.springY && a.angle === b.angle;

function stepDampedSpring(spring, target, omega, zeta, dt) {
  const e0 = spring.p - target, v0 = spring.v;
  let e, v;
  if (zeta < 1 - 1e-6) {
    const a = zeta * omega;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-a * dt);
    const c = Math.cos(wd * dt), s = Math.sin(wd * dt);
    const k = (v0 + a * e0) / wd;
    e = decay * (e0 * c + k * s);
    v = decay * (v0 * c - ((a * v0 + omega * omega * e0) / wd) * s);
  } else if (zeta > 1 + 1e-6) {
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega * (zeta - root), r2 = -omega * (zeta + root);
    const c2 = (v0 - r1 * e0) / (r2 - r1), c1 = e0 - c2;
    const e1 = Math.exp(r1 * dt), e2 = Math.exp(r2 * dt);
    e = c1 * e1 + c2 * e2;
    v = c1 * r1 * e1 + c2 * r2 * e2;
  } else {
    const decay = Math.exp(-omega * dt);
    const c2 = v0 + omega * e0;
    e = decay * (e0 + c2 * dt);
    v = decay * (v0 - omega * c2 * dt);
  }
  spring.p = target + e;
  spring.v = v;
  return e;
}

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
      const p0 = group.pendulum[0];
      const springSpecs = group.pendulum.map(link => ({
        omega: 2 * Math.PI * clamp(1.05 * Math.sqrt(link.acceleration / link.delay), 0.75, 1.85),
        zeta: 0.28 + 0.50 * (1 - link.mobility),
      }));
      const hasVertical = group.primitives.some(p => !p.outputY && (p.verticalAmplitude ?? 0) > 0);
      const hasShape = group.primitives.some(p => p.type === 'jelly' || p.type === 'cushion');
      return { group, gravity, wind, rest, restAngle: Math.atan2(-rest[0], rest[1]), used: this.rig?.usedChannels.get(group.id),
        firstLength: p0.length, springSpecs, hasVertical: hasVertical || hasShape, hasShape, prevAngle: 0,
        verticals: springSpecs.map(() => ({ p: 0, v: 0 })), shapeSpring: { p: 0, v: 0 },
        verticalSignals: springSpecs.map(() => 0), verticalSignal: 0, squashSignal: 0,
        particles: [{ span: 0, vx: 0, vy: 0 }, ...group.pendulum.map((p, idx) => ({
        length: p.length, span: span += p.length,
        // Balanced air-drag damping: lets high-mobility hair sweep gracefully with clear
        // velvet air resistance (no twitchy jelly jitter) while preventing 3-link pumping.
        drag: Math.exp(-(1.35 + 12.65 * (1 - p.mobility)) * this.stepDt),
        relDamp: idx > 0 ? Math.min(0.35, (3.0 + 5 * (1 - p.mobility)) * this.stepDt) : 0,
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
  reset(params = {}, motion = undefined) {
    this.elapsed = 0;
    this.active = false;
    for (const state of this.states) {
      state.input = inputValues(state.group, params, motion, state.firstLength, state.gravity);
      state.prevAngle = state.input.angle;
      state.peak = Object.create(null);
      for (const v of state.verticals) { v.p = state.input.springY; v.v = 0; }
      state.shapeSpring = { p: 0, v: 0 };
      state.verticalSignals.fill(0);
      state.verticalSignal = 0;
      state.squashSignal = 0;
      this.placeAtRest(state, forceAt(state.gravity, state.wind, state.input.angle).direction);
    }
    this.updateOutputs();
  }
  resetMotion() {
    this.elapsed = 0;
    for (const state of this.states) {
      state.peak = Object.create(null);
      for (const p of state.particles) p.vx = p.vy = 0;
      for (const v of state.verticals) v.v = 0;
      state.shapeSpring.v = 0;
    }
    this.updateOutputs();
  }
  needsStep(params, motion = undefined) {
    return this.active || this.states.some(s => s.group.enabled && !sameInput(s.input, inputValues(s.group, params, motion, s.firstLength, s.gravity)));
  }
  step(dt, params = {}, motion = undefined) {
    if (!Number.isFinite(dt) || dt <= 0 || !this.needsStep(params, motion)) return false;
    const maxSteps = 8;
    this.elapsed += Math.min(dt, this.stepDt * maxSteps);
    const count = Math.min(maxSteps, Math.floor(this.elapsed / this.stepDt + 1e-9));
    if (!count) return false;
    this.elapsed = Math.max(0, this.elapsed - count * this.stepDt);
    const drives = this.states.filter(s => s.group.enabled).map(state => ({ state, from: state.input,
      to: inputValues(state.group, params, motion, state.firstLength, state.gravity) }));
    for (let i = 0; i < count; i++) {
      const t = (i + 1) / count;
      let moving = false;
      for (const { state, from, to } of drives) {
        const next = (a, b) => t === 1 ? b : a + (b - a) * t;
        state.input = { x: next(from.x, to.x), y: next(from.y, to.y), springY: next(from.springY, to.springY), angle: next(from.angle, to.angle) };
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
    const oldX0 = chain[0].x, oldY0 = chain[0].y;
    const dAngle = wrapAngle(input.angle - state.prevAngle);
    state.prevAngle = input.angle;
    // Partial world-space rotational inertia when the head rolls rapidly so strands lag
    // behind the rotating skull instead of spinning rigidly with it.
    if (dAngle) {
      const c = Math.cos(-dAngle * ROTATIONAL_INERTIA), s = Math.sin(-dAngle * ROTATIONAL_INERTIA);
      for (let j = 1; j < chain.length; j++) {
        const rx = chain[j].x - oldX0, ry = chain[j].y - oldY0;
        chain[j].x = oldX0 + c * rx - s * ry;
        chain[j].y = oldY0 + s * rx + c * ry;
      }
    }
    chain[0].x = input.x; chain[0].y = input.y;
    chain[0].vx = (input.x - oldX0) / dt; chain[0].vy = (input.y - oldY0) / dt;
    let pendulumMoving = false;
    for (let j = 1; j < chain.length; j++) {
      const p = chain[j], parent = chain[j - 1], { x, y, length } = p;
      // Predict in Cartesian space, then constrain the child to the parent's
      // circle. A separately moving root transmits inertia through the chain.
      const vx = p.vx * p.drag - (p.relDamp ? (p.vx - parent.vx) * p.relDamp : 0);
      const vy = p.vy * p.drag - (p.relDamp ? (p.vy - parent.vy) * p.relDamp : 0);
      const wx = x - parent.x + (vx + fx * p.force * dt) * dt;
      const wy = y - parent.y + (vy + fy * p.force * dt) * dt;
      const distance = Math.hypot(wx, wy);
      p.x = parent.x + length * (distance > 1e-9 ? wx / distance : gx);
      p.y = parent.y + length * (distance > 1e-9 ? wy / distance : gy);
      p.vx = clamp((p.x - x) / dt, -120 * p.span, 120 * p.span);
      p.vy = clamp((p.y - y) / dt, -120 * p.span, 120 * p.span);
      const error = Math.hypot(p.x - input.x - gx * p.span, p.y - input.y - gy * p.span);
      if ((hasForce && error > 1e-4 * Math.max(1, length)) || Math.hypot(p.vx, p.vy) > 1e-3 * Math.max(1, length)) pendulumMoving = true;
    }
    if (!pendulumMoving && hasForce) this.placeAtRest(state, direction);
    let springMoving = false;
    if (state.hasVertical) {
      let target = input.springY;
      for (let j = 0; j < state.verticals.length; j++) {
        const v = state.verticals[j], spec = state.springSpecs[j];
        stepDampedSpring(v, target, spec.omega, spec.zeta, dt);
        target = v.p;
        const lag = v.p - input.springY;
        if (Math.abs(lag) <= 1e-4 && Math.abs(v.v) <= 1e-3 && !springMoving) {
          v.p = input.springY;
          v.v = 0;
          state.verticalSignals[j] = 0;
        } else {
          // Keep lag in tanh's smooth linear-to-soft-knee region (avoid square-wave flat-topping
          // when head pitch and Body Y combine during continuous up-down motion).
          state.verticalSignals[j] = Math.tanh(lag * (0.95 - Math.min(0.18, j * 0.08)));
          springMoving = true;
        }
      }
      state.verticalSignal = state.verticalSignals.at(-1) ?? 0;
    } else {
      for (let j = 0; j < state.verticals.length; j++) {
        state.verticals[j].p = input.springY;
        state.verticals[j].v = 0;
        state.verticalSignals[j] = 0;
      }
      state.verticalSignal = 0;
    }
    if (state.hasShape) {
      const p1 = chain[1], p0 = chain[0];
      const gravityAngle = Math.atan2(-gx, gy);
      const dynamicSwing = state.settledDirection ? 0 : wrapAngle(Math.atan2(p0.x - p1.x, p1.y - p0.y) - gravityAngle);
      const lateralDrive = Math.tanh(Math.abs(dynamicSwing) * 2.4);
      const spec0 = state.springSpecs[0];
      // Shape recovery lags both vertical and lateral motion.
      const shapeTarget = state.verticalSignals[0] * 0.95 + lateralDrive * 0.5;
      stepDampedSpring(state.shapeSpring, shapeTarget, spec0.omega * 0.9, spec0.zeta * 0.72, dt);
      if (Math.abs(state.shapeSpring.p) <= 1e-4 && Math.abs(state.shapeSpring.v) <= 1e-3 && Math.abs(shapeTarget) <= 1e-4) {
        state.shapeSpring.p = 0;
        state.shapeSpring.v = 0;
        state.squashSignal = 0;
      } else {
        state.squashSignal = Math.tanh(state.shapeSpring.p * 1.3);
        springMoving = true;
      }
    } else {
      state.shapeSpring.p = 0;
      state.shapeSpring.v = 0;
      state.squashSignal = 0;
    }
    return pendulumMoving || springMoving;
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
      const vertical = state.group.enabled ? state.verticalSignals.slice() : state.verticalSignals.map(() => 0);
      const prevVertical = state.frameOutputs?.[verticalChannel];
      const squash = state.group.enabled ? state.squashSignal : 0;
      if (relative.some((value, i) => used?.has(i + 1) && value !== previous?.[i])) changed = true;
      if (used?.has(verticalChannel) && (!Array.isArray(prevVertical) || vertical.some((value, i) => value !== prevVertical[i]))) changed = true;
      if (used?.has(squashChannel) && squash !== state.frameOutputs?.[squashChannel]) changed = true;
      state.frameOutputs = { ...outputs, [jointChannel]: relative, [verticalChannel]: vertical, [squashChannel]: squash };
    }
    if (changed || !this.frame) this.frame = this.rig && createFrame(this.rig, new Map(this.states.map(s => [s.group.id, s.frameOutputs])));
  }
  evaluator() { return this.frame; }
  snapshot() {
    const groups = this.states.map(({ group, particles, angles, outputs, peak, verticalSignal, squashSignal, hasVertical, hasShape }) => ({
      id: group.id, nodes: particles.map(({ x, y }) => [x, y]), angles: angles.map(angle => angle / rad),
      outputs: { ...outputs }, maxOutputPercent: { ...peak },
      ...(hasVertical ? { vertical: verticalSignal } : {}),
      ...(hasShape ? { squash: squashSignal } : {}),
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
  if (p.type === 'cushion') return { origin: p.center };
  if (p.type === 'rigid') return { origin: deform(part, new Float32Array(p.anchor)) };
  if (p.type === 'jelly') {
    const [ox, oy] = p.anchor, [x0, y0, x1, y1] = part.bbox;
    const posed = deform(part, new Float32Array([ox, oy, x0, y0, x1, y0, x0, y1, x1, y1]));
    const px = posed[0], py = posed[1];
    let radius = 1;
    for (let i = 2; i < posed.length; i += 2) radius = Math.max(radius, Math.hypot(posed[i] - px, posed[i + 1] - py));
    return { origin: [px, py], radius };
  }
  const line = Array.isArray(p.anchor[0]) ? p.anchor : null;
  const origin = line ? line[0] : p.anchor;
  const axis = p.direction;
  const { start, end, v0, v1 } = binding.span;
  const side = [-axis[1], axis[0]];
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

// A continuous attachment (e.g. sleeve, cuff and hand) has one longitudinal
// coordinate system. Project each rest box before taking the union so a
// diagonal chain doesn't acquire the empty corners of a combined box.
function swaySpan(spans, p, bbox, flare) {
  const key = JSON.stringify([p.anchor, p.direction, p.fixedRatio, p.segments, p.ends,
    p.response, p.maxAngle, p.verticalAmplitude, flare, p.outputX, p.outputY]);
  const origin = Array.isArray(p.anchor[0]) ? p.anchor[0] : p.anchor;
  const [dx, dy] = p.direction;
  const [start, end] = boundsAlong(bbox, origin, p.direction);
  const [v0, v1] = boundsAlong(bbox, origin, [-dy, dx]);
  const span = spans.get(key);
  if (!span) {
    const first = { start, end, v0, v1 };
    spans.set(key, first);
    return first;
  }
  span.start = Math.min(start, span.start);
  span.end = Math.max(end, span.end);
  span.v0 = Math.min(v0, span.v0);
  span.v1 = Math.max(v1, span.v1);
  return span;
}

function createRig(doc, physicsDoc) {
  const parts = new Map(doc.parts.map(p => [p.id, p])), direct = new Map(), inherited = new Map();
  const groups = physicsDoc.groups, usedChannels = new Map();
  const headSpan = Math.max(60, doc.view?.width ?? (doc.canvas?.[0] ? doc.canvas[0] * 0.35 : 300));
  const headCenterX = doc.headRoll?.pivot?.[0] ?? (doc.view ? doc.view.x + doc.view.width / 2 : (doc.canvas?.[0] ?? 512) / 2);
  const add = (id, binding) => {
    if (!inherited.has(id)) inherited.set(id, []);
    inherited.get(id).push(binding);
  };
  for (const g of groups) {
    if (!g.enabled) continue;
    const spans = new Map();
    for (const p of g.primitives) {
      const first = resolvePhysicsOutput(groups, g, p.outputX);
      const source = first?.group ?? g;
      const channels = Array.from({ length: p.type === 'sway' ? p.segments : 1 }, (_, i) => {
        if (!source.enabled) return;
        const vertex = (first?.output.vertex ?? 1) + i;
        const channel = (!i && first?.output) || source.outputs.find(o => o.vertex === vertex && (!o.type || o.type === 'angle'));
        return { group: source.id, id: channel?.id ?? vertex };
      });
      const vertical = resolvePhysicsOutput(groups, g, p.outputY);
      const lift = vertical ? (vertical.group.enabled ? { group: vertical.group.id, id: vertical.output.id } : undefined)
        : (p.type === 'cushion' || p.verticalAmplitude ? { group: g.id, id: verticalChannel } : undefined);
      const squash = (p.type === 'jelly' || p.type === 'cushion') && p.squash ? { group: g.id, id: squashChannel } : undefined;
      collectChannels(usedChannels, [...channels, lift, squash]);
      // Infer structural Y-bloom mode for sway primitives using headSpan-relative thresholds
      // so behavior stays identical from 1K to 4K canvases.
      let bloomMode = 'none', outwardV = 0;
      const flare = p.type === 'sway' ? (p.flare ?? (lift?.id === verticalChannel ? DEFAULT_SWAY_FLARE : 0)) : 0;
      if (p.type === 'sway' && flare > 0) {
        const line = Array.isArray(p.anchor[0]) ? p.anchor : null;
        if (line) {
          const minX = Math.min(line[0][0], line[1][0]), maxX = Math.max(line[0][0], line[1][0]);
          const width = maxX - minX, midX = (minX + maxX) * 0.5;
          if (midX === headCenterX || (width >= headSpan * 0.18 && minX < headCenterX && maxX > headCenterX)) bloomMode = 'fan';
          else {
            bloomMode = 'outward';
            outwardV = -Math.sign(midX - headCenterX) * Math.sign(p.direction[1] || 1);
          }
        } else {
          const dx = p.anchor[0] - headCenterX;
          if (Math.abs(dx) >= headSpan * 0.04) {
            bloomMode = 'outward';
            outwardV = -Math.sign(dx) * Math.sign(p.direction[1] || 1);
          } else bloomMode = 'fan';
        }
      }
      const binding = { part: parts.get(p.partId), group: g.id, primitive: p, channels, lift, squash, flare, bloomMode, outwardV };
      if (p.type === 'sway') binding.span = swaySpan(spans, p, binding.part.bbox, flare);
      if (!direct.has(p.partId)) direct.set(p.partId, []);
      direct.get(p.partId).push(binding);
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

function swayTransform(p, pose, angles, lifts, flare = 0, bloomMode = 'none', outwardV = 0) {
  const { origin: [ox, oy], dx, dy, end, rootSlope, rootWidth, line, halfWidth } = pose;
  const count = angles.length, n = 24 * count;
  const amp = p.verticalAmplitude ?? 0;
  const bloom = flare > 0 && amp > 0 && lifts.some(Boolean);
  const fan = bloom && bloomMode === 'fan';
  const vCenter = line ? rootWidth / 2 : 0;
  const vSpan = Math.max(1, line ? Math.abs(rootWidth) / 2 : halfWidth);
  const freeSpan = Math.max(1, end - vCenter * rootSlope) * (1 - p.fixedRatio);
  const lastStart = p.ends?.[count - 2] ?? (count - 1) / count;
  const interpolate = (values, t, swing = false) => {
    if (values.length === 1) return values[0] * smooth(swing ? t * (2 - t) : t);
    const i = p.ends ? p.ends.findIndex(stop => t <= stop) : Math.min(count - 1, Math.floor(t * count));
    const start = p.ends?.[i - 1] ?? i / count;
    const f = (t - start) / ((p.ends?.[i] ?? (i + 1) / count) - start);
    const prev = values[i - 1] ?? 0;
    // Carry the joint's turn through the strand earlier, still tangent at
    // both ends. A short lock gets useful travel without clipping its output.
    return prev + (values[i] - prev) * smooth(swing ? f * (2 - f) : f);
  };

  // Convert projected rise into bend, using 1 - cos(theta) ~ theta² / 2.
  // Use each segment's delayed lift, opening farther than on the return.
  // A curtain can contract only into the space available on its own side.
  const strength = flare * Math.sqrt(2 * amp / freeSpan);
  const swing = [], bend = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    swing.push(interpolate(angles, t, true));
    if (!bloom) { bend.push(0); continue; }
    const rise = -interpolate(lifts, t) / amp;
    const curl = smooth(Math.max(0, (t - lastStart) / (1 - lastStart)));
    const turn = strength * rise * (.68 + .32 * Math.tanh(2 * rise)) * (.6 + .55 * curl);
    const limit = fan ? Math.min(1.1, (turn < 0 ? .38 : .95) * vSpan / freeSpan) : 1.1;
    bend.push(limit * Math.tanh(turn / limit));
  }

  // Integrate unit tangents, including the final curl. A pure horizontal
  // swing already lifts the tip through its shorter vertical projection.
  const arcs = new Map();
  function arcAt(across) {
    if (arcs.has(across)) return arcs.get(across);
    const theta = swing.map((a, i) => a + across * bend[i]);
    const along = new Float64Array(n + 1), side = new Float64Array(n + 1);
    let curvature = 0;
    for (let i = 1; i <= n; i++) {
      const mid = (theta[i - 1] + theta[i]) / 2;
      along[i] = along[i - 1] + Math.cos(mid) / n;
      side[i] = side[i - 1] + Math.sin(mid) / n;
      curvature = Math.max(curvature, n * Math.abs(theta[i] - theta[i - 1]));
    }
    const section = line || bloomMode === 'fan' ? 0 : Math.min(1, freeSpan / Math.max(1e-6, 2 * halfWidth * curvature));
    const arc = { theta, along, side, section };
    arcs.set(across, arc);
    return arc;
  }
  return (x, y, out, i) => {
    const ax = x - ox, ay = y - oy;
    const u = ax * dx + ay * dy, v = -ax * dy + ay * dx;
    const root = clamp(v, Math.min(0, rootWidth), Math.max(0, rootWidth)) * rootSlope;
    const length = Math.max(1, end - root), fixed = root + length * p.fixedRatio;
    if (u <= fixed) return;
    const free = length * (1 - p.fixedRatio), progress = (u - fixed) / free;
    const t = Math.min(1, progress), k = Math.min(n - 1, Math.floor(t * n));
    const across = fan ? clamp((v - vCenter) / vSpan, -1, 1) : outwardV;
    const { theta, along, side, section } = arcAt(across);
    const a = theta[k] + (theta[k + 1] - theta[k]) * (t * n - k);
    const mid = (theta[k] + theta[k + 1]) / 2;
    const tangent = (t - k / n) * Math.cos(mid) + (progress - t) * Math.cos(a);
    const normal = (t - k / n) * Math.sin(mid) + (progress - t) * Math.sin(a);
    const movedU = fixed + free * (along[k] + tangent) - v * Math.sin(a * section);
    const movedV = free * (side[k] + normal) + v * Math.cos(a * section);
    out[i] = ox + dx * movedU - dy * movedV;
    out[i + 1] = oy + dy * movedU + dx * movedV;
    // Explicit non-flaring translations keep their authored canvas units.
    if (!flare) out[i + 1] += interpolate(lifts, t);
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

function jellyTransform(p, pose, angle, lift, squashAmount) {
  const [px, py] = pose.origin;
  const radius = Math.max(1, pose.radius);
  const fixedR = radius * (p.fixedRatio ?? DEFAULT_JELLY_FIXED_RATIO);
  const freeR = Math.max(1, radius - fixedR);
  return (x, y, out, i) => {
    const dx = x - px, dy = y - py;
    const r = Math.hypot(dx, dy);
    if (r <= fixedR) return;
    const w = smooth(Math.min(1, (r - fixedR) / freeR));
    const s = squashAmount ? Math.exp(w * squashAmount) : 1;
    const sx = dx * s, sy = dy / s;
    const a = w * angle;
    const c = Math.cos(a), sn = Math.sin(a);
    out[i] = px + c * sx - sn * sy;
    out[i + 1] = py + sn * sx + c * sy + w * lift;
  };
}

function primitiveState(binding, outputs) {
  const p = binding.primitive;
  const read = channel => {
    if (!channel) return 0;
    const values = outputs.get(channel.group);
    if (!values) return 0;
    const raw = typeof channel.id === 'symbol' ? values[channel.id] : (Object.hasOwn(values, channel.id) ? values[channel.id] : 0);
    if (Array.isArray(raw)) return clamp(raw.at(-1) ?? 0, -1, 1);
    return Number.isFinite(raw) ? clamp(raw, -1, 1) : 0;
  };
  const limit = p.maxAngle * rad;
  let direction = 0;
  const angles = binding.channels.map((channel, i) => {
    const raw = typeof channel?.id === 'number'
      ? outputs.get(channel.group)?.[jointChannel]?.[channel.id - 1] ?? 0 : read(channel) * limit;
    direction += raw * (p.response?.[i] ?? 1);
    if (p.type === 'jelly') return limit > 0 ? limit * Math.tanh(direction / limit) : 0;
    return clamp(direction, -limit, limit);
  });
  const amp = p.type === 'cushion' ? p.amplitude[1] : (p.verticalAmplitude ?? 0);
  let lifts;
  if (binding.lift?.id === verticalChannel) {
    const raw = outputs.get(binding.lift.group)?.[verticalChannel];
    const segCount = p.type === 'sway' ? p.segments : 1;
    if (Array.isArray(raw)) {
      lifts = Array.from({ length: segCount }, (_, idx) => clamp(raw[Math.min(raw.length - 1, idx)] ?? 0, -1, 1) * amp);
    } else {
      const v = Number.isFinite(raw) ? clamp(raw, -1, 1) * amp : 0;
      lifts = Array.from({ length: segCount }, () => v);
    }
  } else {
    const v = read(binding.lift) * amp;
    lifts = [v];
  }
  const lift = lifts.at(-1) ?? 0;
  const squash = binding.squash ? read(binding.squash) * p.squash : 0;
  return { angles, lifts, lift, squash };
}

// All pads sample the same canvas point. Only the footprint and anisotropic
// stretch rotate with the ellipse; inertia follows the canvas axes.
function cushionTransform(p, angle, lift, squash) {
  const [cx, cy] = p.center, [rx, ry] = p.radius;
  const c = Math.cos(p.rotation * rad), s = Math.sin(p.rotation * rad);
  const side = p.amplitude[0] * angle / (CUSHION_ANGLE * rad);
  return (x, y, out, i) => {
    const dx = x - cx, dy = y - cy;
    const u = c * dx + s * dy, v = c * dy - s * dx;
    const r = Math.hypot(u / rx, v / ry);
    if (r >= 1) return;
    const w = .5 * (1 + Math.cos(Math.PI * r));
    // Reciprocal stretches preserve area at the core and fade to identity.
    const du = u * Math.expm1(w * squash), dv = v * Math.expm1(-w * squash);
    out[i] += side * w + c * du - s * dv;
    out[i + 1] += lift * w + s * du + c * dv;
  };
}

function primitiveTransform(binding, pose, outputs) {
  const { angles, lifts, lift, squash } = primitiveState(binding, outputs);
  if (lift || lifts.some(Boolean) || squash || angles.some(Boolean)) {
    const p = binding.primitive;
    if (p.type === 'cushion') return cushionTransform(p, angles[0], lift, squash);
    if (p.type === 'rigid') return rigidTransform(pose.origin, angles[0], lift);
    if (p.type === 'jelly') return jellyTransform(p, pose, angles[0], lift, squash);
    return swayTransform(p, pose, angles, lifts, binding.flare, binding.bloomMode, binding.outwardV);
  }
}

function createFrame(rig, outputs) {
  const frames = new WeakMap();
  const bindings = (id, casterId) => {
    const direct = rig.direct.get(casterId ?? id);
    if (!casterId) return direct ?? rig.inherited.get(id);
    const following = direct?.filter(b => b.primitive.followShadows);
    return following?.length ? following : undefined;
  };
  return {
    affects: (id, casterId) => !!bindings(id, casterId),
    states: () => [...rig.direct.values()].flat().map(b => {
      const { angles, lift, squash } = primitiveState(b, outputs);
      return { partId: b.part.id, groupId: b.group, angles: angles.map(angle => angle / rad), lift,
        ...(b.primitive.type === 'jelly' || b.primitive.type === 'cushion' ? { squash } : {}) };
    }),
    anchors: (deform, guides = false) => [...rig.direct.values()].flat().map(b => {
      const pose = posedBinding(rig, deform, b);
      const result = { partId: b.part.id, groupId: b.group, type: b.primitive.type, points: pose.line ? [...pose.origin, ...pose.line] : [...pose.origin] };
      if (!guides) return result;
      if (b.primitive.type === 'jelly') {
        const fixedRadius = pose.radius * (b.primitive.fixedRatio ?? DEFAULT_JELLY_FIXED_RATIO);
        return { ...result, radius: pose.radius, fixedRadius };
      }
      if (b.primitive.type !== 'sway') return result;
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
      const rest = out === points ? points.slice() : points;
      let result;
      for (const b of list) {
        if (!transforms.has(b)) transforms.set(b, primitiveTransform(b, posedBinding(rig, deform, b), outputs));
        const transform = transforms.get(b);
        if (!transform) continue;
        if (!result) {
          result = out ?? new Float32Array(points.length);
          result.set(rest);
        }
        const input = b.primitive.type === 'cushion' ? rest : result;
        for (let i = 0; i < points.length; i += 2) transform(input[i], input[i + 1], result, i);
      }
      return result ?? points;
    },
  };
}

// Offline callers can evaluate authored output extrema without advancing time.
export function createPhysicsEvaluator(nineAxisDoc, physicsDoc, channels) {
  return createFrame(createRig(nineAxisDoc, validatePhysics(physicsDoc, nineAxisDoc)), new Map(Object.entries(channels)));
}

// Cubism drives one parameter per channel. Keep the channel discovery and
// normalized extrema coupled to the same rig the interactive preview uses.
export function physicsExportChannels(doc, physicsDoc) {
  const rig = createRig(doc, validatePhysics(physicsDoc, doc));
  return [...rig.usedChannels].flatMap(([group, ids]) => [...ids].map(id => {
    const kind = id === verticalChannel ? 'lift' : id === squashChannel ? 'squash' : typeof id === 'number' ? 'joint' : 'output';
    const frame = sign => {
      const outputs = typeof id === 'number' ? { [jointChannel]: Object.assign([], { [id - 1]: sign * Math.PI }) } : { [id]: sign };
      return createFrame(rig, new Map([[group, outputs]]));
    };
    return { group, kind, channel: typeof id === 'symbol' ? kind : id, negative: frame(-1), positive: frame(1) };
  }));
}

function* extremeValues(ids, verticalSegments = 1, signs = [], i = 0) {
  if (i === ids.length) {
    const out = Object.create(null), angles = [];
    let hasVertical = false;
    ids.forEach((id, j) => {
      if (typeof id === 'number') angles[id - 1] = signs[j] * Math.PI;
      else if (id === verticalChannel) hasVertical = true;
      else out[id] = signs[j];
    });
    if (!hasVertical) {
      yield { ...out, [jointChannel]: angles };
      return;
    }
    const count = Math.max(1, verticalSegments);
    for (let mask = 0; mask < (1 << count); mask++) {
      const lifts = Array.from({ length: count }, (_, bit) => (mask & (1 << bit)) ? 1 : -1);
      yield { ...out, [jointChannel]: angles, [verticalChannel]: lifts };
    }
    return;
  }
  if (ids[i] === verticalChannel) {
    signs[i] = 1;
    yield* extremeValues(ids, verticalSegments, signs, i + 1);
    return;
  }
  for (const sign of [-1, 1]) { signs[i] = sign; yield* extremeValues(ids, verticalSegments, signs, i + 1); }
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
      const list = rig.inherited.get(p.id) ?? rig.direct.get(p.id);
      const rigid = list.every(b => b.primitive.type === 'rigid');
      const keys = new Map(), verticalCounts = new Map();
      for (const b of list) {
        collectChannels(keys, [...b.channels, b.lift, b.squash]);
        if (b.lift?.id === verticalChannel) {
          const segs = b.primitive.type === 'sway' ? b.primitive.segments : 1;
          verticalCounts.set(b.lift.group, Math.max(verticalCounts.get(b.lift.group) ?? 1, segs));
        }
      }
      const entries = [...keys];
      const values = new Map(), base = deform(p, rest);
      function check(i) {
        if (i < entries.length) {
          const [group, ids] = entries[i];
          for (const extremes of extremeValues([...ids], verticalCounts.get(group) ?? 1)) { values.set(group, extremes); check(i + 1); }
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
