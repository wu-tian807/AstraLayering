import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as k from '../deformer/index.js';
import { rigGeometry } from '../deformer/mutate.js';
import { installLegacyFixture } from './legacy-model.ts';
import { editKey, expandAxis } from '../tools/keyform-edit.ts';
import { deformerBrowserModules } from '../deformer/browser-modules.ts';
import { defineSnapshotChain, openSnapshotStage, snapshotFiles } from '../deformer/snapshot-chain.ts';
import { inheritStepSnapshot, loadAuthoringSnapshot, loadStepSnapshot, saveStepSnapshot, STEP_FILES } from '../deformer/snapshot.js';
import type {
Bbox, BindingAxis, FormGroupDocument, NodePoseForm, KeyformGrid, PhysicsDocument, PhysicsGroupDef,
LegacySnapshot, ObjectSnapshot, StepSnapshot, VTubeParameterSetting, Vec2
} from '../deformer/index.js';

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    if (value instanceof Map) {
      for (const v of value.values()) freeze(v);
      for (const key of ['set', 'delete', 'clear']) {
        Object.defineProperty(value, key, { value() { throw Error('input Map was mutated'); } });
      }
    } else for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}
const code = (code: string) => (e: unknown) => e instanceof k.DeformerValidationError && e.code === code;
const bbox: Bbox = [0, 0, 16, 16];
const warp = { id: 'warp', parent: null, kind: 'warp' as const, divisions: [2, 2] as Vec2, bbox };
const turn = { id: 'turn', parent: null, kind: 'rotation' as const, pivot: [4, 4] as Vec2 };
const glue = { id: 'seam', meshA: 'mesh', meshB: 'mesh', pairs: [], intensity: 0.2 };
const spec = (id: string) => ({ id, kind: 'ordinary' as const, min: 0, max: 1, default: 0 });
const axis = (parameterId: string): BindingAxis => ({ parameterId, keys: [0, 1] });
const table = (source: string, param = 'x'): KeyformGrid => ({
  source, axes: [axis(param)], keyforms: { 0: 'rest', 1: 'on' },
});
function rig(): ObjectSnapshot {
  return { canvas: [16, 16], deformers: { version: 3, kind: 'deformer-tree', deformers: [] }, forms: new Map(),
    parameters: { version: 2, kind: 'parameters', parameters: ['x', 'y', 'z'].map(spec), objects: {} },
    layers: [{ uuid: 'mesh', name: 'mesh', nodeType: 'paintlayer', parentUuid: null, order: 2, visible: true,
      effectiveVisible: true, opacity: 1, effectiveOpacity: 0.75, blendMode: 'normal', alphaInherit: false,
      alphaInheritedFrom: [], bbox: [2, 2, 8, 8] }],
  };
}
function drive(s: ObjectSnapshot, grid: KeyformGrid, poses: FormGroupDocument['poses']) {
  for (const id of new Set(Object.values(poses).flatMap(p => Object.keys(p)))) {
    s.parameters.objects[id] = { grid: structuredClone(grid) };
  }
  s.forms.set(grid.source, k.createFormGroup(grid.source, poses));
}
function addShape(s: ObjectSnapshot, id: string, param: string, source: string, form: NodePoseForm) {
  s.parameters.parameters.find(p => p.id === param)!.kind = 'blend_shape';
  const object = s.parameters.objects[id] ??= {};
  (object.blendShapes ??= {})[param] = { source, deltas: [{ value: 1, pose: 'on' }] };
  s.forms.set(source, k.createFormGroup(source, { on: { [id]: form } }));
}
function grid(cols: number, rows: number, f: (u: number, v: number) => Vec2): NodePoseForm {
  const points: Vec2[] = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) points.push(f(c / cols, r / rows));
  return { cols, rows, points };
}
const controls = (...args: Parameters<typeof grid>) => ({ points: grid(...args).points });
const meshPose = grid(2, 1, (u, v) => [3 + 6 * u, 2 + 6 * v + u]);
const bend = controls(2, 2, (u, v) => [16 * u + 2 * v * u, 16 * v + 2 * (1 - Math.abs(2 * u - 1))]);
const physical: PhysicsGroupDef = {
  id: 'pendulum', inputs: [{ param: 'x', type: 'angle', weight: 100 }],
  outputs: [{ param: 'y', type: 'angle', weight: 100, vertexIndex: 1, scale: 1 }],
  normalization: { position: { minimum: -1, maximum: 1, default: 0 }, angle: { minimum: -1, maximum: 1, default: 0 } },
  vertices: [0, 1].map(y => ({ position: [0, y], radius: y, mobility: 1, delay: 1, acceleration: 1 })),
};
const emptyPhysics: PhysicsDocument = { version: 2, kind: 'physics3', groups: [] };
const setting: VTubeParameterSetting = { Input: 'Horizontal', OutputLive2D: 'z', InputRangeLower: -1, InputRangeUpper: 1,
  OutputRangeLower: 0, OutputRangeUpper: 1 };
function close(a: ArrayLike<number>, b: ArrayLike<number>, epsilon = 3e-6) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= epsilon, `${i}: ${a[i]} vs ${b[i]}`);
}
function vertices(s: StepSnapshot, params = { x: 1 }) {
  return k.evaluateRig(s, params, { includeHiddenGeometry: true }).drawables[0].positions;
}

