import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyMotionAppearance, partIdForLayer, createMotionPlayer, evaluateMotion3Curve, mergeIdleMotions, parseMotion3 } from '../deformer/motion.js';
import { validateMotion3Document, validateMotionDocument, validateSnapshot } from '../deformer/validate.js';
import { defineSnapshotChain, openSnapshotStage, snapshotFiles } from '../deformer/snapshot-chain.ts';
import { inheritStepSnapshot, loadAuthoringSnapshot, loadStepSnapshot, saveStepSnapshot, stepAnimationSource } from '../deformer/snapshot.js';
import { managedTask } from './managed-task.ts';
import { createPhysicsRuntime } from '../deformer/physics.js';
import { fps, planPreview } from '../tools/view_rig/motion.ts';
import type { Motion3Document, MotionDocument, MotionRef, ObjectSnapshot, StepSnapshot } from '../deformer/types.js';

const idle: MotionRef = { id: 'eye-sparkle', source: 'eye-sparkle', role: 'idle', fadeIn: 0 };
const trigger: MotionRef = { id: 'tap', source: 'tap', role: 'trigger', fadeIn: 0.5, fadeOut: 0.5 };
const manifest = (...motions: MotionRef[]): MotionDocument => ({ version: 1, kind: 'motions', motions });
function clip(Id = 'x', Duration = 2, value = 1): Motion3Document {
  return { Version: 3, Meta: { Duration, Fps: 30, Loop: true, AreBeziersRestricted: true,
    CurveCount: 1, TotalSegmentCount: 2, TotalPointCount: 3, UserDataCount: 0, TotalUserDataSize: 0 },
    Curves: [{ Target: 'Parameter', Id, Segments: [0, 0, 0, Duration / 2, value, 0, Duration, 0] }] };
}
function rig(): ObjectSnapshot {
  return { canvas: [16, 16], layers: [], forms: new Map(), deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: { version: 2, kind: 'parameters', objects: {}, parameters: ['x', 'y'].map(id => ({ id, kind: 'ordinary' as const, min: -1, default: 0, max: 1 })) },
    motions: manifest(idle), animations: new Map([[idle.source, clip()]]) };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b);

test('commercial-style mixed targets, all four segment kinds, exact keys and time inversion', () => {
  const doc: Motion3Document = { Version: 3, Meta: {
    Duration: 4, Fps: 60, Loop: true, AreBeziersRestricted: false, CurveCount: 3, TotalSegmentCount: 6, TotalPointCount: 11,
    UserDataCount: 1, TotalUserDataSize: 3,
  }, Curves: [
    { Target: 'Parameter', Id: 'x', Segments: [0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 3, 1, 3, 4, 3, 5, 4, 6] },
    { Target: 'PartOpacity', Id: 'PartArmL', Segments: [0, 1, 2, 4, 0] },
    { Target: 'Model', Id: 'EyeBlink', Segments: [0, 0, 3, 4, 1] },
  ], UserData: [{ Time: 1, Value: '闪' }] };
  const parsed = parseMotion3(validateMotion3Document(doc, rig().parameters));
  const [curve, part, model] = parsed.Curves;
  const at = (time: number, loop = false, restricted = false) => evaluateMotion3Curve(curve, time, 4, loop, restricted);
  assert.deepEqual([at(-1), at(0.5), at(1.5), at(2), at(2.75), at(3), at(4), at(8)], [0, .5, 1, 3, 3, 3, 6, 6]);
  assert.equal(at(4, true), 0);
  assert.equal(at(-3.5, true), .5);
  near(at(3.125), 4.5); // x(u)=3+u^3
  near(at(3.125, false, true), 3.375);
  assert.equal(evaluateMotion3Curve(part, 3, 4), 1);
  assert.equal(evaluateMotion3Curve(model, 0, 4), 1);
  assert.deepEqual(doc.Curves[0].Segments, curve.Segments);
  const merged = mergeIdleMotions([{ ref: idle, doc }, { ref: idle, doc: clip('y') }]);
  assert.deepEqual(merged.Curves.map(c => c.Target), ['Model', 'Parameter', 'Parameter', 'PartOpacity']);
});

