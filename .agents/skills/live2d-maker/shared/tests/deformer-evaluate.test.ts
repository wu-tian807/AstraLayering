import assert from 'node:assert/strict';
import test from 'node:test';
import { createPhysicsRuntime } from '../deformer/physics.js';
import { createShadowVisibility } from '../deformer/shadow-visibility.js';
import { createRigEvaluator, evaluateRig } from '../deformer/evaluate.js';
import { createVTubeMapper, evaluateVTubeMapping } from '../deformer/vtube.js';
import type {
  Bbox, BindingAxis, EvaluatedRigFrame, FormGroupDocument, KraLayerSnapshot, NodePoseForm,
  ParameterBinding, LegacyParameters, PhysicsDocument, PhysicsGroupDef, LegacySnapshot, Vec2, VTubeParameterSetting,
} from '../deformer/types.js';

function near(actual: number, expected: number, eps = 1e-5) {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${expected} ± ${eps}, got ${actual}`);
}
function vector(actual: ArrayLike<number>, expected: ArrayLike<number>, eps = 1e-5) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) near(actual[i], expected[i], eps);
}

const degrees = 180 / Math.PI;
function specs(...ids: string[]): LegacyParameters {
  return { version: 1, kind: 'parameters', parameters: ids.map(id => ({ id, min: -1, max: 1, default: 0 })), bindings: [] };
}
function physicalParams(): LegacyParameters {
  const doc = specs('x', 'y', 'angle', 'swing', 'tip');
  for (const p of doc.parameters.slice(3)) { p.min = -180; p.max = 180; }
  return doc;
}
function pendulum(): PhysicsGroupDef {
  return {
    id: 'first', normalization: {
      position: { minimum: -1, maximum: 1, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 },
    },
    inputs: [
      { param: 'x', type: 'x', weight: 100, reflect: true }, { param: 'y', type: 'y', weight: 100, reflect: true },
      { param: 'angle', type: 'angle', weight: 100, reflect: true },
    ],
    vertices: [
      { position: [0, 0], delay: 0, radius: 0, mobility: 0, acceleration: 0 },
      { position: [0, 2], delay: 1, radius: 2, mobility: 0.5, acceleration: 2 },
    ],
    outputs: [{ param: 'swing', type: 'angle', vertexIndex: 1, weight: 100, scale: degrees }],
  };
}
function physics(groups = [pendulum()], fps = 0): PhysicsDocument {
  return { version: 2, kind: 'physics3', fps, groups };
}

test('preview forces move a running pendulum without resetting it or changing its defaults', () => {
  const doc = physics([pendulum()], 60);
  const rt = createPhysicsRuntime(doc, physicalParams());
  const initial = rt.snapshot();
  const forces = { gravity: [1, 0] as Vec2, wind: [0, .2] as Vec2 };
  assert.throws(() => rt.step({}, .1, { ...forces, wind: [NaN, 0] }), TypeError);
  assert.deepEqual(rt.snapshot(), initial);
  rt.step({}, 1 / 60, forces);
  const deflected = rt.step({}, 1 / 60, forces);
  assert.ok(Math.abs(deflected.swing) > 0);
  assert.notEqual(rt.step({}, 1 / 60).swing, 0);
  assert.deepEqual(doc, physics([pendulum()], 60));
  rt.stabilize({});
  assert.deepEqual(rt.snapshot(), initial);
});

test('equilibrium uses midpoint normalization, input sign and weight, in-place anchor rotation and rotated forces', () => {
  const parameters = physicalParams();
  Object.assign(parameters.parameters[0], { min: -2, max: 6, default: -1 });
  const g = pendulum();
  g.normalization.position = { minimum: -3, maximum: 5, default: 1 };
  Object.assign(g.inputs[0], { weight: 50, reflect: false });
  g.outputs[0].weight = 25;
  g.outputs[0].scale = 1000;
  const rt = createPhysicsRuntime({ ...physics([g]), gravity: [2, 0], wind: [0, -1] }, parameters);
  const params = Object.freeze({ x: 100, y: -0.5, angle: 1, swing: 20 });
  const result = rt.stabilize(params);
  const cos = Math.sqrt(3) / 2;
  const x = -2.5 * cos - 0.5, y = -x / 2 - cos;
  const force: Vec2 = [2 * cos, -2], length = Math.hypot(...force);
  const raw = Math.atan2(force[1], force[0]) - Math.PI / 2;
  const state = rt.snapshot().groups[0];
  vector(state.particles[0].position, [x, y]);
  vector(state.particles[1].position, [x + 2 * force[0] / length, y + 2 * force[1] / length]);
  vector(state.particles[1].velocity, [0, 0]);
  near(state.outputs[0], raw);
  near(result.swing, 20 * .75 - 180 * .25);
  assert.equal(params.swing, 20);
  assert.ok(Object.isFrozen(state.particles[1].position));
  assert.ok(Object.isFrozen(state.outputs));
});

test('one variable step matches the projected pendulum, velocity and relative two-segment output', () => {
  const group = pendulum();
  group.vertices.push({ ...group.vertices[1], position: [0, 5], radius: 3, delay: 0 });
  group.outputs.push({ ...group.outputs[0], param: 'tip', vertexIndex: 2, reflect: true });
  const rt = createPhysicsRuntime(physics([group]), physicalParams());
  const before = rt.snapshot(), params = Object.freeze({ x: 1 });
  // Official Cubism sub-step interpolation publishes previous output when remaining === 0 after 1 exact step.
  const firstFrame = rt.step(params, 1 / 60), state = rt.snapshot().groups[0];
  near(firstFrame.swing, 0);
  const length = Math.hypot(-1, 2.5), tx = 1 - 2 / length, ty = 5 / length;
  vector(state.particles[1].position, [tx, ty]);
  vector(state.particles[1].velocity, [tx, ty - 2]);
  const second = Math.atan2(5 - ty, -tx), first = Math.atan2(2.5, -1);
  // Stepping one more frame shifts step 1's output into previous (published at remaining === 0).
  const frame = rt.step(params, 1 / 60);
  near(frame.swing, (first - Math.PI / 2) * degrees);
  near(frame.tip, (first - second) * degrees);
  near(Math.hypot(state.particles[2].position[0] - tx, state.particles[2].position[1] - ty), 3);
  vector(state.particles[2].velocity, [0, 0]);
  vector(before.groups[0].particles[1].position, [0, 2]);
  const snapAfterTwo = rt.snapshot().groups[0];
  const held = rt.step({ x: -1 }, 0);
  near(held.swing, frame.swing);
  assert.deepEqual(rt.snapshot().groups[0], snapAfterTwo);
  assert.deepEqual(params, { x: 1 });
});

test('changed gravity rotates the displacement in Framework order before acceleration', () => {
  const rt = createPhysicsRuntime(physics(), physicalParams());
  rt.step({ angle: 1 }, 1 / 30);
  const a = -Math.PI / 30, rx = -2 * Math.sin(a);
  const ry = rx * Math.sin(a) + 2 * Math.cos(a);
  const dx = rx + 1, dy = ry + Math.sqrt(3), length = Math.hypot(dx, dy);
  vector(rt.snapshot().groups[0].particles[1].position, [2 * dx / length, 2 * dy / length]);
});

test('group outputs immediately drive later groups in equilibrium and in each substep', () => {
  const first = pendulum(), second = pendulum();
  first.outputs[0].reflect = true;
  second.id = 'second';
  second.inputs = [{ param: 'swing', type: 'angle', weight: 100, reflect: true }];
  second.normalization.angle = { minimum: -180, maximum: 180, default: 0 };
  second.outputs[0].param = 'tip';
  const rt = createPhysicsRuntime(physics([first, second]), physicalParams());
  const steady = rt.stabilize({ angle: 1 });
  near(steady.swing, 30);
  near(steady.tip, -30);
  rt.reset();
  rt.step({ x: 1 }, 1 / 60);
  const moving = rt.step({ x: 1 }, 1 / 60);
  const independent = createPhysicsRuntime(physics([second]), physicalParams());
  independent.step({ swing: moving.swing }, 1 / 60);
  near(moving.tip, independent.step({ swing: moving.swing }, 1 / 60).tip);
  assert.ok(Math.abs(moving.tip) > 0.1);
});

test('fixed stepping preserves remainder and partial weights, bounds catch-up and resets the clock', () => {
  const g = pendulum(), p = physicalParams();
  g.outputs[0].weight = 40;
  const fixed = createPhysicsRuntime(physics([g], 60), p);
  const variable = createPhysicsRuntime(physics([g]), p);
  const params = { x: 1, swing: 10 };
  near(fixed.step(params, 1 / 120).swing, 6);
  near(fixed.step(params, 1 / 120).swing, variable.step(params, 1 / 60).swing);
  const batched = fixed.step(params, 2 / 60);
  variable.step(params, 1 / 60);
  near(batched.swing, variable.step(params, 1 / 60).swing);
  assert.deepEqual(fixed.snapshot(), variable.snapshot());
  fixed.step(params, 1 / 120);
  near(fixed.reset().swing, 0);
  const reset = fixed.snapshot();
  fixed.step(params, 1 / 120);
  assert.deepEqual(fixed.snapshot(), reset);
  for (const dt of [-1, NaN, Infinity]) assert.throws(() => fixed.step({}, dt), RangeError);
  assert.deepEqual(fixed.snapshot(), reset);
  assert.ok(Number.isFinite(fixed.step(params, 1e100).swing));
  variable.reset({ angle: -1 });
  vector(variable.snapshot().groups[0].particles[1].position, [-1, Math.sqrt(3)]);
});

test('zero acceleration, zero displacement, zero resultant force and horizontal dead zone', () => {
  const g = pendulum();
  g.vertices[1].acceleration = 0;
  const rt = createPhysicsRuntime({ ...physics([g]), gravity: [1, 0], wind: [-1, 0] }, physicalParams());
  vector(rt.snapshot().groups[0].particles[1].position, [0, 0]);
  // Zero resultant force and zero displacement stay at rest (matching zipzi Vector::normalized).
  rt.step({}, 1 / 60);
  vector(rt.snapshot().groups[0].particles[1].position, [0, 0]);
  const other = createPhysicsRuntime(physics(), physicalParams());
  other.stabilize({ x: .0005 });
  near(other.snapshot().groups[0].particles[1].position[0], 0);
  assert.throws(() => createPhysicsRuntime(physics([g]), specs('unknown')));
});

function layer(uuid: string, bbox: Bbox = [0, 0, 10, 10], order = 1): KraLayerSnapshot {
  return { uuid, name: uuid, nodeType: 'paintlayer', parentUuid: null, order, visible: true, effectiveVisible: true,
    opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox };
}
function rig(...ids: string[]): LegacySnapshot {
  return { canvas: [100, 100], layers: [layer('mesh')], forms: new Map(), parameters: specs(...ids),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] } };
}
type Poses = FormGroupDocument['poses'];
function drive(s: LegacySnapshot, id: string, poses: Poses, axes: BindingAxis[],
  keyforms: Record<string, string> = { 0: 'rest', 1: 'on' }, blend?: { baseKeyIndex?: number; constraints?: Extract<ParameterBinding, {mode: 'blend'}>['constraints'] }) {
  s.forms.set(id, { version: 1, kind: 'form-group', id, poses });
  const b = { id, source: id, axes, keyforms };
  s.parameters.bindings.push(blend ? { ...b, mode: 'blend', ...blend } : { ...b, mode: 'primary' });
}
const axis = (parameterId: string): BindingAxis => ({ parameterId, keys: [0, 1] });
function mesh(frame: EvaluatedRigFrame, id = 'mesh') {
  const d = frame.drawables.find(d => d.id === id);
  assert.ok(d);
  return d;
}
function grid(cols: number, rows: number, point: (u: number, v: number) => Vec2): NodePoseForm {
  const points: Vec2[] = [];
  for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) points.push(point(x / cols, y / rows));
  return { cols, rows, points };
}

test('paired and packed keyforms agree for blended parent warps and mesh deformation without mutating inputs', () => {
  const s = rig('p', 'q');
  s.deformers.deformers = [{ id: 'parent', parent: null, kind: 'warp', bbox: [1, 1, 9, 9] }];
  s.deformers.parents = { mesh: 'parent' };
  const warp = grid(3, 2, (u, v) => [1 + u * 8 + v * 0.34, 1 + v * 8 - u * v]);
  const local = grid(2, 2, (u, v) => [u * 10, v * 10 + u * 0.15]);
  drive(s, 'primary', { on: { parent: warp, mesh: local } }, [axis('p')]);
  drive(s, 'offset', { on: { parent: grid(3, 2, (u, v) => [u * 8 + 1.25, v * 8 + 1]) } }, [axis('q')], undefined, {});
  const original = structuredClone(s);
  const packed = structuredClone(s);
  for (const doc of packed.forms.values()) {
    for (const form of Object.values(doc.poses.on)) form.points = form.points!.flat();
  }
  const pairedEval = createRigEvaluator(s), packedEval = createRigEvaluator(packed);
  for (const params of [{ p: .25, q: .75 }, { p: 1, q: 1 }, { p: 0, q: 0 }]) {
    assert.deepEqual(mesh(pairedEval.evaluate(params)).positions, mesh(packedEval.evaluate(params)).positions);
  }
  assert.deepEqual(s, original);
});

test('rest frame reproduces the native canvas, effective appearance, stack and clip', () => {
  const s = rig('pose');
  s.layers = [layer('mesh', [12, 7, 28, 11], 3), layer('mask'), { ...layer('group'), nodeType: 'grouplayer' },
    { ...layer('empty'), bbox: undefined }, { ...layer('hidden'), effectiveVisible: false }];
  Object.assign(s.layers[0], { effectiveOpacity: .625, blendMode: 'other', alphaInherit: true, alphaInheritedFrom: ['mask'] });
  s.deformers.deformers = [{ kind: 'rotation', id: 'pivot', parent: 'warp', pivot: [16, 8], baseAngle: 37 },
    { kind: 'warp', id: 'warp', parent: null, bbox: [0, 0, 40, 32] }];
  s.deformers.parents = { mesh: 'pivot' };
  drive(s, 'shape', { on: { mesh: { ...grid(2, 2, (u, v) => [u * 16 + 13, v * 4 + 7]), opacity: .1, visible: false } } }, [axis('pose')]);
  const evaluator = createRigEvaluator(s);
  const frame = evaluator.evaluate(), d = mesh(frame);
  assert.deepEqual(frame.parameters, { pose: 0 });
  assert.deepEqual(frame.drawables.map(d => d.id), ['mask', 'hidden', 'mesh']);
  assert.equal(mesh(frame, 'hidden').visible, false);
  for (let i = 0; i < d.uvs.length; i += 2) vector(d.positions.slice(i, i + 2), [12 + d.uvs[i] * 16, 7 + d.uvs[i + 1] * 4]);
  assert.equal(d.opacity, .625);
  assert.ok(d.enabled && d.visible);
  assert.equal(d.drawOrder, 300);
  assert.equal(d.blendMode, 'normal');
  assert.deepEqual([d.doubleSided, d.textureRepeat], [false, false]);
  assert.deepEqual(d.clip, { by: ['mask'] });
  vector(d.multiplyColor, [1, 1, 1]);
  vector(d.screenColor, [0, 0, 0]);
  d.uvs[0] = 9;
  d.indices[0] = 9;
  d.clip!.by.length = 0;
  const next = mesh(evaluator.evaluate());
  assert.equal(next.uvs[0], 0);
  assert.equal(next.indices[0], 0);
  assert.deepEqual(next.clip, { by: ['mask'] });
});

test('Cartesian selections vary the first axis fastest in one, two and three dimensions', () => {
  for (const dimensions of [1, 2, 3]) {
    const ids = ['a', 'b', 'c'].slice(0, dimensions);
    const s = rig(...ids), poses: Poses = {}, keys: Record<string, string> = {};
    for (let i = (2 ** dimensions) - 1; i >= 0; i--) {
      const tuple = ids.map((_, j) => (i >> j) & 1), name = 'p' + i;
      keys[tuple.join(',')] = name;
      poses[name] = { mesh: { drawOrder: 100 + 3 * i ** 2 } };
    }
    const axes = ids.map(axis);
    drive(s, 'corners', poses, axes, keys);
    const q = [.2, .35, .8];
    const params = Object.fromEntries(ids.map((id, j) => [id, q[j]]));
    let expected = 0;
    for (let i = 0; i < 2 ** dimensions; i++) {
      const w = ids.reduce((w, _, j) => w * ((i >> j) & 1 ? q[j] : 1 - q[j]), 1);
      expected += (100 + 3 * i ** 2) * w;
    }
    near(mesh(evaluateRig(s, params)).drawOrder, expected);
    axes[0].interpolation = 'step';
    const evaluator = createRigEvaluator(s);
    const otherAxes = Object.fromEntries(ids.slice(1).map(id => [id, 1]));
    near(mesh(evaluator.evaluate({ ...otherAxes, a: .99 })).drawOrder, 100 + 3 * (2 ** dimensions - 2) ** 2);
    near(mesh(evaluator.evaluate({ ...otherAxes, a: 1 })).drawOrder, 100 + 3 * (2 ** dimensions - 1) ** 2);
  }
});

test('repeat wraps at either edge, clamp holds endpoints and disable affects only bound targets', () => {
  const s = rig('p', 'repeat');
  s.parameters.parameters[1].repeat = true;
  s.layers.push(layer('other'));
  drive(s, 'limits', { on: { mesh: { drawOrder: 33 } } }, [{ parameterId: 'p', keys: [0, .5] }]);
  drive(s, 'wrap', { on: { other: { opacity: 0 } } }, [{ parameterId: 'repeat', keys: [0, .5], outOfRange: 'clamp' }]);
  const rt = createRigEvaluator(s);
  for (const [input, expected] of [[1, -1], [2.25, .25], [-3.5, .5], [1e100, 0]]) {
    const f = rt.evaluate({ p: 2, repeat: input });
    near(f.parameters.p, 1);
    near(f.parameters.repeat, expected);
    assert.ok(f.parameters.repeat >= -1 && f.parameters.repeat < 1);
    assert.equal(mesh(f).enabled, false);
    assert.equal(mesh(f, 'other').enabled, true);
    near(mesh(f, 'other').opacity, 1 - Math.max(0, expected) * 2);
  }
  for (const value of [-Infinity, Infinity, NaN]) assert.throws(() => rt.evaluate({ p: value }), RangeError);
  near(mesh(rt.evaluate({ p: .5 })).drawOrder, 33);
});

test('BlendShape uses the minimum piecewise constraint and first-axis-fast base pose independent of binding order', () => {
  const s = rig('a', 'b', 'c', 'd');
  const constraints = [
    { parameterId: 'c', keys: [0, 1], weights: [0, 1] },
    { parameterId: 'd', keys: [0, .5, 1], weights: [1, .8, .4] },
  ];
  drive(s, 'delta', { base: { mesh: { drawOrder: 60 } }, on: { mesh: { drawOrder: 160 } } },
    [axis('a'), axis('b')], { '0,1': 'rest', '1,1': 'on', '1,0': 'base', '0,0': 'rest' },
    { baseKeyIndex: 1, constraints });
  drive(s, 'primary', { on: { mesh: { drawOrder: 200 } } }, [axis('a')]);
  const rt = createRigEvaluator(s);
  near(mesh(rt.evaluate({ a: 1, b: 1, c: .7, d: .75 })).drawOrder, 260);
  near(mesh(rt.evaluate({ a: 1, b: .5, c: .7, d: .75 })).drawOrder, 230);
  near(mesh(rt.evaluate({ a: 1, b: 0, c: 1, d: 1 })).drawOrder, 200);
  near(mesh(rt.evaluate({ a: 1, b: 1, c: 0, d: 1 })).drawOrder, 200);
  near(mesh(rt.evaluate({ a: 0, b: 1, c: 1, d: 1 })).drawOrder, 116);
});

test('cross-density primary and additive geometry sample each original lattice at the final UVs', () => {
  const s = rig('primary', 'delta');
  const tent = (v: number) => 1 - Math.abs(2 * v - 1);
  const bump = (v: number) => Math.max(0, 1 - Math.abs(3 * v - 1));
  drive(s, 'coarse', { on: { mesh: grid(2, 2, (u, v) => [10 * u + 5 * tent(u) * tent(v), 10 * v]) } }, [axis('primary')]);
  drive(s, 'fine', {
    base: { mesh: grid(2, 2, (u, v) => [10 * u, 10 * v + 3 * tent(u)]) },
    on: { mesh: grid(3, 3, (u, v) => [10 * u + bump(v), 10 * v + 9 * bump(u) * bump(v)]) },
  }, [axis('delta')], { 0: 'base', 1: 'on' }, { baseKeyIndex: 0 });
  const d = mesh(evaluateRig(s, { primary: .8, delta: .6 }));
  assert.equal(d.indices.length, 54);
  assert.equal(d.positions.length, 32);
  for (let i = 0; i < d.uvs.length; i += 2) {
    const u = d.uvs[i], v = d.uvs[i + 1];
    vector(d.positions.slice(i, i + 2), [10 * u + 4 * tent(u) * tent(v) + .6 * bump(v),
      10 * v + .6 * (9 * bump(u) * bump(v) - 3 * tent(u))]);
  }
});

test('curved Warp to Rotation to Warp carries unit tangent angle and inherited scale exactly once', () => {
  const s = rig('p');
  const bbox: Bbox = [3, 7, 5, 9];
  s.layers[0].bbox = bbox;
  s.deformers.deformers = [
    { id: 'inner', kind: 'warp', parent: 'turn', bbox },
    { id: 'turn', kind: 'rotation', parent: 'bend', pivot: [3, 7], baseAngle: 90 },
    { id: 'bend', kind: 'warp', parent: null, bbox: [0, 0, 10, 10] },
  ];
  s.deformers.parents = { mesh: 'inner' };
  drive(s, 'posed', { on: {
    bend: grid(2, 2, (u, v) => [10 * u + 2 * Math.max(0, 10 * v - 5) + 3, 20 * v - 1]),
    turn: { rotation: { translate: [1, 1], reflectX: true, scale: .5, angle: 90 } },
    inner: grid(2, 2, (u, v) => [3.25 + 2 * u, 7.5 + 2 * v]),
  } }, [axis('p')]);
  const d = mesh(evaluateRig(s, { p: 1 }));
  // Warp bend rotates -Y tangent by +45 deg (unit direction only; inheritedScale stays 1 * 0.5 = 0.5).
  for (let i = 0; i < d.positions.length; i += 2) {
    const dx = 2 * d.uvs[i] + .25, dy = 2 * d.uvs[i + 1] + .5;
    vector(d.positions.slice(i, i + 2), [13 + 0.5 * (dx + dy) / Math.SQRT2, 15 + 0.5 * (dx - dy) / Math.SQRT2]);
  }
});

test('nested reflected rotation axes compose with explicit origins and additive rotation deltas', () => {
  const s = rig('p', 'b');
  s.layers[0].bbox = [2, 3, 4, 5];
  s.deformers.deformers = [{ id: 'child', kind: 'rotation', pivot: [2, 3], parent: 'parent' },
    { id: 'parent', kind: 'rotation', pivot: [0, 0], parent: null }];
  s.deformers.parents = { mesh: 'child' };
  drive(s, 'poses', { on: {
    parent: { rotation: { origin: [10, 20], scale: 2, reflectX: true, angle: 90 } },
    child: { rotation: { origin: [4, 5], translate: [40, 50], angle: 0, scale: .5, reflectY: true } },
  } }, [axis('p')]);
  drive(s, 'add', { base: { child: { rotation: { angle: 10, scale: 1, translate: [2, 2] } } },
    on: { child: { rotation: { angle: 190, scale: 2, translate: [4, 0] } } } },
  [axis('b')], { 0: 'base', 1: 'on' }, { baseKeyIndex: 0 });
  const d = mesh(evaluateRig(s, { p: 1, b: .5 }));
  // Cubism rotation inheritance: child keeps its own reflectX/reflectY while inheriting parent angle (+90 deg) and scale (2).
  // Child origin (5,4) maps through parent to (2,10); total angle = 180 deg, sx = +2, sy = -2.
  for (let i = 0; i < d.positions.length; i += 2) {
    vector(d.positions.slice(i, i + 2), [2 - 4 * d.uvs[i], 10 + 4 * d.uvs[i + 1]]);
  }
});

test('channel ownership, boolean ties, parent appearance, absolute draw order and clip overrides', () => {
  const s = rig('p', 'v', 'color', 'order', 'hide');
  s.layers.push(layer('front', [0, 0, 1, 1], 2), layer('mask'));
  s.layers[0].alphaInherit = true;
  s.layers[0].alphaInheritedFrom = ['front'];
  s.deformers.deformers = [{ id: 'parent', parent: null, kind: 'rotation', pivot: [0, 0] }];
  s.deformers.parents = { mesh: 'parent' };
  s.deformers.layerOverrides = { mesh: { blendMode: 'add', textureRepeat: true, doubleSided: true, clip: { by: ['mask'], invert: true } } };
  drive(s, 'appearance', { on: { parent: { opacity: .5, multiplyColor: [.8, .6, 1], screenColor: [.2, .5, 0] },
    mesh: { opacity: .75 } } }, [axis('p')]);
  drive(s, 'color', { on: { mesh: { multiplyColor: [.5, .5, .4], screenColor: [.25, .5, .5] } } }, [axis('color')]);
  drive(s, 'vis', { on: { parent: { visible: false } } }, [axis('v')]);
  drive(s, 'extra', { on: { mesh: { visible: false } } }, [axis('hide')], undefined, {});
  drive(s, 'order', { on: { mesh: { drawOrder: 350 } } }, [axis('order')]);
  const rt = createRigEvaluator(s), params = { p: 1, v: .5, color: 1, order: .5 };
  const frame = rt.evaluate(params), d = mesh(frame);
  assert.ok(d.visible && d.enabled);
  near(d.opacity, .375);
  vector(d.multiplyColor, [.4, .3, .4]);
  vector(d.screenColor, [.4, .75, .5]);
  assert.equal(d.drawOrder, 225);
  assert.equal(frame.drawables.at(-1)?.id, 'mesh');
  assert.deepEqual([d.blendMode, d.textureRepeat, d.doubleSided, d.clip], ['add', true, true, { by: ['mask'], invert: true }]);
  assert.equal(mesh(rt.evaluate({ ...params, v: .51 })).visible, false);
  assert.equal(mesh(rt.evaluate({ ...params, hide: .5 })).visible, false);
  assert.equal(mesh(rt.evaluate({ ...params, v: -.1 })).enabled, false);
  assert.ok(mesh(rt.evaluate({ ...params, v: -.1 }), 'front').enabled);
});

test('Glue uses static, primary and additive intensity and skips hidden or disabled endpoints', () => {
  const s = rig('p', 'b', 'v');
  s.layers.push(layer('other', [10, 1, 20, 11]));
  s.deformers.glues = [{ id: 'seam', meshA: 'mesh', meshB: 'other', intensity: .25,
    pairs: [{ id: 'corners', uvA: [0, 0], uvB: [0, 0], weightA: 1, weightB: .5 }] }];
  near(mesh(evaluateRig(s)).positions[0], 2.5);
  drive(s, 'intensity', { on: { seam: { glueIntensity: .75 } } }, [axis('p')]);
  drive(s, 'add', { on: { seam: { glueIntensity: 1 } } }, [axis('b')], undefined, {});
  drive(s, 'visibility', { on: { other: { visible: false } } }, [axis('v')]);
  const rt = createRigEvaluator(s);
  const f = rt.evaluate({ p: .5, b: .5 });
  near(mesh(f).positions[0], 8.75);
  near(mesh(f, 'other').positions[0], 5.625);
  near(mesh(rt.evaluate({ p: 1, b: 1 })).positions[0], 10);
  near(mesh(rt.evaluate({ p: -.1 })).positions[0], 0);
  for (const v of [-1, 1]) {
    for (const includeHiddenGeometry of [false, true]) {
      const f = rt.evaluate({ v }, { includeHiddenGeometry });
      near(mesh(f).positions[0], 0);
      near(mesh(f, 'other').positions[0], includeHiddenGeometry ? 10 : 0);
    }
  }
});

test('persistent, one-shot and external physics feed the same keyform entry point', () => {
  const s = rig();
  s.parameters = physicalParams();
  s.physics = physics();
  drive(s, 'swing', { on: { mesh: { drawOrder: 160 } } }, [{ parameterId: 'swing', keys: [-30, 0, 30] }],
    { 0: 'on', 1: 'rest', 2: 'on' });
  const rt = createRigEvaluator(s), q = { angle: 1 };
  near(rt.evaluate(q).parameters.swing, 0);
  near(rt.stabilize(q).swing, -30);
  near(rt.evaluate(q).parameters.swing, -30);
  near(rt.resetPhysics().swing, 0);
  rt.evaluate(q, { dt: 1 / 60 });
  const f = rt.evaluate(q, { dt: 1 / 60 });
  assert.ok(f.parameters.swing < 0 && f.parameters.swing > -30);
  near(mesh(f).drawOrder, 100 - 2 * f.parameters.swing);
  near(rt.evaluate().parameters.swing, f.parameters.swing);
  near(rt.evaluate(q, { dt: 0 }).parameters.swing, f.parameters.swing);
  near(rt.evaluate(q, { applyPhysics: false, dt: 1 }).parameters.swing, 0);
  near(rt.evaluate().parameters.swing, f.parameters.swing);
  near(evaluateRig(s, q).parameters.swing, -30);
  near(evaluateRig(s, q, { dt: 1 / 60 }).parameters.swing, -30);
  const external = createPhysicsRuntime(s.physics, s.parameters);
  external.step({ x: 1 }, .02);
  const moving = external.step({ x: 1 }, .02), state = external.snapshot();
  near(evaluateRig(s, q, { physicsRuntime: external }).parameters.swing, moving.swing);
  assert.deepEqual(external.snapshot(), state);
  near(evaluateRig(s, q, { physicsRuntime: external, dt: .02 }).parameters.swing, external.step(q, 0).swing);
  assert.throws(() => rt.evaluate({}, { dt: -1 }), RangeError);
});

const tracking: VTubeParameterSetting = {
  Input: 'yaw', InputRangeLower: -1, InputRangeUpper: 1,
  OutputLive2D: 'a', OutputRangeLower: -1, OutputRangeUpper: 1,
};
test('outer tracking maps forward, reversed and clamped ranges and skips missing inputs', () => {
  const doc = { ParameterSettings: [
    { ...tracking, ClampInput: true }, { ...tracking, OutputLive2D: 'b', OutputRangeUpper: -1, OutputRangeLower: 1, ClampOutput: true },
    { ...tracking, OutputLive2D: 'c', InputRangeLower: 1, InputRangeUpper: -1 },
    { ...tracking, OutputLive2D: 'missing', Input: 'absent' },
  ] };
  const baseParams = Object.freeze({ missing: 9 }), inputs = Object.freeze({ yaw: 2 });
  assert.deepEqual(evaluateVTubeMapping(doc, inputs, { baseParams }), { a: 1, b: -1, c: -2, missing: 9 });
  assert.deepEqual(evaluateVTubeMapping(doc, { yaw: -.25 }), { a: -.25, b: .25, c: .25 });
  assert.deepEqual(evaluateVTubeMapping(doc, {}), {});
  for (const v of [NaN, Infinity, -Infinity]) assert.throws(() => evaluateVTubeMapping(doc, { yaw: v }), RangeError);
  assert.throws(() => createVTubeMapper(doc, { parameterDoc: specs('a') }));
});

test('smoothing initializes on first input, converges independently of frame rate and resets', () => {
  const doc = { ParameterSettings: [{ ...tracking, Smoothing: 30 }, { ...tracking, Input: 'v', OutputLive2D: 'v' }] };
  const a = createVTubeMapper(doc), b = createVTubeMapper(doc);
  for (const m of [a, b]) near(m.map({ yaw: -1 }, { dt: .1 }).a, -1);
  const first = a.map({ yaw: 1 }, { dt: .2 }).a;
  near(first, 1 - 2 * Math.exp(-1.6));
  assert.deepEqual(a.map({}, { dt: 1, baseParams: { a: 9 } }), { a: 9 });
  assert.throws(() => a.map({ yaw: 1, v: NaN }, { dt: 1 }), RangeError);
  const second = a.map({ yaw: 1 }, { dt: .2 }).a;
  near(b.map({ yaw: 1 }, { dt: .4 }).a, second);
  assert.ok(first < second && second < 1);
  near(a.map({ yaw: 1 }).a, 1);
  near(a.map({ yaw: 0 }, { dt: 0 }).a, 0);
  a.reset();
  near(a.map({ yaw: -1 }, { dt: .2 }).a, -1);
});

test('an independent caster fades its shadow without dimming static translucent paint', () => {
  const s = rig('p');
  s.layers.push(layer('receiver'), layer('shade'));
  s.layers[0].opacity = s.layers[0].effectiveOpacity = .6;
  drive(s, 'fade', { on: { mesh: { opacity: 0 } } }, [axis('p')]);
  const table = createShadowVisibility(s.layers, { shadows: [{
    shadowLayerUuid: 'shade', casterLayerUuids: ['mesh'], receiverLayerUuids: ['receiver'],
  }] });
  const render = (p: number) => mesh(table.apply(evaluateRig(s, { p })), 'shade');
  near(render(0).opacity, 1);
  near(render(.5).opacity, .5);
  near(render(.95).opacity, .05);
  assert.equal(render(1).visible, false);
});

test('a painted projection counts its own fade once and only unweights the matching receiver mask', () => {
  const s = rig('p');
  s.layers.push(layer('receiver'), layer('shade'), layer('other'));
  s.layers[2].opacity = s.layers[2].effectiveOpacity = .6;
  drive(s, 'fade', { on: { mesh: { opacity: 0 }, receiver: { opacity: 0 }, shade: { opacity: 0 } } }, [axis('p')]);
  const table = createShadowVisibility(s.layers, { shadows: ['shade', 'other'].map(shadowLayerUuid => ({
    shadowLayerUuid, casterLayerUuids: ['mesh'], receiverLayerUuids: ['receiver'],
  })) });
  const frame = table.apply(evaluateRig(s, { p: .5 }));
  near(mesh(frame, 'receiver').opacity, .5);
  near(mesh(frame, 'shade').opacity, .3);
  assert.deepEqual(mesh(frame, 'shade').clip?.rawMasks, new Set(['receiver']));
  assert.equal(mesh(frame, 'other').clip?.rawMasks, undefined);
  assert.equal(mesh(frame, 'other').opacity, 1);
  assert.equal(mesh(table.apply(evaluateRig(s, { p: 1 })), 'shade').visible, false);
});

test('separate caster and receiver grids share a fade axis but retain independent pose weights', () => {
  const s = rig('hand', 'sleeve', 'action');
  s.layers.push(layer('receiver'), layer('shade'));
  const keys = { '0,0': 'rest', '0,1': 'off', '1,0': 'off', '1,1': 'off' };
  drive(s, 'caster', { off: { mesh: { opacity: 0 } } }, [axis('action'), axis('sleeve')], keys);
  drive(s, 'handPose', { off: { receiver: { opacity: 0 }, shade: { opacity: 0 } } },
    [axis('hand'), axis('action')], keys);
  const table = createShadowVisibility(s.layers, { shadows: [{
    shadowLayerUuid: 'shade', casterLayerUuids: ['mesh'], receiverLayerUuids: ['receiver'],
  }] });
  const shade = (hand: number, sleeve: number, action: number) =>
    mesh(table.apply(evaluateRig(s, { hand, sleeve, action })), 'shade');
  near(shade(0, 0, .5).opacity, .5);
  near(shade(.5, .5, .5).opacity, .125);
  near(shade(.25, .5, .2).opacity, .3);
  assert.equal(shade(0, 0, 1).visible, false);
});

test('a diagonal opacity grid keeps its joint fade', () => {
  const s = rig('a', 'b');
  s.layers.push(layer('receiver'), layer('shade'));
  drive(s, 'diagonal', { off: { mesh: { opacity: 0 } } }, [axis('a'), axis('b')],
    { '0,0': 'rest', '0,1': 'off', '1,0': 'off', '1,1': 'rest' });
  const table = createShadowVisibility(s.layers, { shadows: [{
    shadowLayerUuid: 'shade', casterLayerUuids: ['mesh'], receiverLayerUuids: ['receiver'],
  }] });
  near(mesh(table.apply(evaluateRig(s, { a: .25, b: .25 })), 'shade').opacity, .625);
});

test('tracking feeds the public evaluator while the evaluator never accesses outer tracking metadata', () => {
  const s = rig('a');
  drive(s, 'opacity', { on: { mesh: { opacity: 0 } } }, [axis('a')]);
  const doc = { ParameterSettings: [tracking] };
  Object.defineProperty(s, 'vtube', { get() { throw Error('outer metadata was read'); } });
  const inputs = { yaw: .75 };
  near(mesh(evaluateRig(s, inputs)).opacity, 1);
  const params = createVTubeMapper(doc, { parameterDoc: s.parameters }).map(inputs);
  near(mesh(evaluateRig(s, params)).opacity, .25);
});

test('source resolution follows catalog keys, unique group IDs and task-relative files', () => {
  const s = rig('p');
  drive(s, 'face', { on: { mesh: { opacity: .1 } } }, [axis('p')]);
  const doc = s.forms.get('face')!;
  s.forms = new Map([['upstream/forms/face.json', doc], ['face', doc]]);
  for (const source of ['face', 'forms/face.json', 'upstream/forms/face.json']) {
    s.parameters.bindings[0].source = source;
    near(mesh(evaluateRig(s, { p: 1 })).opacity, .1);
  }
  s.forms.delete('face');
  s.parameters.bindings[0].source = 'face';
  near(mesh(evaluateRig(s, { p: 1 })).opacity, .1);
  s.forms.set('broken', { ...doc, version: 0 } as unknown as FormGroupDocument);
  assert.throws(() => createRigEvaluator(s));
});
test('rotation interpolates translation, absolute origin and scale, choosing the left reflection on a tie', () => {
  const s = rig('p');
  s.layers[0].bbox = [4, 6, 8, 10];
  s.deformers.deformers = [{ id: 'turn', parent: null, kind: 'rotation', pivot: [4, 6] }];
  s.deformers.parents = { mesh: 'turn' };
  drive(s, 'rotation', {
    left: { turn: { rotation: { translate: [2, 0], reflectX: true } } },
    right: { turn: { rotation: { origin: [10, 10], angle: 180, scale: 3, reflectY: true } } },
  }, [axis('p')], { 0: 'left', 1: 'right' });
  const d = mesh(evaluateRig(s, { p: .5 }));
  for (let i = 0; i < d.positions.length; i += 2) {
    vector(d.positions.slice(i, i + 2), [8 - 8 * d.uvs[i + 1], 8 - 8 * d.uvs[i]]);
  }
});

test('warp tangent uses its forward probe when the backward edge collapses', () => {
  const s = rig('p');
  s.layers[0].bbox = [4, 5, 6, 7];
  s.deformers.deformers = [{ id: 'warp', parent: null, kind: 'warp', bbox: [0, 0, 10, 10] },
    { id: 'turn', parent: 'warp', kind: 'rotation', pivot: [4, 5] }];
  s.deformers.parents = { mesh: 'turn' };
  drive(s, 'fold', { on: { warp: grid(2, 2, (u, v) => [10 * u + Math.max(0, 10 * v - 5), 0]) } }, [axis('p')]);
  const d = mesh(evaluateRig(s, { p: 1 }));
  for (let i = 0; i < d.positions.length; i += 2) {
    vector(d.positions.slice(i, i + 2), [4 + 2 * d.uvs[i + 1], -2 * d.uvs[i]]);
  }
});

test('appearance deltas use each channel rest value for omitted properties and clamp final opacity', () => {
  const s = rig('p', 'b');
  s.layers[0].effectiveOpacity = .4;
  drive(s, 'base', { on: { mesh: { opacity: .9, multiplyColor: [.8, .7, .6], screenColor: [.2, .2, .2] } } }, [axis('p')]);
  drive(s, 'delta', {
    from: { mesh: { opacity: .1, multiplyColor: [.9, .8, .7] } },
    to: { mesh: { screenColor: [.6, .4, .2] } },
  }, [axis('b')], { 0: 'from', 1: 'to' }, { baseKeyIndex: 0 });
  const d = mesh(evaluateRig(s, { p: 1, b: .5 }));
  near(d.opacity, 1);
  vector(d.multiplyColor, [.85, .8, .75]);
  vector(d.screenColor, [.5, .4, .3]);
});

test('rest canvas at 4K stays exact through non-divisible parent and child lattices', () => {
  const s = rig('p');
  const bbox: Bbox = [112, 173, 4072, 4091];
  s.layers[0].bbox = bbox;
  s.deformers.deformers = [{ id: 'coarse', parent: null, kind: 'warp', bbox: [0, 0, 4096, 4096] }];
  s.deformers.parents = { mesh: 'coarse' };
  drive(s, 'shapes', { on: { coarse: grid(3, 7, (u, v) => [4096 * u + 20, 4096 * v]),
    mesh: grid(5, 3, (u, v) => [112 + 3960 * u, 173 + 3918 * v + 10]) } }, [axis('p')]);
  const d = mesh(evaluateRig(s));
  for (let y = 0; y <= 3; y++) for (let x = 0; x <= 5; x++) {
    const i = 2 * (y * 6 + x);
    vector(d.positions.slice(i, i + 2), [112 + 3960 * x / 5, 173 + 3918 * y / 3]);
  }
});

test('Stage 3 review regressions: lossless cross-density parent Warp, blend out-of-range, repeat physics, reflect hold, clamps, transparent Glue skip, external runtime, blink/breath', () => {
  // 1. Cross-density parent Warp (2x1 primary with 12px peak at u=0.5 + 3x1 blend) preserves exact peak for child mesh.
  const cross = rig('p', 'b');
  cross.layers[0].bbox = [4, 0, 6, 10];
  cross.deformers.deformers = [{ id: 'w', parent: null, kind: 'warp', bbox: [0, 0, 10, 10] }];
  cross.deformers.parents = { mesh: 'w' };
  drive(cross, 'p2', { on: { w: grid(2, 1, (u, v) => [10 * u, 10 * v + (u === 0.5 ? 12 : 0)]) } }, [axis('p')]);
  drive(cross, 'b3', { on: { w: grid(3, 1, (u, v) => [10 * u, 10 * v + 1]) } }, [axis('b')], undefined, {});
  const crossMesh = mesh(evaluateRig(cross, { p: 1, b: 1 }));
  // Middle vertex of mesh at x=5 (u=0.5 in parent w) must get full 12 + 1 = 13px Y shift (not 8 + 1 = 9px).
  near(crossMesh.positions[3], 13);

  // 2. Out-of-range blend binding with disable skips only the blend delta and does NOT disable the mesh.
  const blendDisable = rig('b');
  drive(blendDisable, 'bd', { on: { mesh: { opacity: 0.2 } } }, [{ parameterId: 'b', keys: [0.5, 1], outOfRange: 'disable' }],
    { 0: 'rest', 1: 'on' }, {});
  const activeMesh = mesh(evaluateRig(blendDisable, { b: 0 }));
  assert.equal(activeMesh.enabled, true);
  assert.equal(activeMesh.visible, true);
  near(activeMesh.opacity, 1);

  // 3. Rotation reflectX holds left key across interval (t=0.75), BlendShape scale clamps >= 1e-4, screenColor clamps <= 1.
  const rot = rig('p', 'b');
  rot.layers[0].bbox = [0, 0, 10, 10];
  rot.deformers.deformers = [{ id: 'r', parent: null, kind: 'rotation', pivot: [0, 0] }];
  rot.deformers.parents = { mesh: 'r' };
  drive(rot, 'rp', { left: { r: { rotation: { reflectX: true, scale: 0.5 }, screenColor: [0.8, 0, 0] } },
    right: { r: { rotation: { reflectX: false, scale: 0.5 }, screenColor: [0.8, 0, 0] } } },
  [{ parameterId: 'p', keys: [0, 1] }], { 0: 'left', 1: 'right' });
  drive(rot, 'rb', { on: { r: { rotation: { scale: 0.25 }, screenColor: [0.5, 0, 0] } } },
    [axis('b')], undefined, {});
  const rMid = mesh(evaluateRig(rot, { p: 0.75, b: 1 }));
  // At p=0.75 reflectX still holds left=true (X stays negative); scale clamps to 1e-4 (not -0.25); screenColor[0] clamps to 1.
  assert.ok(rMid.positions[2] < 0);
  near(Math.abs(rMid.positions[2]), 5 * 1e-4, 1e-6);
  near(rMid.screenColor[0], 1);

  // 4. Fully transparent ArtMesh (opacity === 0) becomes visible=false and does NOT pull visible neighbor via Glue.
  const trans = rig('o');
  trans.layers.push(layer('other', [10, 0, 20, 10]));
  trans.deformers.glues = [{ id: 'g', meshA: 'mesh', meshB: 'other', intensity: 1,
    pairs: [{ id: 'p0', uvA: [0, 0], uvB: [0, 0], weightA: 0.5, weightB: 0.5 }] }];
  drive(trans, 'fade', { on: { other: { opacity: 0 } } }, [axis('o')]);
  const fTrans = evaluateRig(trans, { o: 1 });
  assert.equal(mesh(fTrans, 'other').visible, false);
  near(mesh(fTrans, 'mesh').positions[0], 0);

  // 5. External physicsRuntime works even when snapshot.physics is omitted, and repeat physics outputs wrap max -> min.
  const extSnap = rig();
  extSnap.parameters = physicalParams();
  const swingSpec = extSnap.parameters.parameters.find(p => p.id === 'swing')!;
  swingSpec.min = -30; swingSpec.max = 30; swingSpec.repeat = true;
  const extPhys = createPhysicsRuntime(physics(), extSnap.parameters);
  extPhys.stabilize({ angle: -1 }); // hits upper bound +30 on swing, which must wrap to -30 when repeat=true
  const extFrame = evaluateRig(extSnap, {}, { physicsRuntime: extPhys });
  near(extFrame.parameters.swing, -30);

  // 6. VTube UseBlinking and UseBreathing modulate output before ClampOutput.
  const vtDoc = {
    ParameterSettings: [
      { ...tracking, OutputLive2D: 'eye', UseBlinking: true, OutputRangeLower: 0, OutputRangeUpper: 1, ClampOutput: true },
      { ...tracking, OutputLive2D: 'chest', UseBreathing: true, OutputRangeLower: 0, OutputRangeUpper: 1, ClampOutput: true },
    ],
  };
  const vtOut = evaluateVTubeMapping(vtDoc, { yaw: 1 }, { blink: 0.5, breath: 0.3 });
  near(vtOut.eye, 0.5);
  near(vtOut.chest, 1); // 1 + 0.3 clamped to 1
  const vtMid = evaluateVTubeMapping(vtDoc, { yaw: 0 }, { blink: 0.5, breath: 0.3 });
  near(vtMid.eye, 0.25);
  near(vtMid.chest, 0.8);

  // 7. Repeat parameter with default === max gives identical initial physics equilibrium in persistent and one-shot evaluators.
  const repSnap = rig();
  repSnap.parameters = physicalParams();
  const angleSpec = repSnap.parameters.parameters.find(p => p.id === 'angle')!;
  angleSpec.repeat = true;
  angleSpec.default = 1;
  repSnap.physics = physics();
  const repPersistent = createRigEvaluator(repSnap).evaluate();
  const repOneShot = evaluateRig(repSnap);
  near(repPersistent.parameters.swing, repOneShot.parameters.swing);

  // 8. readonlyBuffers matches default copy evaluation across nested Warps + Rotation and leaves static rest intact.
  const ro = rig('p', 'q');
  ro.layers.push(layer('static', [10, 20, 30, 40], 1));
  ro.deformers.deformers = [
    { id: 'rot', parent: null, kind: 'rotation', pivot: [5, 5] },
    { id: 'warp', parent: 'rot', kind: 'warp', bbox: [0, 0, 10, 10] },
  ];
  ro.deformers.parents = { mesh: 'warp' };
  drive(ro, 'rw', {
    on: { warp: { ...grid(2, 2, (u, v) => [u * 10 + 1.5, v * 10 + u * 2]) }, rot: { rotation: { angle: 18 } } },
  }, [axis('p')]);
  drive(ro, 'rb', {
    on: { warp: { ...grid(2, 2, (u, v) => [u * 10 - 0.5, v * 10 + 1]) } },
  }, [axis('q')], undefined, {});
  const roEv = createRigEvaluator(ro);
  const fCopy = roEv.evaluate({ p: 0.6, q: 0.4 }, { readonlyBuffers: false });
  const fReadonly = roEv.evaluate({ p: 0.6, q: 0.4 }, { readonlyBuffers: true });
  for (const id of ['mesh', 'static']) {
    const a = mesh(fCopy, id), b = mesh(fReadonly, id);
    assert.equal(a.positions.length, b.positions.length);
    for (let i = 0; i < a.positions.length; i++) near(b.positions[i], a.positions[i], 1e-4);
    assert.deepEqual([...b.uvs], [...a.uvs]);
    assert.deepEqual([...b.indices], [...a.indices]);
  }
  const fReadonly2 = roEv.evaluate({ p: 0.2, q: 0.8 }, { readonlyBuffers: true });
  assert.equal(mesh(fReadonly, 'static').positions, mesh(fReadonly2, 'static').positions, 'static rest buffer is shared in readonlyBuffers mode');
});
