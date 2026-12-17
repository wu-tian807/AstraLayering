import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as k from '../deformer/index.js';
import { defineSnapshotChain, openSnapshotStage, snapshotFiles } from '../deformer/snapshot-chain.ts';
import { inheritStepSnapshot, loadStepSnapshot, saveStepSnapshot, STEP_FILES, assertStepPolicy } from '../deformer/snapshot.js';
import type { Bbox, BindingAxis, FormGroupDocument, NodePoseForm, ParameterBinding, PhysicsDocument, PhysicsGroupDef,
  StepSnapshot, VTubeParameterSetting, Vec2 } from '../deformer/index.js';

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
const warp = { id: 'warp', parent: null, kind: 'warp' as const, bbox };
const turn = { id: 'turn', parent: null, kind: 'rotation' as const, pivot: [4, 4] as Vec2 };
const glue = { id: 'seam', meshA: 'mesh', meshB: 'mesh', pairs: [], intensity: 0.2 };
const spec = (id: string) => ({ id, min: 0, max: 1, default: 0 });
const axis = (parameterId: string): BindingAxis => ({ parameterId, keys: [0, 1] });
const binding = (id: string, param = 'x'): ParameterBinding => ({
  id, source: id, mode: 'primary', axes: [axis(param)], keyforms: { 0: 'rest', 1: 'on' },
});
function rig(): StepSnapshot {
  return { canvas: [16, 16], deformers: { version: 3, kind: 'deformer-tree', deformers: [] }, forms: new Map(),
    parameters: { version: 1, kind: 'parameters', parameters: ['x', 'y', 'z'].map(spec), bindings: [] },
    layers: [{ uuid: 'mesh', name: 'mesh', nodeType: 'paintlayer', parentUuid: null, order: 2, visible: true,
      effectiveVisible: true, opacity: 1, effectiveOpacity: 0.75, blendMode: 'normal', alphaInherit: false,
      alphaInheritedFrom: [], bbox: [2, 2, 8, 8] }],
  };
}
function drive(s: StepSnapshot, b: ParameterBinding, poses: FormGroupDocument['poses']) {
  s.parameters.bindings.push(b);
  s.forms.set(b.source, k.createFormGroup(b.id, poses));
}
function grid(cols: number, rows: number, f: (u: number, v: number) => Vec2): NodePoseForm {
  const points: Vec2[] = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) points.push(f(c / cols, r / rows));
  return { cols, rows, points };
}
const meshPose = grid(2, 1, (u, v) => [3 + 6 * u, 2 + 6 * v + u]);
const bend = grid(2, 2, (u, v) => [16 * u + 2 * v * u, 16 * v + 2 * (1 - Math.abs(2 * u - 1))]);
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
  drive(s, binding('drives'), { on: { turn: { rotation: { angle: 30 } }, seam: { glueIntensity: 1 } } });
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

function parentRig(): StepSnapshot {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp, { ...turn, baseAngle: 23 }], parents: { mesh: 'warp' } };
  drive(s, binding('parents'), { on: { warp: bend, turn: { rotation: { origin: [6, 5], angle: 35, scale: 1.2, reflectX: true } } } });
  drive(s, binding('child'), { on: { mesh: meshPose } });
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
  drive(s, binding('dialPose'), { on: { dial: { rotation: { translate: [1, 2], angle: 12, scale: 2, reflectY: true } } } });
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
  const s = rig(), b = binding('look'), extra = spec('extra');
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
  const blend: ParameterBinding = { ...b, mode: 'blend', constraints: [{ parameterId: 'extra', keys: [0, 1], weights: [0, 1] }] };
  const bound = freeze(k.setBinding(doc, blend, { layers: s.layers, formGroups: s.forms, deformerTree: s.deformers }));
  assert.equal(bound.bindings.length, 1);
  assert.throws(() => k.updateParameterRange(bound, 'extra', { max: .5 }), code('RANGE'));
  assert.throws(() => k.removeParameter({ ...s, parameters: bound }, 'extra'), code('REFERENCE'));
  assert.deepEqual(k.removeBinding(bound, b.id).bindings, []);
  assert.throws(() => k.setBinding(doc, { ...b, source: 'missing' }, { formGroups: s.forms }), code('REFERENCE'));
  assert.equal(k.setPhysicsGroup(s.physics!, { ...physical, name: 'new' }).groups[0].name, 'new');
  assert.deepEqual(k.removePhysicsGroup(s.physics!, physical.id).groups, []);
  assert.throws(() => k.setPhysicsGroup(s.physics!, { ...physical, vertices: [] }), code('LENGTH'));
  assert.equal(k.setVTubeParameterSetting(s.vtube!, { ...setting, Name: 'new' }, { index: 0 }).ParameterSettings.length, 1);
  assert.throws(() => k.setVTubeParameterSetting(s.vtube!, setting, { index: -1 }), code('RANGE'));
  assert.throws(() => k.setVTubeParameterSetting(s.vtube!, { ...setting, OutputLive2D: 'missing' }, { parameterDoc: doc }), code('REFERENCE'));
  assert.deepEqual(k.removeVTubeParameterSetting(s.vtube!, 0).ParameterSettings, []);
  assert.throws(() => k.removeVTubeParameterSetting(s.vtube!, 1), code('RANGE'));
});