test('motion3 recalculates absent or stale metadata and accepts crossing Bezier handles', () => {
  const doc: Motion3Document = {
    Version: 3, Meta: { Duration: 1, Fps: 60, Loop: false, AreBeziersRestricted: false, CurveCount: 99, TotalPointCount: 3 },
    Curves: [{ Target: 'Parameter', Id: 'x', Segments: [0, 0, 1, .9, 0, .1, 1, 1, 1] }],
    UserData: [{ Time: .25, Value: '闪' }],
  };
  for (const restricted of [true, false]) {
    doc.Meta.AreBeziersRestricted = restricted;
    const parsed = parseMotion3(doc);
    assert.deepEqual(parsed.Meta, { ...doc.Meta, CurveCount: 1, TotalSegmentCount: 1, TotalPointCount: 4,
      UserDataCount: 1, TotalUserDataSize: 3 });
    near(evaluateMotion3Curve(parsed.Curves[0], .5, 1, false, restricted), .5);
    assert.equal(doc.Meta.CurveCount, 99);
    assert.equal(doc.Meta.TotalSegmentCount, undefined);
  }
  const data = doc.Curves[0].Segments;
  data[data.length - 2] = -1;
  assert.throws(() => validateMotion3Document(doc), /decreasing segment time/);
});

test('invalid curves, parameter references and unsafe sources fail before writing', () => {
  for (const data of [[0], [0, 1, 0, 1], [0, 1, 1, 1, 1], [0, 1, 4, 2, 1], [0, 1, 0, 1, 1, 2, .5, 0], [0, NaN]]) {
    const doc = clip();
    doc.Curves[0].Segments = data;
    assert.throws(() => validateMotion3Document(doc));
  }
  for (const patch of [{ Duration: 0 }, { Fps: -1 }]) {
    const doc = clip();
    Object.assign(doc.Meta, patch);
    assert.throws(() => validateMotion3Document(doc));
  }
  assert.throws(() => validateMotion3Document({ ...clip(), Version: 2 }));
  assert.throws(() => validateMotionDocument(manifest(idle, idle)));
  assert.throws(() => validateMotionDocument(manifest({ ...idle, role: 'bad' } as unknown as MotionRef)));
  assert.throws(() => validateSnapshot({ ...rig(), animations: new Map() }), /missing motion/);
  assert.throws(() => validateSnapshot({ ...rig(), animations: new Map([[idle.source, clip('absent')]]) }), /absent/);
  for (const source of ['..', '../animations/a.motion3.json', '/animations/a.motion3.json', 'animations/a.json',
    'a\\b', 'C:/animations/a.motion3.json', 'x/./animations/a.motion3.json', 'animations/../a.motion3.json']) {
    assert.throws(() => stepAnimationSource('step', source), source);
  }
  assert.equal(stepAnimationSource('step', 'animations/a.motion3.json'), 'step/animations/a.motion3.json');
});

test('idles run together, triggers override, stop, fade automatically and reset, add uses the parameter default', () => {
  const other = { ...idle, id: 'other', source: 'other' };
  const docs = new Map([[idle.source, clip()], ['other', clip('y', 4)], ['tap', clip('x', 2, 3)]]);
  const player = createMotionPlayer(manifest(trigger, idle, other), docs);
  player.step(.5);
  assert.deepEqual(player.apply({}), { x: .5, y: .25 });
  player.trigger('tap');
  player.step(.125);
  near(player.apply({}).x, .625 - .25 * (1 - Math.cos(Math.PI / 4)) / 2); // Cubism sine easing
  player.step(.125);
  near(player.apply({}).x, .75);
  player.step(.25);
  near(player.apply({}).x, 1.5);
  player.stop('tap');
  player.step(.25);
  near(player.apply({}).x, 1.5);
  player.step(.25);
  near(player.apply({}).x, .5);
  player.idleEnabled = false;
  assert.deepEqual(player.apply({ x: 7 }), { x: 7 });
  player.trigger('tap');
  player.step(1.75);
  near(player.apply({ x: 1 }).x, .875);
  player.step(.25);
  assert.equal(player.playing, false);
  player.trigger('tap');
  player.reset();
  assert.equal(player.playing, false);
  const add = createMotionPlayer(manifest({ ...trigger, blend: 'add', loop: true }), docs);
  add.trigger('tap');
  add.step(2.5);
  near(add.apply({ x: 4 }, { x: 1 }).x, 4.5);
  add.stop('tap');
  add.step(.5);
  assert.equal(add.playing, false);
});