test('tree and form primitives copy frozen inputs and validate edits', () => {
  const s = freeze(rig()), options = { layers: s.layers };
  const t = freeze(k.createWarp(s.deformers, freeze(warp), options));
  const tree = freeze(k.createRotation(t, freeze({ ...turn, parent: 'warp' }), options));
  assert.throws(() => k.createWarp(t, warp), code('DUPLICATE'));
  assert.throws(() => k.createRotation(t, { ...turn, parent: 'absent' }), code('REFERENCE'));
  const overrides = freeze(k.setLayerOverride(tree, 'mesh', freeze({ textureRepeat: true }), options));
  assert.deepEqual(k.removeLayerOverride(overrides, 'mesh').layerOverrides, {});
  assert.throws(() => k.setLayerOverride(tree, 'absent', {}, options), code('REFERENCE'));
  const glued = freeze(k.setGlue(tree, freeze(glue), options));
  assert.deepEqual(k.setGlue(glued, { ...glue, intensity: 1 }).glues, [{ ...glue, intensity: 1 }]);
  assert.throws(() => k.setGlue(tree, { ...glue, meshA: 'turn' }), code('CONFLICT'));
  const g = freeze(k.createFormGroup('g')), g1 = freeze(k.setNodePose(g, 'on', 'mesh', freeze(meshPose)));
  assert.deepEqual(g.poses, {});
  const g2 = freeze(k.resampleNodePose(g1, 'on', 'mesh', 4, 2, { exact: true }));
  assert.equal(g2.poses.on.mesh.points!.length, 30);
  const g3 = freeze(k.setNodePose(g2, 'on', 'turn', { opacity: .5 }));
  assert.deepEqual(k.removeNodePose(g3, 'on', 'mesh').poses.on, { turn: { opacity: .5 } });
  assert.deepEqual(k.removeNodePose(g2, 'on', 'mesh').poses, {});
  assert.throws(() => k.setNodePose(g, 'rest', 'mesh', {}), code('RESERVED'));
  assert.throws(() => k.createFormGroup(''), code('EMPTY_ID'));
  assert.throws(() => k.resampleNodePose(g, 'on', 'mesh', 1, 2), code('GRID'));
  assert.throws(() => k.setNodePose(g, 'on', 'mesh', { cols: 1 }), code('GRID'));
});

test('reference checks and cascade preserve surviving parents, poses and group identities', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp, { ...turn, parent: 'warp' },
    { ...turn, id: 'child', mirror: 'turn', parent: 'turn' }], parents: { mesh: 'turn' }, glues: [glue] };
  drive(s, table('drives'), { on: { turn: { rotation: { angle: 30 } }, seam: { glueIntensity: 1 } } });
  s.forms.set('unused', k.createFormGroup('unused'));
  freeze(s);
  assert.throws(() => k.removeDeformer(s, 'turn'), code('REFERENCE'));
  assert.throws(() => k.removeGlue(s, 'seam'), code('REFERENCE'));
  const next = freeze(k.removeDeformer(s, 'turn', { cascade: true }));
  assert.deepEqual(next.deformers.parents, { mesh: 'warp' });
  const child = next.deformers.deformers.find(d => d.id === 'child')!;
  assert.equal(child.parent, 'warp');
  assert.ok(!('mirror' in child));
  assert.deepEqual(next.forms.get('drives')!.poses.on, { seam: { glueIntensity: 1 } });
  assert.equal(next.forms.get('unused'), s.forms.get('unused'));
  assert.deepEqual(k.removeGlue(next, 'seam', { cascade: true }).forms.get('drives')!.poses.on, {});
  assert.deepEqual(k.removeDeformer(next, 'warp', { cascade: true }).deformers.parents, {});
  assert.equal(s.deformers.deformers[2].parent, 'turn');
});

test('v2 removal cascades to the deleted owner and leaves its pose siblings intact', () => {
  const grid = { source: 'move', axes: [axis('x')], keyforms: { 0: 'rest', 1: 'on' } };
  const s: ObjectSnapshot = { ...rig(),
    parameters: { version: 2, kind: 'parameters', parameters: [{ ...spec('x'), kind: 'ordinary' }],
      objects: { turn: { grid }, seam: { grid }, mesh: { grid } } },
    forms: new Map([['move', k.createFormGroup('move', { on: {
      turn: { rotation: { angle: 30 } }, seam: { glueIntensity: 1 }, mesh: meshPose,
    } })]]),
  };
  s.deformers = { ...s.deformers, deformers: [turn], glues: [glue] };
  freeze(s);
  assert.throws(() => k.removeGlue(s, 'seam'), code('REFERENCE'));
  const next = k.removeDeformer(k.removeGlue(s, 'seam', { cascade: true }), 'turn', { cascade: true });
  assert.deepEqual(next.parameters.objects, { mesh: { grid } });
  assert.deepEqual(next.forms.get('move')!.poses.on, { mesh: meshPose });
  assert.ok(s.parameters.objects.turn.grid);
});

function parentRig(): ObjectSnapshot {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp, { ...turn, baseAngle: 23 }], parents: { mesh: 'warp' } };
  drive(s, table('parents'), { on: { warp: bend, turn: { rotation: { origin: [6, 5], angle: 35, scale: 1.2, reflectX: true } } } });
  drive(s, table('child'), { on: { mesh: meshPose } });
  s.forms.set('other', k.createFormGroup('other'));
  return s;
}
test('reparent round-trips mesh vertices between curved and reflected parents and the canvas', () => {
  const s = freeze(parentRig()), params = { x: 1 };
  const next = freeze(k.reparent(s, 'mesh', 'turn', { params }));
  const back = k.reparent(next, 'mesh', 'warp', { params });
  close(vertices(next), vertices(s));
  close(vertices(back), vertices(s));
  assert.equal(next.forms.get('parents'), s.forms.get('parents'));
  assert.equal(next.forms.get('other'), s.forms.get('other'));
  assert.notEqual(next.forms.get('child'), s.forms.get('child'));
  const free = k.reparent(next, 'mesh', null, { params });
  assert.ok(!Object.hasOwn(free.deformers.parents!, 'mesh'));
  close(vertices(free), vertices(s));
  assert.equal(k.reparent(s, 'mesh', 'turn').forms.get('child'), s.forms.get('child'));
  assert.equal(k.reparent(s, 'mesh', 'turn', { params, preserveWorld: false }).forms, s.forms);
  assert.throws(() => k.reparent(s, 'warp', 'warp'), code('CYCLE'));
  assert.throws(() => k.reparent(s, 'mesh', 'unknown'), code('REFERENCE'));
});