function cartesian(dimensions: number, blend: boolean) {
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
  const def = { ...binding('motion'), axes, keyforms: keys };
  drive(s, blend ? { ...def, mode: 'blend', baseKeyIndex: 2 ** dimensions - 1 } : def, poses);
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
test('subdivision preserves evaluated curves on each axis in 1D, 2D and 3D, including nonzero blend bases', () => {
  for (const n of [1, 2, 3]) for (const blend of [false, true]) for (let a = 0; a < n; a++) {
    const s = freeze(cartesian(n, blend)), mid = freeze(k.insertKeyform(s, 'motion', a, .25, { posePrefix: 'added' }));
    const b = mid.parameters.bindings[0];
    assert.deepEqual(b.axes[a].keys, [0, .25, 1]);
    assert.equal(Object.keys(b.keyforms).length, 3 * 2 ** (n - 1));
    if (blend) assert.equal(b.baseKeyIndex, 3 * 2 ** (n - 1) - 1);
    assert.equal(mid.forms.get('spare'), s.forms.get('spare'));
    sameCurve(s, mid);
    const restored = k.removeKeyform(mid, 'motion', a, 1);
    assert.deepEqual(restored.parameters.bindings[0], s.parameters.bindings[0]);
    assert.equal(restored.forms, mid.forms);
  }
});

test('subdivision uses held keys, rejects invalid slices and preserves shared forms', () => {
  const s = cartesian(1, false);
  s.parameters.bindings[0].axes[0].interpolation = 'step';
  s.forms.get('motion')!.poses.p1.mesh.visible = false;
  drive(s, { ...binding('other', 'y'), mode: 'blend' }, {});
  s.parameters.bindings[1].source = 'motion';
  s.parameters.bindings[1].keyforms = { 0: 'rest', 1: 'p1' };
  freeze(s);
  const mid = k.insertKeyform(s, 'motion', 0, .25);
  const held = mid.parameters.bindings[0].keyforms['1'];
  assert.notEqual(held, 'rest');
  assert.deepEqual(mid.forms.get('motion')!.poses[held], {});
  sameCurve(s, mid);
  for (const v of [-1, 2, NaN]) assert.throws(() => k.insertKeyform(s, 'motion', 0, v), code('RANGE'));
  assert.throws(() => k.insertKeyform(s, 'motion', 0, 1), code('DUPLICATE'));
  assert.throws(() => k.insertKeyform(s, 'motion', 9, .5), code('RANGE'));
  const reduced = k.removeKeyform(mid, 'motion', 0, 2);
  assert.ok(reduced.forms.get('motion')!.poses.p1);
  const last = k.removeKeyform(reduced, 'motion', 0, 1);
  assert.throws(() => k.removeKeyform(last, 'motion', 0, 0), code('LENGTH'));
  const linear = cartesian(1, false);
  linear.forms.get('motion')!.poses.p1.mesh.visible = false;
  assert.throws(() => k.insertKeyform(freeze(linear), 'motion', 0, .25), code('INTERPOLATION'));
});

test('axis expansion repeats slots and preserves default coordinates and the blend base', () => {
  const s = cartesian(1, true);
  s.parameters.parameters[1].default = .5;
  freeze(s);
  const y = freeze({ parameterId: 'y', keys: [0, .5, 1] });
  for (const selected of [undefined, 2]) {
    const expanded = k.expandBindingAxis(s, 'motion', y, { defaultKeyIndex: selected });
    const b = expanded.parameters.bindings[0];
    assert.equal(b.baseKeyIndex, 1 + 2 * (selected ?? 1));
    assert.deepEqual(b.keyforms, { '0,0': 'rest', '1,0': 'p1', '0,1': 'rest', '1,1': 'p1', '0,2': 'rest', '1,2': 'p1' });
    sameCurve(s, expanded);
    assert.throws(() => k.removeKeyform(expanded, 'motion', 1, selected ?? 1), code('REFERENCE'));
    const reduced = k.removeKeyform(expanded, 'motion', 1, 0);
    assert.equal(reduced.parameters.bindings[0].baseKeyIndex, b.baseKeyIndex! - 2);
  }
  assert.throws(() => k.expandBindingAxis(s, 'motion', axis('x')), code('DUPLICATE'));
  assert.throws(() => k.expandBindingAxis(s, 'motion', axis('unknown')), code('REFERENCE'));
  assert.throws(() => k.expandBindingAxis(s, 'motion', y, { defaultKeyIndex: 3 }), code('RANGE'));
  const d = cartesian(1, false);
  d.parameters.parameters[0].default = .5;
  const original = d.parameters.bindings[0];
  original.axes[0].keys = [0, .5, 1];
  original.keyforms = { 0: 'p1', 1: 'rest', 2: 'p1' };
  assert.throws(() => k.removeKeyform(freeze(d), 'motion', 0, 1), code('DEFAULT'));
});

test('policy compares normalized protected content and both ends of a parameter binding edit', () => {
  const s = cartesian(2, false);
  s.physics = k.setPhysicsGroup(emptyPhysics, physical);
  s.vtube = { Name: 'catalog', ParameterSettings: [setting, { ...setting, OutputLive2D: 'x' }] };
  freeze(s);
  const all = { protectedBindingIds: ['motion', 'future'], protectedFormSources: ['motion', 'future'], allowedParameters: ['z'] };
  const original = s.parameters.bindings[0];
  const normalized = { ...s, parameters: k.validateParameters(s.parameters) };
  normalized.parameters.bindings[0].keyforms = Object.fromEntries(Object.entries(original.keyforms).reverse());
  assertStepPolicy(s, normalized, all);
  const rejected = (next: StepSnapshot, policy: k.StepPolicy = all) =>
    assert.throws(() => assertStepPolicy(s, freeze(next), policy), code('POLICY'));
  rejected({ ...s, parameters: k.removeBinding(s.parameters, 'motion') }, { protectedBindingIds: ['motion'] });
  rejected({ ...s, parameters: { ...s.parameters, bindings: [{ ...original, source: 'other' }] } }, { protectedBindingIds: ['motion'] });
  rejected({ ...s, forms: new Map() }, { protectedFormSources: ['motion'] });
  rejected({ ...s, forms: new Map([['motion', k.createFormGroup('motion')]]) }, { protectedFormSources: ['motion'] });
  const allowed = { allowedParameters: ['z'] };
  rejected({ ...s, parameters: k.removeBinding(s.parameters, 'motion') }, allowed);
  rejected({ ...s, parameters: { ...s.parameters, bindings: [binding('motion', 'z')] } }, allowed);
  rejected({ ...s, parameters: { ...s.parameters, bindings: [...s.parameters.bindings, binding('new', 'y')] } }, allowed);
  rejected({ ...s, parameters: k.updateParameterRange(s.parameters, 'x', { name: 'new' }) }, allowed);
  rejected({ ...s, parameters: k.defineParameter(s.parameters, spec('w')) }, allowed);
  rejected({ ...s, parameters: { ...s.parameters, parameters: s.parameters.parameters.slice(1) } }, allowed);
  rejected({ ...s, physics: { ...s.physics, wind: [2, 3] } }, allowed);
  rejected({ ...s, physics: undefined }, allowed);
  rejected({ ...s, physics: k.setPhysicsGroup(s.physics, { ...physical, inputs: [], outputs: [] }) }, allowed);
  rejected({ ...s, vtube: k.removeVTubeParameterSetting(s.vtube, 1) }, allowed);
  rejected({ ...s, vtube: k.setVTubeParameterSetting(s.vtube, { ...setting, OutputLive2D: 'x' }) }, allowed);
  const independent = { ...s,
    physics: k.setPhysicsGroup(s.physics, { ...physical, id: 'independent', inputs: [], outputs: [{ ...physical.outputs[0], param: 'z' }] }),
    vtube: { ...k.removeVTubeParameterSetting(s.vtube, 0), Name: 'renamed' },
    parameters: k.setBinding(k.updateParameterRange(s.parameters, 'z', { name: 'new' }), binding('z-binding', 'z')) };
  assertStepPolicy(s, freeze(independent), all);
  assert.equal(s.vtube.ParameterSettings.length, 2);
  assert.equal(s.physics.groups.length, 1);
});

test('step files inherit upstream forms by reference, enforce write scope, and round-trip optional documents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'deformer-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = rig();
  drive(s, binding('face'), { on: { mesh: { opacity: .5 } } });
  await saveStepSnapshot(root, 'step01', freeze(s));
  const face = join(root, 'step01/forms/face.json');
  const stamp = (await stat(face, { bigint: true })).mtimeNs, bytes = await readFile(face);
  const upstream = await loadStepSnapshot(root, join(root, 'step01'), s.layers);
  assert.deepEqual(upstream.canvas, [8, 8]);
  assert.deepEqual((await readdir(join(root, 'step01'))).sort(), ['deformers.json', 'forms', 'parameters.json']);
  const source = 'step01/forms/face.json', hair = 'forms/hair.json';
  const inherited = await inheritStepSnapshot(root, join(root, 'step01'), freeze(upstream));
  assert.deepEqual([...inherited.forms.keys()], [source]);
  assert.equal(upstream.parameters.bindings[0].source, 'face');
  const both = { ...inherited, forms: new Map([...inherited.forms,
    [hair, k.createFormGroup('hair', { on: { mesh: { drawOrder: 22 } } })]]),
    parameters: { ...s.parameters, bindings: [...inherited.parameters.bindings, { ...binding('hair', 'y'), source: hair }] } };
  await saveStepSnapshot(root, 'step02', freeze(both), { writableForms: ['hair'] });
  const loaded = await loadStepSnapshot(root, 'step02', s.layers, { canvas: [20, 30] });
  assert.deepEqual(loaded.canvas, [20, 30]);
  assert.deepEqual([...loaded.forms.keys()], [source, hair]);
  assert.deepEqual(await readdir(join(root, 'step02/forms')), ['hair.json']);
  assert.equal(loaded.physics, undefined);
  assert.equal(loaded.vtube, undefined);
  assert.deepEqual(vertices(loaded), vertices(both));
  const tampered = { ...loaded, forms: new Map(loaded.forms).set(source, k.setNodePose(loaded.forms.get(source)!, 'on', 'mesh', { opacity: .4 })) };
  await assert.rejects(saveStepSnapshot(root, 'rejected', tampered), code('POLICY'));
  await assert.rejects(stat(join(root, 'rejected')), { code: 'ENOENT' });
  await assert.rejects(saveStepSnapshot(root, 'readonly', loaded, { writableForms: [] }), code('POLICY'));
  await assert.rejects(stat(join(root, 'readonly')), { code: 'ENOENT' });
  const before = (await stat(join(root, 'step02/parameters.json'), { bigint: true })).mtimeNs;
  await assert.rejects(saveStepSnapshot(root, 'step02', { ...loaded, parameters: k.removeBinding(loaded.parameters, 'hair') },
    { upstream: loaded, policy: { protectedBindingIds: ['hair'] } }), code('POLICY'));
  assert.equal((await stat(join(root, 'step02/parameters.json'), { bigint: true })).mtimeNs, before);
  await assert.rejects(saveStepSnapshot(root, 'invalid', { ...loaded, vtube: { ParameterSettings: [{ ...setting, OutputLive2D: 'unknown' }] } }), code('REFERENCE'));
  await assert.rejects(stat(join(root, 'invalid')), { code: 'ENOENT' });
  const extras = freeze({ ...loaded, physics: k.setPhysicsGroup(emptyPhysics, physical), vtube: { ParameterSettings: [setting] } });
  await saveStepSnapshot(root, 'step02', extras, { writableForms: [] });
  const saved = await loadStepSnapshot(root, 'step02', s.layers);
  const moved = 'step02/forms/hair.json';
  await saveStepSnapshot(root, 'step03', await inheritStepSnapshot(root, 'step02', saved), { writableForms: [] });
  const child = await loadStepSnapshot(root, 'step03', s.layers);
  assert.deepEqual([...child.forms.keys()], [source, moved]);
  assert.deepEqual(child.parameters.bindings.map(b => b.source), [source, moved]);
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
    { id: 'start/rig', forms: { pose: 'pose' } },
    { id: 'mapping', writes: ['vtube'] },
    { id: 'motion', forms: { sway: 'sway' }, writes: ['physics'], artwork: 'edited.kra' },
    { id: 'final' },
  ]);
  assert.throws(() => defineSnapshotChain('models', [
    { id: 'a', forms: { group: 'first' } }, { id: 'b', forms: { group: 'second' } },
  ]), /already owned/);
  const s = rig();
  drive(s, binding('pose'), { on: { mesh: { opacity: .5 } } });
  const mark = (path: string) => writeFile(join(root, path, '.completed'), '');
  const first = chain.stage('start/rig'), mapping = chain.stage('mapping'), motion = chain.stage('motion');
  await saveStepSnapshot(root, first.path, s);
  await assert.rejects(openSnapshotStage(root, mapping, s), /start\/rig/);
  await mark(first.path);
  const second = await openSnapshotStage(root, mapping, s);
  const preview = await second.seed(second.base);
  assert.equal(preview.vtube, undefined);
  await assert.rejects(snapshotFiles(root, mapping, true), /vtube.json/);
  const mapped = { ...second.base, vtube: { ParameterSettings: [setting] } };
  await second.repairTables(mapped);
  await snapshotFiles(root, mapping, true);
  await mark(mapping.path);
  const third = await openSnapshotStage(root, motion, s);
  const draft = third.base;
  drive(draft, binding('sway', 'y'), { on: {} });
  draft.physics = emptyPhysics;
  const pose = 'models/start/rig/forms/pose.json';
  draft.parameters.bindings[0].source = 'pose';
  await assert.rejects(third.seed(draft), /start\/rig\/forms\/pose.json/);
  draft.parameters.bindings[0].source = pose;
  draft.parameters.parameters[0].max = 2;
  await assert.rejects(third.seed(draft), /上游参数/);
  draft.parameters.parameters[0].max = 1;
  await assert.rejects(third.seed({ ...draft, vtube: { ParameterSettings: [] } }), /vtube.json/);
  draft.forms.set('sway', k.createFormGroup('sway', { on: { mesh: { opacity: .8 } } }));
  await assert.rejects(third.seed(draft), code('POLICY'));
  draft.forms.set('sway', k.createFormGroup('sway', { on: {} }));
  await assert.rejects(third.seed(draft), /edited.kra/);
  await mkdir(join(root, motion.path), { recursive: true });
  await writeFile(join(root, motion.artwork!), 'artwork');
  const motionSnapshot = await third.seed(draft);
  await unlink(join(root, motion.path, STEP_FILES.deformers));
  assert.deepEqual(await third.seed(draft), motionSnapshot);
  await mark(motion.path);
  const last = chain.stage('final');
  const fourth = await openSnapshotStage(root, last, s);
  const saved = await fourth.seed(fourth.base);
  assert.deepEqual([...saved.forms.keys()], [pose, 'models/motion/forms/sway.json']);
  assert.deepEqual(saved.vtube, mapped.vtube);
  assert.deepEqual(saved.physics, motionSnapshot.physics);
  assert.deepEqual(await readdir(join(root, motion.path, 'forms')), ['sway.json']);
  assert.deepEqual((await readdir(join(root, last.path))).sort(),
    ['deformers.json', 'parameters.json', 'physics.json', 'vtube.json']);
  assert.ok((await snapshotFiles(root, last, true)).includes(join(root, motion.artwork!)));
  await unlink(join(root, motion.path, 'vtube.json'));
  await assert.rejects(openSnapshotStage(root, last, s), /vtube.json/);
});

