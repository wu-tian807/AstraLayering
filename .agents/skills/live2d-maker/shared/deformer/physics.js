import { validateParameterState, validatePhysics } from './validate.js';

const DOWN = [0, 1];
const TAU = 2 * Math.PI;
const MAX_SUBSTEPS = 1024;

function normalizeRange(value, spec) {
  if (!spec.repeat) return Math.max(spec.min, Math.min(spec.max, value));
  if (value >= spec.min && value < spec.max) return value;
  const span = spec.max - spec.min;
  if (!(span > 0)) return spec.min;
  let offset = value - spec.min;
  if (Math.abs(offset / span) >= Number.MAX_SAFE_INTEGER) offset = (value % span) - (spec.min % span);
  const remainder = offset % span;
  const wrapped = spec.min + (remainder < 0 ? remainder + span : remainder);
  return wrapped < spec.min || wrapped >= spec.max ? spec.min : wrapped;
}

function directionRadian(from, to) {
  const angle = Math.atan2(to[1], to[0]) - Math.atan2(from[1], from[0]);
  if (angle > Math.PI) return angle - TAU;
  if (angle < -Math.PI) return angle + TAU;
  return angle;
}

function normalizeInput(value, spec, range, input) {
  const middle = spec.min + (spec.max - spec.min) / 2;
  const offset = normalizeRange(value, spec) - middle;
  let normalized = range.default;
  if (offset > 0) normalized += (offset / (spec.max - middle)) * (range.maximum - range.default);
  if (offset < 0) normalized += (offset / (spec.min - middle)) * (range.minimum - range.default);
  return normalized * (input.reflect ? 1 : -1) * (input.weight / 100);
}

function prepareParticles(group, particles, values, specs, physics) {
  const inputSum = { x: 0, y: 0, angle: 0 };
  for (const input of group.inputs) {
    const range = group.normalization[input.type === 'angle' ? 'angle' : 'position'];
    inputSum[input.type] += normalizeInput(values[input.param], specs.get(input.param), range, input);
  }
  const angle = inputSum.angle * (Math.PI / 180);
  const sin = Math.sin(angle), cos = Math.cos(angle);
  // The Framework rotates the anchor's Y using the already rotated X.
  const x = inputSum.x * cos + inputSum.y * sin;
  particles[0].position = [x, -x * sin + inputSum.y * cos];

  const [gx, gy] = physics.gravity, [wx, wy] = physics.wind;
  if (gx === 0 && gy === 1 && wx === 0 && wy === 0) return [sin, cos];
  const fx = gx * cos + gy * sin + wx, fy = -gx * sin + gy * cos + wy;
  const length = Math.hypot(fx, fy);
  return length === 0 ? [0, 0] : [fx / length, fy / length];
}

function placeParticle(parent, unit, radius, threshold) {
  const x = parent[0] + unit[0] * radius;
  return [Math.abs(x) < threshold ? 0 : x, parent[1] + unit[1] * radius];
}

function updateParticles(group, particles, gravity, subDt) {
  const threshold = 0.001 * group.normalization.position.maximum;
  for (let i = 1; i < particles.length; i++) {
    const vertex = group.vertices[i], particle = particles[i];
    const parent = particles[i - 1].position, previous = particle.position;
    const dx = previous[0] - parent[0], dy = previous[1] - parent[1];
    const angle = directionRadian(particle.lastGravity, gravity) / 5;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const rx = dx * cos - dy * sin, ry = rx * sin + dy * cos;
    const delay = vertex.delay * subDt * 30;
    // Only the direction survives projection. Divide by delay squared first
    // for long variable steps to keep the acceleration term representable.
    let x, y;
    if (delay > 1) {
      x = (rx / delay + particle.velocity[0]) / delay + gravity[0] * vertex.acceleration;
      y = (ry / delay + particle.velocity[1]) / delay + gravity[1] * vertex.acceleration;
    } else {
      x = rx + particle.velocity[0] * delay + gravity[0] * vertex.acceleration * delay * delay;
      y = ry + particle.velocity[1] * delay + gravity[1] * vertex.acceleration * delay * delay;
    }
    const length = Math.hypot(x, y);
    particle.position = placeParticle(parent, length ? [x / length, y / length] : [0, 0], vertex.radius, threshold);
    if (delay !== 0) {
      particle.velocity = particle.position.map((p, c) => (p - previous[c]) * (vertex.mobility / delay));
    }
    particle.lastGravity = gravity;
  }
}

