import { fixturePose } from './pose-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareRigPoses } from '../../cubism-export/rig-poses.ts';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../../shared/body-nine-axis.ts';
import { trackingMap } from '../../shared/deformer/tracking.ts';
import { seedBodyDrives } from '../body-drives.ts';
import { createRigEvaluator, evaluateVTubeMapping } from '../../shared/deformer/index.js';
import { validateSnapshot } from '../../shared/deformer/mutate.js';
import type { NodePoseForm, PhysicsGroupDef, StepSnapshot } from '../../shared/deformer/types.js';
import type { PhysicsPrimitive } from '../../shared/physics.js';
import { authorPhysics } from '../../shared/tests/physics-fixture.ts';
import { drivers, finishBodyPose } from '../body-poses.ts';
import { createVTubeMapper } from '../../shared/deformer/vtube.js';
import { createPhysicsRuntime } from '../../shared/deformer/physics.js';
import { fps, planPreview, type Key } from '../../shared/tools/view_rig/motion.ts';

function sampleMotion(snapshot: StepSnapshot, keys: (Key & { time: number })[]) {
  const { frames } = planPreview(snapshot, keys);
  return keys.map(key => frames[Math.round(key.time * fps)]);
}

const move = (x: number, y: number): NodePoseForm => ({
  cols: 1, rows: 1, points: [[x, y], [x + 32, y], [x, y + 32], [x + 32, y + 32]],
});
const group = (id: string, input: string): PhysicsGroupDef => ({
  id, inputs: [{ param: input, type: 'x', weight: 100 }],
  normalization: { position: { minimum: -3, default: 0, maximum: 3 }, angle: { minimum: -20, default: 0, maximum: 20 } },
  outputs: [{ param: id, vertexIndex: 1, type: 'angle', scale: 10, weight: 100 }],
  vertices: [
    { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
    { position: [0, 8], mobility: .8, delay: 1, acceleration: .7, radius: 8 },
  ],
});

function character(parts: string[], corner = false, xpos = true) {
  const groups = [group('fringe', 'ParamAngleX'), group('sway', drivers.y)];
  let snapshot: StepSnapshot = {
    canvas: [32, 32], deformers: { kind: 'deformer-tree', version: 3, deformers: [] },
    layers: parts.map((name, order) => ({
      uuid: name, name, order, nodeType: 'paintlayer', parentUuid: null, visible: true, effectiveVisible: true,
      opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, 32, 32],
    })),
    forms: new Map(), physics: { version: 2, kind: 'physics3', groups, fps: 60 },
    vtube: { ParameterSettings: [] },
    parameters: { version: 1, kind: 'parameters', bindings: [],
      parameters: [...Object.values(drivers), 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'fringe', 'sway'].map(id => ({ id, min: -10, max: 10, default: 0 })) },
  };
  for (const [step, source, a, b, dx, dy] of [
    [bodyTurnStep, 'bodyX', 'left', 'right', -3, 0],
    [bodyVerticalStep, 'bodyY', 'down', 'up', 0, 4],
    [bodyTiltStep, 'bodyZ', 'left', 'right', -2, 0],
  ] as const) {
    const draft = fixturePose(snapshot, step, source, corner);
    const { poses } = draft.forms.get(source)!;
    for (const part of parts) {
      poses[a][part] = move(dx, dy);
      poses[b][part] = move(-dx, -dy);
    }
    if (step === bodyVerticalStep && corner) poses.rightUp[parts[0]] = move(1, 0);
    snapshot = validateSnapshot(finishBodyPose(draft, step));
  }
  const depth = fixturePose(snapshot, bodyZposStep, 'bodyPosZ');
  const depthPoses = depth.forms.get('bodyPosZ')!.poses;
  depthPoses.near[parts[0]] = move(0, 4);
  depthPoses.far[parts[0]] = move(0, -1);
  snapshot = validateSnapshot(finishBodyPose(depth, bodyZposStep));
  const translated = fixturePose(snapshot, bodyXposStep, 'bodyPosX', corner);
  const { poses } = translated.forms.get('bodyPosX')!;
  if (xpos) for (const part of parts) {
    poses.left[part] = move(-1, 0);
    poses.right[part] = move(1, 0);
  }
  if (corner && xpos) poses.rightShiftLeft[parts[0]] = move(0, 2);
  const driven = validateSnapshot(seedBodyDrives(finishBodyPose(translated, bodyXposStep)));
  assert.deepEqual(driven.vtube, snapshot.vtube);
  return { ...driven, vtube: trackingMap(driven.parameters, { reverseX: false, reverseZ: false, movement: xpos ? 'model' : 'off' }) };
}