test('source aliases share an on-disk document and conflicting writes are rejected before mkdir', async t => {
  const root = await mkdtemp(join(tmpdir(), 'deformer-alias-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const s = rig(), group = k.createFormGroup('g', { on: {} });
  s.parameters.bindings.push(binding('g'), { ...binding('alias'), source: 'forms/g.json' });
  s.forms = new Map([['g', group], ['forms/g.json', group]]);
  await saveStepSnapshot(root, 'step', s);
  const result = await loadStepSnapshot(root, 'step', []);
  assert.deepEqual(result.canvas, [1, 1]);
  assert.equal(result.forms.get('g'), result.forms.get('forms/g.json'));
  const inherited = await inheritStepSnapshot(root, 'step', result);
  assert.deepEqual([...inherited.forms.keys()], ['step/forms/g.json']);
  assert.deepEqual(inherited.parameters.bindings.map(b => b.source), ['step/forms/g.json', 'step/forms/g.json']);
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
  drive(s, binding('face'), { on: { mesh: { opacity: .2 } } });
  await saveStepSnapshot(root, 'safe', s);
  // Directory junctions exercise the same path guard without Windows symlink privileges.
  await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const bad of ['../outside', outside, 'linked/missing/step']) {
    await assert.rejects(saveStepSnapshot(root, bad, s), code('PATH'));
    await assert.rejects(loadStepSnapshot(root, bad, s.layers), code('PATH'));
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
    await assert.rejects(loadStepSnapshot(root, 'file-links', s.layers), code('PATH'));
    await assert.rejects(saveStepSnapshot(root, 'file-links', s), code('PATH'));
    await unlink(formFile);
    await saveStepSnapshot(root, 'file-links', s);
    const optional = join(root, 'file-links', STEP_FILES.physics);
    await symlink(formFile, optional);
    await assert.rejects(loadStepSnapshot(root, 'file-links', s.layers), code('PATH'));
    await assert.rejects(saveStepSnapshot(root, 'file-links', s), code('PATH'));
  });
  const optional = join(root, 'safe', STEP_FILES.physics);
  await mkdir(optional);
  await assert.rejects(loadStepSnapshot(root, 'safe', s.layers), code('PATH'));
  await assert.rejects(saveStepSnapshot(root, 'safe', s), code('PATH'));
  const invalid = { ...s, parameters: { ...s.parameters, bindings: [{ ...s.parameters.bindings[0], source: '../outside/forms/a.json' }] } };
  await assert.rejects(saveStepSnapshot(root, 'invalid', invalid), code('SOURCE'));
  await writeFile(join(root, 'safe/parameters.json'), JSON.stringify(invalid.parameters));
  await rm(optional, { recursive: true });
  await assert.rejects(loadStepSnapshot(root, 'safe', s.layers), code('SOURCE'));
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
      assert.ok(specifier.startsWith('./') && specifier.endsWith('.js'), specifier);
      await visit(new URL(specifier, url));
    }
  }
  await visit(new URL('../deformer/index.js', import.meta.url));
  assert.deepEqual([...seen].map(u => u.split('/').at(-1)).sort(),
    ['evaluate.js', 'expression.js', 'glue.js', 'index.js', 'motion.js', 'mutate.js', 'physics.js', 'uv-grid.js', 'validate.js', 'vtube.js']);
  assert.equal(k.assertStepPolicy, assertStepPolicy);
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
    drive(rotation, binding('dial'), { on: { dial: { rotation: { translate: [1, 2], angle: 25, scale: .8 } } } });
    const repaired = k.reparent(freeze(rotation), 'dial', 'turn', { params: { x } });
    close(vertices(repaired, { x }), vertices(rotation, { x }));
  }
  const implicit = parentRig();
  implicit.parameters.bindings = implicit.parameters.bindings.filter(b => b.id !== 'child');
  implicit.forms.delete('child');
  assert.throws(() => k.reparent(freeze(implicit), 'mesh', null, { params: { x: 1 } }), code('REPRESENTATION'));
});