test('VTS hotkeys hold exactly the last sample, replace a running pose and toggle without affecting idle', () => {
  const pose = clip('x', .1);
  pose.Curves[0].Segments[7] = 1;
  const second = { ...trigger, id: 'other' };
  const ordinary = { ...trigger, id: 'ordinary' };
  const vtube = { ParameterSettings: [], Hotkeys: [
    { Action: 'TriggerAnimation', File: ' ANIMATIONS\\TAP.Motion3.JSON ', IsActive: false, StopsOnLastFrame: false },
    { Action: 'TriggerAnimation', File: ' ANIMATIONS\\TAP.Motion3.JSON ', IsActive: true, StopsOnLastFrame: true },
    { Action: 'TriggerAnimation', File: 'animations/other.motion3.json', StopsOnLastFrame: true, FadeSecondsAmount: 0 },
    { Action: 'TriggerAnimation', File: 'ordinary.motion3.json', IsActive: false, StopsOnLastFrame: true },
  ] };
  const player = createMotionPlayer(manifest(idle, { ...trigger, fadeIn: 0 }, second, ordinary),
    new Map([[idle.source, clip('y')], [trigger.source, pose]]), vtube);
  player.trigger('other');
  player.step(.025);
  player.trigger('tap');
  assert.deepEqual(player.state().filter(s => s.playing).map(s => s.id), [idle.id, 'tap']);
  player.step(1);
  near(player.apply({}).x, 1);
  near(player.apply({}).y, .975);
  player.idleEnabled = false;
  assert.equal(player.playing, false);
  assert.equal(player.state()[1].held, true);
  player.step(2);
  assert.equal(player.state()[1].time, .1);
  player.trigger('other');
  assert.equal(player.state()[1].playing, false);
  player.step(.1);
  player.trigger('other');
  assert.deepEqual(player.apply({ x: .4 }), { x: .4 });
  player.trigger('tap');
  player.step(.1);
  player.stop('tap');
  player.step(.25);
  near(player.apply({}).x, .5);
  player.step(.25);
  assert.deepEqual(player.apply({}), {});
  player.trigger('ordinary');
  player.step(.2);
  assert.deepEqual(player.apply({}), {});
});

test('smooth pose changes keep a live base, survive interruption and release without a neutral dip', () => {
  const pose = (id: string, value: number) => {
    const doc = clip(id, .1);
    doc.Curves[0].Segments = [0, value, 0, .1, value];
    return doc;
  };
  const a = pose('x', 1), b = pose('x', 3);
  a.Curves.push(pose('y', 4).Curves[0]);
  const player = createMotionPlayer(manifest({ ...trigger, id: 'b', source: 'b' }, trigger),
    new Map([['tap', a], ['b', b]]), { ParameterSettings: [], Hotkeys: [
      { Action: 'TriggerAnimation', File: 'tap.motion3.json', StopsOnLastFrame: true },
      { Action: 'TriggerAnimation', File: 'b.motion3.json', StopsOnLastFrame: true, FadeSecondsAmount: .4 },
    ] });
  player.trigger('tap');
  player.step(.25);
  near(player.apply({}).x, .5);
  assert.equal(player.playing, true);
  player.step(.25);
  assert.equal(player.playing, false);
  player.trigger('b');
  near(player.apply({}).x, 1);
  player.step(.2);
  near(player.apply({}).x, 2);
  const y = player.apply({ y: 1 }).y;
  assert.ok(y > 1 && y < 4);
  player.trigger('tap');
  near(player.apply({}).x, 2);
  near(player.apply({ y: 1 }).y, y);
  player.step(.25);
  near(player.apply({}).x, 1.5);
  player.trigger('tap');
  player.step(.25);
  near(player.apply({ x: .5 }).x, 1);
  player.step(.25);
  assert.equal(player.playing, false);
  assert.deepEqual(player.apply({ x: .3 }), { x: .3 });
});

