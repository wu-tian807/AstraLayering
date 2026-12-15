import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PhysicsSimulation, checkPhysicsGeometry, createPhysicsEvaluator, validatePhysics, type PhysicsDocument, type PhysicsJellyPrimitive, type PhysicsCushionPrimitive, type PhysicsRecipe, jointChannel, verticalChannel, squashChannel, type PhysicsRigidPrimitive, type PhysicsSwayPrimitive } from '../physics.js';
import { createPointDeformer, lattice, rollEvaluatedPoints, type HeadDeformer, type HeadNineAxis, type Point } from '../nine-axis-model.js';
import { createPhysicsRuntime } from '../deformer/physics.js';
import { compilePhysics } from '../physics-compiler.ts';
import { flatPaintStack } from './paint-stack-fixture.ts';

const link = { length: 8, mobility: .9, delay: 1, acceleration: 1 };
const profile: PhysicsDocument = { version: 1, kind: 'physics', groups: [{ id: 'g', name: 'Group',
  inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleY', type: 'y', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
  pendulum: [link, { ...link, length: 12 }], outputs: [{ id: 'swing', vertex: 1, scale: 2, weight: 1 },
    { id: 'tip', vertex: 2, scale: 2, weight: 1 }, { id: 'lift', vertex: 1, scale: .5, weight: 1, type: 'y' }], primitives: [],
}] };
const group = (simulation: PhysicsSimulation) => simulation.snapshot().groups[0];
const run = (simulation: PhysicsSimulation, frames: number, fps: number, params: Record<string, number>) => {
  for (let i = 0; i < frames; i++) simulation.step(1 / fps, params);
};
const near = (actual: number, expected: number, precision = 1e-4) => assert.ok(Math.abs(actual - expected) < precision, `${actual} ≈ ${expected}`);

function part(id: string): HeadDeformer {
  const part: HeadDeformer = { id, level: 'hair', bbox: [0, 0, 10, 40], textureBounds: [0, 0, 10, 40], cols: 2, rows: 4, keyforms: {} };
  const points = lattice(part), neutral: Point[] = [];
  for (let i = 0; i < points.length; i += 2) neutral.push([points[i], points[i + 1]]);
  part.keyforms = { 0: neutral, '-30': neutral.map(([x, y]) => [x - 3, y - 2]), 30: neutral.map(([x, y]) => [x + 3, y + 2]) };
  part.keyformsY = { '-25': neutral.map(([x, y]) => [x, y - 5]), 25: neutral.map(([x, y]) => [x, y + 5]) };
  return part;
}
function model(...parts: HeadDeformer[]): HeadNineAxis {
  return { version: 2, kind: 'head-nine-axis', parts, deformers: [], levels: [{ id: 'hair', includes: ['hair'] }],
    headRoll: { pivot: [5, 0], parts: parts.map(p => p.id) }, parameters: [{id: 'ParamAngleZ', min: -15, max: 15, default: 0}] };
}
function withPrimitives(primitives: PhysicsDocument['groups'][number]['primitives']): PhysicsDocument {
  const doc = structuredClone(profile); doc.groups[0].primitives = primitives; return doc;
}
const sway: PhysicsSwayPrimitive = { type: 'sway', partId: 'strand', anchor: [[0, 0], [10, 1]], direction: [0, 1], segments: 2,
  fixedRatio: .3, maxAngle: 22, outputY: 'lift', verticalAmplitude: 1 };
const rigid: PhysicsRigidPrimitive = { type: 'rigid', partId: 'pendant', anchor: [5, 8], maxAngle: 90, outputX: 'swing' };

test('the fixed step agrees at 30, 60 and 120 Hz along the same linearly sampled driver path', () => {
  const states = [30, 60, 120].map(fps => {
    const sim = new PhysicsSimulation(profile);
    const every = fps / 30, sampled = [];
    let from = [0, 0, 0];
    for (const { frames, to } of [{ frames: 3, to: [23, -15, 10] }, { frames: 6, to: [-5, 12, -4] }, { frames: 3, to: [-5, 12, -4] }]) {
      for (let i = 1; i <= frames * every; i++) {
        const t = i / (frames * every);
        const [x, y, z] = to.map((value, j) => from[j] + (value - from[j]) * t);
        sim.step(1 / fps, { ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z });
        if (i % every === 0) {
          const state = group(sim);
          sampled.push([...state.angles, ...state.nodes.flat(), ...Object.values(state.outputs), ...Object.values(state.maxOutputPercent)]);
        }
      }
      from = to;
    }
    return sampled;
  });
  for (const frames of states.slice(1)) {
    assert.equal(frames.length, states[0].length);
    frames.forEach((frame, i) => frame.forEach((value, j) => near(value, states[0][i][j], 1e-9)));
  }
});

test('sustained roll leaves both pendulum links aimed down in world space', () => {
  const sim = new PhysicsSimulation(profile);
  for (const z of [-15, 15]) {
    sim.reset(); run(sim, 480, 60, { ParamAngleZ: z });
    const state = group(sim);
    for (let i = 0; i < state.angles.length; i++) {
      near(state.angles[i], -z);
      const doc = model(part('strand')), points = new Float32Array(state.nodes.slice(i, i + 2).flat());
      const world = rollEvaluatedPoints(doc, doc.parts[0], points, z);
      near(world[0], world[2]); assert.ok(world[3] > world[1]);
    }
    const past = state.angles;
    run(sim, 60, 60, { ParamAngleZ: z }); assert.deepEqual(group(sim).angles, past);
  }
});

test('changing Z direction starts a transient and settles at the opposite world-down angle', () => {
  const sim = new PhysicsSimulation(profile);
  sim.reset({ ParamAngleZ: -15 });
  run(sim, 1, 60, { ParamAngleZ: 15 });
  assert.ok(group(sim).angles[0] > 0 && group(sim).angles[0] < 15);
  let minimum = 0;
  for (let i = 0; i < 120; i++) {
    run(sim, 1, 60, { ParamAngleZ: 15 });
    minimum = Math.min(minimum, group(sim).angles[0]);
  }
  assert.ok(minimum < -15);
  run(sim, 480, 60, { ParamAngleZ: 15 });
  near(group(sim).angles[0], -15);
  near(group(sim).angles[1], -15);
  near(group(sim).outputs.tip, 0);
  assert.equal(sim.active, false);
  assert.ok(group(sim).maxOutputPercent.swing > Math.abs(group(sim).outputs.swing) * 100);
});

