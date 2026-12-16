import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareRigPoses } from '../../cubism-export/rig-poses.ts';
import { bodyTranslationStep, bodyDistanceStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../../shared/body-nine-axis.ts';
import { checkBodyTracking, trackingMap } from '../../shared/deformer/tracking.ts';
import { checkBodyDrives, seedBodyDrives } from '../body-drives.ts';
import { createRigEvaluator, evaluateVTubeMapping } from '../../shared/deformer/index.js';
import { validateSnapshot } from '../../shared/deformer/mutate.js';
import type { NodePoseForm, PhysicsGroupDef, StepSnapshot } from '../../shared/deformer/types.js';
import type { PhysicsPrimitive } from '../../shared/physics.js';
import { authorPhysics } from '../../shared/tests/physics-fixture.ts';
import { drivers, finishBodyPose, seedBodyPose } from '../body-poses.ts';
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

function character(parts: string[], corner = false) {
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
    [bodyVerticalStep, 'bodyY', 'down', 'up', 0, 4],
    [bodyTurnStep, 'bodyX', 'left', 'right', -3, 0],
    [bodyTiltStep, 'bodyZ', 'left', 'right', -2, 0],
    [bodyDistanceStep, 'bodyDistance', 'back', 'forward', 0, -1],
  ] as const) {
    const draft = seedBodyPose(snapshot, step, source);
    const { poses } = draft.forms.get(source)!;
    for (const part of parts) {
      poses[a][part] = move(dx, dy);
      poses[b][part] = move(-dx, -dy);
    }
    if (step === bodyTurnStep && corner) poses.rightUp[parts[0]] = move(1, 0);
    snapshot = validateSnapshot(finishBodyPose(draft, step, source));
  }
  const translated = seedBodyPose(snapshot, bodyTranslationStep, 'bodyTranslation');
  const { poses } = translated.forms.get('bodyTranslation')!;
  for (const part of parts) {
    poses.left[part] = move(-1, 0);
    poses.right[part] = move(1, 0);
    poses.up[part] = move(0, -1);
    poses.down[part] = move(0, 1);
  }
  if (corner) poses.rightDown[parts[0]] = move(0, 2);
  const driven = validateSnapshot(seedBodyDrives(finishBodyPose(translated, bodyTranslationStep, 'bodyTranslation')));
  assert.deepEqual(driven.vtube, snapshot.vtube);
  return { ...driven, vtube: trackingMap(driven.parameters, { reverseX: false, reverseZ: false, movement: 'off' }) };
}