test('timed signal previews apply the Studio mapper and solver once, through a stop and an explicit return', () => {
  const s = character(['torso']);
  const turn = [{ time: 0, signals: { FaceAngleX: 0 } }, { time: .1, signals: { FaceAngleX: 10 } }];
  const stop = planPreview(s, turn, {}, { physicsStats: { params: ['fringe'] } });
  const plain = planPreview(s, turn);
  assert.equal(plain.physics, undefined);
  assert.deepEqual(Object.keys(stop.physics!.channels), ['fringe']);
  assert.deepEqual(stop.physics!.sources.map(source => source.param), ['fringe']);
  assert.deepEqual(stop.physics!.span, [0, Number(((stop.frames.length - 1) / fps).toFixed(3))]);
  assert.deepEqual(plain.frames, stop.frames);
  const mapper = createVTubeMapper(s.vtube);
  const solver = createPhysicsRuntime(s.physics!, s.parameters);
  for (const [i, frame] of stop.frames.entries()) {
    const t = Math.min(i / 6, 1);
    const raw = mapper.map({ FaceAngleX: 10 * t * t * (3 - 2 * t) }, { dt: 1 / fps });
    const expected = i ? solver.step(raw, 1 / fps) : solver.stabilize(raw);
    assert.deepEqual(frame.params, expected);
  }
  assert.ok(stop.frames.length > 7);
  assert.equal(stop.tailTruncated, false);
  const focus = planPreview(s, turn, {}, { physicsStats: { params: ['fringe'], window: [.1, .35] } });
  assert.deepEqual(focus.frames, stop.frames);
  assert.equal(focus.physics?.stop, .1);
  assert.deepEqual(focus.physics?.span, [.1, .35]);
  assert.equal(focus.physics?.channels.fringe.decay10, stop.physics?.channels.fringe.decay10);
  const end = stop.frames.at(-1)!.params;
  assert.ok(end.ParamHeadInputX > stop.frames[6].params.ParamHeadInputX);
  assert.ok(end.ParamBodyInputX > 0);
  assert.ok(Math.abs(end.fringe) < .001);
  const returns = [...turn, { time: .3, signals: {} }, { time: .5, signals: { FaceAngleX: 0 } }];
  const back = planPreview(s, returns, {}, { physicsStats: { params: ['fringe'] } });
  const interrupted = planPreview(s, returns, {}, { physicsStats: { params: ['fringe'], window: [.1, .25] } });
  assert.deepEqual(interrupted.frames, back.frames);
  assert.equal(interrupted.physics?.stop, .1);
  assert.equal(interrupted.physics?.channels.fringe.decay10, null);
  assert.equal(back.physics?.stop, .5);
  const rested = planPreview(s, [...turn, { time: 6, signals: {} }, { time: 7, signals: { FaceAngleX: 0 } }],
    {}, { physicsStats: { params: ['fringe'], window: [.1, .25] } });
  assert.equal(rested.physics?.stop, .1);
  assert.ok(typeof rested.physics?.channels.fringe.decay10 === 'number');
  assert.ok(back.frames[18].params.ParamBodyInputX > back.frames[6].params.ParamBodyInputX);
  assert.ok(back.frames.length > 31);
  assert.ok(Math.abs(back.frames.at(-1)!.params.ParamBodyAngleX) < .001);
});

test('extrapolated signals reach the same parameter limits as Studio before physics', () => {
  const s = character(['torso']);
  const route = s.vtube.ParameterSettings.find(m => m.OutputLive2D === 'ParamHeadInputX')!;
  Object.assign(route, { ClampInput: false, ClampOutput: false, Smoothing: 0 });
  const limit = s.parameters.parameters.find(p => p.id === route.OutputLive2D)!.max;
  const signals = { FaceAngleX: 100 };
  assert.equal(planPreview(s, [{ signals }]).frames[0].params.ParamHeadInputX, limit);
  const turn = planPreview(s, [{ time: 0, signals: {} }, { time: .1, signals }]);
  assert.equal(turn.frames[6].params.ParamHeadInputX, limit);
  assert.equal(turn.frames.at(-1)!.params.ParamHeadInputX, limit);
});