test('positional outputs measure the parent-relative link and settle to zero at held XY poses', () => {
  const config = structuredClone(profile);
  config.groups[0].outputs.push({ id: 'tipX', vertex: 2, type: 'x', scale: .1, weight: 1 },
    { id: 'tipY', vertex: 2, type: 'y', scale: .1, weight: 1 });
  const sim = new PhysicsSimulation(config), driver = { ParamAngleX: 30, ParamAngleY: 25 };
  run(sim, 1, 60, driver);
  const { nodes: [root, parent, tip], outputs } = group(sim);
  assert.ok(parent[0] < root[0]);
  near(outputs.lift, (parent[1] - root[1] - link.length) * .5);
  near(outputs.tipX, (tip[0] - parent[0]) * .1);
  near(outputs.tipY, (tip[1] - parent[1] - 12) * .1);
  for (const params of [driver, { ParamAngleX: -17, ParamAngleY: -21 }, {}]) {
    run(sim, 480, 60, params);
    assert.deepEqual(group(sim).outputs, { swing: 0, tip: 0, lift: 0, tipX: 0, tipY: 0 });
    assert.equal(sim.snapshot().settled, true);
    assert.equal(sim.step(1 / 60, params), false);
  }
  const angled = new PhysicsSimulation({ ...config, wind: [.3, 0] });
  angled.reset(driver);
  assert.deepEqual(group(angled).outputs, { swing: 0, tip: 0, lift: 0, tipX: 0, tipY: 0 });
});

const bounce: PhysicsDocument['groups'][number] = {
  id: 'bounce', name: 'Bounce', gravity: [1, 0], wind: [0, 0],
  inputs: [{ param: 'ParamAngleY', type: 'y', weight: 1, reflect: true }],
  pendulum: [{ length: 3.6, mobility: .92, delay: .85, acceleration: 1.1 }],
  outputs: [{ id: 'lift', type: 'angle', vertex: 1, scale: 3.6, weight: 1 }], primitives: [],
};

test('a horizontal pendulum drives another group through nod, overshoot and recovery, and ignores pure roll', () => {
  const strand = part('strand'), doc = model(strand);
  const config = withPrimitives([{ ...sway, outputY: 'bounce/lift', verticalAmplitude: 12 }]);
  config.groups[0].inputs = config.groups[0].inputs.filter(input => input.type === 'angle');
  config.groups.push(bounce);
  const sim = new PhysicsSimulation(config, doc);
  const horizontal = () => sim.snapshot().groups[1];
  assert.deepEqual(horizontal().nodes, [[0, 0], [3.6, 0]]);
  const sample = (y: number) => {
    const pose = createPointDeformer(doc, 0, y);
    const base = pose(strand, new Float32Array([0, 0, 5, 40]));
    const moved = sim.evaluator()!.apply(strand.id, base, pose);
    assert.deepEqual(moved.slice(0, 2), base.slice(0, 2));
    return moved[3] - base[3];
  };
  for (const [to, firstDirection] of [[-25, -1], [0, 1]]) {
    const rest = sim.evaluator();
    run(sim, 1, 60, { ParamAngleY: to });
    assert.notEqual(sim.evaluator(), rest);
    assert.ok(sample(to) * firstDirection > 1);
    const trace = [];
    for (let i = 0; i < 90; i++) {
      run(sim, 1, 60, { ParamAngleY: to });
      trace.push(sample(to));
    }
    assert.ok(trace.some(dy => dy * firstDirection < -1));
    run(sim, 480, 60, { ParamAngleY: to });
    assert.equal(horizontal().outputs.lift, 0);
    assert.equal(sample(to), 0);
    assert.deepEqual(horizontal().nodes[0], [0, -to / 25 || 0]);
    assert.equal(sim.snapshot().settled, true);
  }
  for (const z of [-15, 15]) {
    run(sim, 480, 60, { ParamAngleZ: z });
    assert.equal(horizontal().outputs.lift, 0);
    assert.equal(horizontal().angles[0], -90);
  }
  assert.equal(checkPhysicsGeometry(doc, config), true);
  config.groups[0].primitives[0].verticalAmplitude = 1000;
  assert.throws(() => checkPhysicsGeometry(doc, config), /网格折叠/);
});

test('cross-group sway starts at the selected output in the source chain', () => {
  const strand = part('strand'), doc = model(strand);
  const primitive: PhysicsSwayPrimitive = { ...sway, segments: 1, outputX: 'bounce/lift', outputY: undefined };
  const config = withPrimitives([primitive]);
  config.groups.push(bounce);
  const posed = createPointDeformer(doc, 0, 0), points = posed(strand, lattice(strand));
  const evaluate = () => createPhysicsEvaluator(doc, config, { bounce: { lift: .5 } }).apply(strand.id, points, posed);
  assert.notDeepEqual(evaluate(), points);
  config.groups[1] = { ...bounce, enabled: false };
  assert.strictEqual(evaluate(), points);
  primitive.segments = 2;
  assert.throws(() => validatePhysics(config, doc), /primitives/);
  primitive.segments = 1;
  primitive.outputX = 'bounce/unknown';
  assert.throws(() => validatePhysics(config, doc), /primitives/);
});

test('sway can share a root and give separate locks different distal motion', () => {
  const doc = model(part('strand')), deform = createPointDeformer(doc, 0, 0);
  const chain = { ...sway, anchor: [5, 0] as Point, fixedRatio: 0, ends: [.6, 1] };
  const sample = (response: number[]) => {
    const evaluator = createPhysicsEvaluator(doc, withPrimitives([{ ...chain, response }]), { g: { swing: 0, tip: .8 } });
    return evaluator.apply('strand', new Float32Array([5, 0, 5, 20, 5, 40]), deform);
  };
  const a = sample([1, 1]), b = sample([1, .4]);
  assert.deepEqual([...a.slice(0, 4)], [5, 0, 5, 20]);
  assert.deepEqual(a.slice(0, 4), b.slice(0, 4));
  assert.ok(Math.abs(a[4] - 5) > Math.abs(b[4] - 5));
  assert.throws(() => sample([1]));
  for (const ends of [[0, 1], [.4, .4], [.5], [.4, .9]]) {
    assert.throws(() => validatePhysics(withPrimitives([{ ...chain, ends }]), doc));
  }
});

test('sway keeps the posed root line fixed, preserves section width and passes extrema', () => {
  const strand = part('strand'), doc = model(strand), config = withPrimitives([sway]);
  const deform = createPointDeformer(doc, 30, 25), evaluator = createPhysicsEvaluator(doc, config, {g: {swing: 1, tip: -.85}});
  const root = deform(strand, new Float32Array([0, 0, 10, 1]));
  assert.deepEqual([...evaluator.apply(strand.id, root, deform)], [...root]);
  assert.deepEqual(evaluator.anchors(deform)[0].points, [...root]);
  const withFlatRoot = withPrimitives([{ ...sway, anchor: [5, 0] }]);
  const evalFlat = createPhysicsEvaluator(doc, withFlatRoot, {g: {swing: 1, tip: -.85}});
  const posed = deform(strand, new Float32Array([0, 36, 10, 36]));
  const after = evalFlat.apply(strand.id, posed, deform);
  near(Math.hypot(after[2] - after[0], after[3] - after[1]), 10);
  assert.notDeepEqual(after, posed);
  assert.equal(checkPhysicsGeometry(doc, config), true);
  assert.throws(() => checkPhysicsGeometry(doc, withPrimitives([{ ...sway, maxAngle: 180 }])), /网格折叠/);
});