test('parameter fades override hotkey defaults on entry, interruption, hold and release', () => {
  const a = clip('x', .1), b = clip('x', .1);
  a.Curves = [
    { Target: 'Parameter', Id: 'x', Segments: [0, 1, 0, .1, 1], FadeInTime: .4, FadeOutTime: .2 },
    { Target: 'Parameter', Id: 'y', Segments: [0, 1, 0, .1, 1], FadeInTime: -1, FadeOutTime: -1 },
    { Target: 'Parameter', Id: 'z', Segments: [0, 1, 0, .1, 1], FadeInTime: 0, FadeOutTime: .4 },
  ];
  b.Curves = [{ Target: 'Parameter', Id: 'x', Segments: [0, 3, 0, .1, 3], FadeInTime: .4, FadeOutTime: .2 }];
  const player = createMotionPlayer(manifest(trigger, { ...trigger, id: 'b', source: 'b' }),
    new Map([['tap', a], ['b', b]]), { ParameterSettings: [], Hotkeys: [
      { Action: 'TriggerAnimation', File: 'tap.motion3.json', StopsOnLastFrame: true, FadeSecondsAmount: .2 },
      { Action: 'TriggerAnimation', File: 'b.motion3.json', StopsOnLastFrame: true, FadeSecondsAmount: 0 },
    ] });
  const values = () => player.apply({ x: 0, y: 0, z: 0 });
  player.trigger('tap');
  assert.deepEqual(values(), { x: 0, y: 0, z: 1 });
  player.step(.2);
  near(values().x, .5);
  near(values().y, 1);
  assert.equal(player.playing, true);
  player.step(.2);
  assert.equal(player.playing, false);
  player.trigger('b');
  near(values().x, 1);
  player.step(.2);
  near(values().x, 2);
  near(values().y, 0);
  near(values().z, .5);
  player.trigger('b');
  near(values().x, 2);
  player.step(.1);
  near(values().x, 1);
  player.step(.1);
  assert.equal(player.playing, false);
});

test('idle merge tiles independent periods, events and handles, recalculating standard statistics', () => {
  const a = clip(), b = clip('y', 3);
  a.Curves[0].Segments = [0, 0, 1, 0, 1, 1, 1, 2, 0];
  Object.assign(a.Meta, { TotalSegmentCount: 1, TotalPointCount: 4, UserDataCount: 1, TotalUserDataSize: 3 });
  a.UserData = [{ Time: .5, Value: '闪' }];
  b.Meta.AreBeziersRestricted = false;
  const entries = [{ ref: idle, doc: a }, { ref: { ...idle, id: 'long' }, doc: b }];
  assert.equal(mergeIdleMotions(entries.slice(0, 1)), a);
  const merged = mergeIdleMotions(entries);
  assert.deepEqual(merged.Meta, { ...b.Meta, Duration: 6, CurveCount: 2, TotalSegmentCount: 7, TotalPointCount: 15,
    UserDataCount: 3, TotalUserDataSize: 9 });
  assert.deepEqual(merged.UserData?.map(e => e.Time), [.5, 2.5, 4.5]);
  for (let i = 0; i < 60; i++) {
    const time = i / 10;
    for (const [j, doc] of [a, b].entries()) {
      near(evaluateMotion3Curve(merged.Curves[j], time, 6, true, false),
        evaluateMotion3Curve(doc.Curves[0], time, doc.Meta.Duration, true, doc.Meta.AreBeziersRestricted));
    }
  }
  const sum = mergeIdleMotions([{ ref: idle, doc: clip() }, { ref: { ...idle, blend: 'add' }, doc: clip() }], { x: .5 });
  near(evaluateMotion3Curve(sum.Curves[0], 1, 2), 1.5);
});

