import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HeadPhysicsSimulation, checkPhysicsGeometry, createHeadPhysicsEvaluator, validateHeadPhysics, type HeadPhysicsDocument, type PhysicsPrimitive } from '../../shared/head-physics.js';
import { createPointDeformer, lattice, rollEvaluatedPoints, type HeadDeformer, type HeadNineAxis, type Point } from '../../shared/nine-axis-model.js';

const link = { length: 8, mobility: .9, delay: 1, acceleration: 1 };
const profile: HeadPhysicsDocument = { version: 1, kind: 'head-physics', groups: [{ id: 'g', name: 'Group',
  inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleY', type: 'y', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
  pendulum: [link, { ...link, length: 12 }], outputs: [{ id: 'swing', vertex: 1, scale: 2, weight: 1 },
    { id: 'tip', vertex: 2, scale: 2, weight: 1 }, { id: 'lift', vertex: 1, scale: .5, weight: 1, type: 'y' }], primitives: [],
}] };
const group = (simulation: HeadPhysicsSimulation) => simulation.snapshot().groups[0];
const run = (simulation: HeadPhysicsSimulation, frames: number, fps: number, params: Record<string, number>) => {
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
function withPrimitives(primitives: PhysicsPrimitive[]): HeadPhysicsDocument {
  const doc = structuredClone(profile); doc.groups[0].primitives = primitives; return doc;
}
const sway: PhysicsPrimitive = { type: 'sway', partId: 'strand', anchor: [[0, 0], [10, 1]], direction: [0, 1], segments: 2,
  fixedRatio: .3, maxAngle: 22, outputY: 'lift', verticalAmplitude: 1 };

test('the fixed step agrees at 30, 60 and 120 Hz along the same linearly sampled driver path', () => {
  const states = [30, 60, 120].map(fps => {
    const sim = new HeadPhysicsSimulation(profile);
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
  const sim = new HeadPhysicsSimulation(profile);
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
  const sim = new HeadPhysicsSimulation(profile);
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
  const sim = new HeadPhysicsSimulation(config), driver = { ParamAngleX: 30, ParamAngleY: 25 };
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
  const angled = new HeadPhysicsSimulation({ ...config, wind: [.3, 0] });
  angled.reset(driver);
  assert.deepEqual(group(angled).outputs, { swing: 0, tip: 0, lift: 0, tipX: 0, tipY: 0 });
});

const bounce: HeadPhysicsDocument['groups'][number] = {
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
  const sim = new HeadPhysicsSimulation(config, doc);
  const horizontal = () => sim.snapshot().groups[1];
  assert.deepEqual(horizontal().nodes, [[0, 0], [3.6, 0]]);
  const sample = (y: number) => {
    const pose = createPointDeformer(doc, 0, y);
    const base = pose(strand, [0, 0, 5, 40]);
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
  const config = withPrimitives([{ ...sway, segments: 1, outputX: 'bounce/lift', outputY: undefined }]);
  config.groups.push(bounce);
  const posed = createPointDeformer(doc, 0, 0), points = posed(strand, lattice(strand));
  const evaluate = () => createHeadPhysicsEvaluator(doc, config, { bounce: { lift: .5 } }).apply(strand.id, points, posed);
  assert.notDeepEqual(evaluate(), points);
  config.groups[1] = { ...bounce, enabled: false };
  assert.strictEqual(evaluate(), points);
  config.groups[0].primitives[0].segments = 2;
  assert.throws(() => validateHeadPhysics(config, doc), /primitives/);
  config.groups[0].primitives[0].segments = 1;
  config.groups[0].primitives[0].outputX = 'bounce/unknown';
  assert.throws(() => validateHeadPhysics(config, doc), /primitives/);
});

test('sway keeps the posed root line fixed, preserves section width and passes extrema', () => {
  const strand = part('strand'), doc = model(strand), config = withPrimitives([sway]);
  const deform = createPointDeformer(doc, 30, 25), evaluator = createHeadPhysicsEvaluator(doc, config, {g: {swing: 1, tip: -.85}});
  const root = deform(strand, new Float32Array([0, 0, 10, 1]));
  assert.deepEqual([...evaluator.apply(strand.id, root, deform)], [...root]);
  assert.deepEqual(evaluator.anchors(deform)[0].points, [...root]);
  const withFlatRoot = withPrimitives([{ ...sway, anchor: [5, 0] }]);
  const evalFlat = createHeadPhysicsEvaluator(doc, withFlatRoot, {g: {swing: 1, tip: -.85}});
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
    const result = createHeadPhysicsEvaluator(doc, config, {g: {swing, tip: -swing, lift: .6}}).apply('strand', points, deform);
    assert.deepEqual(result.slice(0, 4), points.slice(0, 4));
    near(result[6] - result[4], 154);
    near(result[5], result[7]);
    assert.ok(Math.abs(result[4]) > 1);
  }
});

test('wind and moving roots preserve every link length, and reset motion preserves particle positions', () => {
  const sim = new HeadPhysicsSimulation({ ...profile, wind: [.4, 0] });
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
  const frame = createHeadPhysicsEvaluator(doc, withPrimitives([sway]), values);
  const expected = frame.apply('strand', points, deform);
  assert.notDeepEqual(expected, points);
  assert.deepEqual(frame.apply('shadow', points, deform), expected);
  assert.deepEqual(frame.apply('__studio__/projection', points, deform, 'strand'), expected);
  assert.equal(frame.apply('receiver', points, deform), points);
  assert.deepEqual(shadow.clip, { by: ['receiver'] });
  const optedOut = createHeadPhysicsEvaluator(doc, withPrimitives([{ ...sway, followShadows: false }]), values);
  assert.equal(optedOut.apply('shadow', points, deform), points);
  assert.equal(optedOut.apply('__studio__/projection', points, deform, 'strand'), points);
});

test('validates the schema, references and model ranges without mutating the input', () => {
  const doc = model(part('strand')); doc.parameters!.push({ id: 'ParamAngleX', min: -40, default: 5, max: 35 });
  const input = withPrimitives([sway]), original = structuredClone(input);
  const config = validateHeadPhysics(input, doc);
  assert.equal(config.fps, 60); assert.equal(config.groups[0].enabled, true);
  assert.deepEqual(config.groups[0].inputs[0].normalization, { min: -40, center: 5, max: 35 });
  assert.deepEqual(input, original);
  assert.throws(() => validateHeadPhysics({ ...input, version: 2 }, doc), /version/);
  assert.throws(() => validateHeadPhysics({ ...input, fps: 30 }, doc), /fps/);
  assert.throws(() => validateHeadPhysics(withPrimitives([{ ...sway, partId: 'missing' }]), doc), /partId/);
  assert.throws(() => validateHeadPhysics(withPrimitives([{ ...sway, fixedRatio: .9 }]), doc), /primitives/);
  assert.throws(() => validateHeadPhysics(withPrimitives([{ ...sway, direction: [0, 2] }]), doc), /primitives/);
  assert.throws(() => validateHeadPhysics(withPrimitives([{ ...sway, outputY: 'missing' }]), doc), /primitives/);
  input.groups[0].pendulum[0].length = 0;
  assert.throws(() => validateHeadPhysics(input, doc), /pendulum/);
  input.groups[0].pendulum[0].length = .01;
  input.groups[0].outputs[0].vertex = 3;
  assert.throws(() => validateHeadPhysics(input, doc), /outputs/);
});

test('an unnamed sway channel drives the corresponding pendulum segment directly', () => {
  const doc = model(part('strand'));
  const config = withPrimitives([{ ...sway, outputY: undefined }]);
  config.groups[0].outputs = [];
  const sim = new HeadPhysicsSimulation(config, doc), deform = createPointDeformer(doc, 0, 0);
  const base = lattice(doc.parts[0]);
  assert.equal(sim.evaluator()!.apply('strand', base, deform), base);
  sim.step(1 / 60, { ParamAngleX: 30 });
  assert.notDeepEqual(sim.evaluator()!.apply('strand', base, deform), base);
  assert.equal(checkPhysicsGeometry(doc, config), true);
});

test('renderer reuses the XY pose and updates only affected geometry before final roll', async () => {
  const rendererModule = '../../shared/nine-axis-render.js';
  const { HeadNineAxisRenderer } = await import(rendererModule);
  const renderer = new HeadNineAxisRenderer(null, {
    render() {}, clear() {}, setRenderTarget() {}, getDrawingBufferSize: (size: { set(x: number, y: number): unknown }) => size.set(64, 64),
  });
  const strand = part('strand'), receiver = part('receiver'),
    shadow = { ...part('shadow'), clip: { by: ['receiver'] }, shadow: { casters: ['strand'], receivers: ['receiver'] } };
  const doc = model(strand, receiver, shadow);
  const config = withPrimitives([sway]);
  const image = { width: 64, height: 64 };
  renderer.install(doc, [image, image, image]);
  renderer.setStaticLayers([{ uuid: 'shade', image, bounds: [0, 0, 10, 40], opacity: 255, visible: true,
    caster: 'strand', projection: { casters: [], receivers: ['receiver-uuid'] } }]);
  renderer.meshesByUuid.set('receiver-uuid', ['receiver']);
  const physics = (swing: number) => createHeadPhysicsEvaluator(doc, config, {g: { swing, tip: swing }});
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