test('v2 interpolates a child Warp from its posed controls at rest and in motion, keeping v1 continuous', () => {
  const s = rig();
  s.layers[0].bbox = bbox;
  s.deformers.deformers.push(warp, { ...warp, id: 'inner', divisions: [1, 1], parent: 'warp' });
  s.deformers.parents = { mesh: 'inner' };
  const curve = grid(2, 2, (u, v) => [16 * u + (u === .5 && v === .5 ? 3 : 0), 16 * v]);
  const coarse = grid(1, 1, (u, v) => [16 * u, 16 * v + 1]);
  drive(s, table('outer'), { on: { warp: { points: curve.points } } });
  drive(s, table('inner', 'y'), { on: { inner: { points: coarse.points } } });
  drive(s, table('detail', 'z'), { on: { mesh: grid(2, 2, (u, v) => [16 * u, 16 * v]) } });
  const v2 = freeze(s);
  const legacy: LegacySnapshot = { ...s,
    deformers: { ...s.deformers, deformers: [
      { id: 'warp', parent: null, kind: 'warp', bbox }, { id: 'inner', parent: 'warp', kind: 'warp', bbox },
    ] },
    forms: new Map(s.forms).set('outer', k.createFormGroup('outer', { on: { warp: curve } }))
      .set('inner', k.createFormGroup('inner', { on: { inner: coarse } })),
    parameters: { version: 1, kind: 'parameters',
      parameters: ['x', 'y', 'z'].map(id => ({ id, min: 0, max: 1, default: 0 })),
      bindings: [['outer', 'x'], ['inner', 'y'], ['detail', 'z']].map(([id, param]) =>
        ({ id, mode: 'primary', ...table(id, param) })),
    },
  };
  const center = (model: StepSnapshot, y: number) => {
    const params = { x: 1, y, z: 0 };
    const geometry = rigGeometry(model, params);
    const point = geometry.point('mesh', [8, 8]);
    close(geometry.parentSpace('mesh').inverse(point), [8, 8]);
    close(vertices(model, params).slice(8, 10), point);
    return point;
  };
  close(center(legacy, 0), [11, 8]);
  close(center(v2, 0), [8, 8]);
  close(center(v2, .5), [8, 8.5]);
  close(center(v2, 1), [8, 9]);
  // One Studio process may alternate between projects with identical object IDs.
  const display = (model: StepSnapshot) => {
    const decoded = k.readDisplayModel({ ...model, forms: Object.fromEntries(model.forms) });
    return k.createPaintEvaluator({ ...model, ...decoded });
  };
  assert.throws(() => display({ ...legacy, deformers: v2.deformers }), /divisions/);
  assert.throws(() => display({ ...v2, deformers: legacy.deformers }), /divisions/);
  const previous = display(legacy), current = display(v2), reopened = display(legacy);
  for (const [reader, x] of [[previous, 11], [current, 8], [reopened, 11]] as const) {
    close(reader.evaluate({ x: 1 }).drawables[0].positions.slice(8, 10), [x, 8]);
  }
  const params = { x: 1, y: .5, z: 1 };
  const world = grid(2, 2, (u, v) => [16 * u - 1, 16 * v + 2]);
  const edited = k.setNodePoseWorld(v2, 'detail', 'on', 'mesh', world, { params });
  close(vertices(edited, params), world.points!.flat());
  assert.deepEqual(edited.forms.get('inner')!.poses.on.inner, { points: coarse.points });
  // A denser cage is an authored choice. Its middle control follows the parent
  // even at the implicit rest key.
  const revised = k.setNodePose(v2.forms.get('inner')!, 'on', 'inner', controls(2, 2, (u, v) => [16 * u, 16 * v + 1]));
  const dense: ObjectSnapshot = { ...v2, deformers: { ...v2.deformers, deformers: [warp, { ...warp, id: 'inner', parent: 'warp' }] },
    forms: new Map(v2.forms).set('inner', revised) };
  close(center(dense, 0), [11, 8]);
  close(center(dense, 1), [10.625, 9]);
});