test('direct inputs work before tracking and candidate previews match saved mappings within the editing scope', () => {
  const s = character(['torso']);
  const pending = { ...s, vtube: undefined };
  const keys: Key[] = [{ time: 0, signals: {} }, { time: .1, signals: { FaceAngleX: 10 } }];
  const candidate = { reverseX: true, reverseZ: false, movement: 'off' } as const;
  const draft = planPreview(pending, keys, { bodyMapping: true }, { candidate });
  assert.deepEqual(draft, planPreview({ ...s, vtube: trackingMap(s.parameters, candidate) }, keys));
  assert.ok(draft.frames.at(-1)!.params.ParamBodyInputX < 0);
  assert.equal(pending.vtube, undefined);
  assert.throws(() => planPreview(pending, keys), /FaceAngleX/);
  assert.throws(() => planPreview(pending, keys, {}, { candidate }), /Candidate/);
  const lockedIds = ['ParamHeadInputX'];
  const one = planPreview(s, keys, { lockedIds }).frames.at(-1)!.params;
  assert.equal(one.ParamHeadInputX, 0);
  assert.ok(one.ParamBodyInputX > 0);
  const poses: Key[] = [{ params: { ParamHeadInputX: 2 } }, { params: {} }];
  assert.deepEqual(planPreview(pending, poses).frames.map(f => f.params), poses.map(p => p.params));
  assert.throws(() => planPreview(pending, poses, { lockedIds }), /ParamHeadInputX/);
  assert.throws(() => planPreview(pending, [{ params: { ParamAngleX: 1 } }]), /ParamAngleX/);
  assert.throws(() => planPreview(s, [keys[0], { time: .2, params: {} }]), /params or signals/);
  assert.throws(() => planPreview(s, [keys[0], { time: .1, signals: {} }]), /mapped tracking signal/);
  assert.throws(() => planPreview(s, [keys[0], { ...keys[1], time: 0 }]), /increasing/);
});

test('absolute axes compose once, optional XY correction vanishes on each axis', () => {
  const plain = character(['torso', 'sleeve']);
  assert.deepEqual(plain.parameters.bindings.map(b => b.id), ['bodyX', 'bodyY', 'bodyZ', 'bodyPosZ', 'bodyPosX']);
  const s = character(['torso'], true);
  assert.equal(s.parameters.bindings.find(b => b.id === 'bodyXY')?.source, 'bodyY');
  assert.deepEqual(Object.keys(s.forms.get('bodyX')!.poses).sort(), ['left', 'right']);
  const ev = createRigEvaluator(s);
  const pose = (x: number, y: number) => ev.evaluate({ ParamBodyAngleX: x, ParamBodyAngleY: y }, { applyPhysics: false });
  assert.equal(pose(-10, 0).drawables[0].positions[0], -3);
  assert.equal(pose(10, 0).drawables[0].positions[0], 3);
  assert.equal(pose(0, 10).drawables[0].positions[0], 0);
  assert.equal(pose(10, 10).drawables[0].positions[0], 4);
  assert.deepEqual(evaluateVTubeMapping(s.vtube!, { FacePositionY: 2, FacePositionZ: -10 }), {});
  for (const setting of s.vtube!.ParameterSettings) {
    if (setting.OutputLive2D === 'ParamHeadInputZ') assert.equal(setting.Smoothing, 30);
    else if (setting.OutputLive2D.startsWith('ParamHeadInput')) assert.equal(setting.Smoothing, 15);
    if (setting.OutputLive2D.startsWith('ParamBodyInput')) {
      assert.equal(setting.Smoothing, 20);
    }
  }
});

