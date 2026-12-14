import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareRigPoses } from '../../cubism-export/rig-poses.ts';
import { bodyDistanceStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../../shared/body-nine-axis.ts';
import { BODY_INPUT_SMOOTHING, HEAD_INPUT_SMOOTHING, HEAD_ROLL_SMOOTHING, seedBodyDistanceDrive, seedBodyDrives, setBodyDirections } from '../body-drives.ts';
import { createRigEvaluator, evaluateVTubeMapping } from '../../shared/deformer/index.js';
import { validateSnapshot } from '../../shared/deformer/mutate.js';
import type { NodePoseForm, PhysicsGroupDef, StepSnapshot } from '../../shared/deformer/types.js';
import { sampleMotion } from '../../shared/tools/edit_physics/index.ts';
import { drivers, finishBodyPose, seedBodyPose } from '../body-poses.ts';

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
    if (step === bodyDistanceStep) snapshot = validateSnapshot(seedBodyDistanceDrive(seedBodyDrives(snapshot)));
    const draft = seedBodyPose(snapshot, step, source);
    const { poses } = draft.forms.get(source)!;
    for (const part of parts) {
      poses[a][part] = move(dx, dy);
      poses[b][part] = move(-dx, -dy);
    }
    if (step === bodyTurnStep && corner) poses.rightUp[parts[0]] = move(1, 0);
    snapshot = validateSnapshot(finishBodyPose(draft, step, source));
  }
  return snapshot;
}

test('absolute axes compose once, optional XY correction vanishes on each axis, distance has no Y input', () => {
  const plain = character(['torso', 'sleeve']);
  assert.deepEqual(plain.parameters.bindings.map(b => b.id), ['bodyY', 'bodyX', 'bodyZ', 'bodyDistance']);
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
    if (setting.OutputLive2D === 'ParamHeadInputZ') assert.equal(setting.Smoothing, HEAD_ROLL_SMOOTHING);
    else if (setting.OutputLive2D.startsWith('ParamHeadInput')) assert.equal(setting.Smoothing, HEAD_INPUT_SMOOTHING);
    if (setting.OutputLive2D.startsWith('ParamBodyInput') || setting.OutputLive2D === 'ParamBodyDistanceInput') {
      assert.equal(setting.Smoothing, BODY_INPUT_SMOOTHING);
    }
  }
});

test('tracking reverses either body input independently of head, static poses and physics', () => {
  const base = character(['leg']);
  for (const reverseX of [false, true]) for (const reverseZ of [false, true]) {
    const s = setBodyDirections(base, { reverseX, reverseZ });
    assert.equal(s.parameters, base.parameters);
    assert.equal(s.physics, base.physics);
    assert.deepEqual(setBodyDirections(s, { reverseX, reverseZ }), s);
    const raw = evaluateVTubeMapping(s.vtube, { FaceAngleX: 15, FaceAngleY: -15, FaceAngleZ: 15 });
    assert.deepEqual(raw, { ParamBodyInputX: reverseX ? -5 : 5, ParamBodyInputY: -5, ParamBodyInputZ: reverseZ ? -5 : 5,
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
  assert.equal(settings[0].Input[0].Source.Id, 'ParamBodyDistanceInput');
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