test('wide hair strands sweep in parallel without lifting either edge', () => {
  const strand = part('strand');
  strand.bbox = [0, 0, 154, 40];
  strand.keyforms = { 0: strand.keyforms[0].map(([x, y]) => [x * 15.4, y]) };
  delete strand.keyformsY;
  const doc = model(strand), deform = createPointDeformer(doc, 0, 0);
  const points = new Float32Array([0, 0, 154, 0, 0, 30, 154, 30]);
  const config = withPrimitives([{ ...sway, anchor: [[0, 0], [154, 0]] }]);
  for (const swing of [-1, 1]) {
    const result = createPhysicsEvaluator(doc, config, {g: {swing, tip: -swing, lift: .6}}).apply('strand', points, deform);
    assert.deepEqual(result.slice(0, 4), points.slice(0, 4));
    near(result[6] - result[4], 154);
    near(result[5], result[7]);
    assert.ok(Math.abs(result[4]) > 1);
  }
});

test('rigid requires a single finite pivot, a positive finite angle and valid channels', () => {
  const doc = model(part(rigid.partId));
  assert.deepEqual(validatePhysics(withPrimitives([rigid]), doc).groups[0].primitives[0], { ...rigid, followShadows: true });
  assert.throws(() => validatePhysics(withPrimitives([rigid]), model(part('elsewhere'))), /partId/);
  for (const [invalid, field] of [
    [{ anchor: [[5, 8], [6, 8]] }, /anchor/],
    [{ anchor: [5, Infinity] }, /anchor/],
    [{ maxAngle: 0 }, /maxAngle/],
    [{ maxAngle: -5 }, /maxAngle/],
    [{ maxAngle: Infinity }, /maxAngle/],
    [{ outputX: 'missing' }, /primitives/],
    [{ outputY: 'missing' }, /primitives/],
    [{ verticalAmplitude: -1 }, /primitives/],
  ] as const) {
    const config = withPrimitives([structuredClone(rigid)]);
    Object.assign(config.groups[0].primitives[0], invalid);
    assert.throws(() => validatePhysics(config, doc), field);
  }
});