test('depth retains independent near and far forms through shoulder tilt, physics and tracking', () => {
  const s = character(['torso', 'foot']);
  const ev = createRigEvaluator(s);
  for (const [z, y] of [[-10, 4], [-5, 2], [0, 0], [5, -.5], [10, -1]]) {
    const { drawables } = ev.evaluate({ ParamBodyAngleZ: 10, ParamBodyPosZ: z }, { applyPhysics: false });
    const point = (id: string) => Array.from(drawables.find(d => d.id === id)!.positions.slice(0, 2));
    assert.deepEqual(point('torso'), [2, y]);
    assert.deepEqual(point('foot'), [2, 0]);
    assert.equal(ev.stabilize({ ParamBodyPosZ: z }).ParamBodyPosZ, z);
  }
  assert.ok(!s.physics!.groups.some(g => g.outputs.some(o => o.param === 'ParamBodyPosZ')));
  assert.ok(!s.vtube!.ParameterSettings.some(setting => setting.OutputLive2D === 'ParamBodyPosZ'));
  assert.partialDeepStrictEqual(s.vtube!.ModelPositionMovement, { Z: 0 });
});

test('a held lateral position interpolates grounded stances, including between the guide samples', () => {
  const base = character(['leftFoot', 'rightFoot', 'torso'], false, false);
  const draft = fixturePose(base, bodyXposStep, 'bodyPosX');
  const { poses } = draft.forms.get('bodyPosX')!;
  assert.deepEqual(draft.parameters.bindings.filter(b => b.source === 'bodyPosX').map(b => b.id), ['bodyPosX', 'bodyXPosX']);
  poses.left = { leftFoot: move(-4, 0), torso: move(-2, 0) };
  poses.right = { rightFoot: move(4, 0), torso: move(2, 0) };
  const ev = createRigEvaluator(validateSnapshot(finishBodyPose(draft, bodyXposStep)));
  for (const shift of [-10, -5, -2.5, 0, 2.5, 5, 10]) {
    const { drawables } = ev.evaluate({ ParamBodyPosX: shift }, { applyPhysics: false });
    const point = (id: string) => Array.from(drawables.find(d => d.id === id)!.positions.slice(0, 2));
    assert.deepEqual(point('leftFoot'), [Math.min(shift, 0) * 0.4, 0]);
    assert.deepEqual(point('rightFoot'), [Math.max(shift, 0) * 0.4, 0]);
    assert.deepEqual(point('torso'), [shift * 0.2, 0]);
  }
});

test('lateral tracking chooses model, host or neither, never both', () => {
  const base = character(['leg']);
  for (const movement of ['off', 'model', 'host'] as const) {
    const map = trackingMap(base.parameters, { reverseX: false, reverseZ: false, movement });
    assert.deepEqual(map.ModelPositionMovement, { Use: movement === 'host', X: movement === 'host' ? 2 : 0, Y: 0, Z: 0,
      SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20 });
    assert.deepEqual(evaluateVTubeMapping(map, { FacePositionX: 3.5, FacePositionY: -2.5, FacePositionZ: -3 }),
      movement === 'model' ? { ParamBodyPosInputX: 10 } : {});
  }
});

test('skipping a shift leaves no binding, shading, driver or tracking target', () => {
  const s = character(['seat'], false, false);
  assert.deepEqual(s.parameters.parameters.filter(p => p.id.startsWith('ParamBodyPos')).map(p => p.id), ['ParamBodyPosZ']);
  assert.ok(!s.physics!.groups.some(g => g.id === 'BodyDrivePosX'));
  const options = { reverseX: false, reverseZ: false };
  for (const movement of ['host', 'off'] as const) {
    assert.ok(trackingMap(s.parameters, { ...options, movement }).ParameterSettings.length > 0);
  }
  assert.throws(() => trackingMap(s.parameters, { ...options, movement: 'model' }), /ParamBodyPosInputX/);
  const draft = fixturePose(s, bodyXposStep, 'bodyPosX');
  draft.forms.get('bodyPosX')!.poses.right.seat = move(1, 0);
  assert.equal(finishBodyPose(draft, bodyXposStep), draft);
});