test('multi-step publication reuses root motion clips, checks missing indexes and preserves read-only files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'motion3-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const chain = defineSnapshotChain('nine-axis', [{ id: 'step01_a', writes: ['motions'] }, { id: 'step02_b' }, { id: 'step03_c' }]);
  const [a, b, c] = chain.ids.map(chain.stage);
  const original = rig(), owner = 'animations/eye-sparkle.motion3.json';
  const managed = await managedTask(root);
  const mark = (step: string) => managed.seed('nine-axis', ['deformers.json', 'parameters.json', 'motions.json', owner], step.split('/')[1]);
  await saveStepSnapshot(root, '.', original);
  const external = clip();
  delete external.Meta.TotalPointCount;
  external.Meta.CurveCount = 99;
  await writeFile(join(root, owner), JSON.stringify(external));
  await mark(a.path);
  const second = await openSnapshotStage(root, b, original);
  assert.equal(second.base.motions?.motions[0].source, idle.source);
  await second.seed(second.base);
  await unlink(join(root, 'motions.json'));
  await assert.rejects(snapshotFiles(root, b, true), /motions.json/);
  await second.seed(second.base);

  assert.equal((await loadStepSnapshot(root, '.', [])).motions?.motions[0].source, idle.source);
  await mark(b.path);
  const third = await openSnapshotStage(root, c, original);
  const saved = await third.seed(third.base);
  assert.equal(saved.motions?.motions[0].source, idle.source);
  assert.deepEqual(saved.animations?.get(idle.source), clip());
  for (const stage of [b, c]) {
    await assert.rejects(stat(join(root, stage.path, 'animations')), { code: 'ENOENT' });
    assert.ok((await snapshotFiles(root, stage, true)).includes(join(root, owner)));
  }
  assert.deepEqual(JSON.parse(await readFile(join(root, owner), 'utf8')), clip());
  await unlink(join(root, owner));
  await assert.rejects(snapshotFiles(root, c, true), /eye-sparkle/);
  await saveStepSnapshot(root, 'legacy', { ...original, motions: undefined, animations: undefined });
  const legacy = await loadAuthoringSnapshot(root, 'legacy', []);
  assert.deepEqual(legacy.motions, manifest());
  assert.equal(legacy.animations?.size, 0);
  await saveStepSnapshot(root, 'next', await inheritStepSnapshot(root, 'legacy', legacy));
  await assert.rejects(stat(join(root, 'next/motions.json')), { code: 'ENOENT' });
  await saveStepSnapshot(root, 'next', { ...legacy, motions: undefined }, { writeMotions: true });
  assert.deepEqual(JSON.parse(await readFile(join(root, 'next/motions.json'), 'utf8')), manifest());
});

test('timed view_rig lets active tracking win over idle before physics, without suppressing idle for unmapped inputs', () => {
  const snapshot = rig();
  snapshot.vtube = { ParameterSettings: [{ Input: 'FaceAngleX', OutputLive2D: 'x', InputRangeLower: -1,
    InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1 }] };
  snapshot.physics = { version: 2, kind: 'physics3', fps, groups: [{
    id: 'sway', inputs: [{ param: 'x', type: 'angle', weight: 100 }],
    outputs: [{ param: 'y', type: 'angle', weight: 100, vertexIndex: 1, scale: 1 }],
    normalization: { position: { minimum: -1, maximum: 1, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 } },
    vertices: [0, 1].map(y => ({ position: [0, y], radius: y, mobility: .9, delay: .8, acceleration: 1 })),
  }] };
  const signals = { FaceAngleX: -1 };
  assert.equal(planPreview(snapshot, [{ signals }]).frames[0].params.x, -1);
  const tracked = planPreview(snapshot, [{ time: 0, signals }, { time: 1, signals }]);
  assert.ok(tracked.frames.every(frame => frame.params.x === -1));
  const result = planPreview(snapshot, [{ time: 0, params: {} }, { time: 1, params: {} }]);
  const solver = createPhysicsRuntime(snapshot.physics, snapshot.parameters);
  solver.stabilize({ x: 0 });
  for (let i = 1; i <= fps; i++) {
    const expected = solver.step({ x: i / fps }, 1 / fps);
    near(result.frames[i].params.x, i / fps);
    near(result.frames[i].params.y, expected.y);
  }
  assert.ok(result.frames.some(frame => Math.abs(frame.params.y) > .001));
  assert.ok(result.frames.length <= 3 * fps + 1);
});

test('active channels win over idle, triggers fade back into live tracking and diagnostics follow the same writes', () => {
  const player = createMotionPlayer(manifest(idle, { ...trigger, fadeIn: 0 }), new Map([
    [idle.source, clip('x')], [trigger.source, clip('x', 2, .5)],
  ]), { ParameterSettings: [], Hotkeys: [{ Action: 'TriggerAnimation', File: 'tap.motion3.json' }] });
  player.trigger(trigger.id);
  player.step(1);
  const writes: [string, number][] = [];
  near(player.apply({}, {}, { x: -.8 }, (_, source, value) => writes.push([source, value])).x, .5);
  assert.deepEqual(writes, [['idle', 1], ['tracking', -.8], ['trigger', .5]]);
  player.step(.75);
  near(player.apply({}, {}, { x: .25 }).x, .1875);
  player.step(.5);
  near(player.apply({}, {}, { x: -.4 }).x, -.4);
  near(player.apply({}, {}, { y: 1 }).x, .25);
});