test('rigid uses the posed pivot once, clamps the angle and preserves all pair distances', () => {
  const pendant = part(rigid.partId), doc = model(pendant), config = withPrimitives([rigid]);
  const deform = createPointDeformer(doc, 30, 25);
  const points = deform(pendant, new Float32Array([...rigid.anchor, 10, 8, 0, 20, 10, 40]));
  const [px, py] = points;
  assert.deepEqual([px, py], [8, 15]);
  for (const sign of [-1, 1]) {
    const frame = createPhysicsEvaluator(doc, config, { g: { swing: 3 * sign, tip: 1 } });
    assert.deepEqual(frame.anchors(deform), [{ partId: rigid.partId, groupId: 'g', type: 'rigid', points: [px, py] }]);
    const moved = frame.apply(pendant.id, points, deform);
    assert.deepEqual([...moved.slice(0, 4)], [px, py, px, py + 5 * sign]);
    for (let i = 0; i < points.length; i += 2) for (let j = i + 2; j < points.length; j += 2) {
      const distance = (p: Float32Array) => Math.hypot(p[i] - p[j], p[i + 1] - p[j + 1]);
      near(distance(moved), distance(points));
    }
  }
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('geometry tolerates inherited concavity but rejects a new fold in the same cell', () => {
  const pendant = part(rigid.partId);
  pendant.cols = pendant.rows = 1;
  delete pendant.keyformsY;
  // The first triangle has positive signed area; the second is already inverted.
  pendant.keyforms = { 0: [[0, 0], [10, 0], [0, 40], [1, 1]] };
  const doc = model(pendant), options = { poses: [[0, 0]] as Point[], subdivision: 1 };
  assert.equal(checkPhysicsGeometry(doc, withPrimitives([rigid]), options), true);

  const stretch: PhysicsSwayPrimitive = { ...sway, partId: pendant.id,
    anchor: [[0, 0], [10, 0]], segments: 1, fixedRatio: 0, maxAngle: 0, verticalAmplitude: 60 };
  assert.throws(() => checkPhysicsGeometry(doc, withPrimitives([stretch]), options), /网格折叠/);
});

test('rigid reuses a cross-group bounce channel and translates the whole part', () => {
  const pendant = part(rigid.partId), doc = model(pendant);
  const config = withPrimitives([{ ...rigid, outputY: 'bounce/lift', verticalAmplitude: 12 }]);
  config.groups[0].inputs = config.groups[0].inputs.filter(input => input.type === 'angle');
  config.groups.push(bounce);
  const sim = new PhysicsSimulation(config, doc), deform = createPointDeformer(doc, 0, -25);
  const posed = deform(pendant, new Float32Array([...rigid.anchor, 10, 8, 5, 40]));
  const sample = () => {
    const moved = sim.evaluator()!.apply(pendant.id, posed, deform);
    const dy = sim.snapshot().groups[1].outputs.lift * 12;
    for (let i = 0; i < posed.length; i += 2) {
      near(moved[i], posed[i]);
      near(moved[i + 1], posed[i + 1] + dy);
    }
    return dy;
  };
  run(sim, 1, 60, { ParamAngleY: -25 });
  assert.ok(sample() < -1);
  const trace = [];
  for (let i = 0; i < 90; i++) {
    run(sim, 1, 60, { ParamAngleY: -25 });
    trace.push(sample());
  }
  assert.ok(trace.some(dy => dy > 1));
  run(sim, 480, 60, { ParamAngleY: -25 });
  assert.equal(sample(), 0);
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('rigid applies the same posed transform to authored and static shadows', () => {
  const pendant = part(rigid.partId);
  const shadow = { ...part('shadow'), clip: { by: ['receiver'] }, shadow: { casters: [pendant.id], receivers: ['receiver'] } };
  const doc = model(pendant, shadow, part('receiver')), deform = createPointDeformer(doc, -30, -25);
  const posed = deform(shadow, lattice(shadow)), values = { g: { swing: .5 } };
  const frame = createPhysicsEvaluator(doc, withPrimitives([rigid]), values);
  const expected = frame.apply(pendant.id, posed, deform);
  assert.notDeepEqual(expected, posed);
  assert.deepEqual(frame.apply(shadow.id, posed, deform), expected);
  assert.deepEqual(frame.apply('__studio__/projection', posed, deform, pendant.id), expected);
  const detached = createPhysicsEvaluator(doc, withPrimitives([{ ...rigid, followShadows: false }]), values);
  assert.equal(detached.apply(shadow.id, posed, deform), posed);
  assert.equal(detached.apply('__studio__/projection', posed, deform, pendant.id), posed);
  assert.deepEqual(shadow.clip, { by: ['receiver'] });
});

test('wind and moving roots preserve every link length, and reset motion preserves particle positions', () => {
  const sim = new PhysicsSimulation({ ...profile, wind: [.4, 0] });
  assert.ok(group(sim).nodes[1][0] > 0);
  for (let i = 0; i < 90; i++) {
    sim.step(1 / 60, { ParamAngleX: Math.sin(i) * 30, ParamAngleZ: Math.cos(i) * 15 });
    const { nodes } = group(sim);
    for (const [j, length] of [8, 12].entries()) near(Math.hypot(nodes[j + 1][0] - nodes[j][0], nodes[j + 1][1] - nodes[j][1]), length, 1e-9);
  }
  const before = group(sim);
  sim.resetMotion();
  assert.deepEqual(group(sim).nodes, before.nodes);
  assert.ok(group(sim).maxOutputPercent.swing <= before.maxOutputPercent.swing);
});

test('authored and saved projections get the same physics transform as their caster', () => {
  const strand = part('strand'), shadow = { ...part('shadow'), clip: { by: ['receiver'] }, shadow: { casters: ['strand'], receivers: ['receiver'] } };
  const doc = model(strand, shadow, part('receiver'));
  const deform = createPointDeformer(doc, 30, 0), points = deform(strand, lattice(strand));
  const values = {g: {swing: 1, tip: 1, lift: .5}};
  const frame = createPhysicsEvaluator(doc, withPrimitives([sway]), values);
  const expected = frame.apply('strand', points, deform);
  assert.notDeepEqual(expected, points);
  assert.deepEqual(frame.apply('shadow', points, deform), expected);
  assert.deepEqual(frame.apply('__studio__/projection', points, deform, 'strand'), expected);
  assert.equal(frame.apply('receiver', points, deform), points);
  assert.deepEqual(shadow.clip, { by: ['receiver'] });
  const optedOut = createPhysicsEvaluator(doc, withPrimitives([{ ...sway, followShadows: false }]), values);
  assert.equal(optedOut.apply('shadow', points, deform), points);
  assert.equal(optedOut.apply('__studio__/projection', points, deform, 'strand'), points);
});

test('validates the schema, references and model ranges without mutating the input', () => {
  const doc = model(part('strand')); doc.parameters!.push({ id: 'ParamAngleX', min: -40, default: 5, max: 35 });
  const input = withPrimitives([sway]), original = structuredClone(input);
  const config = validatePhysics(input, doc);
  assert.equal(config.fps, 60); assert.equal(config.groups[0].enabled, true);
  assert.deepEqual(config.groups[0].inputs[0].normalization, { min: -40, center: 5, max: 35 });
  assert.deepEqual(input, original);
  assert.throws(() => validatePhysics({ ...input, version: 2 }, doc), /version/);
  assert.throws(() => validatePhysics({ ...input, kind: 'head-physics' }, doc), /物理：kind/);
  assert.throws(() => validatePhysics({ ...input, fps: 30 }, doc), /fps/);
  assert.throws(() => validatePhysics(withPrimitives([{ ...sway, partId: 'missing' }]), doc), /partId/);
  assert.throws(() => validatePhysics(withPrimitives([{ ...sway, fixedRatio: 1.1 }]), doc), /primitives/);
  assert.throws(() => validatePhysics(withPrimitives([{ ...sway, direction: [0, 2] }]), doc), /primitives/);
  assert.throws(() => validatePhysics(withPrimitives([{ ...sway, outputY: 'missing' }]), doc), /primitives/);
  input.groups[0].pendulum[0].length = 0;
  assert.throws(() => validatePhysics(input, doc), /pendulum/);
  input.groups[0].pendulum[0].length = .01;
  input.groups[0].outputs[0].vertex = 3;
  assert.throws(() => validatePhysics(input, doc), /outputs/);
});

test('an unnamed sway channel drives the corresponding pendulum segment directly', () => {
  const doc = model(part('strand'));
  const config = withPrimitives([{ ...sway, outputY: undefined }]);
  config.groups[0].outputs = [];
  const sim = new PhysicsSimulation(config, doc), deform = createPointDeformer(doc, 0, 0);
  const base = lattice(doc.parts[0]);
  assert.equal(sim.evaluator()!.apply('strand', base, deform), base);
  sim.step(1 / 60, { ParamAngleX: 30 });
  assert.notDeepEqual(sim.evaluator()!.apply('strand', base, deform), base);
  run(sim, 480, 60, { ParamAngleZ: 15 });
  const [state] = sim.evaluator()!.states();
  assert.equal(state.partId, 'strand');
  near(state.angles[0], -15);
  near(state.angles[1], -15);
  assert.equal(state.lift, 0);
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('renderer reuses the XY pose and updates only affected geometry before final roll', async () => {
  const rendererModule = '../nine-axis-render.js';
  const { HeadNineAxisRenderer } = await import(rendererModule);
  const renderer = new HeadNineAxisRenderer(null, {
    render() {}, clear() {}, setRenderTarget() {}, getDrawingBufferSize: (size: { set(x: number, y: number): unknown }) => size.set(64, 64),
  });
  const strand = part('strand'), receiver = part('receiver'),
    shadow = { ...part('shadow'), clip: { by: ['receiver'] }, shadow: { casters: ['strand'], receivers: ['receiver'] } };
  Object.assign(receiver, { uuid: 'receiver-uuid' });
  const doc = model(strand, receiver, shadow);
  const config = withPrimitives([sway]);
  const image = { width: 64, height: 64 };
  renderer.install(doc, [image, image, image], flatPaintStack(['strand', 'receiver', 'shadow', '__studio__/shade']));
  renderer.composeNative = () => {};
  renderer.setStaticLayers([{ uuid: 'shade', image, bounds: [0, 0, 10, 40], opacity: 255, visible: true,
    caster: 'strand', projection: { casters: [], receivers: ['receiver-uuid'] } }]);
  const physics = (swing: number) => createPhysicsEvaluator(doc, config, {g: { swing, tip: swing }});
  const frame = { x0: 0, y0: 0, width: 64, height: 64 }, shown = doc.parts.map(p => p.id);
  const draw = (swing: number) => renderer.draw(frame, 30, 0, shown, undefined, 15, { physics: physics(swing) });
  draw(.25);
  const pose = renderer.xyPose;
  const pos = (id: string) => renderer.meshes.get(id).geometry.attributes.position;
  const revisions = new Map(['strand', 'receiver', 'shadow', '__studio__/shade'].map(id => [id, pos(id).version]));
  draw(.65);
  assert.equal(renderer.xyPose, pose);
  for (const id of ['strand', 'shadow', '__studio__/shade']) assert.ok(pos(id).version > revisions.get(id)!);
  assert.equal(pos('receiver').version, revisions.get('receiver'));
  assert.equal(renderer.meshes.get('shadow').material.uniforms.clipMode.value, 1);
  assert.equal(renderer.meshes.get('__studio__/shade').material.uniforms.clipMode.value, 1);
  const base = pose.points.get(renderer.meshes.get('strand'));
  const world = rollEvaluatedPoints(doc, strand, physics(.65).apply('strand', base, pose.deform), 15);
  for (let i = 0; i < world.length / 2; i++) {
    near(pos('strand').array[i * 3], world[2 * i]); near(pos('strand').array[i * 3 + 1], world[2 * i + 1]);
  }
  renderer.draw(frame, 30, 0, shown, undefined, 0, { physics: physics(.25) });
  const previous = [...pos('strand').array];
  renderer.draw(frame, 30, 0, shown, undefined, 0, { physics: physics(.65) });
  assert.notDeepEqual([...pos('strand').array], previous);
});

test('input.scale amplifies yaw inertia without disturbing 1:1 gravity roll', () => {
  const doc = model(part('strand'));
  const make = (scale?: number): PhysicsDocument => ({
    version: 1, kind: 'physics', groups: [{
      id: 'hair', name: 'Hair',
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1, ...(scale !== undefined ? { scale } : {}) },
        { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
      pendulum: [{ length: 10, mobility: .9, delay: .85, acceleration: 1.2 }],
      outputs: [], primitives: [{ ...sway, segments: 1, outputY: undefined, verticalAmplitude: 0, maxAngle: 25 }],
    }],
  });
  const baseSim = new PhysicsSimulation(make(1), doc);
  const scaledSim = new PhysicsSimulation(make(4), doc);
  let basePeak = 0, scaledPeak = 0;
  for (let i = 1; i <= 20; i++) {
    const x = 25 * Math.min(1, i / 12);
    baseSim.step(1 / 60, { ParamAngleX: x });
    scaledSim.step(1 / 60, { ParamAngleX: x });
    basePeak = Math.max(basePeak, Math.abs(baseSim.evaluator()!.states()[0].angles[0]));
    scaledPeak = Math.max(scaledPeak, Math.abs(scaledSim.evaluator()!.states()[0].angles[0]));
  }
  assert.ok(scaledPeak > basePeak * 2.5, `scaled yaw (${scaledPeak}) should clearly exceed unscaled (${basePeak})`);
  // Steady-state roll remains exact 1:1 vertical hang under gravity regardless of input.scale.
  run(scaledSim, 480, 60, { ParamAngleZ: 15 });
  near(scaledSim.evaluator()!.states()[0].angles[0], -15);
  assert.equal(scaledSim.snapshot().settled, true);
});

test('built-in vertical spring responds to head nod and world Body Y motion without tilted gravity', () => {
  const strand = part('strand'), doc = model(strand);
  const config: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'hair', name: 'Hair',
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1, scale: 3 },
        { param: 'ParamAngleY', type: 'y', weight: .7 },
        { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
      pendulum: [{ length: 8, mobility: .88, delay: .85, acceleration: 1.1 }],
      outputs: [],
      primitives: [{ ...sway, segments: 1, outputY: undefined, verticalAmplitude: 8 }],
    }],
  };
  const sim = new PhysicsSimulation(config, doc);
  // Nod down (ParamAngleY -> -25): tips initially lag UP (negative lift), then overshoot DOWN (positive lift), then settle to 0.
  let minLift = 0, maxLift = 0;
  for (let i = 1; i <= 90; i++) {
    const y = -25 * Math.min(1, i / 12);
    sim.step(1 / 60, { ParamAngleY: y });
    const lift = sim.evaluator()!.states()[0].lift;
    minLift = Math.min(minLift, lift);
    maxLift = Math.max(maxLift, lift);
  }
  assert.ok(minLift < -1.5, `expected upward inertia lag on nod down, got ${minLift}`);
  assert.ok(maxLift > 0.5, `expected downward rebound overshoot after nod stop, got ${maxLift}`);
  run(sim, 360, 60, { ParamAngleY: -25 });
  assert.equal(sim.evaluator()!.states()[0].lift, 0);
  assert.equal(sim.snapshot().settled, true);

  // World motion (Body Y crouch down + Body X sway + Body Z tilt) drives hair automatically.
  sim.reset();
  let crouchMin = 0, swayPeak = 0;
  for (let i = 1; i <= 45; i++) {
    const t = Math.min(1, i / 14);
    sim.step(1 / 60, {}, { x: 0.2 * t, y: 0.3 * t, angle: 8 * t });
    const st = sim.evaluator()!.states()[0];
    crouchMin = Math.min(crouchMin, st.lift);
    swayPeak = Math.max(swayPeak, Math.abs(st.angles[0]));
  }
  assert.ok(crouchMin < -2, `expected Body Y crouch upward lag, got ${crouchMin}`);
  assert.ok(swayPeak > 5, `expected Body X/Z world swing, got ${swayPeak}`);
  for (let i = 0; i < 480; i++) sim.step(1 / 60, {}, { x: 0.2, y: 0.3, angle: 8 });
  // Held world tilt angle = +8° -> steady-state 1:1 vertical hang at -8° with 0 vertical lift.
  near(sim.evaluator()!.states()[0].angles[0], -8);
  assert.equal(sim.evaluator()!.states()[0].lift, 0);
  assert.equal(sim.snapshot().settled, true);
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('jelly primitive pins the knot core, applies area-preserving squash and tilt on outer wings, and checks geometry', () => {
  const bow = part('bow');
  bow.bbox = [100, 50, 200, 130];
  bow.textureBounds = [100, 50, 100, 80];
  const basePts = lattice(bow), neutral: Point[] = [];
  for (let i = 0; i < basePts.length; i += 2) neutral.push([basePts[i], basePts[i + 1]]);
  bow.keyforms = { 0: neutral };
  delete bow.keyformsY;
  const doc = model(bow);
  const jelly: PhysicsJellyPrimitive = {
    type: 'jelly', partId: 'bow', anchor: [150, 90], fixedRatio: 0.2,
    maxAngle: 12, squash: 0.12, verticalAmplitude: 5,
  };
  const config: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'bow', name: 'Bow',
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1, scale: 3 },
        { param: 'ParamAngleY', type: 'y', weight: .7 },
        { param: 'ParamAngleZ', type: 'angle', weight: .15 }],
      pendulum: [{ length: 6, mobility: .88, delay: .75, acceleration: 1.3 }],
      outputs: [], primitives: [jelly],
    }],
  };
  // Validation checks
  assert.equal(validatePhysics(config, doc).groups[0].primitives[0].type, 'jelly');
  for (const [invalid, field] of [
    [{ anchor: [[150, 90], [160, 90]] }, /anchor/],
    [{ fixedRatio: 1.1 }, /fixedRatio/],
    [{ maxAngle: -1 }, /maxAngle/],
    [{ squash: -0.1 }, /squash/],
  ] as const) {
    const bad = structuredClone(config);
    Object.assign(bad.groups[0].primitives[0], invalid);
    assert.throws(() => validatePhysics(bad, doc), field);
  }
  const sim = new PhysicsSimulation(config, doc);
  const deform = createPointDeformer(doc, 0, 0);
  const samplePts = new Float32Array([150, 90, 152, 90, 100, 50, 200, 130]);
  let maxSquash = 0, maxWingMove = 0;
  for (let i = 1; i <= 60; i++) {
    const t = Math.min(1, i / 10);
    sim.step(1 / 60, { ParamAngleX: 25 * t, ParamAngleY: -20 * t });
    const ev = sim.evaluator()!;
    const moved = ev.apply('bow', samplePts, deform);
    // Knot center & inner core (r <= 0.2 * radius) stay strictly pinned.
    assert.deepEqual([...moved.slice(0, 4)], [150, 90, 152, 90]);
    maxWingMove = Math.max(maxWingMove, Math.hypot(moved[4] - 100, moved[5] - 50));
    maxSquash = Math.max(maxSquash, Math.abs(ev.states()[0].squash ?? 0));
  }
  assert.ok(maxWingMove > 2, `expected visible outer wing deformation, got ${maxWingMove}`);
  assert.ok(maxSquash > 0.02, `expected lagged jelly squash, got ${maxSquash}`);
  // Guides expose knot point, outer radius, and fixed core radius.
  const [guide] = sim.evaluator()!.anchors(deform, true);
  assert.equal(guide.type, 'jelly');
  assert.deepEqual(guide.points, [150, 90]);
  assert.ok((guide.radius ?? 0) > 60 && (guide.fixedRadius ?? 0) > 10);
  // Settles cleanly back to 0 squash and small gravity tilt at held pose.
  run(sim, 360, 60, { ParamAngleX: 25, ParamAngleY: -20 });
  assert.equal(sim.evaluator()!.states()[0].squash, 0);
  assert.equal(sim.evaluator()!.states()[0].lift, 0);
  assert.equal(sim.snapshot().settled, true);
  assert.equal(checkPhysicsGeometry(doc, config), true);
  // Absurd vertical amplitude still triggers mesh fold check on jelly.
  const folding = structuredClone(config);
  folding.groups[0].primitives[0].verticalAmplitude = 500;
  assert.throws(() => checkPhysicsGeometry(doc, folding), /网格折叠/);
});