test('non-centred angle and shift ranges retain the original rest key through tracking and drives', () => {
  const base = character(['leg']);
  const targets = ['ParamAngleX', 'ParamBodyAngleX', 'ParamBodyPosX'];
  base.parameters.parameters = base.parameters.parameters.filter(p => !p.id.includes('Input'));
  base.physics!.groups = base.physics!.groups.filter(g => !g.id.includes('Drive'));
  for (const id of targets) Object.assign(base.parameters.parameters.find(p => p.id === id)!, { min: -14, max: 26, default: 2 });
  const driven = seedBodyDrives(base);
  for (const reverseX of [false, true]) {
    const doc = trackingMap(driven.parameters, { reverseX, reverseZ: false, movement: 'model' });
    const neutral = evaluateVTubeMapping(doc, { FaceAngleX: 0, FacePositionX: 0 });
    for (const id of ['ParamHeadInputX', 'ParamBodyInputX', 'ParamBodyPosInputX']) assert.ok(Math.abs(neutral[id] - 2) < 1e-6);
    for (const id of targets) {
      const drive = driven.physics!.groups.find(g => g.outputs.some(o => o.param === id))!;
      assert.deepEqual(drive.normalization.angle, { minimum: -14, maximum: 26, default: 6 });
    }
  }
});

test('tracking reverses either body input independently of head, static poses and physics', () => {
  const base = character(['leg']);
  for (const reverseX of [false, true]) for (const reverseZ of [false, true]) {
    const options = { reverseX, reverseZ, movement: 'model' as const };
    const s = { ...base, vtube: trackingMap(base.parameters, options) };
    assert.equal(s.parameters, base.parameters);
    assert.equal(s.physics, base.physics);
    assert.deepEqual(trackingMap(s.parameters, options), s.vtube);
    const raw = evaluateVTubeMapping(s.vtube, { FaceAngleX: 12.5, FaceAngleY: -8.5, FaceAngleZ: 12.5 });
    const { ParamBodyInputY, ...other } = raw;
    assert.ok(Math.abs(ParamBodyInputY + 8.5 / 3) < 1e-9);
    assert.deepEqual(other, { ParamBodyInputX: reverseX ? -5 : 5, ParamBodyInputZ: reverseZ ? -5 : 5,
      ParamHeadInputX: 5, ParamHeadInputY: -5, ParamHeadInputZ: 5 });
  }
});

test('small turn leads, overshoots and settles with temporary cross-axis motion and downstream response', () => {
  const s = character(['torso']);
  const t = sampleMotion(s, [{ time: 0, params: {} },
    { time: 1 / 6, params: { ParamHeadInputX: 2, ParamBodyInputX: 2 } }, { time: .35, params: {} }, { time: 2, params: {} }]);
  const { params: start } = t[1], { params: rest } = t[3];
  assert.ok(start.ParamAngleX > start.ParamBodyAngleX && start.ParamBodyAngleX > 0);
  assert.ok(Math.abs(start.ParamBodyAngleZ) > .05 && Math.abs(start.ParamBodyAngleY) > .02);
  assert.ok(Math.abs(start.fringe) > .01 && Math.abs(start.sway) > .001);
  assert.ok(t[2].params.ParamBodyAngleX > 2 && t[2].params.ParamBodyAngleX < 2.5);
  assert.ok(Math.abs(rest.ParamBodyAngleX - 2) < .001 && Math.abs(rest.ParamBodyAngleY) < .001 && Math.abs(rest.ParamBodyAngleZ) < .001);
  for (const a of [1, -3, 6]) {
    const [, moving, held] = sampleMotion(s, [{ time: 0, params: {} },
      { time: .3, params: { ParamHeadInputX: a / 3 } }, { time: 2, params: {} }]);
    assert.ok(Math.abs(moving.params.ParamBodyAngleZ) > .01);
    assert.ok(Math.abs(held.params.ParamBodyAngleY) < .001 && Math.abs(held.params.ParamBodyAngleZ) < .001);
  }
  const { PhysicsSettings: settings } = prepareRigPoses(s, [], 'bake').physics!.wire;
  assert.deepEqual(settings.map(g => g.Output[0].Destination.Id), s.physics!.groups.map(g => g.outputs[0].param));
  assert.equal(settings[0].Input[0].Source.Id, 'ParamBodyPosInputX');
  assert.equal(settings.find(g => g.Output[0].Destination.Id === 'ParamBodyAngleX')!.Input[0].Source.Id, 'ParamBodyInputX');
});