test('a legacy snapshot can be read but cannot be inherited, edited or saved as a production model', async t => {
  const root = await mkdtemp(join(tmpdir(), 'read-only-model-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const current = rig();
  const legacy: LegacySnapshot = { ...current, deformers: { ...current.deformers, deformers: [] }, parameters: {
    version: 1, kind: 'parameters', parameters: [], bindings: [],
  } };
  await installLegacyFixture(root, '.', legacy);
  const file = join(root, 'parameters.json');
  const original = await readFile(file);
  const loaded = await loadStepSnapshot(root, '.', legacy.layers);
  assert.deepEqual(loaded.parameters, legacy.parameters);
  await assert.rejects(loadAuthoringSnapshot(root, '.', legacy.layers, { allowEmpty: true }), /v1/);
  // @ts-expect-error The runtime boundary must also hold for untyped callers.
  await assert.rejects(inheritStepSnapshot(root, '.', legacy), /v1/);
  // @ts-expect-error A v1 snapshot cannot enter the v2 writer.
  await assert.rejects(saveStepSnapshot(root, '.', legacy), /v1/);
  assert.deepEqual(await readFile(file), original);
  assert.throws(() => k.validateParameters({ ...current.parameters, bindings: [] }), code('UNKNOWN_FIELD'));
  assert.throws(() => k.validateParameters({ ...legacy.parameters, objects: {} }), code('UNKNOWN_FIELD'));
  for (const version of [undefined, '2', 3]) {
    assert.throws(() => k.validateParameters({ ...current.parameters, version }), code('VERSION'));
  }
});

test('world-space authoring inverts nested Warps and Rotations and preserves appearance', () => {
  for (const parent of ['warp', 'turn']) {
    const s = parentRig(), params = { x: 1 };
    s.deformers.parents = { mesh: parent };
    s.deformers.deformers = parent === 'warp' ? [{ ...warp, parent: 'turn' }, turn] : [warp, { ...turn, parent: 'warp' }];
    const desired = { ...meshPose, points: [3, 3, 6, 3, 8, 4, 3, 7, 6, 8, 9, 7], opacity: .4 };
    const next = k.setNodePoseWorld(freeze(s), 'child', 'on', 'mesh', freeze(desired), { params });
    close(vertices(next), desired.points);
    assert.equal(next.forms.get('parents'), s.forms.get('parents'));
    assert.equal(next.forms.get('child')!.poses.on.mesh.opacity, .4);
  }
});

test('rotation origins, tangents, scale and reflection survive reparenting a deformer', () => {
  const s = parentRig(), params = { x: 1 };
  const dial = { ...turn, id: 'dial', parent: 'warp', baseAngle: 42 };
  s.deformers.deformers.push(dial);
  s.deformers.parents = { mesh: 'dial' };
  drive(s, table('dialPose'), { on: { dial: { rotation: { translate: [1, 2], angle: 12, scale: 2, reflectY: true } } } });
  const next = k.reparent(freeze(s), 'dial', 'turn', { params });
  close(vertices(next), vertices(s));
  const r = { origin: [7, 8] as Vec2, angle: 50, scale: 0.8, reflectX: true };
  const canvas = k.reparent(s, 'dial', null, { preserveWorld: false });
  const expected = k.setNodePoseWorld(canvas, 'dialPose', 'on', 'dial', r);
  for (const snap of [s, next]) {
    const solved = k.setNodePoseWorld(snap, 'dialPose', 'on', 'dial', { rotation: r, opacity: 1 }, { params });
    close(vertices(solved), vertices(expected));
  }
});

test('parameter and tracking edits validate whole documents, including every reference type', () => {
  const s = rig(), b = table('look'), extra = spec('extra');
  drive(s, b, { on: { mesh: { visible: true } } });
  s.physics = k.setPhysicsGroup(freeze(emptyPhysics), freeze(physical), s.parameters);
  s.vtube = k.setVTubeParameterSetting(freeze({ ParameterSettings: [] }), freeze(setting), { parameterDoc: s.parameters });
  freeze(s);
  assert.throws(() => k.defineParameter(s.parameters, spec('x')), code('DUPLICATE'));
  const doc = freeze(k.defineParameter(s.parameters, freeze(extra)));
  assert.equal(k.removeParameter(freeze({ ...s, parameters: doc }), 'extra').parameters.parameters.length, 3);
  assert.throws(() => k.updateParameterRange(doc, 'x', { max: .5 }), code('RANGE'));
  assert.equal(k.updateParameterRange(doc, 'x', { repeat: true, name: 'Repeat' }).parameters[0].name, 'Repeat');
  for (const id of ['x', 'y', 'z']) assert.throws(() => k.removeParameter(s, id), code('REFERENCE'));
  const bound = structuredClone(doc);
  bound.parameters.push({ ...spec('shade'), kind: 'blend_shape' });
  bound.objects.mesh.blendShapes = { shade: { source: 'look', deltas: [{ value: 1, pose: 'on' }],
    constraints: [{ parameterId: 'extra', keys: [0, 1], weights: [0, 1] }] } };
  assert.throws(() => k.updateParameterRange(bound, 'extra', { max: .5 }), code('RANGE'));
  assert.throws(() => k.removeParameter({ ...s, parameters: bound }, 'extra'), code('REFERENCE'));
  assert.throws(() => k.removeParameter({ ...s, parameters: bound }, 'shade'), code('REFERENCE'));
  bound.objects.mesh.grid!.source = 'missing';
  assert.throws(() => k.validateParameters(bound, { formGroups: s.forms }), code('REFERENCE'));
  assert.equal(k.setPhysicsGroup(s.physics!, { ...physical, name: 'new' }).groups[0].name, 'new');
  assert.deepEqual(k.removePhysicsGroup(s.physics!, physical.id).groups, []);
  assert.throws(() => k.setPhysicsGroup(s.physics!, { ...physical, vertices: [] }), code('LENGTH'));
  assert.equal(k.setVTubeParameterSetting(s.vtube!, { ...setting, Name: 'new' }, { index: 0 }).ParameterSettings.length, 1);
  assert.throws(() => k.setVTubeParameterSetting(s.vtube!, setting, { index: -1 }), code('RANGE'));
  assert.throws(() => k.setVTubeParameterSetting(s.vtube!, { ...setting, OutputLive2D: 'missing' }, { parameterDoc: doc }), code('REFERENCE'));
  assert.deepEqual(k.removeVTubeParameterSetting(s.vtube!, 0).ParameterSettings, []);
  assert.throws(() => k.removeVTubeParameterSetting(s.vtube!, 1), code('RANGE'));
});

function cartesian(dimensions: number) {
  const s = rig(), axes = ['x', 'y', 'z'].slice(0, dimensions).map(axis);
  const keys: Record<string, string> = {}, poses: FormGroupDocument['poses'] = {};
  s.deformers.deformers = [turn];
  s.deformers.parents = { mesh: 'turn' };
  for (let i = 0; i < 2 ** dimensions; i++) {
    const name = 'p' + i;
    keys[axes.map((_, j) => (i >> j) & 1).join(',')] = i === 0 ? 'rest' : name;
    if (i === 0) continue;
    poses[name] = { mesh: { ...grid(i % 2 + 1, 2, (u, v) => [2 + u * 6, 2 + v * 6 + i * u]),
      drawOrder: 200 + i * i, multiplyColor: [.75, i / 10, 1], screenColor: [0, .02 * i, 0], opacity: .6 },
      turn: { rotation: { angle: i * 7, translate: [i, .25], scale: 1 + .05 * i } } };
  }
  drive(s, { source: 'motion', axes, keyforms: keys }, poses);
  s.forms.set('spare', k.createFormGroup('spare'));
  return s;
}
function sameCurve(a: StepSnapshot, b: StepSnapshot) {
  const first = k.createRigEvaluator(a), second = k.createRigEvaluator(b);
  for (const x of [0, .125, .25, .39, .5, .89, 1]) for (const y of [0, .25, .61, 1]) for (const z of [.1, .8, 1]) {
    const params = { x, y, z }, l = first.evaluate(params).drawables[0], r = second.evaluate(params).drawables[0];
    close(l.positions, r.positions);
    close([l.opacity, l.drawOrder, ...l.multiplyColor, ...l.screenColor], [r.opacity, r.drawOrder, ...r.multiplyColor, ...r.screenColor], 1e-10);
    assert.deepEqual([l.enabled, l.visible], [r.enabled, r.visible]);
  }
}
function insert(s: ObjectSnapshot, id: string, value: number, parameterId = 'x') {
  const next = structuredClone(s);
  editKey(next, id, { op: 'insert_key', parameterId, value });
  return next;
}

test('subdivision preserves evaluated curves on each object axis in 1D, 2D and 3D', () => {
  for (const n of [1, 2, 3]) for (let a = 0; a < n; a++) {
    const s = freeze(cartesian(n));
    const parameterId = ['x', 'y', 'z'][a];
    const mid = structuredClone(s);
    for (const id of ['mesh', 'turn']) {
      editKey(mid, id, { op: 'insert_key', parameterId, value: .25 });
      const b = mid.parameters.objects[id].grid!;
      assert.deepEqual(b.axes[a].keys, [0, .25, 1]);
      assert.equal(Object.keys(b.keyforms).length, 3 * 2 ** (n - 1));
    }
    sameCurve(s, mid);
    for (const id of ['mesh', 'turn']) editKey(mid, id, { op: 'remove_key', parameterId, value: .25 });
    assert.deepEqual(mid.parameters, s.parameters);
    sameCurve(s, mid);
  }
});

test('subdivision uses held keys, rejects invalid slices and preserves shared forms', () => {
  const s = cartesian(1);
  s.parameters.objects.mesh.grid!.axes[0].interpolation = 'step';
  s.forms.get('motion')!.poses.p1.mesh.visible = false;
  freeze(s);
  const mid = insert(s, 'mesh', .25);
  const held = mid.parameters.objects.mesh.grid!.keyforms['1'];
  assert.notEqual(held, 'rest');
  assert.deepEqual(mid.forms.get('motion')!.poses[held], {});
  sameCurve(s, mid);
  for (const v of [-1, 2, NaN]) assert.throws(() => insert(s, 'mesh', v), code('RANGE'));
  assert.throws(() => insert(s, 'mesh', 1), code('DUPLICATE'));
  assert.throws(() => insert(s, 'mesh', .5, 'unknown'), /unknown/);
  editKey(mid, 'mesh', { op: 'remove_key', parameterId: 'x', value: 1 });
  assert.ok(mid.forms.get('motion')!.poses.p1.turn);
  editKey(mid, 'mesh', { op: 'remove_key', parameterId: 'x', value: .25 });
  editKey(mid, 'mesh', { op: 'remove_key', parameterId: 'x', value: 0 });
  assert.throws(() => k.validateParameters(mid.parameters), code('LENGTH'));
  const linear = cartesian(1);
  linear.forms.get('motion')!.poses.p1.mesh.visible = false;
  assert.throws(() => insert(linear, 'mesh', .25), code('INTERPOLATION'));
});

test('axis expansion preserves default coordinates and leaves other owners unchanged', () => {
  const s = cartesian(1);
  s.parameters.parameters[1].default = .5;
  freeze(s);
  const expanded = structuredClone(s);
  expandAxis(expanded, 'mesh', { parameterId: 'y', keys: [0, .5, 1] });
  const b = expanded.parameters.objects.mesh.grid!;
  assert.deepEqual(b.keyforms, { '0,0': 'rest', '1,0': 'p1', '0,1': 'rest', '1,1': 'p1', '0,2': 'rest', '1,2': 'p1' });
  assert.deepEqual(expanded.parameters.objects.turn, s.parameters.objects.turn);
  sameCurve(s, expanded);
  const duplicate = structuredClone(s);
  expandAxis(duplicate, 'mesh', axis('x'));
  assert.throws(() => k.validateParameters(duplicate.parameters), code('DUPLICATE'));
  assert.throws(() => expandAxis(structuredClone(s), 'mesh', axis('unknown')), /unknown/);
  assert.throws(() => expandAxis(structuredClone(s), 'mesh', axis('y')), /y/);
  b.keyforms['0,0'] = 'p1';
  k.validateParameters(expanded.parameters);
  editKey(expanded, 'mesh', { op: 'remove_key', parameterId: 'y', value: .5 });
  assert.throws(() => k.validateParameters(expanded.parameters), code('DEFAULT'));
});

test('step files inherit upstream forms by reference and round-trip optional documents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'deformer-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = rig();
  drive(s, table('face'), { on: { mesh: { opacity: .5 } } });
  await saveStepSnapshot(root, 'step01', freeze(s));
  const face = join(root, 'step01/forms/face.json');
  const stamp = (await stat(face, { bigint: true })).mtimeNs, bytes = await readFile(face);
  const upstream = await loadAuthoringSnapshot(root, join(root, 'step01'), s.layers);
  assert.deepEqual(upstream.canvas, [8, 8]);
  assert.deepEqual((await readdir(join(root, 'step01'))).sort(), ['deformers.json', 'forms', 'parameters.json']);
  const source = 'step01/forms/face.json', hair = 'forms/hair.json';
  const inherited = await inheritStepSnapshot(root, join(root, 'step01'), freeze(upstream));
  assert.deepEqual([...inherited.forms.keys()], [source]);
  assert.equal(upstream.parameters.objects.mesh.grid!.source, 'face');
  const both = structuredClone(inherited);
  addShape(both, 'mesh', 'y', 'hair', { drawOrder: 22 });
  both.parameters.objects.mesh.blendShapes!.y.source = hair;
  both.forms.set(hair, both.forms.get('hair')!);
  both.forms.delete('hair');
  await saveStepSnapshot(root, 'step02', freeze(both));
  const loaded = await loadAuthoringSnapshot(root, 'step02', s.layers, { canvas: [20, 30] });
  assert.deepEqual(loaded.canvas, [20, 30]);
  assert.deepEqual([...loaded.forms.keys()], [source, hair]);
  assert.deepEqual(await readdir(join(root, 'step02/forms')), ['hair.json']);
  assert.equal(loaded.physics, undefined);
  assert.equal(loaded.vtube, undefined);
  assert.deepEqual(vertices(loaded), vertices(both));
  const tampered = { ...loaded, forms: new Map(loaded.forms).set(source, k.setNodePose(loaded.forms.get(source)!, 'on', 'mesh', { opacity: .4 })) };
  await assert.rejects(saveStepSnapshot(root, 'rejected', tampered), code('POLICY'));
  await assert.rejects(stat(join(root, 'rejected')), { code: 'ENOENT' });
  await assert.rejects(saveStepSnapshot(root, 'invalid', { ...loaded, vtube: { ParameterSettings: [{ ...setting, OutputLive2D: 'unknown' }] } }), code('REFERENCE'));
  await assert.rejects(stat(join(root, 'invalid')), { code: 'ENOENT' });
  const extras = freeze({ ...loaded, physics: k.setPhysicsGroup(emptyPhysics, physical), vtube: { ParameterSettings: [setting] } });
  await saveStepSnapshot(root, 'step02', extras);
  const saved = await loadAuthoringSnapshot(root, 'step02', s.layers);
  const moved = 'step02/forms/hair.json';
  await saveStepSnapshot(root, 'step03', await inheritStepSnapshot(root, 'step02', saved));
  const child = await loadAuthoringSnapshot(root, 'step03', s.layers);
  assert.deepEqual([...child.forms.keys()], [source, moved]);
  assert.equal(child.parameters.version, 2);
  assert.equal(child.parameters.objects.mesh.grid!.source, source);
  assert.equal(child.parameters.objects.mesh.blendShapes!.y.source, moved);
  assert.deepEqual(child.vtube, extras.vtube);
  assert.deepEqual(child.physics, extras.physics);
  assert.deepEqual((await readdir(join(root, 'step03'))).sort(), ['deformers.json', 'parameters.json', 'physics.json', 'vtube.json']);
  await saveStepSnapshot(root, 'step03', { ...child, physics: undefined, vtube: undefined });
  assert.deepEqual((await readdir(join(root, 'step03'))).sort(), ['deformers.json', 'parameters.json']);
  assert.equal((await stat(face, { bigint: true })).mtimeNs, stamp);
  assert.deepEqual(await readFile(face), bytes);
});

test('independent stages retain original owners and accumulate optional tables across multiple boundaries', async t => {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-chain-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const chain = defineSnapshotChain('models', [
    { id: 'start/rig' },
    { id: 'mapping', writes: ['vtube'] },
    { id: 'motion', writes: ['physics'], artwork: 'edited.kra' },
    { id: 'final' },
  ]);
  const s = rig();
  drive(s, table('pose'), { on: { mesh: { opacity: .5 } } });
  const first = chain.stage('start/rig'), mapping = chain.stage('mapping'), motion = chain.stage('motion');
  await assert.rejects(openSnapshotStage(root, mapping, s), /deformers.json/);
  await saveStepSnapshot(root, '.', s);
  const second = await openSnapshotStage(root, mapping, s);
  const preview = await second.seed(second.base);
  assert.equal(preview.vtube, undefined);
  await assert.rejects(snapshotFiles(root, mapping, true), /vtube.json/);
  const mapped = { ...second.base, vtube: { ParameterSettings: [setting] } };
  await second.seed(mapped);
  await snapshotFiles(root, mapping, true);
  const third = await openSnapshotStage(root, motion, s);
  const draft = third.base;
  addShape(draft, 'mesh', 'y', 'sway', { opacity: .8 });
  draft.physics = emptyPhysics;
  const pose = 'pose';
  draft.parameters.parameters[0].max = 2;
  const invalid = structuredClone(draft);
  invalid.parameters.objects.mesh.blendShapes!.y.source = 'unknown';
  await assert.rejects(third.seed(invalid), code('REFERENCE'));
  await third.seed(draft);
  await assert.rejects(snapshotFiles(root, motion, true), /edited.kra/);
  await writeFile(join(root, motion.artwork!), 'artwork');
  const motionSnapshot = await third.seed(draft);
  await unlink(join(root, STEP_FILES.deformers));
  assert.deepEqual(await third.seed(draft), motionSnapshot);
  const last = chain.stage('final');
  const fourth = await openSnapshotStage(root, last, s);
  const saved = await fourth.seed(fourth.base);
  assert.deepEqual([...saved.forms.keys()], [pose, 'sway']);
  assert.deepEqual(saved.vtube, mapped.vtube);
  assert.deepEqual(saved.physics, motionSnapshot.physics);
  assert.deepEqual(await readdir(join(root, 'forms')), ['pose.json', 'sway.json']);
  assert.equal(saved.parameters.parameters[0].max, 2);
  assert.equal((await readdir(root)).includes('models'), false);
  assert.ok((await snapshotFiles(root, last, true)).includes(join(root, motion.artwork!)));
  await unlink(join(root, 'vtube.json'));
  await assert.rejects(openSnapshotStage(root, last, s), /vtube.json/);
});

test('v2 shared sources keep object ownership across two handoffs and reload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rig-owners-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const grid = { source: 'pose', axes: [axis('x')], keyforms: { 0: 'rest', 1: 'on' } };
  const shape = { source: 'forms/pose.json', deltas: [{ value: 1, pose: 'lift' }] };
  const s: ObjectSnapshot = { ...rig(),
    parameters: { version: 2, kind: 'parameters', parameters: [
      { ...spec('x'), kind: 'ordinary' }, { ...spec('z'), kind: 'blend_shape' },
    ], objects: { turn: { grid }, mesh: { grid, blendShapes: { z: shape } } } },
    forms: new Map([['pose', k.createFormGroup('pose', {
      on: { turn: { rotation: { angle: 15 } }, mesh: meshPose },
      lift: { mesh: { opacity: 0.6 }, turn: { rotation: { angle: 80 } } },
    })]]),
  };
  s.deformers = { ...s.deformers, deformers: [turn], parents: { mesh: 'turn' } };
  await saveStepSnapshot(root, 'start', freeze(s));
  const next = await inheritStepSnapshot(root, 'start', s);
  assert.equal(grid.source, 'pose');
  await saveStepSnapshot(root, 'mid', next);
  await saveStepSnapshot(root, 'end', await inheritStepSnapshot(root, 'mid', next));
  const loaded = await loadAuthoringSnapshot(root, 'end', s.layers, { canvas: s.canvas });
  assert.equal(loaded.parameters.version, 2);
  assert.deepEqual([...loaded.forms.keys()], ['start/forms/pose.json']);
  const { mesh, turn: parent } = loaded.parameters.objects;
  assert.equal(mesh.blendShapes!.z.source, mesh.grid!.source);
  assert.equal(parent.grid!.source, mesh.grid!.source);
  assert.notEqual(parent.grid, mesh.grid);
  assert.deepEqual(k.evaluateRig(loaded, { x: 1, z: 1 }), k.evaluateRig(s, { x: 1, z: 1 }));
});