test('3-segment descending whip produces elastic follow-through without pumping and structural Y-bloom fans curtains outward', () => {
  const curtain = part('curtain');
  curtain.bbox = [40, 10, 160, 210];
  curtain.textureBounds = [40, 10, 120, 200];
  const basePts = lattice(curtain), neutral: Point[] = [];
  for (let i = 0; i < basePts.length; i += 2) neutral.push([basePts[i], basePts[i + 1]]);
  curtain.keyforms = { 0: neutral };
  delete curtain.keyformsY;
  const doc = model(curtain);
  doc.headRoll = { pivot: [100, 10], parts: ['curtain'] };
  const config: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'back', name: 'Back Hair',
      inputs: [
        { param: 'ParamAngleX', type: 'x', weight: 1, scale: 3.5 },
        { param: 'ParamAngleY', type: 'y', weight: .85 },
        { param: 'ParamAngleZ', type: 'angle', weight: 1 },
      ],
      pendulum: [
        { length: 6.8, mobility: .9, delay: .5, acceleration: 1.9 },
        { length: 5.6, mobility: .89, delay: .55, acceleration: 1.75 },
        { length: 4.6, mobility: .88, delay: .6, acceleration: 1.6 },
      ],
      outputs: [],
      primitives: [{
        type: 'sway', partId: 'curtain', anchor: [[50, 10], [150, 10]], direction: [0, 1],
        fixedRatio: .15, segments: 3, maxAngle: 35, verticalAmplitude: 10, flare: 2.2,
      }],
    }],
  };
  const sim = new PhysicsSimulation(config, doc);
  const deform = createPointDeformer(doc, 0, 0);
  // Fast shake with coupled roll: tip should whip past vertical and still settle cleanly to 1:1 roll.
  let maxTipOvershoot = 0;
  for (let f = 0; f <= 480; f++) {
    const hx = f <= 4 ? 30 * (f / 4) : f <= 12 ? 30 - 60 * ((f - 4) / 8) : -30;
    const hz = -hx * 0.45;
    sim.step(1 / 60, { ParamAngleX: hx, ParamAngleZ: hz });
    if (f >= 12 && f <= 90) {
      const tip = sim.evaluator()!.states()[0].angles[2];
      maxTipOvershoot = Math.max(maxTipOvershoot, Math.abs(tip + hz));
    }
  }
  assert.ok(maxTipOvershoot > 12, `expected elastic tip whip > 12°, got ${maxTipOvershoot}`);
  const finalAngles = sim.evaluator()!.states()[0].angles;
  for (const a of finalAngles) near(a, -13.5);
  assert.equal(sim.snapshot().settled, true);

  // Structural Y-bloom: crouching down fans the left/right edges outward symmetrically while keeping root fixed.
  sim.reset();
  const rootPts = new Float32Array([50, 10, 150, 10]);
  const tipEdges = new Float32Array([50, 195, 150, 195]);
  let maxWidthBloom = 0;
  for (let f = 1; f <= 45; f++) {
    sim.step(1 / 60, {}, { y: 0.28 * Math.min(1, f / 12) });
    const ev = sim.evaluator()!;
    assert.deepEqual([...ev.apply('curtain', rootPts, deform)], [...rootPts]);
    const moved = ev.apply('curtain', tipEdges, deform);
    maxWidthBloom = Math.max(maxWidthBloom, (moved[2] - moved[0]) - 100);
  }
  assert.ok(maxWidthBloom > 6, `expected gentle symmetric width bloom > 6 px, got ${maxWidthBloom}`);
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('geometry check tests opposing multi-segment lifts, and world roll/translation stay isolated and frame-aligned', () => {
  // 1. Opposing per-segment lifts (+1 on seg 0, -1 on seg 1) compress the middle band harder than uniform lift.
  const strand = part('strand'), doc = model(strand);
  const opposing: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'hair', name: 'Hair',
      inputs: [{ param: 'ParamAngleY', type: 'y', weight: 1 }],
      pendulum: [{ length: 8, mobility: .85, delay: .7, acceleration: 1.2 }, { length: 7, mobility: .85, delay: .75, acceleration: 1.1 }],
      outputs: [],
      primitives: [{ type: 'sway', partId: 'strand', anchor: [[0, 0], [10, 0]], direction: [0, 1],
        fixedRatio: .2, segments: 2, maxAngle: 0, verticalAmplitude: 12, flare: 0 }],
    }],
  };
  assert.throws(() => checkPhysicsGeometry(doc, opposing), /网格折叠/);

  // 2. Pitch-only angle input (ParamAngleY as type:'angle') must NOT respond to body mount roll.
  const pitchOnly: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'pitch-angle', name: 'Pitch Angle',
      inputs: [{ param: 'ParamAngleY', type: 'angle', weight: 1 }],
      pendulum: [{ length: 6, mobility: .85, delay: .7, acceleration: 1.2 }],
      outputs: [{ id: 'lift', vertex: 1, scale: 2, weight: 1 }],
      primitives: [],
    }],
  };
  const pitchSim = new PhysicsSimulation(pitchOnly);
  for (let i = 0; i < 120; i++) pitchSim.step(1 / 60, {}, { angle: 12 });
  assert.equal(pitchSim.snapshot().groups[0].outputs.lift, 0);

  // 3. World vertical mount translation under held head roll decomposes into head-local X and Y.
  const rolled: PhysicsDocument = {
    version: 1, kind: 'physics', groups: [{
      id: 'hair', name: 'Hair',
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
      pendulum: [{ length: 8, mobility: .85, delay: .7, acceleration: 1.2 }],
      outputs: [],
      primitives: [{ ...sway, segments: 1, outputY: undefined, verticalAmplitude: 6, flare: 0 }],
    }],
  };
  const sim = new PhysicsSimulation(rolled, doc);
  sim.reset({ ParamAngleZ: 30 }, { y: 0 });
  sim.step(1 / 60, { ParamAngleZ: 30 }, { y: 0.5 });
  // Under +30° roll, downward world +Y has a positive head-local +X component (sin(30°) > 0).
  assert.ok(sim.snapshot().groups[0].nodes[0][0] > 0.1, 'expected world +Y to project into head-local X under roll');
});