test('lateral drive overshoots and settles and can feed existing body physics groups', () => {
  const s = character(['torso']);
  const coupled: StepSnapshot = {
    ...s,
    physics: {
      ...s.physics!,
      groups: s.physics!.groups.map(g => g.id === 'BodyDriveY'
        ? { ...g, inputs: [...g.inputs, { param: 'ParamBodyPosX', type: 'x' as const, weight: 12 }] }
        : g),
    },
  };
  const [, moving, overshot, held] = sampleMotion(coupled, [
    { time: 0, params: {} },
    { time: 1 / 6, params: { ParamBodyPosInputX: 8 } },
    { time: .35, params: {} },
    { time: 2, params: {} },
  ]);
  assert.ok(moving.params.ParamBodyPosX > 0 && moving.params.ParamBodyPosX < 8);
  assert.ok(overshot.params.ParamBodyPosX > 8);
  assert.ok(Math.abs(moving.params.ParamBodyAngleY) > .02);
  assert.ok(Math.abs(moving.params.sway) > .001);
  assert.ok(Math.abs(held.params.ParamBodyPosX - 8) < .001);
  assert.ok(Math.abs(held.params.ParamBodyAngleY) < .001);
});

test('pitch and lateral shift have independent mapping, drivers, corners and export', () => {
  const s = character(['torso'], true);
  const ev = createRigEvaluator(s);
  const corner = (pitch: number, shift: number) => ev.evaluate({
    ParamBodyAngleX: 10, ParamBodyAngleY: pitch, ParamBodyPosX: shift,
  }, { applyPhysics: false }).drawables[0].positions[1];
  assert.equal(corner(-10, 0), 4);
  assert.equal(corner(0, -10), 2);
  assert.equal(corner(-10, -10), 6);
  for (const [angle, head, chest] of [[-18, -10, -6], [20, 10, 20 / 3]]) {
    const pitch = evaluateVTubeMapping(s.vtube!, { FaceAngleY: angle });
    assert.equal(pitch.ParamHeadInputY, head);
    assert.ok(Math.abs(pitch.ParamBodyInputY - chest) < 1e-9);
    assert.equal(ev.stabilize(pitch).ParamBodyPosX, 0);
  }
  const shift = evaluateVTubeMapping(s.vtube!, { FacePositionX: -3.5 });
  assert.deepEqual(shift, { ParamBodyPosInputX: -10 });
  assert.equal(ev.stabilize(shift).ParamBodyAngleY, 0);
  const wire = prepareRigPoses(s, [], 'bake').physics!.wire.PhysicsSettings;
  const pos = wire.find(g => g.Output[0].Destination.Id === 'ParamBodyPosX')!;
  assert.deepEqual([...new Set(pos.Input.map(v => v.Source.Id))], ['ParamBodyPosInputX']);
});

for (const primitive of [
  { partId: 'leg', type: 'jelly', anchor: [1544, 3950], fixedRatio: .64, maxAngle: 0, squash: .035, verticalAmplitude: 5 },
  { partId: 'leg', type: 'cushion', center: [1544, 2310], radius: [145, 390], rotation: -6, amplitude: [3, 5], squash: .035 },
] satisfies PhysicsPrimitive[]) test(
  `${primitive.type} thigh recoil stays above the knee through stops, reversals and mesh resampling`, () => {
  const base = character(['torso']);
  base.canvas = [2400, 4096];
  // Whole-leg art, fractional 12-column control spacing and a clipped sock gradient.
  base.layers.push({ ...base.layers[0], uuid: 'leg', name: 'leg', order: 1, bbox: [1340, 1878, 1746, 3965] },
    { ...base.layers[0], uuid: 'shade', name: 'shade', order: 2, bbox: [1340, 3104, 1746, 3965] });
  const s = validateSnapshot(authorPhysics({ base, taskRoot: '', stepDir: '', drivers, angleRange: 10, source: 'physics' },
    [{ id: 'ThighSoft', inputs: [{ param: 'ParamBodyPosX', type: 'y', scale: 2.2, weight: 1 },
      { param: 'ParamBodyAngleX', type: 'x', scale: .145, weight: 1 }],
      pendulum: [{ length: 6, mobility: .78, delay: .94, acceleration: 1.6 }],
      primitives: [primitive] }],
    { shadows: [{ shadowLayerUuid: 'shade', casterLayerUuids: ['leg'] }] }));
  const ev = createRigEvaluator(s);
  const mesh = (params: Record<string, number>, id: string) =>
    ev.evaluate(params, { applyPhysics: false }).drawables.find(d => d.id === id)!.positions;
  const rest = mesh({}, 'leg'), shade = mesh({}, 'shade');
  const pitch = planPreview(s, [0, -10, -10, 10, 0].map((y, i) => ({
    time: i * .15, params: { ParamHeadInputY: y, ParamBodyInputY: y },
  }))).frames;
  for (const { params } of pitch) {
    assert.deepEqual(mesh(params, 'leg'), rest);
    assert.deepEqual(mesh(params, 'shade'), shade);
  }
  const frames = planPreview(s, [0, -5, -10, -10, 10, 10, 0, 0].map((y, i) => ({
    time: i * .15, params: { ParamBodyPosInputX: y, ParamBodyInputX: y / 2 },
  }))).frames;
  let recoil = 0;
  for (const { params } of frames) {
    const leg = mesh(params, 'leg');
    assert.deepEqual(mesh(params, 'shade'), shade);
    for (let i = 0; i < rest.length; i += 2) {
      if (rest[i + 1] < 2780) {
        recoil = Math.max(recoil, Math.abs(leg[i + 1] - rest[i + 1]));
      } else {
        assert.equal(leg[i], rest[i]);
        assert.equal(leg[i + 1], rest[i + 1]);
      }
    }
  }
  assert.ok(recoil > 1);
});