test('a posed child Warp can move between a Rotation and a Warp without moving its mesh', () => {
  const s = parentRig();
  const child = { ...warp, id: 'childWarp', parent: 'warp' };
  s.layers[0].bbox = bbox;
  s.deformers.deformers.push(child);
  s.deformers.parents = { mesh: child.id };
  s.forms.set('child', k.createFormGroup('child', { on: { childWarp: grid(2, 2, (u, v) => [16 * u, 16 * v]) } }));
  const next = k.reparent(freeze(s), child.id, 'turn', { params: { x: 1 } });
  assert.equal(next.deformers.deformers.at(-1)!.parent, 'turn');
  close(vertices(next), vertices(s));
  const back = k.reparent(next, child.id, 'warp', { params: { x: 1 } });
  close(vertices(back), vertices(s));
});

test('cross-density continuous Warp subdivision preserves interior knots and a held reflection', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp, { ...turn, parent: 'warp' }], parents: { mesh: 'turn' } };
  const b = binding('curve');
  b.keyforms = { 0: 'left', 1: 'right' };
  drive(s, b, {
    left: { warp: grid(2, 2, (u, v) => [16 * u, 16 * v + (u === .5 && v === .5 ? 4 : 0)]), turn: { rotation: { reflectX: true } } },
    right: { warp: grid(3, 2, (u, v) => [16 * u + 1, 16 * v + (u > 0 && u < 1 && v === .5 ? 2 : 0)]),
      turn: { rotation: { reflectX: false } } },
  });
  const next = k.insertKeyform(freeze(s), 'curve', 0, .25);
  const middle = next.forms.get('curve')!.poses[next.parameters.bindings[0].keyforms['1']];
  assert.equal(middle.warp.cols, 6);
  assert.equal(middle.turn.rotation!.reflectX, true);
  sameCurve(s, next);
  const old = s.forms.get('curve')!;
  const exterior = k.setNodePose(old, 'left', 'warp', grid(2, 2, (u, v) => [16 * u, 16 * v + (u === .5 ? 4 : 0)]));
  assert.throws(() => k.insertKeyform({ ...s, forms: new Map([['curve', exterior]]) }, 'curve', 0, .25), code('INTERPOLATION'));
});