test('structural Y-bloom scales identically across 1K and 4K canvas resolutions', () => {
  const buildScaled = (s: number) => {
    const lock = part('lock');
    lock.bbox = [40 * s, 20 * s, 60 * s, 140 * s];
    lock.textureBounds = [40 * s, 20 * s, 20 * s, 120 * s];
    const pts = lattice(lock), neutral: Point[] = [];
    for (let i = 0; i < pts.length; i += 2) neutral.push([pts[i], pts[i + 1]]);
    lock.keyforms = { 0: neutral };
    delete lock.keyformsY;
    const doc = model(lock);
    doc.canvas = [200 * s, 200 * s];
    doc.view = { x: 0, y: 0, width: 200 * s, height: 200 * s };
    doc.headRoll = { pivot: [100 * s, 20 * s], parts: ['lock'] };
    const config: PhysicsDocument = {
      version: 1, kind: 'physics', groups: [{
        id: 'lock', name: 'Lock',
        inputs: [{ param: 'ParamAngleY', type: 'y', weight: 1 }],
        pendulum: [{ length: 7, mobility: .85, delay: .7, acceleration: 1.2 }],
        outputs: [],
        primitives: [{ type: 'sway', partId: 'lock', anchor: [50 * s, 20 * s], direction: [0, 1],
          fixedRatio: .2, segments: 1, maxAngle: 30, verticalAmplitude: 6 * s, flare: 2.2 }],
      }],
    };
    const sim = new PhysicsSimulation(config, doc);
    for (let f = 1; f <= 12; f++) sim.step(1 / 60, { ParamAngleY: -25 * f / 12 });
    const deform = createPointDeformer(doc, 0, 0);
    const tip = new Float32Array([50 * s, 140 * s]);
    const moved = sim.evaluator()!.apply('lock', tip, deform);
    return { dxNorm: (moved[0] - tip[0]) / s, dyNorm: (moved[1] - tip[1]) / s };
  };
  const low = buildScaled(1), high = buildScaled(4);
  assert.ok(low.dxNorm < -1, `expected outward leftward flare, got ${low.dxNorm}`);
  near(low.dxNorm, high.dxNorm, 1e-4);
  near(low.dyNorm, high.dyNorm, 1e-4);
});