function outputAngle(particles, output) {
  function segment(i) {
    const a = particles[i - 1].position, b = particles[i].position;
    return [b[0] - a[0], b[1] - a[1]];
  }
  const i = output.vertexIndex;
  const raw = directionRadian(i === 1 ? DOWN : segment(i - 1), segment(i));
  return output.reflect ? -raw : raw;
}

function writeOutput(values, output, raw, spec) {
  const clamped = Math.max(spec.min, Math.min(spec.max, raw * output.scale));
  const w = output.weight / 100;
  values[spec.id] = w >= 1 ? clamped : values[spec.id] * (1 - w) + clamped * w;
}

export class PhysicsRuntime {
  #physics;
  #specs;
  #defaults;
  #states;
  #remaining = 0;
  #inputCache = null;
  #parameterCache = null;
  #lastAlpha = 1;

  constructor(physicsDoc, parameterDoc) {
    const parameters = validateParameterState(parameterDoc);
    this.#physics = validatePhysics(physicsDoc, parameters);
    this.#specs = new Map(parameters.parameters.map(spec => [spec.id, spec]));
    this.#defaults = Object.fromEntries(parameters.parameters.map(spec => [
      spec.id,
      spec.repeat && spec.default >= spec.max ? spec.min : spec.default,
    ]));
    this.reset();
  }

  #values(params) {
    const values = { ...this.#defaults, ...params };
    for (const [id, value] of Object.entries(values)) {
      if (!Number.isFinite(value)) throw new RangeError('Expected a finite parameter ' + id);
    }
    return values;
  }

  #applyOutputs(values, alpha) {
    for (const { group, previousOutputs, outputs } of this.#states) {
      for (const [i, output] of group.outputs.entries()) {
        const prev = previousOutputs[i] ?? 0;
        const curr = outputs[i] ?? 0;
        const blended = prev * (1 - alpha) + curr * alpha;
        writeOutput(values, output, blended, this.#specs.get(output.param));
      }
    }
    return values;
  }

  #stabilizeState(values) {
    this.#remaining = 0;
    this.#lastAlpha = 1;
    this.#inputCache = { ...values };
    this.#parameterCache = { ...values };
    for (const { group, particles, previousOutputs, outputs } of this.#states) {
      const gravity = prepareParticles(group, particles, values, this.#specs, this.#physics);
      const threshold = 0.001 * group.normalization.position.maximum;
      for (let i = 1; i < particles.length; i++) {
        const vertex = group.vertices[i], particle = particles[i];
        const unit = vertex.acceleration === 0 ? [0, 0] : gravity;
        particle.position = placeParticle(particles[i - 1].position, unit, vertex.radius, threshold);
        particle.lastGravity = gravity;
        particle.velocity = [0, 0];
      }
      for (const [i, output] of group.outputs.entries()) {
        const angle = outputAngle(particles, output);
        previousOutputs[i] = angle;
        outputs[i] = angle;
        writeOutput(values, output, angle, this.#specs.get(output.param));
      }
    }
    return values;
  }

  #stepOnce(cache, subDt, forces) {
    for (const { group, particles, previousOutputs, outputs } of this.#states) {
      for (let i = 0; i < outputs.length; i++) previousOutputs[i] = outputs[i];
      const gravity = prepareParticles(group, particles, cache, this.#specs, forces);
      updateParticles(group, particles, gravity, subDt);
      for (const [i, output] of group.outputs.entries()) {
        outputs[i] = outputAngle(particles, output);
        writeOutput(cache, output, outputs[i], this.#specs.get(output.param));
      }
    }
  }

  stabilize(params) {
    return this.#stabilizeState(this.#values(params));
  }

  step(params, dt, forces = this.#physics) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Expected a finite nonnegative dt');
    if (forces !== this.#physics && ![forces?.gravity, forces?.wind].every(v =>
      Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]))) {
      throw new TypeError('Expected finite gravity and wind vectors');
    }
    const values = this.#values(params);
    if (dt === 0) return this.#applyOutputs(values, this.#lastAlpha);
    if (!this.#inputCache) this.#inputCache = { ...values };
    if (!this.#parameterCache) this.#parameterCache = { ...values };
    this.#remaining += dt;
    if (this.#remaining > 5) this.#remaining = 0;
    const stepDt = this.#physics.fps > 0 ? 1 / this.#physics.fps : dt;
    let count = 0;
    while (this.#remaining + 4 * Number.EPSILON * stepDt >= stepDt && count < MAX_SUBSTEPS) {
      const rem = Math.max(this.#remaining, stepDt);
      const weight = Math.min(1, stepDt / rem);
      for (const [id, target] of Object.entries(values)) {
        const prev = this.#inputCache[id] ?? target;
        const blended = prev * (1 - weight) + target * weight;
        this.#parameterCache[id] = blended;
        this.#inputCache[id] = blended;
      }
      this.#stepOnce(this.#parameterCache, stepDt, forces);
      this.#remaining = Math.max(0, this.#remaining - stepDt);
      count++;
    }
    if (count >= MAX_SUBSTEPS && this.#remaining >= stepDt) {
      this.#remaining = this.#remaining % stepDt;
    }
    this.#lastAlpha = stepDt > 0 ? Math.min(1, Math.max(0, this.#remaining / stepDt)) : 0;
    return this.#applyOutputs(values, this.#lastAlpha);
  }

  reset(params) {
    const values = this.#values(params);
    this.#remaining = 0;
    this.#lastAlpha = 1;
    this.#states = this.#physics.groups.map(group => ({
      group,
      previousOutputs: group.outputs.map(() => 0),
      outputs: group.outputs.map(() => 0),
      particles: group.vertices.map(v => ({
        position: [...v.position], velocity: [0, 0], lastGravity: DOWN,
      })),
    }));
    return this.#stabilizeState(values);
  }

  snapshot() {
    const alpha = this.#lastAlpha;
    return Object.freeze({ groups: Object.freeze(this.#states.map(({ group, particles, previousOutputs, outputs }) =>
      Object.freeze({
        id: group.id,
        particles: Object.freeze(particles.map(p => Object.freeze({
          position: Object.freeze([...p.position]), velocity: Object.freeze([...p.velocity]),
        }))),
        outputs: Object.freeze(outputs.map((curr, i) => (previousOutputs[i] ?? 0) * (1 - alpha) + curr * alpha)),
      }))) });
  }
}

export function createPhysicsRuntime(physicsDoc, parameterDoc) {
  return new PhysicsRuntime(physicsDoc, parameterDoc);
}

// Compare complete physics write histories, since several groups can
// contribute to one output. Never step a second physics simulation.
export function physicsCopies(physics, known) {
  const writes = new Map();
  for (const [i, group] of (physics?.PhysicsSettings ?? []).entries()) {
    for (const output of group.Output) {
      const id = output.Destination.Id;
      if (!writes.has(id)) writes.set(id, []);
      writes.get(id).push([i, output.VertexIndex, output.Type, output.Weight, output.Scale, output.Reflect]);
    }
  }
  const result = [];
  for (const [id, rows] of writes) {
    if (known.has(id) || !/^ParamBlendLink\d+$/.test(id)) continue;
    const matches = [...writes].filter(([key, other]) => known.has(key) && JSON.stringify(other) === JSON.stringify(rows));
    if (matches.length === 1) result.push([id, matches[0][0]]);
  }
  return result;
}