test('two cushions add on one layer in rest space, compile native forms and export all lag chains', () => {
  const base = character(['cloth']);
  base.layers[0].name = 'Coat';
  base.layers.push({ ...base.layers[0], uuid: 'trim', name: 'Trim', order: 1, bbox: [10, 8, 22, 24] },
    { ...base.layers[0], uuid: 'shade', name: 'Shade', order: 2 });
  const pad = (x: number, partId = 'Coat') => ({
    type: 'cushion' as const, partId, center: [x, 16] as [number, number],
    radius: [8, 8] as [number, number], amplitude: [2, 3] as [number, number], squash: .1,
  });
  const source = 'forms/physics.json';
  const build = (xs: number[]) => validateSnapshot(authorPhysics({ base, taskRoot: '', stepDir: '', drivers, angleRange: 10, source },
    [{ id: 'Pads', inputs: [{ param: 'ParamBodyPosX', type: 'y', weight: 1 }, { param: 'ParamBodyAngleX', type: 'x', weight: 1 }],
      pendulum: [{ length: 6, mobility: .8, delay: .9, acceleration: 1.6 }],
      primitives: xs.flatMap(x => [pad(x), pad(x, 'trim')]) }],
    { shadows: [{ shadowLayerUuid: 'shade', casterLayerUuids: ['cloth'] }] }));
  const s = build([12, 20]);
  assert.equal(s.physics!.kind, 'physics3');
  assert.deepEqual(s.forms.get(source), build([20, 12]).forms.get(source));
  const poses = s.forms.get(source)!.poses;
  const form = poses.Pads_swing_0_8;
  assert.deepEqual(form.shade, form.cloth);
  const xAt = (id: string, u: number) => (form[id].points as number[])[2 * (form[id].rows! / 2 * (form[id].cols! + 1) + u)];
  // Both half-radius weights are 1/2 at x=16. Each center receives only its own pad.
  assert.deepEqual([0, 6, 8, 10, 16].map(i => xAt('cloth', i)), [0, 14, 18, 22, 32]);
  assert.equal(xAt('trim', form.trim.cols! / 2), 18);
  assert.ok(poses.Pads_lift_0_6 && poses.Pads_yield_8_8 && poses.Pads_sideYield_4_10);
  const wire = prepareRigPoses(s, [], 'bake').physics!.wire.PhysicsSettings;
  assert.deepEqual(wire.slice(-4).map(g => g.Id), ['Pads', 'ParamLift_Pads_0', 'ParamShapeLag_Pads', 'ParamSideLag_Pads']);
});