test('axis activation and fractional blend visibility cannot silently change a frame', () => {
  const s = cartesian(1, false);
  assert.throws(() => k.expandBindingAxis(s, 'motion', { parameterId: 'y', keys: [.5, 1] }), code('DEFAULT'));
  const b = s.parameters.bindings[0];
  b.axes[0].keys = [0, .5];
  assert.throws(() => k.insertKeyform(s, 'motion', 0, .75), code('INTERPOLATION'));
  b.axes[0].outOfRange = 'clamp';
  sameCurve(s, k.insertKeyform(s, 'motion', 0, .75));
  const hidden = rig();
  drive(hidden, { ...binding('blend'), mode: 'blend', axes: [axis('x'), axis('y')],
    keyforms: { '0,0': 'hide', '1,0': 'hide', '0,1': 'rest', '1,1': 'rest' } }, { hide: { mesh: { visible: false } } });
  assert.throws(() => k.insertKeyform(freeze(hidden), 'blend', 0, .25), code('INTERPOLATION'));
});

test('physics policy protects earlier producers that feed a protected solve', () => {
  const s = rig();
  const producer = { ...physical, id: 'producer', inputs: [], outputs: [{ ...physical.outputs[0], param: 'x' }] };
  s.physics = { ...emptyPhysics, groups: [producer, physical] };
  freeze(s);
  const policy = { allowedParameters: ['x'] };
  assert.throws(() => assertStepPolicy(s, { ...s, physics: { ...emptyPhysics, groups: [physical, producer] } }, policy), code('POLICY'));
  assert.throws(() => assertStepPolicy(s, { ...s, physics: { ...emptyPhysics, groups: [physical] } }, policy), code('POLICY'));
  const independent = { ...s, physics: { ...emptyPhysics, groups: [physical, producer] } };
  assertStepPolicy(independent, { ...s, physics: { ...emptyPhysics, groups: [physical] } }, policy);
});