test('timed signal previews apply the Studio mapper and solver once, through a stop and an explicit return', () => {
  const s = character(['torso']);
  const turn = [{ time: 0, signals: { FaceAngleX: 0 } }, { time: .1, signals: { FaceAngleX: 10 } }];
  const stop = planPreview(s, turn);
  const mapper = createVTubeMapper(s.vtube);
  const solver = createPhysicsRuntime(s.physics!, s.parameters);
  for (const [i, frame] of stop.frames.entries()) {
    const t = Math.min(i / 6, 1);
    const raw = mapper.map({ FaceAngleX: 10 * t * t * (3 - 2 * t) }, { dt: 1 / fps });
    const expected = i ? solver.step(raw, 1 / fps) : solver.stabilize(raw);
    assert.deepEqual(frame.params, expected);
  }
  assert.ok(stop.sheet.includes(6) && stop.sheet.some(i => i > 6 && i < stop.frames.length - 1));
  assert.equal(stop.sheet.at(-1), stop.frames.length - 1);
  assert.equal(stop.tailTruncated, false);
  const focus = planPreview(s, turn, {}, { window: [.1, .35] });
  assert.deepEqual(focus.frames, stop.frames);
  assert.deepEqual(focus.sheet, Array.from({ length: 16 }, (_, i) => 6 + i));
  assert.equal(focus.physics?.stop, .1);
  assert.deepEqual(focus.physics?.span, [.1, .35]);
  assert.equal(focus.physics?.channels.fringe.decay10, stop.physics?.channels.fringe.decay10);
  const end = stop.frames.at(-1)!.params;
  assert.ok(end.ParamHeadInputX > stop.frames[6].params.ParamHeadInputX);
  assert.ok(end.ParamBodyInputX > 0);
  assert.ok(Math.abs(end.fringe) < .001);
  const returns = [...turn, { time: .3, signals: {} }, { time: .5, signals: { FaceAngleX: 0 } }];
  const back = planPreview(s, returns);
  const interrupted = planPreview(s, returns, {}, { window: [.1, .25] });
  assert.deepEqual(interrupted.frames, back.frames);
  assert.equal(interrupted.physics?.stop, .1);
  assert.equal(interrupted.physics?.channels.fringe.decay10, null);
  assert.equal(back.physics?.stop, .5);
  const rested = planPreview(s, [...turn, { time: 6, signals: {} }, { time: 7, signals: { FaceAngleX: 0 } }],
    {}, { window: [.1, .25] });
  assert.equal(rested.physics?.stop, .1);
  assert.ok(typeof rested.physics?.channels.fringe.decay10 === 'number');
  assert.ok(back.frames[18].params.ParamBodyInputX > back.frames[6].params.ParamBodyInputX);
  assert.ok(back.frames.length > 31 && back.sheet.includes(30));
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

test('absolute axes compose once, optional XY correction vanishes on each axis, distance has no Y input', () => {
  const plain = character(['torso', 'sleeve']);
  assert.deepEqual(plain.parameters.bindings.map(b => b.id), ['bodyY', 'bodyX', 'bodyZ', 'bodyDistance', 'bodyPosX', 'bodyPosY']);
  const s = character(['torso'], true);
  const ev = createRigEvaluator(s);
  const pose = (x: number, y: number) => ev.evaluate({ ParamBodyAngleX: x, ParamBodyAngleY: y }, { applyPhysics: false });
  assert.equal(pose(-10, 0).drawables[0].positions[0], -3);
  assert.equal(pose(10, 0).drawables[0].positions[0], 3);
  assert.equal(pose(0, 10).drawables[0].positions[0], 0);
  assert.equal(pose(10, 10).drawables[0].positions[0], 4);
  const near = evaluateVTubeMapping(s.vtube!, { FacePositionZ: -10 });
  assert.deepEqual(near, { ParamBodyDistanceInput: 10 });
  const frame = ev.evaluate(ev.stabilize(near), { applyPhysics: false });
  assert.ok(Math.abs(frame.parameters.ParamBodyDistance - 10) < .001);
  assert.equal(frame.parameters.ParamBodyAngleY, 0);
  assert.ok(Math.abs(frame.drawables[0].positions[1] - 1) < .001);
  for (const setting of s.vtube!.ParameterSettings) {
    if (setting.OutputLive2D === 'ParamHeadInputZ') assert.equal(setting.Smoothing, 30);
    else if (setting.OutputLive2D.startsWith('ParamHeadInput')) assert.equal(setting.Smoothing, 15);
    if (setting.OutputLive2D.startsWith('ParamBodyInput') || setting.OutputLive2D === 'ParamBodyDistanceInput') {
      assert.equal(setting.Smoothing, 20);
    }
  }
});

test('host movement preserves fixed backgrounds and limits seated XY without double depth', () => {
  const base = character(['leg']);
  for (const movement of ['off', 'minimal', 'seated'] as const) {
    const weight = { off: 0, minimal: 1, seated: 2 }[movement];
    const map = trackingMap(base.parameters, { reverseX: false, reverseZ: false, movement });
    checkBodyTracking(base.parameters, map);
    assert.throws(() => checkBodyTracking(base.parameters, trackingMap(base.parameters)), /面捕映射/);
    assert.deepEqual(map.ModelPositionMovement, { Use: !!weight, X: weight, Y: weight, Z: 0,
      SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20 });
    assert.deepEqual(evaluateVTubeMapping(map, { FacePositionX: 3.5, FacePositionY: -2.5, FacePositionZ: -3 }),
      { ParamBodyPosInputX: 10, ParamBodyPosInputY: -10, ParamBodyDistanceInput: 10 });
  }
});

test('tracking reverses either body input independently of head, static poses and physics', () => {
  const base = character(['leg']);
  for (const reverseX of [false, true]) for (const reverseZ of [false, true]) {
    const options = { reverseX, reverseZ, movement: 'minimal' as const };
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
  assert.equal(settings[2].Input[0].Source.Id, 'ParamBodyDistanceInput');
  assert.equal(settings.find(g => g.Output[0].Destination.Id === 'ParamBodyAngleX')!.Input[0].Source.Id, 'ParamBodyInputX');
});

test('distance drive overshoots and settles and can feed existing body physics groups', () => {
  const s = character(['torso']);
  const coupled: StepSnapshot = {
    ...s,
    physics: {
      ...s.physics!,
      groups: s.physics!.groups.map(g => g.id === 'BodyDriveY'
        ? { ...g, inputs: [...g.inputs, { param: 'ParamBodyDistance', type: 'x' as const, weight: 12 }] }
        : g),
    },
  };
  const [, moving, overshot, held] = sampleMotion(coupled, [
    { time: 0, params: {} },
    { time: 1 / 6, params: { ParamBodyDistanceInput: 8 } },
    { time: .35, params: {} },
    { time: 2, params: {} },
  ]);
  assert.ok(moving.params.ParamBodyDistance > 0 && moving.params.ParamBodyDistance < 8);
  assert.ok(overshot.params.ParamBodyDistance > 8);
  assert.ok(Math.abs(moving.params.ParamBodyAngleY) > .02);
  assert.ok(Math.abs(moving.params.sway) > .001);
  assert.ok(Math.abs(held.params.ParamBodyDistance - 8) < .001);
  assert.ok(Math.abs(held.params.ParamBodyAngleY) < .001);
});

test('pitch and squat have independent mapping, drivers, corners and export', () => {
  const s = character(['torso'], true);
  const ev = createRigEvaluator(s);
  const corner = (pitch: number, squat: number) => ev.evaluate({
    ParamBodyAngleX: 10, ParamBodyAngleY: pitch, ParamBodyPosY: squat,
  }, { applyPhysics: false }).drawables[0].positions[1];
  assert.equal(corner(-10, 0), 4);
  assert.equal(corner(0, -10), 3);
  assert.equal(corner(-10, -10), 7);
  for (const [angle, head, chest] of [[-18, -10, -6], [20, 10, 20 / 3]]) {
    const pitch = evaluateVTubeMapping(s.vtube!, { FaceAngleY: angle });
    assert.equal(pitch.ParamHeadInputY, head);
    assert.ok(Math.abs(pitch.ParamBodyInputY - chest) < 1e-9);
    assert.equal(ev.stabilize(pitch).ParamBodyPosY, 0);
  }
  const squat = evaluateVTubeMapping(s.vtube!, { FacePositionY: -2.5 });
  assert.deepEqual(squat, { ParamBodyPosInputY: -10 });
  assert.equal(ev.stabilize(squat).ParamBodyAngleY, 0);
  const wire = prepareRigPoses(s, [], 'bake').physics!.wire.PhysicsSettings;
  const pos = wire.find(g => g.Output[0].Destination.Id === 'ParamBodyPosY')!;
  assert.deepEqual([...new Set(pos.Input.map(v => v.Source.Id))], ['ParamBodyPosInputY']);
  const broken = structuredClone(s);
  broken.physics!.groups.find(g => g.id === 'BodyDrivePosY')!.inputs.push({ param: 'ParamAngleY', type: 'x', weight: 1 });
  assert.throws(() => checkBodyDrives(s, broken), /BodyDrivePosY/);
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
    [{ id: 'ThighSoft', inputs: [{ param: 'ParamBodyPosY', type: 'y', scale: 2.2, weight: 1 },
      { param: 'ParamBodyAngleX', type: 'x', scale: .145, weight: 1 }],
      pendulum: [{ length: 6, mobility: .78, delay: .94, acceleration: 1.6 }],
      primitives: [primitive] }],
    { shadows: [{ shadowLayerUuid: 'shade', casterLayerUuids: ['leg'] }] }));
  checkBodyDrives(base, s);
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
    time: i * .15, params: { ParamBodyPosInputY: y, ParamBodyInputX: y / 2 },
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
    [{ id: 'Pads', inputs: [{ param: 'ParamBodyPosY', type: 'y', weight: 1 }, { param: 'ParamBodyAngleX', type: 'x', weight: 1 }],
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

test('body workflow selects only the eight cumulative stages', async () => {
  const { runWorkflow } = await import('../run.ts');
  const { bodyModels } = await import('../physics-stage.ts');
  assert.equal(bodyModels.ids.length, 8);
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

test('window selects distinct samples inside the requested time span independently of the key count', () => {
  const s = { ...character(['torso']), physics: undefined, vtube: undefined };
  const keys: Key[] = [{ time: 0, params: {} }, { time: 3, params: { ParamAngleX: 9 } }];
  const view = (window: [number, number]) => planPreview(s, keys, {}, { window });
  assert.deepEqual(view([1, 2.5]).sheet, Array.from({ length: 16 }, (_, i) => 60 + 6 * i));
  assert.deepEqual(view([1.001, 1.06]).sheet, [61, 62, 63]);
  assert.deepEqual(view([3, 4]).sheet, [180]);
  assert.equal(view([0, 1]).physics, undefined);
  assert.throws(() => view([3.1, 4]), /window/);
  for (const range of [[-1, 1], [1, 1], [1, 0], [0, NaN], [0, Infinity]] as [number, number][]) {
    assert.throws(() => view(range), /window/);
  }
  assert.throws(() => planPreview(s, [{ params: {} }], {}, { window: [0, 1] }), /window/);
});

test('contact sheet retains authored times and follow-through without spending spare cells on a long stationary hold', () => {
  const snapshot = character(['torso']);
  const keys = [0, .2, .4, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((time, i) =>
    ({ time, params: { ParamHeadInputX: i === 1 ? 10 : 0 } }));
  const { sheet, frames } = planPreview(snapshot, keys.slice(0, 14));
  for (const key of keys.slice(0, 14)) assert.ok(sheet.includes(Math.round(key.time * fps)));
  assert.deepEqual(sheet, [...new Set(sheet)].sort((a, b) => a - b));
  assert.ok(sheet.some(t => t > 11 * fps && t < frames.length - 1));
  assert.equal(sheet.at(-1), frames.length - 1);
  const sparse = planPreview(snapshot, [keys[0], keys[1], keys[2], keys.at(-1)!]);
  assert.ok(sparse.sheet.some(t => t > .4 * fps && t < fps));
});