test('mergeIdleMotions uses Step at sawtooth loop seams without backward interpolation at higher frame rates', () => {
  const spin: Motion3Document = {
    Version: 3,
    Meta: { Duration: 2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'x', Segments: [0, 0, 0, 2, 4] }],
  };
  const breath = clip('y', 4, 1);
  const merged = mergeIdleMotions([
    { ref: { id: 'spin', source: 'spin', role: 'idle', fadeIn: 0 }, doc: spin },
    { ref: { id: 'breath', source: 'breath', role: 'idle', fadeIn: 0 }, doc: breath },
  ]);
  assert.equal(merged.Meta.Duration, 4);
  const spinCurve = merged.Curves.find(c => c.Id === 'x')!;
  // Cycle 0: [0,0] --Linear(0)--> [2,4]; Seam: --Step(2)--> [2,0]; Cycle 1: --Linear(0)--> [4,4].
  assert.deepEqual(spinCurve.Segments, [0, 0, 0, 2, 4, 2, 2, 0, 0, 4, 4]);
  near(evaluateMotion3Curve(spinCurve, 1.99, 4, true, true), 3.98);
  near(evaluateMotion3Curve(spinCurve, 2.0, 4, true, true), 0);
  near(evaluateMotion3Curve(spinCurve, 2.01, 4, true, true), 0.02);
  near(evaluateMotion3Curve(spinCurve, 3.99, 4, true, true), 3.98);
  near(evaluateMotion3Curve(spinCurve, 4.0, 4, true, true), 0);
});

test('timed view_rig wraps repeat parameters instead of clamping them when expressions are active', () => {
  const spinRef: MotionRef = { id: 'spin', source: 'spin', role: 'idle', fadeIn: 0 };
  const spinDoc: Motion3Document = {
    Version: 3,
    Meta: { Duration: 2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'spin', Segments: [0, 0, 0, 2, 16] }],
  };
  const snapshot: StepSnapshot = {
    canvas: [16, 16], layers: [], forms: new Map(),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters', bindings: [],
      parameters: [
        { id: 'spin', min: 0, max: 4, default: 0, repeat: true },
        { id: 'y', min: -1, max: 1, default: 0 },
      ],
    },
    motions: manifest(spinRef),
    animations: new Map([[spinRef.source, spinDoc]]),
    expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'neutral', source: 'neutral', defaultActive: true }] },
    expressionDocs: new Map([['neutral', { Type: 'Live2D Expression', Parameters: [{ Id: 'y', Value: 0.5, Blend: 'Overwrite' }] }]]),
  };
  const result = planPreview(snapshot, [{ time: 0, params: {} }, { time: 2, params: {} }]);
  // At t = 1.25s, raw spin = 10 -> wraps to 2 (would have been clamped to 4 before fix).
  near(result.frames[Math.round(1.25 * fps)].params.spin, 2);
  // At t = 1.75s, raw spin = 14 -> wraps to 2.
  near(result.frames[Math.round(1.75 * fps)].params.spin, 2);
  near(result.frames[Math.round(1.25 * fps)].params.y, 0.5);
});