test('world authoring inverts the actual cross-density parent at interior and exterior coordinates', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp], parents: { mesh: 'warp' } };
  drive(s, binding('coarse'), { on: { warp: grid(2, 2, (u, v) => [16 * u, 16 * v + (u === .5 ? 3 : 0)]) } });
  drive(s, { ...binding('fine', 'y'), mode: 'blend' },
    { on: { warp: grid(3, 1, (u, v) => [16 * u + v, 16 * v - (u > 0 && u < 1 ? 2 : 0)]) } });
  drive(s, binding('meshPose', 'z'), { on: { mesh: meshPose } });
  const world = { cols: 2, rows: 1, points: [3, -8, 6, -9, 9, -7, 3, 9, 6, 9, 9, 9] };
  const params = { x: .7, y: .45, z: 1 };
  const next = k.setNodePoseWorld(freeze(s), 'meshPose', 'on', 'mesh', world, { params });
  close(vertices(next, params), world.points);
});

test('writableForms checks canonical paths, rejects policy without upstream, and blocks policy aliases', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deformer-r1-'));
  try {
    const base = rig();
    base.forms.set('face', k.createFormGroup('face', { on: { mesh: meshPose } }));
    base.forms.set('hair', k.createFormGroup('hair', { on: { mesh: meshPose } }));
    base.parameters.bindings = [
      { id: 'face', source: 'face', mode: 'primary', axes: [axis('x')], keyforms: { 0: 'rest', 1: 'on' } },
      { id: 'hair', source: 'hair', mode: 'blend', axes: [axis('y')], keyforms: { 0: 'rest', 1: 'on' } },
    ];
    await saveStepSnapshot(root, 'step01', base, { writableForms: ['face', 'hair'] });

    // Spoofed doc.id='hair' under forms/evil.json must not bypass writableForms: ['hair']
    const spoofed = rig();
    spoofed.forms.set('forms/evil.json', k.createFormGroup('hair', { on: { mesh: meshPose } }));
    await assert.rejects(
      () => saveStepSnapshot(root, 'step01', spoofed, { writableForms: ['hair'] }),
      code('POLICY'),
    );

    // Passing policy without upstream must fail closed instead of silently skipping policy checks
    await assert.rejects(
      () => saveStepSnapshot(root, 'step01', base, { policy: { allowedParameters: ['y'] }, writableForms: ['hair'] }),
      code('POLICY'),
    );

    // Case-variant alias on case-insensitive filesystems must not overwrite a read-only form file
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const cased = rig();
      cased.forms.set('forms/Face.json', k.createFormGroup('Face', { on: { mesh: meshPose } }));
      await assert.rejects(
        () => saveStepSnapshot(root, 'step01', cased, { writableForms: ['hair'] }),
        code('POLICY'),
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  // assertStepPolicy: alias normalization, constraint edits, and locked-binding pose edits
  const up = rig();
  up.forms.set('face', k.createFormGroup('face', { on: { mesh: meshPose } }));
  up.forms.set('forms/hair.json', k.createFormGroup('hair', { on: { mesh: meshPose } }));
  up.parameters.bindings = [
    { id: 'face', source: 'face', mode: 'primary', axes: [axis('x')], keyforms: { 0: 'rest', 1: 'on' } },
    { id: 'hair', source: 'forms/hair.json', mode: 'blend', axes: [axis('y')], keyforms: { 0: 'rest', 1: 'on' } },
  ];
  freeze(up);

  const mutatedFace = { ...up, forms: new Map(up.forms) };
  mutatedFace.forms.set('face', k.createFormGroup('face', { on: { mesh: { opacity: 0.5 } } }));
  assert.throws(() => assertStepPolicy(up, mutatedFace, { protectedFormSources: ['forms/face.json'] }), code('POLICY'));
  assert.throws(() => assertStepPolicy(up, mutatedFace, { allowedParameters: ['y'] }), code('POLICY'));

  const mutatedHair = { ...up, forms: new Map(up.forms) };
  mutatedHair.forms.set('forms/hair.json', k.createFormGroup('hair', { on: { mesh: { opacity: 0.5 } } }));
  assert.throws(() => assertStepPolicy(up, mutatedHair, { protectedFormSources: ['hair'] }), code('POLICY'));

  const hairBinding = up.parameters.bindings[1];
  assert.equal(hairBinding.mode, 'blend');
  const mutatedConstraint: StepSnapshot = {
    ...up,
    parameters: {
      ...up.parameters,
      bindings: [
        up.parameters.bindings[0],
        { ...hairBinding, constraints: [{ parameterId: 'x', keys: [0, 1], weights: [1, 0] }] },
      ],
    },
  };
  assert.throws(() => assertStepPolicy(up, mutatedConstraint, { allowedParameters: ['y'] }), code('POLICY'));
});

test('damped mixed-density Warp inversion converges and unreachable Rotation scale throws RANGE', () => {
  const s = rig();
  s.deformers = { ...s.deformers, deformers: [warp], parents: { mesh: 'warp' } };
  // Steep monotonic piecewise-linear slope (1, 10, 1) across 2x1 + 3x1 Warps
  drive(s, binding('coarse'), {
    on: { warp: grid(2, 1, (u, v) => [u * 1.2, v * 16]) },
  });
  drive(s, { ...binding('fine', 'y'), mode: 'blend' }, {
    on: { warp: grid(3, 1, (u, v) => {
      const x = u <= 1 / 3 ? u * 0.2 : u <= 2 / 3 ? 0.2 / 3 + (u - 1 / 3) * 10 : 0.2 / 3 + 10 / 3 + (u - 2 / 3) * 0.2;
      return [x, v * 16];
    }) },
  });
  drive(s, binding('meshPose', 'z'), { on: { mesh: meshPose } });
  const world = { cols: 1, rows: 1, points: [1.2, 2, 2.4, 2, 1.2, 10, 2.4, 10] };
  const params = { x: 1, y: 1, z: 1 };
  const next = k.setNodePoseWorld(freeze(s), 'meshPose', 'on', 'mesh', world, { params });
  close(vertices(next, params), world.points, 1e-5);

  // Unreachable local Rotation scale (> 100) must fail with RANGE instead of writing an un-evaluable scale
  const rotRig = rig();
  rotRig.deformers = { ...rotRig.deformers, deformers: [turn, { ...turn, id: 'child', parent: 'turn' }], parents: { mesh: 'child' } };
  drive(rotRig, binding('parentScale'), { on: { turn: { rotation: { scale: 0.005 } } } });
  drive(rotRig, binding('childPose', 'y'), { on: { child: { rotation: { scale: 1 } } } });
  assert.throws(
    () => k.setNodePoseWorld(freeze(rotRig), 'childPose', 'on', 'child', { rotation: { scale: 1 } }, { params: { x: 1, y: 1 } }),
    code('RANGE'),
  );
});