test('source aliases share an on-disk document and conflicting writes are rejected before mkdir', async t => {
  const root = await mkdtemp(join(tmpdir(), 'deformer-alias-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = rig(), group = k.createFormGroup('g', { on: {} });
  s.deformers.deformers.push(warp, turn);
  s.parameters.objects = { warp: { grid: table('g') }, turn: { grid: table('forms/g.json') } };
  s.forms = new Map([['g', group], ['forms/g.json', group]]);
  await saveStepSnapshot(root, 'step', s);
  const result = await loadAuthoringSnapshot(root, 'step', []);
  assert.deepEqual(result.canvas, [1, 1]);
  assert.equal(result.forms.get('g'), result.forms.get('forms/g.json'));
  const inherited = await inheritStepSnapshot(root, 'step', result);
  assert.deepEqual([...inherited.forms.keys()], ['step/forms/g.json']);
  assert.deepEqual(Object.values(inherited.parameters.objects).map(o => o.grid!.source),
    ['step/forms/g.json', 'step/forms/g.json']);
  await assert.rejects(inheritStepSnapshot(root, '../step', result), code('PATH'));
  const conflict = new Map(s.forms).set('forms/g.json', k.createFormGroup('other', { on: {} }));
  await assert.rejects(saveStepSnapshot(root, 'bad', { ...s, forms: conflict }), code('POLICY'));
  await assert.rejects(stat(join(root, 'bad')), { code: 'ENOENT' });
});

test('load and save reject traversal, linked ancestors, linked files and special file types', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'deformer-path-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'task'), outside = join(dir, 'outside');
  await mkdir(root);
  await mkdir(outside);
  const s = rig();
  drive(s, table('face'), { on: { mesh: { opacity: .2 } } });
  await saveStepSnapshot(root, 'safe', s);
  // Directory junctions exercise the same path guard without Windows symlink privileges.
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const bad of ['../outside', outside, 'linked/missing/step']) {
    await assert.rejects(saveStepSnapshot(root, bad, s), code('PATH'));
    await assert.rejects(loadAuthoringSnapshot(root, bad, s.layers), code('PATH'));
  }
  assert.deepEqual(await readdir(outside), []);
  await t.test('load and save reject symlinked required and optional files', {
    skip: process.platform === 'win32' && process.env.ASTRA_TEST_REQUIRE_FILE_SYMLINK !== '1'
      ? 'Windows file symlinks require privileges; covered on Unix and in strict Windows CI.' : false,
  }, async () => {
    await saveStepSnapshot(root, 'file-links', s);
    const formFile = join(root, 'file-links/forms/face.json');
    await unlink(formFile);
    await symlink(join(outside, 'missing'), formFile);
    await assert.rejects(loadAuthoringSnapshot(root, 'file-links', s.layers), code('PATH'));
    await assert.rejects(saveStepSnapshot(root, 'file-links', s), code('PATH'));
    await unlink(formFile);
    await saveStepSnapshot(root, 'file-links', s);
    const optional = join(root, 'file-links', STEP_FILES.physics);
    await symlink(formFile, optional);
    await assert.rejects(loadAuthoringSnapshot(root, 'file-links', s.layers), code('PATH'));
    await assert.rejects(saveStepSnapshot(root, 'file-links', s), code('PATH'));
  });
  const optional = join(root, 'safe', STEP_FILES.physics);
  await mkdir(optional);
  await assert.rejects(loadAuthoringSnapshot(root, 'safe', s.layers), code('PATH'));
  await assert.rejects(saveStepSnapshot(root, 'safe', s), code('PATH'));
  const invalid = structuredClone(s);
  invalid.parameters.objects.mesh.grid!.source = '../outside/forms/a.json';
  await assert.rejects(saveStepSnapshot(root, 'invalid', invalid), code('SOURCE'));
  await writeFile(join(root, 'safe/parameters.json'), JSON.stringify(invalid.parameters));
  await rm(optional, { recursive: true });
  await assert.rejects(loadAuthoringSnapshot(root, 'safe', s.layers), code('SOURCE'));
  const extra = { ...s, forms: new Map(s.forms).set('../outside/forms/unused.json', k.createFormGroup('unused')) };
  await assert.rejects(saveStepSnapshot(root, 'invalid', extra), code('PATH'));
  await assert.rejects(stat(join(root, 'invalid')), { code: 'ENOENT' });
});