test('cushions translate the core, stretch reciprocally and pin a rotated boundary exactly', () => {
  const pad: PhysicsCushionPrimitive = {
    type: 'cushion', partId: 'cloth', center: [40, 60], radius: [20, 10],
    rotation: 90, amplitude: [6, 4], squash: .2,
  };
  const scene = { parameters: [], parts: [
    { id: 'cloth', bbox: [0, 0, 100, 200] }, { id: 'trim', bbox: [33, 50, 52, 70] },
    { id: 'shade', bbox: [30, 30, 55, 75], shadow: { casters: ['cloth'] } },
  ] };
  const recipe = (...primitives: PhysicsCushionPrimitive[]): PhysicsRecipe => ({
    version: 1, kind: 'physics', groups: [{ ...profile.groups[0], pendulum: [link], outputs: [], primitives }],
  });
  for (const [field, invalid] of Object.entries({
    radius: [[0, 2], [2, -1], [2], [NaN, 4]], center: [[1], [0, Infinity]],
    amplitude: [[-1, 0], [1]], rotation: [NaN], squash: [-1, Infinity], followShadows: ['false'],
  })) for (const value of invalid) {
    assert.throws(() => validatePhysics(recipe({ ...pad, [field]: value }), scene));
  }
  const rest = Float32Array.of(40, 60, 40, 70, 45, 60, 40, 80, 50, 60, 40, 39, 51, 60, 40, 200);
  const deform = (_: unknown, p: Float32Array) => p;
  const motion = { g: { [jointChannel]: [Math.PI / 2], [verticalChannel]: [-1], [squashChannel]: 1 } };
  const frame = createPhysicsEvaluator(scene, recipe(pad, { ...pad, partId: 'trim' }), motion);
  const moved = frame.apply('cloth', rest, deform);
  assert.deepEqual([...moved.slice(0, 2)], [46, 56]);
  near(moved[2], 43);
  near(moved[3], 58 + 10 * Math.exp(.1));
  near(moved[4], 43 + 5 * Math.exp(-.1));
  near(moved[5], 58);
  assert.deepEqual(moved.slice(6), rest.slice(6));
  assert.deepEqual(frame.apply('trim', rest, deform), moved);
  assert.deepEqual(frame.apply('shade', rest, deform), moved);
  assert.equal(createPhysicsEvaluator(scene, recipe({ ...pad, followShadows: false }), motion)
    .apply('shade', rest, deform), rest);
  const plain: PhysicsCushionPrimitive = { type: 'cushion', partId: 'cloth', center: [40, 60], radius: [20, 10] };
  const sim = new PhysicsSimulation(recipe(plain), scene);
  sim.reset();
  sim.step(1 / 60, { ParamAngleX: 30, ParamAngleY: 25 });
  const live = sim.evaluator()!.apply('cloth', rest, deform);
  assert.notEqual(live[0], rest[0]);
  assert.notEqual(live[1], rest[1]);
  assert.deepEqual(live.slice(-2), rest.slice(-2));
});