test('mergeIdleMotions handles fractional periods ending with same-time Step and preserves Step across additive overlap', () => {
  // 1.2s sawtooth with explicit end Step merged into 7.2s avoids float drift decreasing segment time.
  const fractional: Motion3Document = {
    Version: 3,
    Meta: { Duration: 1.2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'x', Segments: [0, 0, 0, 1.2, 4, 2, 1.2, 0] }],
  };
  const longClip = clip('y', 7.2, 1);
  const mergedFrac = mergeIdleMotions([
    { ref: { id: 'frac', source: 'frac', role: 'idle', fadeIn: 0 }, doc: fractional },
    { ref: { id: 'long', source: 'long', role: 'idle', fadeIn: 0 }, doc: longClip },
  ]);
  assert.equal(mergedFrac.Meta.Duration, 7.2);
  const fracCurve = mergedFrac.Curves.find(c => c.Id === 'x')!;
  near(fracCurve.Segments.at(-2)!, 7.2);
  near(fracCurve.Segments.at(-1)!, 0);

  // Additive overlap on same parameter preserves Step discontinuity without backward interpolation at 120fps.
  const saw: Motion3Document = {
    Version: 3,
    Meta: { Duration: 2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'x', Segments: [0, 0, 0, 2, 4, 2, 2, 0] }],
  };
  const zeroAdd: Motion3Document = {
    Version: 3,
    Meta: { Duration: 4, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'x', Segments: [0, 0, 0, 4, 0] }],
  };
  const mergedAdd = mergeIdleMotions([
    { ref: { id: 'saw', source: 'saw', role: 'idle', fadeIn: 0 }, doc: saw },
    { ref: { id: 'zero', source: 'zero', role: 'idle', fadeIn: 0, blend: 'add' }, doc: zeroAdd },
  ], { x: 0 });
  const addCurve = mergedAdd.Curves.find(c => c.Id === 'x')!;
  // At 120fps midpoint right before t=2 (1.99167s), value must keep climbing toward 4, never interpolating back toward 0.
  assert.ok(evaluateMotion3Curve(addCurve, 1.99167, 4, true, true) > 3.95);
  near(evaluateMotion3Curve(addCurve, 2.0, 4, true, true), 0);
  assert.ok(evaluateMotion3Curve(addCurve, 3.99167, 4, true, true) > 3.95);
  near(evaluateMotion3Curve(addCurve, 4.0, 4, true, true), 0);
});

test('repeat parameters enter physics and Multiply expressions consistently with or without expressions', () => {
  const spinRef: MotionRef = { id: 'spin', source: 'spin', role: 'idle', fadeIn: 0 };
  const spinDoc: Motion3Document = {
    Version: 3,
    Meta: { Duration: 2, Fps: 60, Loop: true, AreBeziersRestricted: true },
    Curves: [{ Target: 'Parameter', Id: 'spin', Segments: [0, 0, 0, 2, 16] }],
  };
  const baseRig: StepSnapshot = {
    canvas: [16, 16], layers: [], forms: new Map(),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters', bindings: [],
      parameters: [
        { id: 'spin', min: 0, max: 4, default: 0, repeat: true },
        { id: 'out', min: -1, max: 1, default: 0 },
        { id: 'other', min: -1, max: 1, default: 0 },
      ],
    },
    physics: {
      version: 2, kind: 'physics3', fps,
      groups: [{
        id: 'drive', inputs: [{ param: 'spin', type: 'angle', weight: 100 }],
        outputs: [{ param: 'out', type: 'angle', weight: 100, vertexIndex: 1, scale: 1 }],
        normalization: { position: { minimum: -1, maximum: 1, default: 0 }, angle: { minimum: -30, maximum: 30, default: 0 } },
        vertices: [0, 1].map(y => ({ position: [0, y], radius: y, mobility: .9, delay: .8, acceleration: 1 })),
      }],
    },
    motions: manifest(spinRef),
    animations: new Map([[spinRef.source, spinDoc]]),
  };
  const withUnrelatedExpr: StepSnapshot = {
    ...baseRig,
    expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'neutral', source: 'neutral', defaultActive: true }] },
    expressionDocs: new Map([['neutral', { Type: 'Live2D Expression', Parameters: [{ Id: 'other', Value: 0.5, Blend: 'Overwrite' }] }]]),
  };
  const a = planPreview(baseRig, [{ time: 0, params: {} }, { time: 2, params: {} }]);
  const b = planPreview(withUnrelatedExpr, [{ time: 0, params: {} }, { time: 2, params: {} }]);
  const sampleIdx = Math.round(1.25 * fps);
  // Without or with unrelated expressions, spin wraps to 2 and physics output matches identically.
  near(a.frames[sampleIdx].params.spin, 2);
  near(b.frames[sampleIdx].params.spin, 2);
  near(a.frames[sampleIdx].params.out, b.frames[sampleIdx].params.out);

  // Multiply expression applies after repeat wrap (raw 10 -> wrapped 2 -> * 0.25 = 0.5, not 10 * 0.25 = 2.5).
  const withMultiply: StepSnapshot = {
    ...baseRig,
    expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'quarter', source: 'quarter', defaultActive: true }] },
    expressionDocs: new Map([['quarter', { Type: 'Live2D Expression', Parameters: [{ Id: 'spin', Value: 0.25, Blend: 'Multiply' }] }]]),
  };
  const c = planPreview(withMultiply, [{ time: 0, params: {} }, { time: 2, params: {} }]);
  near(c.frames[sampleIdx].params.spin, 0.5);

  // Direct physics solver wraps value === max identically to evaluate.js (0 === 4 mod 4).
  const solver = createPhysicsRuntime(baseRig.physics!, baseRig.parameters);
  near(solver.stabilize({ spin: 4 }).out, solver.stabilize({ spin: 0 }).out);

  // Huge additive sample counts reject before allocating sample sets.
  assert.throws(() => mergeIdleMotions([
    { ref: { id: 'a', source: 'a', role: 'idle', fadeIn: 0 }, doc: clip('x', 20.001, 1) },
    { ref: { id: 'b', source: 'b', role: 'idle', fadeIn: 0, blend: 'add' }, doc: clip('x', 20.002, 1) },
  ]), /Too many|too many/i);
});