test('the complete browser entry graph resolves to local ESM, and Node persistence remains separate', async () => {
  const seen = new Set<string>();
  async function visit(url: URL) {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const js = await readFile(url, 'utf8');
    const imports = /\b(?:from\s*|import\s*(?:\(\s*)?)['"]([^'"]+)['"]/g;
    for (const [, specifier] of js.matchAll(imports)) {
      if (specifier === 'three') continue;
      assert.ok(specifier.startsWith('./') && specifier.endsWith('.js'), specifier);
      await visit(new URL(specifier, url));
    }
  }
  const directory = new URL('../deformer/', import.meta.url);
  for (const entry of ['index.js', 'render.js', 'preview-frame.js', 'shadow-visibility.js']) await visit(new URL(entry, directory));
  assert.deepEqual([...seen].sort(), deformerBrowserModules.map(name => new URL(name, directory).href).sort());
  assert.ok(!('loadStepSnapshot' in k));
});

test('reparent preserves intermediate geometry with a weighted rest contribution', () => {
  for (const x of [.25, .6, .875]) {
    const s = freeze(parentRig());
    const next = k.reparent(s, 'mesh', 'turn', { params: { x } });
    close(vertices(next, { x }), vertices(s, { x }));
    const rotation = parentRig();
    const dial = { ...turn, id: 'dial', parent: 'warp' };
    rotation.deformers.deformers.push(dial);
    rotation.deformers.parents = { mesh: 'dial' };
    drive(rotation, table('dial'), { on: { dial: { rotation: { translate: [1, 2], angle: 25, scale: .8 } } } });
    const repaired = k.reparent(freeze(rotation), 'dial', 'turn', { params: { x } });
    close(vertices(repaired, { x }), vertices(rotation, { x }));
  }
  const implicit = parentRig();
  delete implicit.parameters.objects.mesh;
  implicit.forms.delete('child');
  assert.throws(() => k.reparent(freeze(implicit), 'mesh', null, { params: { x: 1 } }), code('REPRESENTATION'));
});

test('a posed child Warp can move between a Rotation and a Warp without moving its mesh', () => {
  const s = parentRig();
  const child = { ...warp, id: 'childWarp', parent: 'warp' };
  s.layers[0].bbox = bbox;
  s.deformers.deformers.push(child);
  s.deformers.parents = { mesh: child.id };
  delete s.parameters.objects.mesh;
  drive(s, table('child'), { on: { childWarp: controls(2, 2, (u, v) => [16 * u, 16 * v]) } });
  const next = k.reparent(freeze(s), child.id, 'turn', { params: { x: 1 } });
  assert.equal(next.deformers.deformers.at(-1)!.parent, 'turn');
  close(vertices(next), vertices(s));
  const back = k.reparent(next, child.id, 'warp', { params: { x: 1 } });
  close(vertices(back), vertices(s));
});

test('Warp subdivision preserves interior knots and a held reflection', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [{ ...warp, divisions: [6, 2] }, { ...turn, parent: 'warp' }], parents: { mesh: 'turn' } };
  const b = table('curve');
  b.keyforms = { 0: 'left', 1: 'right' };
  drive(s, b, {
    left: { warp: controls(6, 2, (u, v) => [16 * u, 16 * v + (v === .5 ? 4 * (1 - Math.abs(2 * u - 1)) : 0)]),
      turn: { rotation: { reflectX: true } } },
    right: { warp: controls(6, 2, (u, v) => [16 * u + 1, 16 * v + (v === .5 ? 2 * Math.min(3*u, 1, 3 - 3*u) : 0)]),
      turn: { rotation: { reflectX: false } } },
  });
  const next = insert(freeze(s), 'warp', .25);
  editKey(next, 'turn', { op: 'insert_key', parameterId: 'x', value: .25 });
  const keys = next.parameters.objects, poses = next.forms.get('curve')!.poses;
  assert.equal(poses[keys.warp.grid!.keyforms['1']].warp.points!.flat().length, 42);
  assert.equal(poses[keys.turn.grid!.keyforms['1']].turn.rotation!.reflectX, true);
  sameCurve(s, next);
});