test('body workflow selects only the current cumulative stages', async () => {
  const { runWorkflow } = await import('../run.ts');
  const { bodyModels } = await import('../physics-stage.ts');
  assert.deepEqual(bodyModels.ids, [
    'step01_body-x', 'step02_body-y', 'step03_body-z',
    'step04_zpos', 'step05_xpos', 'step06_body-shading', 'step07_body-physics',
  ]);
  assert.equal(bodyModels.stage(bodyZposStep).previous, bodyModels.stage(bodyTiltStep));
  assert.equal(bodyModels.stage(bodyXposStep).previous, bodyModels.stage(bodyZposStep));
  for (const step of ['step01_body-y', 'step02_body-x', 'step04_body-distance', 'step94_body-distance', 'step05_body-translation']) {
    await assert.rejects(runWorkflow({ name: 'example', step, dryRun: true }));
  }
  await assert.rejects(runWorkflow({ name: 'example', step: 'step03_body-plan', dryRun: true }));
});

test('timed previews pass through unequal same-direction keys, ease at reversals and hold sparse channels', () => {
  const s = { ...character(['torso']), physics: undefined, vtube: undefined };
  const track = (seconds: number) => planPreview(s, [
    { time: 0, params: {} },
    { time: seconds, params: { ParamAngleX: 3, ParamAngleY: -8 } },
    { time: 3 * seconds, params: { ParamAngleX: 9 } },
    { time: 4 * seconds, params: { ParamAngleX: -10 } },
    { time: 5 * seconds, params: {} },
  ]).frames.map(f => f.params);
  const fast = track(.2), slow = track(.4);
  const x = fast.map(f => f.ParamAngleX);
  assert.equal(x[0], 0);
  assert.equal(x[12], 3);
  assert.equal(x[36], 9);
  assert.equal(x[48], -10);
  assert.ok(x[1] > 0 && x[1] < x[6] / 6);
  assert.ok(x[13] - x[11] > .4);
  assert.ok(x[36] - x[35] < x[24] - x[23]);
  assert.ok(x.slice(1, 37).every((v, i) => v > x[i]));
  assert.ok(x.slice(37, 49).every((v, i) => v < x[i + 36]));
  assert.ok(x.slice(48).every(v => v === -10));
  assert.ok(fast.slice(12).every(f => f.ParamAngleY === -8));
  assert.deepEqual(slow.filter((_,i) => i % 2 === 0), fast);
});

test('physics stats require named outputs, and their window keeps the entire recording', () => {
  const s = character(['torso']);
  const keys: Key[] = [{ time: 0, params: {} }, { time: 3, params: { ParamHeadInputX: 9 } }];
  const view = (window: [number, number]) => planPreview(s, keys, {}, { physicsStats: { params: ['fringe'], window } });
  const entire = planPreview(s, keys).frames;
  assert.ok(entire.length > 3 * fps);
  assert.deepEqual(view([1, 2.5]).frames, entire);
  assert.deepEqual(view([1.001, 1.06]).frames, entire);
  assert.deepEqual(view([3, 4]).frames, entire);
  assert.throws(() => view([entire.length / fps, entire.length / fps + 1]), /window/);
  for (const range of [[-1, 1], [1, 1], [1, 0], [0, NaN], [0, Infinity]] as [number, number][]) {
    assert.throws(() => view(range), /window/);
  }
  assert.throws(() => planPreview(s, [{ params: {} }], {}, { physicsStats: { params: ['fringe'] } }), /timed/);
  for (const params of [[], ['ParamHeadInputX'], ['fringe', 'missing']]) {
    assert.throws(() => planPreview(s, keys, {}, { physicsStats: { params } }), /physics output/);
  }
  const selected = planPreview(s, keys, {}, { physicsStats: { params: ['fringe', 'ParamAngleX'] } });
  assert.deepEqual(Object.keys(selected.physics!.channels), ['fringe', 'ParamAngleX']);
  assert.deepEqual(selected.frames, entire);
});

test('many keys still render every tick and the full follow-through', () => {
  const snapshot = character(['torso']);
  const keys = Array.from({ length: 16 }, (_, i) => ({ time: i / 10, params: { ParamHeadInputX: i % 2 ? 10 : 0 } }));
  const { frames } = planPreview(snapshot, keys);
  for (const key of keys) assert.equal(frames[Math.round(key.time * fps)].params.ParamHeadInputX, key.params.ParamHeadInputX);
  assert.ok(frames.length > 1.5 * fps + 1);
});