const neutralPoints = (_: unknown, points: Float32Array) => points;
const lockScene = { canvas: [200, 160], parameters: [], parts: [
  { id: 'left', uuid: 'left', bbox: [30, 0, 50, 120] },
  { id: 'right', uuid: 'right', bbox: [150, 0, 170, 120] },
] };
function swingRecipe(primitives: PhysicsSwayPrimitive[]): PhysicsRecipe {
  return { version: 1, kind: 'physics', groups: [{ ...profile.groups[0], outputs: [], primitives }] };
}
const locks = swingRecipe(lockScene.parts.map(({ id, bbox }) => ({
  type: 'sway', partId: id, anchor: [bbox[0] + 10, 0], direction: [0, 1],
  fixedRatio: .2, segments: 2, ends: [.5, 1], maxAngle: 40, verticalAmplitude: 12,
})));

test('sway converts lift to mirrored, asymmetric arcs with independent tip curl and pinned roots', () => {
  const sample = (x: number, first: number, tip: number, angle = 0) => {
    const points = Float32Array.from(Array.from({ length: 61 }, (_, i) => [x, 2 * i]).flat());
    const ev = createPhysicsEvaluator(lockScene, locks, {
      g: { [verticalChannel]: [first, tip], [jointChannel]: [angle, 0] },
    });
    const moved = ev.apply(x === 40 ? 'left' : 'right', points, neutralPoints);
    assert.deepEqual(moved.slice(0, 26), points.slice(0, 26));
    let length = 0;
    for (let i = 2; i < moved.length; i += 2) {
      length += Math.hypot(moved[i] - moved[i - 2], moved[i + 1] - moved[i - 1]);
    }
    near(length, 120, .002);
    return moved;
  };
  const open = sample(40, -1, -1), mirror = sample(160, -1, -1), closed = sample(40, 1, 1);
  for (let i = 0; i < open.length; i += 2) {
    near(open[i] + mirror[i], 200);
    near(open[i + 1], mirror[i + 1]);
  }
  assert.ok(closed[120] > 40 && 40 - open[120] > closed[120] - 40);
  assert.ok(open[121] < closed[121] && closed[121] <= 120);
  assert.ok(open[118] - open[120] > open[72] - open[74]);
  const late = sample(40, 0, -1);
  near(late[72], 40);
  near(late[73], 72);
  assert.ok(late[120] < 40);
  const a = sample(40, 0, 0, .25), b = sample(40, 0, 0, -.25);
  near(a[120] + b[120], 80);
  near(a[121], b[121]);
  assert.ok(a[121] < 120 && a[120] < 40);
  assert.ok(sample(40, -1, -1, .25)[120] < open[120]);
});

test('native swing and lift forms each carry two-dimensional motion through the compiler', () => {
  const { physPoses, physicsGroups, physParams, physBindings } = compilePhysics(lockScene, locks, 30,
    new Map(lockScene.parts.map(p => [p.id, p.bbox as [number, number, number, number]])));
  const inputs = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ'].map(id => ({ id, min: -30, max: 30, default: 0 }));
  const runtime = createPhysicsRuntime({ version: 2, kind: 'physics3', groups: physicsGroups, fps: 60 },
    { version: 1, kind: 'parameters', parameters: [...inputs, ...physParams], bindings: physBindings });
  const yaw = Array.from({ length: 300 }, (_, i) =>
    runtime.step({ ParamAngleX: Math.min(i, 6) * 2 }, 1 / 60).ParamSwing_g_0);
  assert.ok(Math.max(...yaw) > 0 && Math.min(...yaw.slice(7)) < 0);
  near(yaw.at(-1)!, 0);
  runtime.reset();
  const pitch = Array.from({ length: 60 }, (_, i) => runtime.step({ ParamAngleY: -Math.min(i, 6) * 2 }, 1 / 60));
  assert.ok(pitch.some(v => v.ParamLift_g_0 !== 0 && v.ParamLift_g_1 !== v.ParamLift_g_0));
  assert.ok(physicsGroups.some(g => g.outputs.some(o => o.param === 'ParamLift_g_1')));
  for (const key of ['g_swing_0_8', 'g_lift_0_0', 'g_lift_1_0']) {
    const form = physPoses[key].left;
    const points = form.points as number[];
    const i = 2 * (form.rows! * (form.cols! + 1) + form.cols! / 2);
    assert.ok(points[i] < 40 && points[i + 1] < 120, key);
    near(points[form.cols!], 40);
    near(points[form.cols! + 1], 0);
  }
});

test('one shoulder chain keeps overlapping sleeve, cuff and palm contacts together regardless of layer order', () => {
  const parts = [
    { id: 'sleeve', bbox: [0, 0, 40, 85] },
    { id: 'cuff', bbox: [6, 72, 30, 92] },
    { id: 'hand', bbox: [10, 80, 27, 120] },
  ];
  const scene = { parameters: [], parts: [...parts, { id: 'shade', bbox: [0, 0, 40, 120], shadow: { casters: ['cuff'] } }] };
  const pieces: PhysicsSwayPrimitive[] = parts.map(({ id }) => ({
    type: 'sway', partId: id, anchor: [20, 0], direction: [0, 1], fixedRatio: .1,
    segments: 2, ends: [.45, 1], maxAngle: 36, verticalAmplitude: 6, flare: 0,
  }));
  const seam = Float32Array.of(13, 82, 21, 83, 25, 84);
  for (const sign of [-1, 1]) {
    const motion = { g: { [jointChannel]: [.3 * sign, -.16 * sign], [verticalChannel]: [.1, -.7] } };
    const ev = createPhysicsEvaluator(scene, swingRecipe(pieces), motion);
    const contact = ev.apply('sleeve', seam, neutralPoints);
    assert.notDeepEqual(contact, seam);
    for (const id of ['cuff', 'hand', 'shade']) assert.deepEqual(ev.apply(id, seam, neutralPoints), contact);
    const reverse = createPhysicsEvaluator(scene, swingRecipe([...pieces].reverse()), motion);
    assert.deepEqual(reverse.apply('hand', seam, neutralPoints), contact);
    const root = Float32Array.of(20, 0);
    assert.deepEqual(ev.apply('sleeve', root, neutralPoints), root);
  }
});