test('axis activation and BlendShape visibility cannot silently change a frame', () => {
  const s = cartesian(1);
  assert.throws(() => expandAxis(s, 'mesh', { parameterId: 'y', keys: [.5, 1] }), /y/);
  const b = s.parameters.objects.mesh.grid!;
  b.axes[0].keys = [0, .5];
  assert.throws(() => insert(s, 'mesh', .75), code('INTERPOLATION'));
  b.axes[0].outOfRange = 'clamp';
  sameCurve(s, insert(s, 'mesh', .75));
  const hidden = rig();
  addShape(hidden, 'mesh', 'y', 'blink', { visible: false });
  assert.throws(() => k.validateParameters(hidden.parameters, { formGroups: hidden.forms }), code('BLEND_CHANNEL'));
});

test('world authoring inverts a Warp with an additive correction at interior and exterior coordinates', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [{ ...warp, divisions: [6, 2] }], parents: { mesh: 'warp' } };
  drive(s, table('coarse'), { on: { warp: controls(6, 2, (u, v) => [16 * u, 16 * v + 3 * (1 - Math.abs(2 * u - 1))]) } });
  addShape(s, 'warp', 'y', 'fine', controls(6, 2, (u, v) => [16 * u + v, 16 * v - 2 * Math.min(3*u, 1, 3 - 3*u)]));
  drive(s, table('meshPose', 'z'), { on: { mesh: meshPose } });
  const world = { cols: 2, rows: 1, points: [3, -8, 6, -9, 9, -7, 3, 9, 6, 9, 9, 9] };
  const params = { x: .7, y: .45, z: 1 };
  const next = k.setNodePoseWorld(freeze(s), 'meshPose', 'on', 'mesh', world, { params });
  close(vertices(next, params), world.points);
});