test('a native one-shot replaces a held trigger, restarts continuously and releases to the live baseline', () => {
  const refs = ['hold', 'hit'].map(id => ({ ...trigger, id, source: id }));
  const hold = clip('hand');
  hold.Curves[0].Segments = [0, 1, 0, 2, 1];
  const keys = refs.map(({ id }) => ({ Action: 'TriggerAnimation', File: 'motion/' + id.toUpperCase() + '.motion3.json',
    StopsOnLastFrame: id === 'hold', FadeSecondsAmount: .2 }));
  const player = createMotionPlayer(manifest(...refs), new Map([['hold', hold], ['hit', clip('hand')]]),
    { ParameterSettings: [], Hotkeys: keys });
  player.trigger('hold');
  player.step(3);
  assert.equal(player.state()[0].held, true);
  player.trigger('hit');
  near(player.apply({}).hand, 1);
  player.step(.8);
  const hand = player.apply({}).hand;
  player.trigger('hit');
  near(player.apply({}).hand, hand);
  player.step(2.1);
  assert.equal(player.playing, false);
  assert.deepEqual(player.apply({}, {}, { hand: .3 }), { hand: .3 });
});

test('Cubism model effects, nested parts and timeline events include every crossed loop exactly once', () => {
  const doc = clip('x', 1);
  doc.Curves = [
    { Target: 'Model', Id: 'EyeBlink', Segments: [0, .5] },
    { Target: 'Model', Id: 'LipSync', Segments: [0, .3] },
    { Target: 'Model', Id: 'Opacity', Segments: [0, .6] },
    { Target: 'Parameter', Id: 'ParamEyeLOpen', Segments: [0, .8] },
    { Target: 'Parameter', Id: 'ParamMouthOpenY', Segments: [0, .1] },
    { Target: 'PartOpacity', Id: 'Part_ab', Segments: [0, .5] },
    { Target: 'PartOpacity', Id: 'Part_c', Segments: [0, .4] },
  ];
  doc.UserData = [{ Time: .25, Value: 'hit' }, { Time: 0, Value: 'start' }, { Time: 1, Value: 'end' }];
  const player = createMotionPlayer(manifest(idle), new Map([[idle.source, doc]]));
  const received: string[] = [];
  player.onEvent = e => received.push(e.iteration + e.value);
  player.step(0); player.step(0); player.step(.25); player.step(2); player.step(0);
  assert.deepEqual(received, ['0start', '0hit', '0end', '1start', '1hit', '1end', '2start', '2hit']);
  assert.deepEqual(player.apply({}), { ParamEyeLOpen: .4, ParamEyeROpen: .5, ParamMouthOpenY: .4 });
  const appearance = player.appearance();
  near(appearance.opacity, .6);
  assert.equal(partIdForLayer('{A-B}'), 'Part_ab');
  const frame = { parameters: {}, drawables: [{ id: 'mesh', opacity: .8, visible: true }] };
  const layers = [{ uuid: 'a-b', parentUuid: null }, { uuid: 'c', parentUuid: 'a-b' }, { uuid: 'mesh', parentUuid: 'c' }];
  const out = applyMotionAppearance(frame as any, layers as any, appearance);
  near(out.drawables[0].opacity, .16);
  near(frame.drawables[0].opacity, .8);
  player.idleEnabled = false;
  assert.deepEqual(player.appearance(), { opacity: 1, parts: new Map() });
});