test('Warp inversion handles steep bends and unreachable Rotation scale throws RANGE', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [{ ...warp, divisions: [3, 1] }], parents: { mesh: 'warp' } };
  // A steep monotonic piecewise-linear bend plus a shape on the same lattice.
  drive(s, table('coarse'), { on: { warp: controls(3, 1, (u, v) => [u * 15, v * 16]) } });
  addShape(s, 'warp', 'y', 'fine', controls(3, 1, (u, v) => {
    const x = u <= 1 / 3 ? u : u <= 2 / 3 ? 1 / 3 + (u - 1 / 3) * 10 : 11 / 3 + (u - 2 / 3);
    return [x + u, v * 16];
  }));
  drive(s, table('meshPose', 'z'), { on: { mesh: meshPose } });
  const world = { cols: 1, rows: 1, points: [1.2, 2, 2.4, 2, 1.2, 10, 2.4, 10] };
  const params = { x: 1, y: 1, z: 1 };
  const next = k.setNodePoseWorld(freeze(s), 'meshPose', 'on', 'mesh', world, { params });
  close(vertices(next, params), world.points, 1e-5);

  // Unreachable local Rotation scale (> 100) must fail with RANGE instead of writing an un-evaluable scale
  const rotRig = rig();
  rotRig.deformers = { ...rotRig.deformers, deformers: [turn, { ...turn, id: 'child', parent: 'turn' }], parents: { mesh: 'child' } };
  drive(rotRig, table('parentScale'), { on: { turn: { rotation: { scale: 0.005 } } } });
  drive(rotRig, table('childPose', 'y'), { on: { child: { rotation: { scale: 1 } } } });
  assert.throws(
    () => k.setNodePoseWorld(freeze(rotRig), 'childPose', 'on', 'child', { rotation: { scale: 1 } }, { params: { x: 1, y: 1 } }),
    code('RANGE'),
  );
});
