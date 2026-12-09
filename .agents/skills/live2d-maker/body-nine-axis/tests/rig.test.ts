import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import {
  DEFAULT_BODY_LEAN_DYNAMICS, DEFAULT_BODY_Y_DYNAMICS, bodyCapabilities, bodyKeyformAt, createBodyPointDeformer,
  evaluateBodyCoupledPose, evaluateBodyLeanCoupledY, evaluateBodyPoints, evaluateBodyYSquatKneeInward, evaluateBodyYSquatShadow,
  evaluateHeadMountPose, hasBodySecondaryCoupling, lattice, resolveBodyHeadCoupling, resolveBodyLeanDynamics,
  resolveBodySecondaryCoupling, resolveBodyYDynamics, settleBodyYSpring, validateBodyNineAxis, type BodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import {
  BODY_KNEE_INWARD_KEYS, BODY_LEAN_KEYS, BODY_X_KEYS, BODY_Y_KEYS, BODY_Z_KEYS, MIN_BODY_JACOBIAN,
  bodyRigBindings, bodyRigPose, guessBodyRig, solveBodyLean, solveBodyX, solveBodyY, solveBodyZ,
  suggestBodyLean, suggestBodyX, suggestBodyY, suggestBodyZ, validateBodyLeanPose, validateBodyXPose,
  validateBodyZPose, type BodyRig, type BodyXInputs,
} from '../solver/index.js';
import { evaluateHeadCoupledPose, type HeadNineAxis, type Point } from '../../shared/nine-axis-model.js';
import { prepareHeadRoll } from '../../nine-axis/head-roll.ts';
import { joint } from '../../nine-axis/tests/axis-fixtures.ts';
import { kraLayers } from '../../shadow/delivery.ts';
import { kraInheritedAttachments } from '../kra-materials.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import type { AgentOptions, AgentTask } from '../../shared/agents/dispatcher.ts';
import { linkFile } from '../../shared/tests/link-fixture.ts';
import { flatPaintStack } from '../../shared/tests/paint-stack-fixture.ts';
import type { FunctionTool } from '../../shared/harness/function-tools.ts';
import { bodyNineAxisArtifacts, bodyStepFiles } from '../../shared/body-nine-axis.ts';
import { readBodyProgress, saveBodyProgress } from '../body-progress.ts';
import { createBodyRigTool } from '../rig-tool.ts';
import { createBodyYTool, verifyBodyYDelivery } from '../y-tool.ts';
import { runWorkflow } from '../run.ts';
import { createBodyPlanTool, readBodyPlan, verifyBodyPlanDelivery } from '../plan-tool.ts';
import { createBodyXTool, readBodyXState, verifyBodyXDelivery } from '../x-tool.ts';
import { createBodyZTool, readBodyZState, verifyBodyZDelivery } from '../z-tool.ts';
import { createBodyLeanTool, readBodyLeanState, verifyBodyLeanDelivery } from '../lean-tool.ts';
import { createBodyEditTool } from '../edit-tool.ts';
import { createBodyViewTool } from '../view-tool.ts';

const close = (a: ArrayLike<number>, b: ArrayLike<number>, tolerance = .001) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < tolerance, `${a[i]} ≈ ${b[i]}`);
};
const points = (coords: Float32Array) => Array.from({ length: coords.length / 2 }, (_, i) => [coords[2 * i], coords[2 * i + 1]]);
const makePart = (id: string, bbox: number[], partId = id) => {
  const [x, y, right, bottom] = bbox;
  const grid = { bbox, cols: 2, rows: 2 };
  return { ...grid, id, partId, level: 'body' as const, texture: 'layers/' + id + '.png', textureBounds: [x, y, right - x, bottom - y],
    interpolation: 'smooth' as const, keyforms: { '0': points(lattice(grid)) } };
};
const doc = () => validateBodyNineAxis({
  version: 2, kind: 'body-nine-axis', canvas: [200, 240], axis: 100,
  guides: { framing: 'full-body', bodyBounds: [48, 21, 152, 228], neckBounds: [92, 20, 108, 43], waistY: 110, axis: 100 },
  headMount: { nodeId: 'head_mount', pivot: [100, 29] },
  levels: [{ id: 'body', includes: ['body'] }], deformers: [],
  parts: [
    makePart('torso', [64, 35, 136, 112]),
    makePart('front_panel', [75, 55, 125, 94]),
    makePart('back_panel', [75, 55, 125, 94]),
    makePart('neck', [92, 20, 108, 43]),
    makePart('leg_left', [48, 109, 85, 228], 'legs/left'),
    makePart('leg_right', [115, 109, 152, 228], 'legs/right'),
    makePart('skirt', [57, 88, 143, 160]),
    { ...makePart('head_mount', [86, 14, 114, 43]), role: 'head_mount', material: 'transparent' },
  ],
});
const rig: BodyRig = {
  framing: 'full-body', pelvis: [100, 110], chest: [100, 66], neckBase: [100, 43], headPivot: [100, 29],
  legs: {
    left: { hip: [79, 110], knee: [59, 162], ankle: [69, 218], contact: [72, 227] },
    right: { hip: [121, 110], knee: [141, 162], ankle: [131, 218], contact: [128, 227] },
  },
  assignments: {
    front_panel: { region: 'upper_body', depth: 'front' },
    back_panel: { region: 'upper_body', depth: 'back' },
    skirt: { region: 'skirt' },
  },
};
const solveY = {
  down: { pelvisDrop: 8, upperPitch: 5, shoulderShift: 1 },
  up: { pelvisDrop: -2, upperPitch: -3 },
  kneeInward: { kneeInwardPx: 6 },
};

test('Body Y bakes both full-body endpoints and midpoints, preserves rest and other axes, and plants the mesh of both feet', () => {
  const source = doc();
  const torso = source.parts[0];
  const shift = (x: number, y: number) => torso.keyforms['0'].map(([px, py]) => [px + x, py + y]);
  torso.keyforms['10'] = shift(4, 0);
  torso.keyformsZ = { '10': shift(-3, 0) };
  torso.keyformsXZ = { '10,10': shift(2, 1) };
  torso.keyformsY = { '10': shift(0, -1) };
  torso.keyformsXY = { '10,10': shift(7, -1) };
  const oldLeg = source.parts.find(p => p.id === 'leg_left')!;
  oldLeg.keyforms['10'] = oldLeg.keyforms['0'].map(([x, y]) => [x + y * .025, y - 2]);
  const before = structuredClone(source);
  const result = solveBodyY(source, rig, solveY);
  assert.deepEqual(source, before);
  assert.deepEqual(solveBodyY(source, rig, solveY), result);
  const { doc: out, diagnostics, poses } = result;
  assert.deepEqual(out.parameters?.find(p => p.id === 'ParamBodyAngleY')?.keys, BODY_Y_KEYS);
  for (const part of out.parts) {
    assert.deepEqual(Object.keys(part.keyformsY!).map(Number).sort((a,b) => a-b), [-10, -5, 5, 10]);
    const base = source.parts.find(p => p.id === part.id)!;
    const original = createBodyPointDeformer(source)(base, lattice(part));
    close(evaluateBodyPoints(out, part), original);
  }
  for (const id of ['leg_left', 'leg_right', 'skirt']) assert.ok(out.parts.find(p => p.id === id)!.rows >= 8);
  const leg = out.parts.find(p => p.id === oldLeg.id)!;
  const samples = Float32Array.from([68, 116.5, 52, 140.8, 61.4, 163.2, 80.7, 211]);
  close(createBodyPointDeformer(out, 10)(leg, samples), createBodyPointDeformer(source, 10)(oldLeg, samples));
  for (const key of ['keyforms', 'keyformsZ', 'keyformsXZ'] as const) assert.deepEqual(out.parts[0][key], before.parts[0][key]);
  assert.equal(bodyKeyformAt(out.parts[0], 10, 10)[0] - bodyKeyformAt(out.parts[0], 0, 10)[0], 7);
  for (const direction of ['down', 'up'] as const) {
    assert.ok(diagnostics.y[direction]!.minJacobian >= MIN_BODY_JACOBIAN);
    assert.ok(diagnostics.y[direction]!.anchorErrorPx < .5);
    assert.ok(diagnostics.y[direction]!.legClearancePx! > 0);
  }
  for (const y of BODY_Y_KEYS) {
    const pose = bodyRigPose(rig, poses, diagnostics, y);
    const map = createBodyPointDeformer(out, 0, y);
    close(map(out.parts[3], Float32Array.from(rig.headPivot)), pose.headPivot);
    for (const side of ['left', 'right'] as const) {
      const rest = rig.legs![side], leg = pose.legs![side];
      assert.equal(leg.locked, true);
      close(leg.contact, rest.contact);
      close(map(out.parts.find(p => p.id === 'leg_' + side)!, Float32Array.from(rest.contact)), rest.contact, .5);
      // Frontal perspective compression/extension keeps vertical hip->knee->ankle ordering intact.
      assert.ok(leg.hip[1] < leg.knee[1] && leg.knee[1] < leg.ankle[1]);
    }
  }
  const downPose = bodyRigPose(rig, poses, diagnostics, -10);
  // Pure Body Y keeps knees vertically straight (no involuntary inward/outward X bend).
  close([downPose.legs!.left.knee[0], downPose.legs!.right.knee[0]], [rig.legs!.left.knee[0], rig.legs!.right.knee[0]]);
  // Thigh absorbs more vertical compression than shin (thighRatio default 0.68 > 0.5).
  const hipDrop = downPose.legs!.left.hip[1] - rig.legs!.left.hip[1];
  const kneeDrop = downPose.legs!.left.knee[1] - rig.legs!.left.knee[1];
  assert.ok(kneeDrop > 0 && kneeDrop < hipDrop * 0.45, 'thigh-dominant compression drops knee less than half of hip drop');
  // Skirt hem drops with pelvis gravity (skirtDrop=1.0) instead of being vertically squashed by compressed legs.
  const skirtPart = out.parts.find(p => p.id === 'skirt')!;
  const skirtDeform = createBodyPointDeformer(out, 0, -10);
  const skirtWaistY = skirtDeform(skirtPart, Float32Array.from([100, 110]))[1] - 110;
  const skirtHemY = skirtDeform(skirtPart, Float32Array.from([100, 158]))[1] - 158;
  close([skirtWaistY, skirtHemY], [8, 8], 0.35);
  // Independent ParamBodyKneeInward moves knees inward while strictly locking hips and feet.
  assert.deepEqual(out.parameters?.find(p => p.id === 'ParamBodyKneeInward')?.keys, BODY_KNEE_INWARD_KEYS);
  const inwardPose = bodyRigPose(rig, poses, diagnostics, -10, undefined, undefined, undefined,
    { value: 10, pose: result.kneeInward, diagnostics });
  assert.ok(inwardPose.legs!.left.knee[0] > rig.legs!.left.knee[0] + 4);
  assert.ok(inwardPose.legs!.right.knee[0] < rig.legs!.right.knee[0] - 4);
  close(inwardPose.legs!.left.contact, rig.legs!.left.contact);
  close(inwardPose.legs!.right.contact, rig.legs!.right.contact);
  const inwardDeform = createBodyPointDeformer(out, 0, 0, 0, 0, 10);
  close(inwardDeform(out.parts.find(p => p.id === 'torso')!, Float32Array.from([100, 70])), [100, 70], .01);
});

test('Body Y supports explicit thighRatio, skirtDrop, independent kneeInward, yDynamics & damped spring settling, and soft-tissue muscleFlow', () => {
  const suggested = suggestBodyY(rig);
  assert.ok(suggested.down.pelvisDrop > 0 && suggested.up.pelvisDrop < 0);
  assert.equal(suggested.down.thighRatio, .68);
  assert.equal(suggested.down.skirtDrop, 1);
  assert.ok(suggested.kneeInward && suggested.kneeInward.kneeInwardPx > 0);
  assert.deepEqual(suggested.yDynamics, DEFAULT_BODY_Y_DYNAMICS);
  assert.ok(suggested.down.muscleFlow! > 0 && suggested.down.headDropPx! > 0);
  const solvedSuggested = solveBodyY(doc(), rig, suggested);
  for (const direction of ['down', 'up'] as const) {
    assert.ok(solvedSuggested.diagnostics.y[direction]!.minJacobian >= MIN_BODY_JACOBIAN);
    assert.ok(solvedSuggested.diagnostics.y[direction]!.anchorErrorPx < .5);
  }
  assert.ok(solvedSuggested.diagnostics.kneeInward!.minJacobian >= MIN_BODY_JACOBIAN);
  assert.ok(solvedSuggested.diagnostics.kneeInward!.anchorErrorPx < .5);

  // Explicit thighRatio controls how much vertical squat is absorbed by the foreshortened thigh vs shin.
  const lowThigh = solveBodyY(doc(), rig, { down: { pelvisDrop: 12, thighRatio: .52 }, up: { pelvisDrop: -4 } });
  const highThigh = solveBodyY(doc(), rig, { down: { pelvisDrop: 12, thighRatio: .78 }, up: { pelvisDrop: -4 } });
  const lowKneeDrop = bodyRigPose(rig, lowThigh.poses, lowThigh.diagnostics, -10).legs!.left.knee[1] - rig.legs!.left.knee[1];
  const highKneeDrop = bodyRigPose(rig, highThigh.poses, highThigh.diagnostics, -10).legs!.left.knee[1] - rig.legs!.left.knee[1];
  assert.ok(highKneeDrop < lowKneeDrop - 2, 'higher thighRatio keeps knee higher while thigh foreshortens more');

  // yDynamics: downMax/upMax directly set applied look-down/look-up reach, squatKneeInward defaults to 0 for upright/male models.
  const maleDoc = solveBodyY(doc(), rig, { ...solveY, yDynamics: { downMax: -4.5, upMax: 4, squatKneeInward: 0, squatShadow: .6, yDamping: .98 } }).doc;
  const girlDoc = solveBodyY(doc(), rig, { ...solveY, yDynamics: { downMax: -8, upMax: 8, squatKneeInward: 6, squatShadow: .4, yDamping: .60 } }).doc;
  assert.equal(resolveBodyYDynamics(maleDoc).squatKneeInward, 0);
  assert.equal(resolveBodyYDynamics(maleDoc).downMax, -4.5);
  assert.equal(evaluateBodyYSquatKneeInward(maleDoc, -4.5), 0);
  assert.equal(evaluateBodyYSquatKneeInward(girlDoc, 0), 0);
  assert.equal(evaluateBodyYSquatKneeInward(girlDoc, 5), 0);
  close([evaluateBodyYSquatKneeInward(girlDoc, -8)], [6], .01);
  assert.ok(evaluateBodyYSquatKneeInward(girlDoc, -4) > 0 && evaluateBodyYSquatKneeInward(girlDoc, -4) < 3);
  close([evaluateBodyYSquatKneeInward(girlDoc, -0.5, { dynamics: { downMax: -0.5, squatKneeInward: 8 } })], [8], .01);
  // Squat shadow spec (including shading tint and weights) is populated on full-body solves and scales smoothly only when Y < 0.
  assert.deepEqual(maleDoc.squatShadow?.parts, ['leg_left', 'leg_right']);
  assert.deepEqual(maleDoc.squatShadow?.tint, [0.58, 0.52, 0.70]);
  assert.equal(maleDoc.squatShadow?.upperWeight, 0.48);
  assert.equal(maleDoc.squatShadow?.kneeWeight, 0.38);
  assert.equal(maleDoc.squatShadow?.maxShade, 0.62);
  assert.equal(maleDoc.squatShadow?.castBoost, 0.35);
  assert.equal(evaluateBodyYSquatShadow(maleDoc, 0), 0);
  assert.equal(evaluateBodyYSquatShadow(maleDoc, 4), 0);
  close([evaluateBodyYSquatShadow(maleDoc, -4.5)], [.6], .01);
  assert.ok(evaluateBodyYSquatShadow(maleDoc, -2.25) > .2 && evaluateBodyYSquatShadow(maleDoc, -2.25) < .4);

  // Upper-body pitch perspective compresses chest-to-pelvis vertically and widens shoulders slightly on +upperPitch.
  const pitchDoc = solveBodyY(doc(), rig, {
    down: { pelvisDrop: 8, upperPitch: 8, shoulderShift: 0 },
    up: { pelvisDrop: -2, upperPitch: -6, shoulderShift: 0 },
  }).doc;
  const torsoPart = pitchDoc.parts.find(p => p.id === 'torso')!;
  const deformPitchDown = createBodyPointDeformer(pitchDoc, 0, -10);
  const deformPitchUp = createBodyPointDeformer(pitchDoc, 0, 10);
  const shoulderDownL = deformPitchDown(torsoPart, Float32Array.from([70, 66]));
  const shoulderDownR = deformPitchDown(torsoPart, Float32Array.from([130, 66]));
  const shoulderUpL = deformPitchUp(torsoPart, Float32Array.from([70, 66]));
  const shoulderUpR = deformPitchUp(torsoPart, Float32Array.from([130, 66]));
  assert.ok((shoulderDownR[0] - shoulderDownL[0]) > 60.5, 'forward pitch widens upper-chest trapezoid slightly');
  assert.ok((shoulderUpR[0] - shoulderUpL[0]) < 59.5, 'upward pitch narrows upper-chest trapezoid slightly');
  const chestDownY = deformPitchDown(torsoPart, Float32Array.from([100, 66]))[1];
  const pelvisDownY = deformPitchDown(torsoPart, Float32Array.from([100, 110]))[1];
  assert.ok((pelvisDownY - chestDownY) < (110 - 66) - 1, 'forward pitch compresses chest-to-pelvis vertical span');

  // Coupled head.y maps linearly to yDynamics downMax/upMax and applies squatKneeInward & yDamping.
  const maleCoupled = evaluateBodyCoupledPose(maleDoc, undefined, { head: { y: -25 } }, { coupleHead: true });
  close([maleCoupled.y], [-4.5], .01);
  assert.equal(maleCoupled.kneeInward, 0);
  assert.equal(maleCoupled.timing.yDamping, .98);
  const girlCoupled = evaluateBodyCoupledPose(girlDoc, undefined, { head: { y: -25 } }, { coupleHead: true });
  close([girlCoupled.y], [-8], .01);
  close([girlCoupled.kneeInward], [6], .01);
  assert.equal(girlCoupled.timing.yDamping, .60);

  // Shared 2nd-order spring: underdamped overshoots target while critically damped & overdamped settle monotonically.
  const simulate = (damping: number) => {
    let val = 0, vel = 0, minVal = 0;
    for (let i = 0; i < 60; i++) {
      const step = settleBodyYSpring(val, vel, -6, 16, 110, { min: -10, max: 10 }, damping);
      val = step.value; vel = step.velocity; minVal = Math.min(minVal, val);
    }
    return { val, minVal };
  };
  const bouncy = simulate(.58), critical = simulate(1.0), heavy = simulate(1.15);
  assert.ok(bouncy.minVal < -6.3, 'underdamped spring produces elastic overshoot');
  assert.ok(critical.minVal >= -6.01 && Math.abs(critical.val + 6) < .05, 'critically damped spring settles cleanly without overshoot');
  assert.ok(heavy.minVal >= -6.01 && Math.abs(heavy.val + 6) < .1, 'overdamped spring settles without overshoot');

  // Decoupled headDropPx lets the head tuck cleanly over the neck without crushing the neck mesh.
  const tucked = solveBodyY(doc(), rig, {
    down: { pelvisDrop: 10, shoulderShift: 2, headDropPx: 6, muscleFlow: .8 },
    up: { pelvisDrop: -4, shoulderShift: -1, headDropPx: -2, muscleFlow: .8 },
  }).doc;
  const neck = tucked.parts.find(p => p.id === 'neck')!;
  const mount = tucked.parts.find(p => p.id === 'head_mount')!;
  const deformDown = createBodyPointDeformer(tucked, 0, -10);
  const neckTop = deformDown(neck, Float32Array.from([100, 20]))[1];
  const neckBot = deformDown(neck, Float32Array.from([100, 43]))[1];
  close([neckBot - neckTop], [23], .2);
  const headDown = evaluateHeadMountPose(tucked, 0, -10)!;
  close([headDown.offset[1]], [18], .2);
  assert.ok(headDown.offset[1] > (neckTop - 20) + 4, 'head_mount drops past intact neck by headDropPx');

  // Soft-tissue muscleFlow moves center chest downward relative to outer side-waist on crouch.
  const noFlow = solveBodyY(doc(), rig, { down: { pelvisDrop: 10, shoulderShift: 2, muscleFlow: 0 } }).doc;
  const torsoFlow = tucked.parts.find(p => p.id === 'torso')!;
  const torsoRigid = noFlow.parts.find(p => p.id === 'torso')!;
  const deformRigid = createBodyPointDeformer(noFlow, 0, -10);
  const centerDiff = deformDown(torsoFlow, Float32Array.from([100, 66]))[1] - deformRigid(torsoRigid, Float32Array.from([100, 66]))[1];
  const waistSideDiff = deformDown(torsoFlow, Float32Array.from([132, 95]))[1] - deformRigid(torsoRigid, Float32Array.from([132, 95]))[1];
  assert.ok(centerDiff > .3, 'center chest settles deeper with muscleFlow');
  assert.ok(waistSideDiff < -.1, 'outer side-waist lifts slightly in counter-flow');
  assert.ok(mount.keyformsY!['-10'].length === (mount.cols + 1) * (mount.rows + 1));

  // Centered straight standing legs (default guessBodyRig) must also stay reachable across Body X and Body Z.
  const straightRig = structuredClone(rig);
  for (const side of ['left', 'right'] as const) {
    const leg = straightRig.legs![side];
    leg.knee = [(leg.hip[0] + leg.ankle[0]) / 2, leg.knee[1]];
  }
  const yStraight = solveBodyY(doc(), straightRig, suggestBodyY(straightRig));
  const xStraight = solveBodyX(yStraight.doc, straightRig, xPlan, {});
  const zStraight = solveBodyZ(xStraight.doc, straightRig, zPlan, {});
  for (const d of [...Object.values(xStraight.diagnostics.x), ...Object.values(zStraight.diagnostics.z)]) {
    assert.equal(d.clamped, false);
    assert.equal(d.factor, 1);
    assert.ok(d.anchorErrorPx < .5);
    assert.ok(d.minJacobian >= MIN_BODY_JACOBIAN);
  }
  assert.deepEqual(bodyCapabilities(zStraight.doc).kneeInward.keys, BODY_KNEE_INWARD_KEYS);

  // Zero-height neck band (headPivot[1] === neckBase[1]) stays finite with muscleFlow enabled.
  const zeroNeckRig: BodyRig = { ...rig, headPivot: [100, rig.neckBase[1]] };
  const zeroNeckSolved = solveBodyY(doc(), zeroNeckRig, suggestBodyY(zeroNeckRig));
  assert.ok(zeroNeckSolved.diagnostics.y.down!.minJacobian >= MIN_BODY_JACOBIAN);

  // Near-straight knee (< 4.6 deg rest bend) remains continuous through neutral during Body X sway.
  const slightBendRig = structuredClone(straightRig);
  slightBendRig.legs!.left.knee[0] -= 1.8;
  slightBendRig.legs!.right.knee[0] += 1.8;
  const xSlight = solveBodyX(solveBodyY(doc(), slightBendRig, suggestBodyY(slightBendRig)).doc, slightBendRig, xPlan, {});
  const tinyPose = bodyRigPose(slightBendRig, undefined, undefined, 0, { value: .01, ...xSlight, plan: xPlan });
  close(tinyPose.legs!.left.knee, slightBendRig.legs!.left.knee, .15);
  close(tinyPose.legs!.right.knee, slightBendRig.legs!.right.knee, .15);
});

test('Body Y limits unreachable extent, supports single-foot lock, and uses rigid motion with depth on a cropped character', () => {
  const limited = solveBodyY(doc(), rig, { up: { pelvisDrop: -100 } });
  assert.equal(limited.diagnostics.y.up!.clamped, true);
  assert.equal(limited.diagnostics.y.up!.limitReason, 'foot-unreachable');
  assert.ok(limited.diagnostics.y.up!.factor > 0);
  const narrow = structuredClone(rig);
  narrow.legs!.left.knee[0] = 95;
  narrow.legs!.right.knee[0] = 105;
  const collision = solveBodyY(doc(), narrow, { kneeInward: { kneeInwardPx: 25 } });
  assert.equal(collision.diagnostics.kneeInward!.limitReason, 'leg-clearance');
  assert.ok(collision.diagnostics.kneeInward!.factor > 0 && collision.diagnostics.kneeInward!.factor < 1);
  const half = solveBodyY(doc(), rig, { down: { pelvisDrop: 8, footLock: 'left' } });
  const frame = bodyRigPose(rig, half.poses, half.diagnostics, -10);
  assert.deepEqual(frame.legs!.left.contact, rig.legs!.left.contact);
  assert.equal(frame.legs!.right.locked, false);
  assert.ok(frame.legs!.right.contact[1] > rig.legs!.right.contact[1]);

  for (const framing of ['half-body', 'bust'] as const) {
    const cropped = { ...rig, framing, assignments: {
      front_panel: { region: 'upper_body', depth: 'front' }, back_panel: { region: 'upper_body', depth: 'back' },
      skirt: { region: 'skirt' },
    } } as const;
    const source = doc();
    const solved = solveBodyY(source, cropped, { down: { pelvisDrop: 8, upperPitch: 10 }, yDynamics: { squatKneeInward: 5 } });
    const { doc: baked, poses, diagnostics } = solved;
    assert.equal(poses.down!.footLock, 'none');
    assert.equal(diagnostics.y.down!.legClearancePx, null);
    assert.equal(solved.yDynamics.squatKneeInward, 0);
    assert.equal(bodyCapabilities(baked).kneeInward.max, 0);
    assert.equal(bodyRigPose(cropped, poses, diagnostics, -10).legs, undefined);
    const apply = createBodyPointDeformer(baked, 0, -10);
    const sample = Float32Array.from([100, 75]);
    // Forward pitch (+10 deg) moves front layer downward (> 83) and back layer upward (< 83).
    assert.ok(apply(baked.parts[1], sample)[1] > 83);
    assert.ok(apply(baked.parts[2], sample)[1] < 83);
    // Mid torso without pitch moves rigidly by pelvisDrop.
    const flat = solveBodyY(source, cropped, { down: { pelvisDrop: 8, upperPitch: 0 } }).doc;
    close(evaluateBodyPoints(flat, flat.parts[0], 0, -10),
      Float32Array.from(lattice(source.parts[0]), (n, i) => n + (i % 2 ? 8 : 0)));
  }
  const swapped = doc();
  for (const part of swapped.parts) {
    if (part.id === 'leg_left' || part.id === 'leg_right') part.partId = 'legs/' + (part.id === 'leg_left' ? 'right' : 'left');
  }
  const suggestion = guessBodyRig(swapped);
  assert.equal(suggestion.framing, 'full-body');
  close([suggestion.legs!.left.knee[0]], [(suggestion.legs!.left.hip[0] + suggestion.legs!.left.ankle[0]) / 2], 1);
  close([suggestion.legs!.right.knee[0]], [(suggestion.legs!.right.hip[0] + suggestion.legs!.right.ankle[0]) / 2], 1);
});

async function taskFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'body-y-step-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const section = join(root, 'demo', 'body-nine-axis'), upstream = join(section, 'step01_preparation');
  const step = join(section, 'step02_body-y');
  await mkdir(upstream, { recursive: true });
  for (const file of bodyStepFiles.step01_preparation) {
    await writeFile(join(upstream, file), JSON.stringify(file === 'deformers.json' ? doc() : {}));
  }
  return { root, section, step, upstream };
}

async function invoke(tool: FunctionTool, args: object, signal: AbortSignal) {
  const item = (await tool.execute(args, signal)).contentItems[0];
  assert.equal(item.type, 'inputText');
  return JSON.parse(item.text);
}

test('solve_body_rig and solve_body_y separate rig calibration from Body Y + kneeInward solving, reject stale revisions, and verify delivery', async t => {
  const { step, upstream } = await taskFixture(t);
  const rigTool = createBodyRigTool(step, upstream, { bindKra: false });
  const yTool = createBodyYTool(step, upstream, { bindKra: false });
  const read = await invoke(rigTool, {}, t.signal);
  assert.equal(read.suggested, true);
  assert.equal(read.parts.find((part: { id: string }) => part.id === 'leg_left').assignment.region, 'leg_left');
  assert.deepEqual(read.unassigned, ['front_panel', 'back_panel', 'skirt']);
  await assert.rejects(() => invoke(rigTool, { rig: read.rig, solveY, revision: read.revision }, t.signal), /solve_body_y/);
  await assert.rejects(() => invoke(yTool, {}, t.signal), /solve_body_rig/);
  await assert.rejects(access(step), { code: 'ENOENT' });

  await invoke(rigTool, { rig: read.rig, revision: read.revision }, t.signal);
  const yReadUnassigned = await invoke(yTool, {}, t.signal);
  await assert.rejects(() => invoke(yTool, { solveY, revision: yReadUnassigned.revision }, t.signal), /尚未指定身体归属.*skirt/);

  const rigRead2 = await invoke(rigTool, {}, t.signal);
  await invoke(rigTool, { rig, revision: rigRead2.revision }, t.signal);
  const yRead = await invoke(yTool, {}, t.signal);
  await assert.rejects(() => invoke(yTool, { solveY, revision: yReadUnassigned.revision }, t.signal), /revision/);

  await invoke(yTool, { solveY: { down: solveY.down }, revision: yRead.revision }, t.signal);
  await assert.rejects(() => verifyBodyYDelivery(step), /完整交付/);
  const downBaked = JSON.parse(await readFile(join(step, 'deformers.json'), 'utf8'));
  const update = await invoke(yTool, {}, t.signal);
  const upOnly = await invoke(yTool, { solveY: { up: solveY.up }, revision: update.revision }, t.signal);
  assert.ok(upOnly.diagnostics.y.down && upOnly.diagnostics.y.up);
  // Full-body delivery requires kneeInward limit to be authored before passing verification.
  await assert.rejects(() => verifyBodyYDelivery(step), /腿部内扣/);
  const saved = await invoke(yTool, {
    solveY: { kneeInward: solveY.kneeInward, yDynamics: { downMax: -7.5, upMax: 7, squatKneeInward: 4, yDamping: .65 } },
    revision: upOnly.revision,
  }, t.signal);
  assert.ok(saved.diagnostics.kneeInward && saved.yDynamics.squatKneeInward === 4);
  const bothBaked = JSON.parse(await readFile(join(step, 'deformers.json'), 'utf8'));
  assert.deepEqual(
    bothBaked.parts.map((p: { keyformsY: Record<string, unknown> }) => p.keyformsY['-10']),
    downBaked.parts.map((p: { keyformsY: Record<string, unknown> }) => p.keyformsY['-10']),
  );
  assert.equal((await invoke(yTool, {}, t.signal)).revision, saved.revision);
  await verifyBodyYDelivery(step);
  // Recalibrating rig.json (including assignment-only updates) invalidates stale Body Y until solve_body_y rebakes.
  const latestRig = await invoke(rigTool, {}, t.signal);
  await invoke(rigTool, {
    revision: latestRig.revision,
    rig: { ...rig, headPivot: [100, 31], assignments: { ...rig.assignments, front_panel: { region: 'upper_body', depth: 'mid' } } },
  }, t.signal);
  await assert.rejects(() => verifyBodyYDelivery(step), /rig\.json 已更新/);
  const afterRigRead = await invoke(yTool, {}, t.signal);
  assert.equal(afterRigRead.rig.assignments.front_panel.depth, 'mid');
  await invoke(yTool, { revision: afterRigRead.revision, solveY: { yDynamics: { squatKneeInward: 4 } } }, t.signal);
  await verifyBodyYDelivery(step);
  await assert.rejects(access(join(step, 'body.json')), { code: 'ENOENT' });
  await writeFile(join(step, 'deformers.json'), JSON.stringify(doc()) + '\n');
  await assert.rejects(() => verifyBodyYDelivery(step), /完整交付/);
});

test('Step02 requires preparation, dry-runs without writes, and resumes the persisted agent session after an invalid delivery', async t => {
  const { root, section, step, upstream } = await taskFixture(t);
  const options = { name: 'demo', dir: root, step: 'step02_body-y' };
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step01_preparation/);
  await writeFile(join(upstream, '.completed'), '');
  const dry = await runWorkflow({ ...options, dryRun: true });
  assert.match(dry, /\[dry-run\].*step02_body-y/);
  assert.match(dry, /solve_body_rig/);
  assert.match(dry, /solve_body_y/);
  await assert.rejects(access(step), { code: 'ENOENT' });

  const materialize = async (_output: string, built: { doc: ReturnType<typeof validateBodyNineAxis>; textures: Map<string, string> }) => ({
    ...built,
    paintStack: flatPaintStack(built.doc.parts.map(part => part.id)),
  });
  const sessions: (string | null | undefined)[] = [];
  let allowDelivery = false;
  let sawRuler = false, sawKeyframes = false, sawKneeInward = false, sawCoupled = false;
  const agents = {
    async run() { throw Error('use persistent session'); },
    createSession(thread?: string | null) {
      sessions.push(thread);
      return {
        async run(task: AgentTask) {
          assert.deepEqual(task.tools?.map(tool => tool.name), ['view_bitmap', 'solve_body_rig', 'solve_body_y', 'view_body_nine_axis']);
          if (allowDelivery) {
            const rigSolver = task.tools![1];
            const ySolver = task.tools![2];
            const rigRead = await invoke(rigSolver, {}, t.signal);
            await invoke(rigSolver, { revision: rigRead.revision, rig }, t.signal);
            const yReadRes = await ySolver.execute({}, t.signal);
            assert.equal(yReadRes.contentItems[1]?.type, 'inputImage');
            const yRead = JSON.parse((yReadRes.contentItems[0] as { text: string }).text);
            assert.equal(yRead.preview.mode, 'ruler');
            sawRuler = true;

            const writeRes = await ySolver.execute({ revision: yRead.revision, solveY }, t.signal);
            assert.equal(writeRes.contentItems[1]?.type, 'inputImage');
            const written = JSON.parse((writeRes.contentItems[0] as { text: string }).text);
            assert.equal(written.preview.mode, 'keyframes');
            assert.equal(written.preview.labels.length, 8);
            sawKeyframes = true;

            const kiRes = await ySolver.execute({ preview: { mode: 'knee_inward' } }, t.signal);
            assert.equal(kiRes.contentItems[1]?.type, 'inputImage');
            assert.equal(JSON.parse((kiRes.contentItems[0] as { text: string }).text).preview.mode, 'knee_inward');
            sawKneeInward = true;

            const coupledRes = await ySolver.execute({ preview: { mode: 'coupled' } }, t.signal);
            assert.equal(coupledRes.contentItems[1]?.type, 'inputImage');
            assert.equal(JSON.parse((coupledRes.contentItems[0] as { text: string }).text).preview.mode, 'coupled');
            sawCoupled = true;
          }
          return { text: '{"error":null}', images: [], threadId: 'body-y-session' };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(() => runWorkflow(options, { agents, materialize }));
  await access(join(step, '.running'));
  await assert.rejects(access(join(step, '.completed')), { code: 'ENOENT' });
  assert.equal((await readBodyProgress(step))?.next, 'body_y');
  assert.equal((await readStepSession(section, options.step))?.threadId, 'body-y-session');
  allowDelivery = true;
  await runWorkflow(options, { agents, materialize });
  await access(join(step, '.completed'));
  assert.ok(sawRuler && sawKeyframes && sawKneeInward && sawCoupled);
  assert.deepEqual((await readBodyProgress(step))?.completed, ['body_y']);
  assert.equal((await readBodyProgress(step))?.next, 'done');
  assert.deepEqual(sessions, [undefined, 'body-y-session']);
  await runWorkflow(options, { agents, materialize });
  assert.equal(sessions.length, 2);
  assert.equal(JSON.parse(await readFile(join(step, 'rig.json'), 'utf8')).version, 1);
  assert.equal(JSON.parse(await readFile(join(step, 'y.json'), 'utf8')).version, 1);
});

const planStep = 'step03_body-plan';
const submission = { deformationStyle: 'c_sway', binding: { x: 'forward', z: 'reverse' }, reason: '  蓬松短裙与自然站姿适合柔和摇摆。  ' };

async function planFixture(t: TestContext) {
  const f = await taskFixture(t);
  const task = dirname(f.section);
  const sourceColor = 'input/character.png';
  const source = join(f.upstream, 'source.json');
  const image = join(task, sourceColor);
  await mkdir(dirname(image));
  const rgba = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  await sharp(rgba, { raw: { width: 2, height: 2, channels: 4 } }).png().toFile(image);
  await writeFile(source, JSON.stringify({ version: 1, sourceColor }));
  const rigSolver = createBodyRigTool(f.step, f.upstream, { bindKra: false });
  const { revision: rigRev } = await invoke(rigSolver, {}, t.signal);
  await invoke(rigSolver, { revision: rigRev, rig }, t.signal);
  const ySolver = createBodyYTool(f.step, f.upstream, { bindKra: false });
  const { revision: yRev } = await invoke(ySolver, {}, t.signal);
  await invoke(ySolver, { revision: yRev, solveY: { ...solveY, down: { ...solveY.down, footLock: 'left' } } }, t.signal);
  await saveBodyProgress(f.step, [{ id: 'body_y', prompts: ['prompts/body-y.md'] }], ['body_y']);
  return { ...f, task, source, image, rgba, plan: join(task, bodyNineAxisArtifacts.bodyPlan), tool: createBodyPlanTool(task) };
}

test('plan tool returns the saved composite, scoped rig summary, and a scaled crop of its real pixels', async t => {
  const f = await planFixture(t);
  const view = async (args: object) => {
    const result = await f.tool.execute(args, t.signal);
    assert.equal(result.success, true);
    const [metadata, image] = result.contentItems;
    assert.equal(metadata.type, 'inputText');
    assert.equal(image.type, 'inputImage');
    assert.ok(image.imageUrl.startsWith('data:image/png;base64,'));
    return { metadata: JSON.parse(metadata.text), png: sharp(Buffer.from(image.imageUrl.split(',')[1], 'base64')) };
  };
  const original = await view({});
  assert.deepEqual(original.metadata, {
    image: { width: 2, height: 2, crop: [0, 0, 2, 2], scale: 1 },
    rig: { framing: 'full-body', footLock: { down: 'left', up: 'both' }, regions: ['head_mount', 'leg_left', 'leg_right', 'neck', 'skirt', 'upper_body'] },
    plan: null,
  });
  assert.deepEqual(await original.png.raw().toBuffer(), f.rgba);
  const detail = await view({ crop: [1, 0, 1, 1], scale: 4 });
  assert.deepEqual(detail.metadata.image, { width: 4, height: 4, crop: [1, 0, 1, 1], scale: 4 });
  assert.deepEqual(await detail.png.raw().toBuffer(), Buffer.from(Array.from({ length: 16 }, () => [0, 255, 0, 255]).flat()));
  assert.deepEqual((await view({ scale: .25 })).metadata.image, { width: 1, height: 1, crop: [0, 0, 2, 2], scale: .25 });
  await assert.rejects(() => view({ crop: [1, 1, 2, 1] }), /超出原图/);
  await assert.rejects(() => view({ scale: .24 }), /scale/);
  await rm(join(f.step, 'deformers.json'));
  assert.deepEqual((await view({})).metadata.rig.regions, ['skirt', 'upper_body']);
  await assert.rejects(access(dirname(f.plan)), { code: 'ENOENT' });
});

test('plan tool rejects missing, unreadable, and out-of-task sourceColor files', async t => {
  const f = await planFixture(t);
  const view = () => f.tool.execute({}, t.signal);
  await writeFile(f.source, '{}');
  await assert.rejects(view, /缺少 sourceColor/);
  await writeFile(f.source, JSON.stringify({ sourceColor: 'input/missing.png' }));
  await assert.rejects(view, /无法读取.*完整角色合成图/);
  await writeFile(f.source, JSON.stringify({ sourceColor: f.image }));
  await writeFile(f.image, 'invalid png');
  await assert.rejects(view, /无法读取图片/);
  const outside = join(f.root, 'outside.png');
  await writeFile(outside, 'outside the task');
  await writeFile(f.source, JSON.stringify({ sourceColor: outside }));
  await assert.rejects(view, /sourceColor 必须指向任务目录内/);
  const link = join(dirname(f.image), 'linked.png');
  if (!await linkFile(t, outside, link)) return;
  await writeFile(f.source, JSON.stringify({ sourceColor: 'input/linked.png' }));
  await assert.rejects(view, /sourceColor 必须指向任务目录内/);
});

test('plan tool checks both modes and atomically replaces a validated plan', async t => {
  const f = await planFixture(t);
  const submit = (args: object) => invoke(f.tool, args, t.signal);
  await assert.rejects(() => submit({ ...submission, scale: 1 }), /不可混用/);
  await assert.rejects(() => submit({ ...submission, crop: [0, 0, 1, 1] }), /不可混用/);
  await assert.rejects(() => submit({ deformationStyle: submission.deformationStyle }), /binding/);
  await assert.rejects(() => submit({ ...submission, deformationStyle: 'invalid' }), /deformationStyle/);
  await assert.rejects(() => submit({ ...submission, binding: { x: 'forward', z: 'invalid' } }), /binding/);
  await assert.rejects(() => submit({ ...submission, reason: ' \t\n' }), /reason/);
  await assert.rejects(() => verifyBodyPlanDelivery(dirname(f.plan)), /缺少 plan.json/);
  const plan = { ...submission, version: 1, reason: submission.reason.trim() };
  assert.deepEqual(await submit(submission), { saved: true, plan });
  assert.equal(await readFile(f.plan, 'utf8'), JSON.stringify({ version: 1, deformationStyle: plan.deformationStyle, binding: plan.binding, reason: plan.reason }, null, 2) + '\n');
  assert.deepEqual((await submit({})).plan, plan);
  const replacement = await submit({ ...submission, deformationStyle: 'upright' });
  assert.deepEqual(await readBodyPlan(dirname(f.plan)), replacement.plan);
  assert.deepEqual(await readdir(dirname(f.plan)), ['plan.json']);
  await verifyBodyPlanDelivery(dirname(f.plan));
});

test('Step03 checks upstreams and delivery, dry-runs without writes, and resumes its own agent without Krita', async t => {
  const f = await planFixture(t);
  const directory = dirname(f.plan);
  const options = { name: 'demo', dir: f.root, step: planStep };
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step01_preparation/);
  await writeFile(join(f.upstream, '.completed'), '');
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step02_body-y/);
  await writeFile(join(f.step, '.completed'), '');
  await rm(join(f.upstream, 'deformers.json'));
  assert.match(await runWorkflow({ ...options, dryRun: true }), /\[dry-run\] body-nine-axis\/step03_body-plan/);
  assert.match(await runWorkflow({ name: options.name, dir: f.root, selection: { fromStep: 'step03', toStep: planStep }, dryRun: true }),
    /\[dry-run\] body-nine-axis\/step03_body-plan/);
  await assert.rejects(access(directory), { code: 'ENOENT' });

  const sessions: { thread?: string | null; harness?: AgentOptions['resumeHarness'] }[] = [];
  let turns = 0, closed = 0, allowDelivery = false;
  const noKrita = async () => assert.fail('Step03 should not query or materialize KRA');
  const deps = {
    resolveInput: noKrita, materialize: noKrita,
    agents: {
      async run() { throw Error('use persistent session'); },
      createSession(thread?: string | null, args?: AgentOptions) {
        sessions.push({ thread, harness: args?.resumeHarness });
        return {
          async run(task: AgentTask) {
            turns++;
            assert.equal(task.step, 'body_nine_axis_plan');
            assert.deepEqual(task.outputSchema?.required, ['error']);
            assert.equal(task.outputSchema?.additionalProperties, false);
            assert.deepEqual(task.tools?.map(tool => tool.name), ['plan_body_nine_axis']);
            await assert.rejects(access(join(f.section, 'krita.json')), { code: 'ENOENT' });
            if (allowDelivery) {
              assert.equal((await invoke(task.tools![0], {}, t.signal)).plan, null);
              await invoke(task.tools![0], submission, t.signal);
            }
            return { text: '{"error":null}', images: [], threadId: 'body-plan-session', harness: 'codex' as const };
          },
          async close() { closed++; },
        };
      },
    },
  };
  await assert.rejects(() => runWorkflow(options, deps), /缺少 plan.json/);
  await access(join(directory, '.running'));
  await assert.rejects(access(join(directory, '.completed')), { code: 'ENOENT' });
  assert.equal(turns, 3);
  assert.deepEqual(await readStepSession(f.section, planStep), { threadId: 'body-plan-session', harness: 'codex' });

  allowDelivery = true;
  await runWorkflow(options, deps);
  await access(join(directory, '.completed'));
  await verifyBodyPlanDelivery(directory);
  assert.deepEqual(sessions, [{ thread: undefined, harness: undefined }, { thread: 'body-plan-session', harness: 'codex' }]);
  assert.equal(closed, 2);
  await runWorkflow(options, deps);
  assert.equal(turns, 4);
  await writeFile(f.plan, '{"version":0}');
  await assert.rejects(() => runWorkflow(options, deps), /plan.json.*version 1/);
  assert.equal(turns, 4);
});

test('bindings never guess free-named layers by keywords, inherit KRA alpha-inherit dual-leg bases, and lock dual-leg pixels to each leg IK', () => {
  const source = doc();
  source.parts.push({
    ...makePart('底色校正｜裙下大腿残影', [52, 150, 148, 180], 'character:底色校正｜裙下大腿残影'),
    uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  source.parts.find(p => p.id === 'leg_left')!.uuid = '11111111-1111-4111-8111-111111111111';
  source.parts.find(p => p.id === 'leg_right')!.uuid = '22222222-2222-4222-8222-222222222222';
  // Without KRA inheritance or explicit assignment, free-named layers stay unassigned (never guessed as skirt).
  const withoutKra = bodyRigBindings(source, rig);
  assert.equal(withoutKra['底色校正｜裙下大腿残影'], null);
  assert.throws(() => solveBodyY(source, rig, solveY), /尚未指定身体归属.*底色校正｜裙下大腿残影/);

  // With KRA group alpha-inheritance over both legs, it deterministically binds to 'legs' regardless of layer name.
  const xml = `<DOC><IMAGE width="200" height="240"><layers>
    <layer name="grp" uuid="{00000000-0000-4000-8000-000000000001}" nodetype="grouplayer" visible="1"><layers>
      <layer name="under_skirt_leg_fix" uuid="{aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}" nodetype="paintlayer" visible="1" colorspacename="RGBA" channelflags="1110" compositeop="add"/>
      <layer name="base" uuid="{00000000-0000-4000-8000-000000000002}" nodetype="grouplayer" visible="1"><layers>
        <layer name="leg_right" uuid="{22222222-2222-4222-8222-222222222222}" nodetype="paintlayer" visible="1"/>
        <layer name="leg_left" uuid="{11111111-1111-4111-8111-111111111111}" nodetype="paintlayer" visible="1"/>
      </layers></layer>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  const attachments = kraInheritedAttachments(kraLayers(xml), source);
  assert.deepEqual(attachments['底色校正｜裙下大腿残影']?.sort(), ['leg_left', 'leg_right']);
  const withKra = bodyRigBindings(source, rig, { attachments });
  assert.deepEqual(withKra['底色校正｜裙下大腿残影'], { region: 'legs', depth: 'mid' });

  const solved = solveBodyY(source, rig, solveY, { attachments });
  const fixPart = solved.doc.parts.find(p => p.id === '底色校正｜裙下大腿残影')!;
  const leftLeg = solved.doc.parts.find(p => p.id === 'leg_left')!;
  const rightLeg = solved.doc.parts.find(p => p.id === 'leg_right')!;
  assert.ok(fixPart.cols >= 8 && fixPart.rows >= 8);
  const deform = createBodyPointDeformer(solved.doc, 0, -10);
  // Points on either leg deform identically to that leg's own IK mesh.
  close(deform(fixPart, Float32Array.from([64, 165])), deform(leftLeg, Float32Array.from([64, 165])), 0.25);
  close(deform(fixPart, Float32Array.from([136, 165])), deform(rightLeg, Float32Array.from([136, 165])), 0.25);
});

const xStep = 'step04_body-x';
const xPlan = { deformationStyle: 'c_sway', binding: { x: 'forward' } } as const;

test('body head coupling validates optional gains and defaults independently for old models', () => {
  assert.deepEqual(resolveBodyHeadCoupling(doc()), { gain: { x: 1, y: .68, z: 1 }, lagMs: 110 });
  assert.deepEqual(resolveBodyHeadCoupling(validateBodyNineAxis({ ...doc(), headCoupling: { gain: { x: .6, z: 0 }, lagMs: 0 } })),
    { gain: { x: .6, y: .68, z: 0 }, lagMs: 0 });
  for (const headCoupling of [null, [], { gain: [] }, { gain: { y: -1 } }, { gain: { z: Infinity } }, { gain: { x: 1.01 } },
    { lagMs: -1 }, { lagMs: 501 }]) assert.throws(() => validateBodyNineAxis({ ...doc(), headCoupling }), /headCoupling/);
});

test('Body X bakes a curved, depth-dependent turn with forward/reverse polarity, safe IK, and unchanged Y and Z data', () => {
  const source = solveBodyY(doc(), rig, solveY).doc;
  source.headCoupling = { gain: { y: .3 }, lagMs: 70 };
  source.parts[0].keyformsZ = { '10': source.parts[0].keyforms['0'].map(([x, y]) => [x + 2, y - 2]) };
  source.parts[0].keyformsXZ = { '10,10': source.parts[0].keyforms['0'].map(([x, y]) => [x + 4, y - 1]) };
  const original = structuredClone(source);
  for (const [binding, sign] of [['forward', 1], ['reverse', -1]] as const) {
    const solved = solveBodyX(source, rig, { ...xPlan, binding: { x: binding } }, { pos: { chestTurnDeg: 17 } },
      { headCoupling: { gain: { x: .7 } } });
    assert.deepEqual(source, original);
    for (const [i, part] of solved.doc.parts.entries()) {
      assert.deepEqual(part.keyforms['0'], source.parts[i].keyforms['0']);
      for (const field of ['keyformsY', 'keyformsZ', 'keyformsXZ', 'keyformsXY', 'keyformsYZ'] as const) {
        assert.deepEqual(part[field], source.parts[i][field]);
      }
    }
    assert.deepEqual(solved.doc.parameters?.find(p => p.id === 'ParamBodyAngleX')?.keys, BODY_X_KEYS);
    assert.deepEqual(resolveBodyHeadCoupling(solved.doc), { gain: { x: .7, y: .3, z: 1 }, lagMs: 70 });
    assert.equal(solved.poses.pos.chestTurnDeg, 17);
    const at = (part: number, x: number) => createBodyPointDeformer(solved.doc, x)(solved.doc.parts[part], Float32Array.of(100, 65))[0];
    assert.ok(sign * (at(1, 10) - 100) > 1);
    assert.ok(sign * (at(1, -10) - 100) < -1);
    assert.ok(sign * (at(1, 10) - at(2, 10)) > 1);
    assert.ok(Math.abs(evaluateHeadMountPose(solved.doc, 10)!.rotationDeg) < .01);
    for (const x of [-10, -7.5, -5, 5, 7.5, 10]) {
      const joints = bodyRigPose(rig, undefined, undefined, 0, { value: x, ...solved, plan: { ...xPlan, binding: { x: binding } } });
      assert.notDeepEqual(joints.pelvis, rig.pelvis);
      for (const side of ['left', 'right'] as const) {
        const part = solved.doc.parts.find(p => p.id === 'leg_' + side)!;
        const contact = rig.legs![side].contact;
        close(createBodyPointDeformer(solved.doc, x)(part, Float32Array.from(contact)), contact, .5);
        assert.deepEqual(joints.legs![side].contact, contact);
        assert.equal(joints.legs![side].locked, true);
      }
    }
    for (const d of Object.values(solved.diagnostics.x)) {
      assert.ok(d.minJacobian >= MIN_BODY_JACOBIAN);
      assert.ok(d.anchorErrorPx < .5);
    }
  }
  const straight = structuredClone(rig);
  for (const leg of Object.values(straight.legs!)) {
    const ratio = (leg.knee[1] - leg.hip[1]) / (leg.ankle[1] - leg.hip[1]);
    leg.knee[0] = leg.hip[0] + (leg.ankle[0] - leg.hip[0]) * ratio + 3;
  }
  const extreme = solveBodyX(source, straight, xPlan, {
    chestTurnDeg: 26, pelvisTurnDeg: 24, torsoShiftX: 50, perspective: 1, verticalPerspective: 1, armSwingDeg: 14, skirtSweep: 1,
  });
  assert.ok(Object.values(extreme.diagnostics.x).some(d => d.clamped && d.factor < 1 && d.limitReason));
  assert.ok(Object.values(extreme.diagnostics.x).every(d => d.minJacobian >= MIN_BODY_JACOBIAN && d.anchorErrorPx < .5));
});

test('Body X parameters accept the new limits and retain defaults for old calls', () => {
  const upper = { chestTurnDeg: 26, pelvisTurnDeg: 24, torsoShiftX: 50, verticalPerspective: 1, armSwingDeg: 14, skirtSweep: 1 };
  const lower = { chestTurnDeg: 0, pelvisTurnDeg: -20, torsoShiftX: -50, verticalPerspective: 0, armSwingDeg: 0, skirtSweep: 0 };
  for (const boundary of [upper, lower]) {
    const parsed = validateBodyXPose(boundary, 'full-body');
    for (const [key, value] of Object.entries(boundary)) assert.equal(parsed[key as keyof typeof boundary], value, key);
  }
  for (const invalid of [
    { chestTurnDeg: 26.01 }, { pelvisTurnDeg: -20.01 }, { pelvisTurnDeg: 24.01 }, { torsoShiftX: -50.01 },
    { verticalPerspective: -1 }, { armSwingDeg: 14.1 }, { skirtSweep: Infinity },
  ]) assert.throws(() => validateBodyXPose(invalid, 'full-body'), new RegExp(Object.keys(invalid)[0]));
  const legacy = validateBodyXPose({ chestTurnDeg: 13 }, 'full-body', { skirtFollow: .5 });
  assert.equal(legacy.chestTurnDeg, 13);
  assert.equal(legacy.skirtFollow, .5);
  assert.ok(legacy.verticalPerspective > 0 && legacy.armSwingDeg > 0 && legacy.skirtSweep > 0);
  assert.ok(suggestBodyX(rig, xPlan).armSwingDeg > suggestBodyX(rig, { ...xPlan, deformationStyle: 'upright' }).armSwingDeg);
});

function xGeometryFixture() {
  const source = doc();
  source.parts[0] = makePart('torso', [64, 30, 136, 102]);
  source.parts.push(makePart('arm_left', [50, 66, 78, 138]), makePart('arm_right', [122, 66, 150, 138]),
    makePart('palm_left', [50, 128, 66, 156], 'arms/arm_left/hand/palm'),
    makePart('palm_right', [134, 128, 150, 156], 'arms/arm_right/hand/palm'),
    makePart('waistband', [64, 102, 136, 115]));
  const calibrated: BodyRig = { ...rig, assignments: { ...rig.assignments, waistband: { region: 'pelvis', depth: 12 } }, arms: {
    left: { shoulder: [64, 66], elbow: [62, 102], wrist: [58, 138] },
    right: { shoulder: [136, 66], elbow: [138, 102], wrist: [142, 138] },
  } };
  const upstream = solveBodyY(source, calibrated, solveY).doc;
  const solve = (inputs: BodyXInputs) => {
    const result = solveBodyX(upstream, calibrated, xPlan, {
      chestTurnDeg: 18, pelvisTurnDeg: 16, torsoShiftX: 0, footLock: 'both',
      verticalPerspective: 0, armSwingDeg: 0, skirtSweep: 0, ...inputs,
    });
    for (const [i, part] of result.doc.parts.entries()) assert.deepEqual(part.keyformsY, upstream.parts[i].keyformsY);
    for (const d of Object.values(result.diagnostics.x)) {
      assert.ok(d.minJacobian >= MIN_BODY_JACOBIAN);
      assert.ok(d.anchorErrorPx < .5);
      assert.ok(d.legClearancePx !== null && d.legClearancePx > 0);
    }
    for (const x of [-10, -7.5, -5, 0, 5, 7.5, 10]) for (const side of ['left', 'right'] as const) {
      const contact = calibrated.legs![side].contact;
      close(pointOn(result.doc, 'leg_' + side, x, contact), contact, .5);
    }
    return result.doc;
  };
  return { solve, calibrated };
}

function pointOn(model: BodyNineAxis, id: string, x: number, p: Point): Float32Array {
  return createBodyPointDeformer(model, x)(model.parts.find(part => part.id === id)!, Float32Array.from(p));
}

function meshWidth(model: BodyNineAxis, id: string, x: number) {
  const part = model.parts.find(part => part.id === id)!;
  const vertices = points(evaluateBodyPoints(model, part, x, 0, 0, 4));
  const columns = vertices.map(([px]) => px);
  return Math.max(...columns) - Math.min(...columns);
}

test('Body X uses chest depth and vertical perspective to separate near and far shoulders without tilting the head mount', () => {
  const { solve, calibrated } = xGeometryFixture();
  const flat = solve({}), vertical = solve({ verticalPerspective: 1 });
  for (const x of [-10, 10]) {
    const near = x > 0 ? 'left' : 'right', far = x > 0 ? 'right' : 'left';
    const nearPoint = calibrated.arms![near]!.shoulder, farPoint = calibrated.arms![far]!.shoulder;
    const left = pointOn(vertical, 'torso', x, nearPoint), right = pointOn(vertical, 'torso', x, farPoint);
    const mid = pointOn(vertical, 'torso', x, calibrated.chest);
    assert.ok(left[1] < pointOn(flat, 'torso', x, nearPoint)[1] - .05);
    assert.ok(right[1] > pointOn(flat, 'torso', x, farPoint)[1] + .05);
    assert.ok(right[1] - left[1] < 2);
    assert.ok(Math.abs(mid[0] - left[0]) > Math.abs(mid[0] - right[0]) + 4);
    const front = pointOn(vertical, 'front_panel', x, [100, 66]);
    const back = pointOn(vertical, 'back_panel', x, [100, 66]);
    assert.ok((front[0] - back[0]) * Math.sign(x) > 6);
    const head = evaluateHeadMountPose(vertical, x)!;
    close(head.target, pointOn(vertical, 'neck', x, calibrated.headPivot), .01);
    assert.ok(Math.abs(head.rotationDeg) < .01);
    const shoulderShift = (left[0] + right[0] - nearPoint[0] - farPoint[0]) / 2;
    assert.ok(shoulderShift * Math.sign(head.offset[0]) > 1);
  }
});

test('Body X arm swing changes both shoulder-to-wrist angles while keeping the shoulder joint shared with the torso', () => {
  const { solve, calibrated } = xGeometryFixture();
  const still = solve({ verticalPerspective: .7 });
  const swinging = solve({ verticalPerspective: .7, armSwingDeg: 12 });
  for (const x of [-10, 10]) for (const side of ['left', 'right'] as const) {
    const { shoulder, wrist } = calibrated.arms![side]!;
    const anchor = pointOn(swinging, 'arm_' + side, x, shoulder);
    close(anchor, pointOn(swinging, 'torso', x, shoulder), .01);
    close(anchor, pointOn(still, 'arm_' + side, x, shoulder), .01);
    const angle = (model: BodyNineAxis) => {
      const hand = pointOn(model, 'arm_' + side, x, wrist);
      return Math.atan2(hand[0] - anchor[0], hand[1] - anchor[1]);
    };
    assert.ok((angle(swinging) - angle(still)) * Math.sign(x) > .01, side);
  }
});

test('Body X preserves arm and palm mesh proportions throughout the turn', () => {
  const { solve } = xGeometryFixture();
  const model = solve({ chestTurnDeg: 26, perspective: 1, verticalPerspective: 1, armSwingDeg: 14 });
  const measure = (id: string, x: number) => {
    const part = model.parts.find(p => p.id === id)!;
    const vertices = points(evaluateBodyPoints(model, part, x));
    const area = (a: number[], b: number[], c: number[]) =>
      Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    const stride = part.cols + 1, widths = [];
    let surface = 0;
    for (let row = 0; row <= part.rows; row++) for (let col = 0; col < part.cols; col++) {
      const i = row * stride + col, a = vertices[i], b = vertices[i + 1];
      widths.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
      if (row < part.rows) surface += area(a, b, vertices[i + stride]) + area(b, vertices[i + stride + 1], vertices[i + stride]);
    }
    return { widths, surface };
  };
  for (const side of ['left', 'right']) {
    const palm = 'palm_' + side;
    for (const id of ['arm_' + side, palm]) {
      const rest = measure(id, 0);
      for (const x of [-10, -7.5, -5, 5, 7.5, 10]) {
        const posed = measure(id, x);
        assert.ok(posed.widths.every((width, i) => Math.abs(width / rest.widths[i] - 1) < .025), id);
        assert.ok(Math.abs(posed.surface / rest.surface - 1) < .04, id);
      }
    }
    for (const x of [-10, 10]) assert.ok(Math.abs(meshWidth(model, palm, x) / meshWidth(model, palm, 0) - 1) < .04);
  }
});

test('Body X keeps torso and skirt silhouettes within neutral width and the hem nearly level', () => {
  const { solve } = xGeometryFixture();
  const drape = solve({ perspective: 1, verticalPerspective: 1 });
  const swept = solve({ perspective: 1, verticalPerspective: 1, skirtSweep: 1 });
  for (const x of [-10, -7.5, -5, 5, 7.5, 10]) for (const id of ['torso', 'waistband', 'skirt']) {
    const rest = meshWidth(swept, id, 0), posed = meshWidth(swept, id, x);
    assert.ok(posed <= rest * 1.0025, `${id} at ${x} widened from ${rest} to ${posed}`);
  }
  for (const x of [-10, 10]) {
    for (const px of [57, 100, 143]) close(pointOn(swept, 'skirt', x, [px, 88]), pointOn(drape, 'skirt', x, [px, 88]));
    const hem = [57, 80, 100, 120, 143].map(px => pointOn(swept, 'skirt', x, [px, 160])[1]);
    assert.ok(Math.max(...hem) - Math.min(...hem) < 2);
    const hemShift = [57, 100, 143].map(px =>
      (pointOn(swept, 'skirt', x, [px, 160])[0] - pointOn(drape, 'skirt', x, [px, 160])[0]) * Math.sign(x));
    assert.ok(Math.min(...hemShift) > .5 && Math.max(...hemShift) < 2);
  }
});

async function xFixture(t: TestContext) {
  const f = await planFixture(t);
  await invoke(f.tool, submission, t.signal);
  const planDirectory = dirname(f.plan);
  const output = join(f.section, xStep);
  const solver = createBodyXTool(output, f.step, planDirectory, { taskRoot: f.task, bindKra: false });
  return { ...f, planDirectory, output, solver };
}

test('solve_body_x inspects and writes one model, preserves X edits across coupling-only updates, and verifies actual delivery', async t => {
  const f = await xFixture(t);
  const call = (args: object) => invoke(f.solver, args, t.signal);
  const first = await call({});
  assert.equal(first.plan.binding.x, 'forward');
  assert.equal(first.suggestedX.neg.footLock, 'left');
  assert.equal(first.suggestedX.pos.footLock, 'both');
  await assert.rejects(access(f.output), { code: 'ENOENT' });
  await assert.rejects(() => call({ solveX: { chestTurnDeg: 10 } }), /revision/);
  await assert.rejects(() => call({ revision: first.revision, solveX: { pos: { chestTurnDeg: 27 } } }), /chestTurnDeg/);
  await assert.rejects(() => call({ revision: first.revision, solveX: { neg: { armSwingDeg: 15 } } }), /armSwingDeg/);
  const assignments = { front_panel: { region: 'upper_body', depth: .5 } };
  const saved = await call({ revision: first.revision, assignments, headCoupling: { x: .7, lagMs: 65 },
    solveX: { chestTurnDeg: 13, verticalPerspective: .65, armSwingDeg: 9, skirtSweep: .75, neg: { chestTurnDeg: 12, skirtSweep: .25 } } });
  assert.notEqual(saved.revision, first.revision);
  assert.deepEqual(saved.parts.find((p: {id: string}) => p.id === 'front_panel').assignment, assignments.front_panel);
  assert.equal(saved.solveX.neg.chestTurnDeg, 12);
  assert.equal(saved.solveX.pos.verticalPerspective, .65);
  const persisted = JSON.parse(await readFile(join(f.output, 'x.json'), 'utf8'));
  assert.deepEqual(persisted.solveX, saved.solveX);
  assert.equal(persisted.solveX.neg.armSwingDeg, 9);
  assert.equal(persisted.solveX.neg.skirtSweep, .25);
  assert.equal(persisted.solveX.pos.skirtSweep, .75);
  assert.equal((await readBodyXState(f.output))?.headCoupling.gain.x, .7);
  assert.deepEqual((await readdir(f.output)).sort(), ['deformers.json', 'x.json']);
  await verifyBodyXDelivery(f.output, f.planDirectory);

  const edit = createBodyEditTool(f.output, f.step, { authorFileName: 'deformers.json', bindKra: false });
  const file = join(f.output, 'deformers.json');
  const before = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  const inspected = await invoke(edit, {}, t.signal);
  await invoke(edit, { revision: inspected.revision, operations: [{ action: 'transform', id: 'skirt', x: 10, translate: [.7, 0] }] }, t.signal);
  const after = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  assert.deepEqual(after.headCoupling, before.headCoupling);
  assert.deepEqual(after.parts.map(p => p.keyformsY), before.parts.map(p => p.keyformsY));
  assert.notDeepEqual(after.parts.find(p => p.id === 'skirt')?.keyforms['10'], before.parts.find(p => p.id === 'skirt')?.keyforms['10']);
  await verifyBodyXDelivery(f.output, f.planDirectory);
  assert.deepEqual((await readdir(f.output)).sort(), ['deformers.json', 'x.json']);
  await assert.rejects(() => call({ revision: saved.revision, headCoupling: { lagMs: 40 } }), /revision/);
  await call({ revision: (await call({})).revision, headCoupling: { lagMs: 40 } });
  const coupled = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  assert.deepEqual(coupled.parts, after.parts);
  await verifyBodyXDelivery(f.output, f.planDirectory);
  const [solveRead, editRead] = await Promise.all([call({}), invoke(edit, {}, t.signal)]);
  const writes = await Promise.allSettled([
    call({ revision: solveRead.revision, headCoupling: { lagMs: 80 } }),
    invoke(edit, { revision: editRead.revision, operations: [
      { action: 'create_warp', id: 'skirt_fit', targets: ['skirt'] },
      { action: 'transform', id: 'skirt_fit', x: 10, translate: [.2, 0] },
    ] }, t.signal),
  ]);
  assert.equal(writes.filter(result => result.status === 'fulfilled').length, 1);
  if (writes[1].status === 'rejected') {
    const nextEdit = await invoke(edit, {}, t.signal);
    await invoke(edit, { revision: nextEdit.revision, operations: [
      { action: 'create_warp', id: 'skirt_fit', targets: ['skirt'] },
      { action: 'transform', id: 'skirt_fit', x: 10, translate: [.2, 0] },
    ] }, t.signal);
  }
  await verifyBodyXDelivery(f.output, f.planDirectory);
  await writeFile(join(f.output, '.x-writing'), 'pending');
  await assert.rejects(() => verifyBodyXDelivery(f.output, f.planDirectory), /尚未一起保存/);
  await rm(join(f.output, '.x-writing'));
  const flipped = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  for (const part of flipped.parts) [part.keyforms['10'], part.keyforms['-10']] = [part.keyforms['-10'], part.keyforms['10']];
  await writeFile(file, JSON.stringify(flipped));
  await assert.rejects(() => verifyBodyXDelivery(f.output, f.planDirectory), /plan.binding.x/);
});

test('solve_body_x can reopen old x.json poses and adjust coupling without rebaking them', async t => {
  const f = await xFixture(t);
  const call = (args: object) => invoke(f.solver, args, t.signal);
  const controls = { verticalPerspective: 0, armSwingDeg: 0, skirtSweep: 0 };
  await call({ revision: (await call({})).revision, solveX: controls });
  const stateFile = join(f.output, 'x.json');
  const modelFile = join(f.output, 'deformers.json');
  const legacy = JSON.parse(await readFile(stateFile, 'utf8'));
  for (const side of ['neg', 'pos']) {
    for (const key of Object.keys(controls)) delete legacy.solveX[side][key];
  }
  await writeFile(stateFile, JSON.stringify(legacy));
  await verifyBodyXDelivery(f.output, f.planDirectory);
  const model = validateBodyNineAxis(JSON.parse(await readFile(modelFile, 'utf8')));
  const read = await call({});
  for (const [key, value] of Object.entries(controls)) assert.equal(read.solveX.pos[key], value);
  await call({ revision: read.revision, headCoupling: { lagMs: 55 } });
  const updated = validateBodyNineAxis(JSON.parse(await readFile(modelFile, 'utf8')));
  assert.deepEqual(updated.parts, model.parts);
  assert.equal(updated.headCoupling?.lagMs, 55);
  await verifyBodyXDelivery(f.output, f.planDirectory);
});

test('Step04 runs as its own step, persists its session on failure, and verifies resumed and completed deliveries', async t => {
  const f = await xFixture(t);
  const options = { name: 'demo', dir: f.root, step: xStep };
  await writeFile(join(f.upstream, '.completed'), '');
  await writeFile(join(f.step, '.completed'), '');
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step03_body-plan/);
  await writeFile(join(f.planDirectory, '.completed'), '');
  const dry = await runWorkflow({ ...options, dryRun: true });
  assert.match(dry, /\[dry-run\] body-nine-axis\/step04_body-x/);
  await assert.rejects(access(f.output), { code: 'ENOENT' });
  let allowDelivery = false, turns = 0;
  const sessions: (string | null | undefined)[] = [];
  const agents = {
    async run() { throw Error('use persistent session'); },
    createSession(thread?: string | null) {
      sessions.push(thread);
      return {
        async run(task: AgentTask) {
          turns++;
          assert.equal(task.step, 'body_nine_axis_x');
          assert.deepEqual(task.tools?.map(tool => tool.name), ['solve_body_x', 'edit_body_nine_axis', 'view_body_nine_axis', 'view_bitmap']);
          if (allowDelivery) {
            const tool = task.tools![0];
            await invoke(tool, { revision: (await invoke(tool, {}, t.signal)).revision, solveX: { chestTurnDeg: 11 } }, t.signal);
          }
          return { text: '{"error":null}', images: [], threadId: 'body-x-session', harness: 'codex' as const };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(() => runWorkflow(options, { agents }), /缺少 deformers.json 或 x.json/);
  await access(join(f.output, '.running'));
  await assert.rejects(access(join(f.output, 'body-progress.json')), { code: 'ENOENT' });
  assert.equal((await readStepSession(f.section, xStep))?.threadId, 'body-x-session');
  allowDelivery = true;
  await runWorkflow(options, { agents });
  await access(join(f.output, '.completed'));
  await assert.rejects(access(join(f.output, 'body-progress.json')), { code: 'ENOENT' });
  assert.deepEqual(sessions, [undefined, 'body-x-session']);
  await runWorkflow(options, { agents });
  assert.equal(turns, 4);
  await writeFile(join(f.output, 'x.json'), '{"version":0}');
  await assert.rejects(() => runWorkflow(options, { agents }), /x.json/);
  assert.equal(turns, 4);
});

test('view_body_nine_axis maps explicit head and body axes in either direction and draws the X rig from upstream calibration', async t => {
  const f = await xFixture(t);
  const revision = (await invoke(f.solver, {}, t.signal)).revision;
  await invoke(f.solver, { revision, headCoupling: { x: .6 }, solveX: { pos: { footLock: 'both' } } }, t.signal);
  const solved = validateBodyNineAxis(JSON.parse(await readFile(join(f.output, 'deformers.json'), 'utf8')));
  const headDoc: HeadNineAxis = {
    version: 2, kind: 'head-nine-axis', canvas: solved.canvas, parts: [], deformers: [],
    levels: [{ id: 'face', includes: ['face'] }],
    parameters: [{ id: 'ParamAngleX', min: -20, max: 40 }, { id: 'ParamAngleY', min: -10, max: 20 }],
  };
  const view = createBodyViewTool(f.output, join(f.output, 'observations'), async () => ({
    doc: solved, textures: new Map(), headDoc, paintStack: flatPaintStack(solved.parts.map(part => part.id)),
  }));
  const result = await invoke(view, { scale: .25, level: 'body', showHead: false, showRig: true, coupleHead: true,
    frames: [{ head: { x: 40, y: -10, z: 15 } }, { x: -5, y: 5, z: 5 }, { x: 5, head: { x: -4 } }] }, t.signal);
  const [headDriven, bodyDriven, explicit] = result.frames;
  close([headDriven.x, headDriven.y, headDriven.z], [6, -6.8, 0]);
  assert.deepEqual(bodyDriven.head, { x: -10, y: 10, z: 7.5 });
  assert.deepEqual([explicit.x, explicit.head.x], [5, -4]);
  assert.notDeepEqual(explicit.rig.pelvis, rig.pelvis);
  assert.deepEqual(explicit.rig.legs.left.contact, rig.legs!.left.contact);
  assert.equal(explicit.rig.legs.right.locked, true);
});

const zStep = 'step05_body-z';
const zPlan = { deformationStyle: 'c_sway', binding: { z: 'forward' } } as const;

test('secondaryCoupling validates each component and fills missing model values independently', () => {
  const defaults = { bodyXToZ: { gain: .50, lagMs: 140 }, bodyXToY: .16 };
  assert.deepEqual(resolveBodySecondaryCoupling(doc()), defaults);
  assert.deepEqual(resolveBodySecondaryCoupling(validateBodyNineAxis({
    ...doc(), secondaryCoupling: { bodyXToZ: { lagMs: 500 } },
  })), { bodyXToZ: { gain: .50, lagMs: 500 }, bodyXToY: .16 });
  for (const secondaryCoupling of [null, [], { bodyXToZ: null },
    { bodyXToZ: [] }, { bodyXToZ: { gain: -.01 } }, { bodyXToZ: { gain: '0.2' } }, { bodyXToZ: { lagMs: 501 } },
    { bodyXToY: -.01 }, { bodyXToY: .51 }, { bodyXToY: '0.1' }]) {
    assert.throws(() => validateBodyNineAxis({ ...doc(), secondaryCoupling }), /secondaryCoupling/);
  }
});

test('Y, X and Z bakes progressively declare primary bindings and timing, including legacy inputs', () => {
  const source = doc();
  const y = solveBodyY(source, rig, solveY).doc;
  assert.deepEqual(y.headCoupling, { gain: { y: .68 }, lagMs: 110 });
  assert.equal(source.headCoupling, undefined);

  y.headCoupling = { gain: { y: 0 }, lagMs: 0 };
  const x = solveBodyX(y, rig, xPlan, {}, { headCoupling: { gain: { x: .72 } } }).doc;
  assert.deepEqual(x.headCoupling, { gain: { x: .72, y: 0 }, lagMs: 0 });

  const z = solveBodyZ(x, rig, zPlan, {}, { headCoupling: { gain: { z: .8 }, lagMs: 70 } }).doc;
  assert.deepEqual(z.headCoupling, { gain: { x: .72, y: 0, z: .8 }, lagMs: 70 });
  assert.deepEqual(z.secondaryCoupling, resolveBodySecondaryCoupling());
  const horizontal = evaluateBodyCoupledPose(z, undefined, { head: { x: 30 } }, { coupleHead: true });
  assert.equal(horizontal.z, horizontal.x * .50);
  close([horizontal.y], [-10 * .16 * (.72 ** 2)]);
  assert.equal(evaluateBodyCoupledPose(z, undefined, { head: { x: 30 } }, { coupleHead: true, secondaryCoupling: false }).y, 0);
  close([horizontal.channels.bodyZSecondary], [3.6]);
  const rolled = { ...prepareHeadRoll({ ...joint(), parameters: [
    { id: 'ParamAngleX', min: -30, max: 30, keys: [-30, 0, 30] },
    { id: 'ParamAngleY', min: -25, max: 25, keys: [-25, 0, 25] },
  ] }), secondaryCoupling: { headXYToZ: .9 } };
  const mid = evaluateBodyCoupledPose(z, rolled, { head: { x: 15, y: 12.5 } }, { coupleHead: true });
  close([mid.channels.bodyZSecondary], [.45]);
  const [upper, lower] = [25, -25].map(y => evaluateBodyCoupledPose(z, rolled,
    { head: { x: 30, y } }, { coupleHead: true }));
  close([upper.head.z, lower.head.z, upper.z, lower.z], [-13.5, 13.5, -7.2, 7.2]);
  assert.equal(upper.channels.bodyZSecondary, 0);
  assert.equal(lower.channels.bodyZSecondary, 0);

  delete y.headCoupling;
  assert.deepEqual(solveBodyX(y, rig, xPlan, {}).doc.headCoupling, { gain: { x: 1, y: .68 }, lagMs: 110 });
  delete x.headCoupling;
  assert.deepEqual(solveBodyZ(x, rig, zPlan, {}).doc.headCoupling, { gain: { x: 1, y: .68, z: 1 }, lagMs: 110 });
});

test('shared coupling keeps declarations, explicit controls and both unidirectional channels independent', () => {
  const y = solveBodyY(doc(), rig, solveY).doc;
  const x = solveBodyX(y, rig, xPlan, {}).doc;
  const model = solveBodyZ(x, rig, zPlan, {}).doc;
  model.headCoupling = { gain: { x: .7, y: .3, z: .6 }, lagMs: 80 };
  delete model.yDynamics;
  model.secondaryCoupling = { bodyXToZ: { gain: .25, lagMs: 170 } };
  const head: HeadNineAxis = { version: 2, kind: 'head-nine-axis', parts: [], deformers: [], levels: [],
    secondaryCoupling: { headXYToZ: .4 },
    parameters: [
      { id: 'ParamAngleX', min: -20, max: 40 },
      { id: 'ParamAngleY', min: -10, max: 30 },
      { id: 'ParamAngleZ', min: -12, max: 20 },
    ] };
  const input = { head: { x: 20, y: 15, z: 4 } };
  const options = { coupleHead: true } as const;
  const pose = evaluateBodyCoupledPose(model, head, input, options);
  assert.deepEqual(pose.timing, { primaryLagMs: 80, secondaryLagMs: 170, yDamping: 0.85 });
  const midDiagonal = .406126198178;
  const headZ = 4 - 4.8 * midDiagonal;
  const secondaryZ = .21875;
  close([pose.x, pose.y, pose.z, pose.head.z], [3.5, 1.5, headZ * .3 + secondaryZ, headZ]);
  close(Object.values(pose.channels), [headZ - 4, headZ * .3, secondaryZ]);
  assert.deepEqual(evaluateBodyCoupledPose(model, head, { ...input, z: 6 }).head, input.head);
  assert.equal(evaluateBodyCoupledPose(model, head, { ...input, z: 6 }).z, 6);
  close(Object.values(evaluateBodyCoupledPose(y, head, input, options).channels), [headZ - 4, 0, 0]);
  assert.deepEqual([evaluateBodyCoupledPose(y, head, input, options).x, evaluateBodyCoupledPose(x, head, input, options).z], [0, 0]);
  assert.equal(hasBodySecondaryCoupling(x), false);
  assert.equal(hasBodySecondaryCoupling(model), true);
  const declaredHead = evaluateBodyCoupledPose(model, { ...head, secondaryCoupling: { headXYToZ: .8 } }, input, options);
  const declaredInducedZ = -9.6 * midDiagonal;
  close(Object.values(declaredHead.channels), [declaredInducedZ, (4 + declaredInducedZ) * .3, secondaryZ]);
  const rolledHead = { ...prepareHeadRoll({ ...joint(), parameters: [
    { id: 'ParamAngleX', min: -30, max: 30, keys: [-30, 0, 30] },
    { id: 'ParamAngleY', min: -25, max: 25, keys: [-25, 0, 25] },
  ] }), secondaryCoupling: { headXYToZ: .9 } };
  const { inducedZ, ...headPose } = evaluateHeadCoupledPose(rolledHead, input.head);
  const withRoll = evaluateBodyCoupledPose(model, rolledHead, input, options);
  assert.deepEqual(withRoll.head, headPose);
  assert.equal(withRoll.channels.inducedHeadZ, inducedZ);
  assert.equal(withRoll.channels.bodyZPrimary, headPose.z / 15 * 10 * .6);
  const noHeadSecondary = evaluateBodyCoupledPose(model, { ...head, secondaryCoupling: undefined }, input, options);
  assert.equal(noHeadSecondary.channels.inducedHeadZ, 0);
  assert.equal(noHeadSecondary.channels.bodyZSecondary, .875);
  const headOffBodyOn = evaluateBodyCoupledPose(model, head, input, { ...options, secondaryCoupling: true, headSecondaryCoupling: false });
  assert.deepEqual(headOffBodyOn.head, input.head);
  assert.equal(headOffBodyOn.channels.inducedHeadZ, 0);
  close([headOffBodyOn.channels.bodyZPrimary, headOffBodyOn.channels.bodyZSecondary, headOffBodyOn.z], [1.2, .875, 2.075]);
  const headOnBodyOff = evaluateBodyCoupledPose(model, head, input, { ...options, secondaryCoupling: false, headSecondaryCoupling: true });
  close([headOnBodyOff.head.z, headOnBodyOff.channels.inducedHeadZ, headOnBodyOff.channels.bodyZPrimary, headOnBodyOff.channels.bodyZSecondary, headOnBodyOff.z],
    [headZ, headZ - 4, headZ * .3, 0, headZ * .3]);
  const disabled = evaluateBodyCoupledPose(model, head, input, { ...options, secondaryCoupling: false });
  close([disabled.x, disabled.y, disabled.z], [pose.x, pose.y, 1.2]);
  assert.deepEqual(disabled.head, input.head);
  assert.equal(disabled.channels.bodyZSecondary, 0);

  const rollOnly = evaluateBodyCoupledPose(model, head, { head: { ...input.head, z: 99 } }, options);
  assert.deepEqual([rollOnly.x, rollOnly.y, rollOnly.head.x, rollOnly.head.y], [pose.x, pose.y, pose.head.x, pose.head.y]);
  assert.equal(rollOnly.head.z, 20);
  const explicit = evaluateBodyCoupledPose(model, head, { x: -5, y: 5, z: 10 }, options);
  assert.deepEqual([explicit.x, explicit.y, explicit.z], [-5, 5, 10]);
  assert.deepEqual(explicit.head, { x: -10, y: 15, z: 20 });
  assert.equal(explicit.channels.bodyZSecondary, 0);
  const capped = structuredClone(model);
  capped.parameters!.find(parameter => parameter.id === 'ParamBodyAngleZ')!.keys = [-5, 0, 5];
  const clipped = evaluateBodyCoupledPose(capped, undefined, { x: 10, head: { z: 30 } }, options);
  assert.equal(clipped.head.z, 15);
  assert.equal(clipped.z, 5);
});

test('Body Z accepts wider inputs and suggests distinct stance profiles with capped hip travel', () => {
  assert.deepEqual(validateBodyZPose({}, 'full-body'), {
    chestTiltDeg: 10.5, pelvisTiltDeg: 5.5, pelvisShiftX: 0, neckTiltDeg: -1.5, armGravity: .72, skirtFollow: .82, footLock: 'both',
  });
  for (const pelvisShiftX of [-80, 80]) {
    const pose = { chestTiltDeg: 18, pelvisShiftX, neckTiltDeg: -10 };
    const normalized = validateBodyZPose(pose, 'full-body');
    for (const [key, value] of Object.entries(pose)) assert.equal(normalized[key as keyof typeof pose], value);
  }
  for (const [input, field] of [[{ chestTiltDeg: 18.01 }, /chestTiltDeg/], [{ pelvisShiftX: 80.01 }, /pelvisShiftX/],
    [{ pelvisShiftX: -80.01 }, /pelvisShiftX/]] as const) assert.throws(() => validateBodyZPose(input, 'full-body'), field);
  const span = rig.pelvis[1] - rig.neckBase[1];
  for (const [deformationStyle, chestTiltDeg, pelvisTiltDeg, neckTiltDeg, shift, skirtFollow] of [
    ['c_sway', 10.5, 5.5, -1.5, .095, .85], ['s_curve', 12, -7, -2.5, -.11, .88], ['upright', 6, 2.5, -.5, .04, .60],
  ] as const) {
    assert.deepEqual(suggestBodyZ(rig, { ...zPlan, deformationStyle }), {
      chestTiltDeg, pelvisTiltDeg, neckTiltDeg, pelvisShiftX: span * shift, skirtFollow, armGravity: .72, footLock: 'both',
    });
  }
  const tall: BodyRig = { ...rig, pelvis: [100, 1600] };
  assert.equal(suggestBodyZ(tall, zPlan).pelvisShiftX, 80);
  assert.equal(suggestBodyZ(tall, { ...zPlan, deformationStyle: 's_curve' }).pelvisShiftX, -80);
});

test('Body Z follows the C, S and upright profiles without shortening the spine or moving the locked feet', () => {
  const upstream = solveBodyX(solveBodyY(doc(), rig, solveY).doc, rig, xPlan, {}).doc;
  const original = structuredClone(upstream);
  const results = (['c_sway', 's_curve', 'upright'] as const).map(deformationStyle => {
    const plan = { ...zPlan, deformationStyle };
    const suggested = suggestBodyZ(rig, plan);
    assert.equal(suggested.footLock, 'both');
    const result = solveBodyZ(upstream, rig, plan, { pos: { armGravity: .8 } }, { headCoupling: { gain: { z: .6 }, lagMs: 90 } });
    const { doc: model, diagnostics, poses } = result;
    assert.deepEqual(upstream, original);
    assert.deepEqual(poses.neg, suggested);
    assert.equal(poses.pos.armGravity, .8);
    assert.deepEqual(model.parameters?.find(parameter => parameter.id === 'ParamBodyAngleZ')?.keys, BODY_Z_KEYS);
    assert.deepEqual(model.parameters?.filter(parameter => parameter.id !== 'ParamBodyAngleZ'), upstream.parameters);
    assert.deepEqual(resolveBodyHeadCoupling(model), { gain: { x: 1, y: .68, z: .6 }, lagMs: 90 });
    assert.deepEqual(model.secondaryCoupling, { bodyXToZ: { gain: .50, lagMs: 140 }, bodyXToY: .16 });
    for (const [i, part] of model.parts.entries()) {
      assert.deepEqual(part.keyforms, upstream.parts[i].keyforms);
      assert.deepEqual(part.keyformsY, upstream.parts[i].keyformsY);
      assert.deepEqual(Object.keys(part.keyformsZ!).map(Number).sort((a, b) => a - b), [-10, -5, 5, 10]);
    }
    for (const d of Object.values(diagnostics.z)) {
      assert.ok(d.anchorErrorPx < .5);
      assert.ok(d.minJacobian >= MIN_BODY_JACOBIAN);
      assert.ok(d.legClearancePx !== null && d.legClearancePx > 0);
    }
    for (const z of [-10, -7.5, -5, 5, 7.5, 10]) {
      const joints = bodyRigPose(rig, undefined, undefined, 0, undefined, { value: z, ...result, plan });
      for (const side of ['left', 'right'] as const) {
        const part = model.parts.find(p => p.id === 'leg_' + side)!;
        const contact = rig.legs![side].contact;
        close(createBodyPointDeformer(model, 0, 0, z)(part, Float32Array.from(contact)), contact, .5);
        assert.equal(joints.legs![side].locked, true);
        assert.deepEqual(joints.legs![side].contact, contact);
      }
      const spine = ['pelvis', 'chest', 'neckBase', 'headPivot'] as const;
      const side = z < 0 ? 'neg' : 'pos';
      const { chestTiltDeg, pelvisTiltDeg, neckTiltDeg } = poses[side];
      const tiltChanges = [chestTiltDeg - pelvisTiltDeg, neckTiltDeg, 0];
      for (const [i, joint] of spine.slice(1).entries()) {
        const lower = spine[i];
        const length = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        const halfAngle = tiltChanges[i] * (z / 10) * diagnostics.z[side].factor * Math.PI / 360;
        const chordRatio = halfAngle ? Math.sin(halfAngle) / halfAngle : 1;
        assert.ok(Math.abs(length(joints[joint], joints[lower]) / chordRatio - length(rig[joint], rig[lower])) < .001);
      }
      const mount = evaluateHeadMountPose(model, 0, 0, z)!;
      assert.ok(Math.sign(z) * mount.rotationDeg > 0);
      if (Math.abs(z) === 10) {
        assert.equal(mount.rotationDeg, diagnostics.z[z < 0 ? 'neg' : 'pos'].headMountTiltDeg);
        close(mount.target, joints.headPivot, .002);
      }
    }
    const at = (id: string, point: Point) =>
      createBodyPointDeformer(model, 0, 0, 10)(model.parts.find(part => part.id === id)!, Float32Array.from(point));
    close(at('neck', [100, 43]), at('torso', [100, 43]), .5);
    close(at('neck', [100, 29]), evaluateHeadMountPose(model, 0, 0, 10)!.target, .001);
    return result;
  });
  const [c, s, upright] = results.map(result => result.poses.pos);
  assert.ok(c.pelvisShiftX > 0 && c.pelvisTiltDeg > 0);
  assert.ok(s.pelvisShiftX < 0 && s.pelvisTiltDeg < 0 && s.chestTiltDeg > 0);
  assert.ok(upright.chestTiltDeg < c.chestTiltDeg && upright.chestTiltDeg < s.chestTiltDeg);
});

test('Body Z clamps the actual head mount below 14 degrees on both sides and respects reverse binding', () => {
  const source = doc();
  source.guides!.framing = 'half-body';
  const { legs: _legs, ...upperRig } = rig;
  const half = { ...upperRig, framing: 'half-body' } as const;
  const plan = { ...zPlan, binding: { z: 'reverse' } } as const;
  const { doc: result, diagnostics: { z } } = solveBodyZ(source, half, plan, {
    chestTiltDeg: 18, neckTiltDeg: 8, pelvisTiltDeg: 0, pelvisShiftX: 0,
  });
  for (const [side, axis] of [['neg', -10], ['pos', 10]] as const) {
    assert.equal(z[side].limitReason, 'head-mount-tilt');
    assert.ok(z[side].factor > .52 && z[side].factor < .55);
    assert.ok(z[side].minJacobian >= MIN_BODY_JACOBIAN);
    const head = evaluateHeadMountPose(result, 0, 0, axis)!;
    assert.ok(head.rotationDeg * -Math.sign(axis) > 13.95);
    assert.ok(Math.abs(head.rotationDeg) < 14);
    assert.equal(head.rotationDeg, z[side].headMountTiltDeg);
  }
  assert.throws(() => validateBodyZPose({ neckTiltDeg: -10.01 }, 'full-body'), /neckTiltDeg/);
  assert.throws(() => validateBodyZPose({ armGravity: 1.01 }, 'full-body'), /armGravity/);
});

test('Body Z pivots arms and palms rigidly from the shoulders and compensates for gravity', () => {
  const { solve, calibrated } = xGeometryFixture();
  const model = solve({});
  const torque = { chestTiltDeg: 9, pelvisTiltDeg: 4, pelvisShiftX: 1, neckTiltDeg: 0 } as const;
  const pivoted = solveBodyZ(model, calibrated, zPlan, { ...torque, armGravity: 0 });
  const hanging = solveBodyZ(model, calibrated, zPlan, { ...torque, armGravity: 1 });
  for (const side of ['left', 'right'] as const) {
    const at = (model: BodyNineAxis, id: string, p: Point, z: number) =>
      createBodyPointDeformer(model, 0, 0, z)(model.parts.find(part => part.id === id)!, Float32Array.from(p));
    const shoulder = calibrated.arms![side]!.shoulder;
    close(at(pivoted.doc, 'arm_' + side, shoulder, 10), at(pivoted.doc, 'torso', shoulder, 10), .001);
    close(at(hanging.doc, 'arm_' + side, shoulder, 10), at(hanging.doc, 'torso', shoulder, 10), .001);
    for (const id of ['arm_' + side, 'palm_' + side]) {
      const part = model.parts.find(part => part.id === id)!;
      const [left, top, right, bottom] = part.bbox;
      const sample = (current: BodyNineAxis, z: number) => {
        const a = at(current, id, [left, top], z), b = at(current, id, [right, top], z), c = at(current, id, [left, bottom], z);
        const ab = [b[0] - a[0], b[1] - a[1]], ac = [c[0] - a[0], c[1] - a[1]];
        return { width: Math.hypot(...ab), height: Math.hypot(...ac), area: Math.abs(ab[0] * ac[1] - ab[1] * ac[0]),
          direction: Math.atan2(ab[1], ab[0]) };
      };
      const rest = sample(model, 0);
      for (const z of [-10, -5, 5, 10]) {
        const rigid = sample(pivoted.doc, z), vertical = sample(hanging.doc, z);
        for (const measure of ['width', 'height', 'area'] as const) {
          assert.ok(Math.abs(rigid[measure] / rest[measure] - 1) < .00001, id + ' ' + measure);
          assert.ok(Math.abs(vertical[measure] / rest[measure] - 1) < .00001, id + ' ' + measure);
        }
        assert.ok(Math.abs(vertical.direction - rest.direction) < .00001);
        assert.ok((rigid.direction - rest.direction) * Math.sign(z) > .04);
      }
    }
  }
  const skirt = (model: BodyNineAxis, x: number, y: number) =>
    createBodyPointDeformer(model, 0, 0, 10)(model.parts.find(part => part.id === 'skirt')!, Float32Array.of(x, y));
  const steady = solveBodyZ(model, calibrated, zPlan, { ...torque, skirtFollow: 0 }).doc;
  const sway = solveBodyZ(model, calibrated, zPlan, { ...torque, skirtFollow: 1 }).doc;
  close(skirt(steady, 57, 88), skirt(sway, 57, 88));
  assert.ok(skirt(sway, 100, 160)[0] < skirt(steady, 100, 160)[0] - 1);
  const reverseHip = { ...torque, pelvisTiltDeg: -4 };
  const sPlan = { ...zPlan, deformationStyle: 's_curve' } as const;
  const steadyS = solveBodyZ(model, calibrated, sPlan, { ...reverseHip, skirtFollow: 0 }).doc;
  const swayS = solveBodyZ(model, calibrated, sPlan, { ...reverseHip, skirtFollow: 1 }).doc;
  close(skirt(steadyS, 57, 88), skirt(swayS, 57, 88));
  assert.ok(skirt(swayS, 100, 160)[0] > skirt(steadyS, 100, 160)[0] + 1);
  for (const current of [steady, sway]) {
    assert.ok(skirt(current, 143, 160)[0] - skirt(current, 57, 160)[0] <= 86.001);
  }
});

async function zFixture(t: TestContext) {
  const f = await xFixture(t);
  await invoke(f.solver, {
    revision: (await invoke(f.solver, {}, t.signal)).revision,
    assignments: { front_panel: { region: 'upper_body', depth: .7 } }, headCoupling: { x: .8 }, solveX: { footLock: 'both' },
  }, t.signal);
  const zOutput = join(f.section, zStep);
  const zTool = createBodyZTool(zOutput, f.step, f.output, f.planDirectory, { taskRoot: f.task, bindKra: false });
  return { ...f, zOutput, zTool };
}

test('solve_body_z inherits X assignments, writes one model and one record, and verifies mesh and mount edits', async t => {
  const f = await zFixture(t);
  const call = (args: object) => invoke(f.zTool, args, t.signal);
  const inspected = await call({});
  await assert.rejects(access(f.zOutput), { code: 'ENOENT' });
  assert.equal(inspected.suggestedZ.neg.footLock, 'left');
  assert.equal(inspected.suggestedZ.pos.footLock, 'both');
  assert.equal(inspected.rig.assignments.front_panel.depth, .7);
  await assert.rejects(() => call({ solveZ: { armGravity: .5 } }), /revision/);
  const saved = await call({ revision: inspected.revision, assignments: { back_panel: { region: 'upper_body', depth: -.5 } },
    headCoupling: { z: .75 }, solveZ: { armGravity: .9, neg: { chestTiltDeg: 4 } } });
  assert.notEqual(saved.revision, inspected.revision);
  assert.equal(saved.rig.assignments.front_panel.depth, .7);
  assert.equal(saved.rig.assignments.back_panel.depth, -.5);
  assert.equal(saved.solveZ.neg.chestTiltDeg, 4);
  assert.equal(saved.solveZ.pos.armGravity, .9);
  assert.deepEqual(saved.headCoupling.gain, { x: .8, y: .68, z: .75 });
  assert.deepEqual((await readBodyZState(f.zOutput))?.diagnostics, saved.diagnostics);
  assert.deepEqual((await readdir(f.zOutput)).sort(), ['deformers.json', 'z.json']);
  await verifyBodyZDelivery(f.zOutput, f.planDirectory);
  await assert.rejects(() => call({ revision: inspected.revision, solveZ: { armGravity: .5 } }), /revision/);

  const edit = createBodyEditTool(f.zOutput, f.output, { authorFileName: 'deformers.json', bindKra: false });
  const { revision } = await invoke(edit, {}, t.signal);
  await invoke(edit, { revision, operations: [{ action: 'transform', id: 'skirt', z: 10, translate: [.2, 0] }] }, t.signal);
  await verifyBodyZDelivery(f.zOutput, f.planDirectory);
  const file = join(f.zOutput, 'deformers.json'), edited = JSON.parse(await readFile(file, 'utf8'));
  await call({ revision: (await call({})).revision, headCoupling: { lagMs: 90 } });
  const model = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  assert.deepEqual(model.parts, edited.parts);
  assert.deepEqual(model.secondaryCoupling, edited.secondaryCoupling);
  await verifyBodyZDelivery(f.zOutput, f.planDirectory);

  const brokenX = structuredClone(model);
  brokenX.parts[0].keyforms['5'] = brokenX.parts[0].keyforms['0'];
  await writeFile(file, JSON.stringify(brokenX));
  await assert.rejects(() => verifyBodyZDelivery(f.zOutput, f.planDirectory), /保留上游.*X/);
  const brokenZ = structuredClone(model);
  const mount = brokenZ.parts.find(part => part.id === 'head_mount')!;
  mount.keyformsZ!['10'] = mount.keyformsZ!['-10'];
  await writeFile(file, JSON.stringify(brokenZ));
  await assert.rejects(() => verifyBodyZDelivery(f.zOutput, f.planDirectory), /plan.binding.z/);
  for (const part of model.parts) part.keyformsZ!['5'] = part.keyforms['0'];
  await writeFile(file, JSON.stringify(model));
  await assert.rejects(() => verifyBodyZDelivery(f.zOutput, f.planDirectory), /Z=5 缺少有效形变/);
});

test('Step05 requires completed X, dry-runs without writes, and resumes its independent session after a failed delivery', async t => {
  const f = await zFixture(t);
  const options = { name: 'demo', dir: f.root, step: zStep };
  for (const directory of [f.upstream, f.step, f.planDirectory]) await writeFile(join(directory, '.completed'), '');
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step04_body-x/);
  await writeFile(join(f.output, '.completed'), '');
  assert.match(await runWorkflow({ ...options, dryRun: true }), /\[dry-run\] body-nine-axis\/step05_body-z/);
  await assert.rejects(access(f.zOutput), { code: 'ENOENT' });

  const sessions: (string | null | undefined)[] = [];
  let allowDelivery = false, turns = 0;
  const agents = {
    async run() { throw Error('use persistent session'); },
    createSession(thread?: string | null) {
      sessions.push(thread);
      return {
        async run(task: AgentTask) {
          turns++;
          assert.equal(task.step, 'body_nine_axis_z');
          assert.deepEqual(task.tools?.map(tool => tool.name), ['solve_body_z', 'edit_body_nine_axis', 'view_body_nine_axis', 'view_bitmap']);
          assert.deepEqual(task.outputSchema?.required, ['error']);
          if (allowDelivery) {
            const tool = task.tools![0];
            await invoke(tool, { revision: (await invoke(tool, {}, t.signal)).revision, solveZ: { chestTiltDeg: 9 } }, t.signal);
          }
          return { text: '{"error":null}', images: [], threadId: 'body-z-session', harness: 'codex' as const };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(() => runWorkflow(options, { agents }), /缺少 deformers.json 或 z.json/);
  await access(join(f.zOutput, '.running'));
  assert.equal((await readStepSession(f.section, zStep))?.threadId, 'body-z-session');
  allowDelivery = true;
  await runWorkflow(options, { agents });
  await access(join(f.zOutput, '.completed'));
  await assert.rejects(access(join(f.zOutput, 'body-progress.json')), { code: 'ENOENT' });
  assert.deepEqual(sessions, [undefined, 'body-z-session']);
  await runWorkflow(options, { agents });
  assert.equal(turns, 4);
  await writeFile(join(f.zOutput, 'z.json'), '{"version":0}');
  await assert.rejects(() => runWorkflow(options, { agents }), /z.json/);
  assert.equal(turns, 4);
});

test('view_body_nine_axis couples Z in both directions and overlays cumulative X and Z poses', async t => {
  const f = await zFixture(t);
  await invoke(f.zTool, { revision: (await invoke(f.zTool, {}, t.signal)).revision,
    headCoupling: { z: .6 }, solveZ: { footLock: 'both' } }, t.signal);
  const model = validateBodyNineAxis(JSON.parse(await readFile(join(f.zOutput, 'deformers.json'), 'utf8')));
  const headDoc: HeadNineAxis = {
    version: 2, kind: 'head-nine-axis', canvas: model.canvas, parts: [], deformers: [],
    levels: [{ id: 'face', includes: ['face'] }], parameters: [{ id: 'ParamAngleZ', min: -12, max: 20 }],
    secondaryCoupling: { headXYToZ: .9 },
  };
  const view = createBodyViewTool(f.zOutput, join(f.zOutput, 'observations'), async () => ({
    doc: model, textures: new Map(), headDoc, paintStack: flatPaintStack(model.parts.map(part => part.id)),
  }));
  const response = await invoke(view, { scale: .25, level: 'body', showHead: false, showRig: true, coupleHead: true,
    frames: [{ head: { z: -12 } }, { x: 10, y: 0, z: 5 }, { z: 5 }] }, t.signal);
  const [headDriven, combined, zOnly] = response.frames;
  assert.equal(headDriven.z, -6);
  assert.equal(combined.head.z, 10);
  assert.notDeepEqual(zOnly.rig.headPivot, rig.headPivot);
  assert.notDeepEqual(combined.rig.headPivot, zOnly.rig.headPivot);
  assert.deepEqual(combined.rig.legs.left.contact, rig.legs!.left.contact);
  assert.equal(combined.rig.legs.right.locked, true);

  const args = { scale: .25, level: 'body', showHead: false, coupleHead: true };
  const diagonal = { head: { x: 30, y: 25, z: 4 } };
  const defaulted = await invoke(view, { ...args, ...diagonal }, t.signal);
  const switchedOff = await invoke(view, { ...args, secondaryCoupling: false, frames: [diagonal, { ...diagonal, z: 5 }] }, t.signal);
  const expected = evaluateBodyCoupledPose(model, headDoc, diagonal, { coupleHead: true });
  assert.deepEqual(defaulted.head, expected.head);
  assert.deepEqual(defaulted.channels, expected.channels);
  assert.equal(defaulted.z, expected.z);
  assert.equal(switchedOff.frames[0].head.z, 4);
  assert.equal(switchedOff.frames[0].channels.bodyZSecondary, 0);
  assert.equal(switchedOff.frames[1].z, 5);
  await assert.rejects(() => invoke(view, { ...args, secondaryCoupling: 'false' }, t.signal), /secondaryCoupling/);
});

const leanStep = 'step06_body-lean';

async function leanFixture(t: TestContext) {
  const f = await zFixture(t);
  await invoke(f.zTool, { revision: (await invoke(f.zTool, {}, t.signal)).revision, solveZ: { chestTiltDeg: 9 } }, t.signal);
  const leanOutput = join(f.section, leanStep);
  const leanTool = createBodyLeanTool(leanOutput, f.step, f.zOutput, { taskRoot: f.task, bindKra: false });
  return { ...f, leanOutput, leanTool };
}

test('Body Lean bakes split-line double-trapezoid forward approach and restrained backward rebound while preserving X/Y/Z and foot lock', async t => {
  const f = await leanFixture(t);
  const upstream = validateBodyNineAxis(JSON.parse(await readFile(join(f.zOutput, 'deformers.json'), 'utf8')));
  const calibration = JSON.parse(await readFile(join(f.step, 'rig.json'), 'utf8'));
  const yState = JSON.parse(await readFile(join(f.step, 'y.json'), 'utf8'));
  const suggested = suggestBodyLean({ ...calibration, solveY: yState.solveY });
  assert.equal(suggested.pos.splitY, null);
  assert.equal(suggested.neg.splitY, null);
  assert.ok(suggested.pos.headScale >= 1.18 && suggested.pos.chestScale >= 1.14 && suggested.pos.pelvisScale >= 0.99 && suggested.pos.pelvisScale <= 1.03);
  assert.ok(suggested.pos.torsoCompress >= 0.03 && suggested.pos.torsoCompress <= 0.08);
  assert.equal(suggested.pos.pelvisDrop, 0);
  assert.ok(suggested.pos.headDropPx >= 6 && suggested.neg.headDropPx <= -2);
  // Proportion adaptation: short-torso chibi rig vs tall slender rig, invariant to top canvas padding.
  const chibiSuggested = suggestBodyLean({
    framing: 'full-body', headPivot: [100, 280], neckBase: [100, 335], chest: [100, 400], pelvis: [100, 500],
    legs: {
      left: { hip: [85, 610], knee: [80, 900], ankle: [85, 1185], contact: [85, 1245] },
      right: { hip: [115, 610], knee: [120, 900], ankle: [115, 1185], contact: [115, 1245] },
    },
  });
  const tallSuggested = suggestBodyLean({
    framing: 'full-body', headPivot: [100, 175], neckBase: [100, 225], chest: [100, 340], pelvis: [100, 495],
    legs: {
      left: { hip: [85, 560], knee: [80, 880], ankle: [85, 1185], contact: [85, 1245] },
      right: { hip: [115, 560], knee: [120, 880], ankle: [115, 1185], contact: [115, 1245] },
    },
  });
  assert.ok(chibiSuggested.pos.pelvisScale <= 1.03 && tallSuggested.pos.pelvisScale <= 1.03);
  // Real head metrics remain invariant to arbitrary top canvas padding.
  const paddedTall = suggestBodyLean({
    framing: 'full-body', headPivot: [100, 575], neckBase: [100, 625], chest: [100, 740], pelvis: [100, 895],
    legs: {
      left: { hip: [85, 960], knee: [80, 1280], ankle: [85, 1585], contact: [85, 1645] },
      right: { hip: [115, 960], knee: [120, 1280], ankle: [115, 1585], contact: [115, 1645] },
    },
  }, { headHeightPx: 165, crownTopY: 410 });
  assert.equal(paddedTall.pos.headScale, tallSuggested.pos.headScale);
  assert.equal(paddedTall.pos.chestScale, tallSuggested.pos.chestScale);
  assert.equal(paddedTall.pos.pelvisScale, tallSuggested.pos.pelvisScale);
  assert.ok(suggested.neg.headScale < 0.94 && suggested.neg.headScale > 0.88 && suggested.neg.chestScale >= 0.91 && suggested.neg.pelvisScale >= 0.98);
  assert.ok(validateBodyLeanPose({ headScale: 1.1 }, 'bust').footLock === 'none');

  const splitY = calibration.pelvis[1] + 6;
  const solved = solveBodyLean(upstream, calibration, { splitY, footLock: 'both' });
  const model = solved.doc;
  assert.equal(solved.diagnostics.lean.pos.clamped, false);
  assert.equal(solved.diagnostics.lean.neg.clamped, false);
  assert.equal(solved.diagnostics.lean.pos.splitY, splitY);
  assert.ok(solved.diagnostics.lean.pos.minJacobian >= MIN_BODY_JACOBIAN);
  assert.ok(solved.diagnostics.lean.neg.minJacobian >= MIN_BODY_JACOBIAN);
  assert.ok(solved.diagnostics.lean.pos.headToChestScaleRatio! > 1.01 && solved.diagnostics.lean.pos.headToChestScaleRatio! < 1.10);
  assert.ok(solved.diagnostics.lean.pos.headToPelvisScaleRatio! > 1.12);
  assert.ok(solved.diagnostics.lean.pos.torsoAspectRatio! > 1.01, `expected gentle perspective foreshortening torsoAspectRatio > 1.01, got ${solved.diagnostics.lean.pos.torsoAspectRatio}`);
  const coupledDiag = solveBodyLean(upstream, {
    ...calibration,
    solveY: { ...yState.solveY, down: { ...yState.solveY.down, headDropPx: 10 } },
    diagnostics: { y: { down: { ...yState.diagnostics.y.down, factor: 0.5 } } },
  }, { splitY, footLock: 'both', forwardMax: 8, forwardBodyYMax: -6 }).diagnostics.lean.pos;
  const fullDiag = solveBodyLean(upstream, {
    ...calibration,
    solveY: { ...yState.solveY, down: { ...yState.solveY.down, headDropPx: 10 } },
    diagnostics: { y: { down: { ...yState.diagnostics.y.down, factor: 1 } } },
  }, { splitY, footLock: 'both', forwardMax: 10, forwardBodyYMax: -6 }).diagnostics.lean.pos;
  assert.ok(fullDiag.coupledNeckDropRatio! > coupledDiag.coupledNeckDropRatio!);
  const standingDiag = solveBodyLean(upstream, { ...calibration, solveY: { ...yState.solveY, down: { ...yState.solveY.down, headDropPx: 10 } } }, { splitY, footLock: 'both', forwardBodyYMax: 0 }).diagnostics.lean.pos;
  assert.equal(standingDiag.coupledNeckDropRatio, standingDiag.neckDropRatio);

  const posMount = evaluateHeadMountPose(model, 0, 0, 0, 10)!;
  const negMount = evaluateHeadMountPose(model, 0, 0, 0, -10)!;
  assert.ok(posMount.scale >= 1.15);
  assert.ok(negMount.scale < 0.95 && negMount.scale > 0.88);
  assert.ok(Math.abs(posMount.rotationDeg) < 0.01);
  // Foreground head_mount drops down gently relative to the un-crushed neck top without burying the neck.
  const noDrop = solveBodyLean(upstream, calibration, { splitY, footLock: 'both', pos: { headDropPx: 0 } }).doc;
  const noDropMount = evaluateHeadMountPose(noDrop, 0, 0, 0, 10)!;
  assert.ok(posMount.offset[1] > noDropMount.offset[1] + 5, `expected headDropPx to shift head_mount lower (${posMount.offset[1]} vs ${noDropMount.offset[1]})`);

  // Double inverted trapezoid around splitY: upper torso widens and foreshortens vertically (sy < sx),
  // front chest center rolls lower than outer edges on lean+, and lower body tapers < 1 & lifts gently.
  const torso = model.parts.find(part => part.id === 'torso')!;
  const restTorso = createBodyPointDeformer(model)(torso, Float32Array.of(72, 65, 128, 65, 76, 120, 124, 120, 100, 65));
  const leanTorso = createBodyPointDeformer(model, 0, 0, 0, 10)(torso, Float32Array.of(72, 65, 128, 65, 76, 120, 124, 120, 100, 65));
  const backTorso = createBodyPointDeformer(model, 0, 0, 0, -10)(torso, Float32Array.of(72, 65, 128, 65, 76, 120, 124, 120, 100, 65));
  const chestRatio = (leanTorso[2] - leanTorso[0]) / (restTorso[2] - restTorso[0]);
  const pelvisRatio = (leanTorso[6] - leanTorso[4]) / (restTorso[6] - restTorso[4]);
  const torsoHeightRatio = (leanTorso[5] - leanTorso[1]) / (restTorso[5] - restTorso[1]);
  assert.ok(pelvisRatio >= 0.95 && pelvisRatio <= 1.05, `expected split-line pelvisRatio ${pelvisRatio} in [0.95, 1.05]`);
  assert.ok(chestRatio > pelvisRatio + 0.08, `expected upper-body chestRatio ${chestRatio} > pelvisRatio ${pelvisRatio}`);
  assert.ok(torsoHeightRatio > 1.01 && torsoHeightRatio < chestRatio - 0.03, `expected upper body to magnify in Y while still foreshortening slightly vs X (${torsoHeightRatio} vs ${chestRatio})`);
  // Forward lean rolls center chest gently downward without shrugging outer shoulders up; backward lean reverses.
  assert.ok(leanTorso[9] > (leanTorso[1] + leanTorso[3]) / 2 + 0.3, 'expected center chest downward roll on forward lean');
  assert.ok(backTorso[9] < (backTorso[1] + backTorso[3]) / 2 - 0.15, 'expected center chest upward arch on backward lean');
  // Pure full-body lean stays orthogonal to Body Y (standing straight legs with pelvisDrop = 0),
  // even when splitY is right at the hip line, while explicit crouch (`pelvisDrop > 0`) reuses Body Y inward knee tuck.
  const hipSplitLean = solveBodyLean(upstream, calibration, { splitY: calibration.legs.left.hip[1], footLock: 'both', pos: { pelvisDrop: 0 } }).doc;
  const legLeft = hipSplitLean.parts.find(part => part.id === 'leg_left')!;
  const kneePt = Float32Array.from(calibration.legs.left.knee);
  const restKnee = createBodyPointDeformer(hipSplitLean)(legLeft, kneePt);
  const leanKnee = createBodyPointDeformer(hipSplitLean, 0, 0, 0, 10)(legLeft, kneePt);
  assert.ok(Math.abs(leanKnee[1] - restKnee[1]) < 0.05, `expected exact zero knee flex in standing lean (${leanKnee[1]} vs ${restKnee[1]})`);
  const crouchedLean = solveBodyLean(upstream, calibration, { splitY, footLock: 'both', pos: { pelvisDrop: 14 } }).doc;
  const crouchedLeftKnee = createBodyPointDeformer(crouchedLean, 0, 0, 0, 10)(crouchedLean.parts.find(p => p.id === 'leg_left')!, kneePt);
  const rightKneePt = Float32Array.from(calibration.legs.right.knee);
  const crouchedRightKnee = createBodyPointDeformer(crouchedLean, 0, 0, 0, 10)(crouchedLean.parts.find(p => p.id === 'leg_right')!, rightKneePt);
  assert.ok(crouchedLeftKnee[1] > restKnee[1] + 2);
  assert.ok(Math.abs(crouchedLeftKnee[0] - kneePt[0]) < 1.5, 'crouched lean keeps left knee vertically straight (orthogonal to ParamBodyKneeInward)');
  assert.ok(Math.abs(crouchedRightKnee[0] - rightKneePt[0]) < 1.5, 'crouched lean keeps right knee vertically straight (orthogonal to ParamBodyKneeInward)');

  // Arms spread outward symmetrically while preserving forearm/palm proportions.
  const armedFixture = xGeometryFixture();
  const armed = solveBodyLean(armedFixture.solve({}), armedFixture.calibrated, { splitY: armedFixture.calibrated.pelvis[1] }).doc;
  const leftArm = armed.parts.find(part => part.id === 'arm_left')!;
  const rightArm = armed.parts.find(part => part.id === 'arm_right')!;
  const armSample = (part: typeof leftArm, x: number, y: number, lean: number) =>
    createBodyPointDeformer(armed, 0, 0, 0, lean)(part, Float32Array.of(x, y));
  const leftRestWrist = armSample(leftArm, 56, 130, 0);
  const leftLeanWrist = armSample(leftArm, 56, 130, 10);
  const rightRestWrist = armSample(rightArm, 144, 130, 0);
  const rightLeanWrist = armSample(rightArm, 144, 130, 10);
  assert.ok(leftLeanWrist[0] < leftRestWrist[0] - 2 && rightLeanWrist[0] > rightRestWrist[0] + 2);
  const palm = armed.parts.find(part => part.id === 'palm_left')!;
  const pRest = createBodyPointDeformer(armed)(palm, Float32Array.of(50, 128, 66, 128, 50, 156));
  const pLean = createBodyPointDeformer(armed, 0, 0, 0, 10)(palm, Float32Array.of(50, 128, 66, 128, 50, 156));
  const palmScaleX = Math.hypot(pLean[2] - pLean[0], pLean[3] - pLean[1]) / Math.hypot(pRest[2] - pRest[0], pRest[3] - pRest[1]);
  const palmScaleY = Math.hypot(pLean[4] - pLean[0], pLean[5] - pLean[1]) / Math.hypot(pRest[4] - pRest[0], pRest[5] - pRest[1]);
  assert.ok(Math.abs(palmScaleX - palmScaleY) < 0.005, `palm aspect distorted: ${palmScaleX} vs ${palmScaleY}`);

  // Both feet remain planted across all lean keys.
  for (const lean of BODY_LEAN_KEYS) {
    for (const [id, side] of [['leg_left', 'left'], ['leg_right', 'right']] as const) {
      const part = model.parts.find(p => p.id === id)!;
      const contact = rig.legs![side].contact;
      close(createBodyPointDeformer(model, 0, 0, 0, lean)(part, Float32Array.from(contact)), contact, 0.5);
    }
  }

  // Upstream neutral and X/Y/Z poses remain intact.
  for (const [x, y, z] of [[0, 0, 0], [10, 0, 0], [0, -10, 0], [0, 0, 10]] as const) {
    close(
      evaluateBodyPoints(model, model.parts[0], x, y, z),
      evaluateBodyPoints(upstream, upstream.parts[0], x, y, z),
    );
  }
  assert.deepEqual(resolveBodyHeadCoupling(model), resolveBodyHeadCoupling(upstream));
  assert.deepEqual(resolveBodySecondaryCoupling(model), resolveBodySecondaryCoupling(upstream));
  assert.equal(DEFAULT_BODY_LEAN_DYNAMICS.forwardBodyYMax, 0);
  assert.equal(evaluateBodyLeanCoupledY({ ...model, leanDynamics: undefined }, 0, 10), 0);
  assert.deepEqual(model.leanDynamics, { ...DEFAULT_BODY_LEAN_DYNAMICS, forwardBodyYMax: -5.5 });
  assert.equal(evaluateBodyLeanCoupledY(model, 0, 10), -5.5);
  assert.equal(evaluateBodyLeanCoupledY(model, 0, -10), 0);
  assert.equal(evaluateBodyLeanCoupledY(model, -10, 10), -10);
  assert.equal(evaluateBodyLeanCoupledY(model, 0, 10, { secondaryCoupling: false }), 0);
  const standingModel = solveBodyLean(upstream, calibration, { splitY, forwardMax: 8, forwardBodyYMax: 0, backwardMax: -7, pos: { drapeDropPx: 20 } }).doc;
  assert.equal(standingModel.leanDynamics?.forwardMax, 8);
  assert.equal(standingModel.leanDynamics?.forwardBodyYMax, 0);
  assert.equal(standingModel.leanDynamics?.backwardMax, -7);
  assert.equal(evaluateBodyLeanCoupledY(standingModel, 0, 8), 0);
  assert.equal(evaluateBodyLeanCoupledY(standingModel, 0, -7), 0);
  // Any upper_body garment extending below splitY (e.g. long coat/cardigan) drapes down by drapeDropPx without being labeled `skirt`.
  const coatDoc = structuredClone(upstream);
  const coat = coatDoc.parts[0];
  coat.bbox = [60, 40, 140, 180];
  const coatPoints = (dx = 0, dy = 0) => Array.from({ length: (coat.cols + 1) * (coat.rows + 1) }, (_, i) => [
    60 + (i % (coat.cols + 1)) * (80 / coat.cols) + dx,
    40 + Math.floor(i / (coat.cols + 1)) * (140 / coat.rows) + dy,
  ]);
  for (const forms of [coat.keyforms, coat.keyformsY, coat.keyformsZ].filter(Boolean)) {
    for (const key of Object.keys(forms!)) forms![key] = coatPoints();
  }
  const coatSolved = solveBodyLean(coatDoc, calibration, { splitY, pos: { drapeDropPx: 22 } }).doc;
  const coatHem = Float32Array.of(100, 175);
  const restCoatHem = createBodyPointDeformer(coatSolved)(coatSolved.parts[0], coatHem);
  const leanCoatHem = createBodyPointDeformer(coatSolved, 0, 0, 0, 10)(coatSolved.parts[0], coatHem);
  assert.ok(leanCoatHem[1] > restCoatHem[1] + 10, `expected upper_body coat hem below splitY to drape down (${leanCoatHem[1]} vs ${restCoatHem[1]})`);
  assert.deepEqual(resolveBodyLeanDynamics({ leanDynamics: { returnDamping: 8.5 } }), { ...DEFAULT_BODY_LEAN_DYNAMICS, returnDamping: 8.5 });
  assert.throws(() => validateBodyNineAxis({ ...structuredClone(model), leanDynamics: { returnDamping: 0 } }), /leanDynamics\.returnDamping/);
  assert.throws(() => validateBodyNineAxis({ ...structuredClone(model), leanDynamics: { bogus: 1 } }), /未知字段/);
});

test('solve_body_lean requires explicit splitY, persists cumulative model, and rejects corrupted scale or altered upstream axes', async t => {
  const f = await leanFixture(t);
  const initial = await invoke(f.leanTool, {}, t.signal);
  assert.ok(initial.suggestedLean.pos.headScale > 1.05);
  assert.equal(initial.suggestedLean.pos.splitY, null);
  assert.equal(typeof initial.landmarks.pelvisY, 'number');
  await assert.rejects(() => invoke(f.leanTool, { revision: 'stale', solveLean: { splitY: initial.landmarks.pelvisY, pos: { headScale: 1.12 } } }, t.signal), /最新 revision/);
  // First solve must explicitly specify splitY rather than relying on an implicit default.
  await assert.rejects(() => invoke(f.leanTool, { revision: initial.revision, solveLean: { pos: { headScale: 1.12 } } }, t.signal), /splitY/);
  // Out-of-bounds splitY (above chest) is rejected.
  await assert.rejects(() => invoke(f.leanTool, { revision: initial.revision, solveLean: { splitY: initial.landmarks.chestY - 5, pos: { headScale: 1.12 } } }, t.signal), /splitY/);

  const chosenSplitY = initial.landmarks.hipY ?? initial.landmarks.pelvisY;
  const saved = await invoke(f.leanTool, {
    revision: initial.revision,
    solveLean: { splitY: chosenSplitY, forwardMax: 9, forwardBodyYMax: -4, backwardMax: -10, pos: { headScale: 1.15, drapeDropPx: 18, headDropPx: 20 }, neg: { headScale: 0.96, headDropPx: -4 } },
  }, t.signal);
  assert.equal(saved.solveLean.pos.splitY, chosenSplitY);
  assert.equal(saved.solveLean.pos.headScale, 1.15);
  assert.equal(saved.solveLean.pos.drapeDropPx, 18);
  assert.equal(saved.solveLean.neg.headScale, 0.96);
  assert.equal(saved.leanDynamics.forwardMax, 9);
  assert.equal(saved.leanDynamics.forwardBodyYMax, -4);
  assert.equal(saved.leanDynamics.backwardMax, -10);
  assert.ok(await readBodyLeanState(f.leanOutput));
  await verifyBodyLeanDelivery(f.leanOutput);

  const file = join(f.leanOutput, 'deformers.json');
  const model = validateBodyNineAxis(JSON.parse(await readFile(file, 'utf8')));
  const brokenScale = structuredClone(model);
  const mount = brokenScale.parts.find(part => part.id === 'head_mount')!;
  mount.keyformsLean!['10'] = mount.keyforms['0'];
  await writeFile(file, JSON.stringify(brokenScale));
  await assert.rejects(() => verifyBodyLeanDelivery(f.leanOutput), /head_mount 等比缩放/);

  const brokenZ = structuredClone(model);
  brokenZ.parts[0].keyformsZ!['10'] = brokenZ.parts[0].keyforms['0'];
  await writeFile(file, JSON.stringify(brokenZ));
  await assert.rejects(() => verifyBodyLeanDelivery(f.leanOutput), /保留上游中性姿态/);
});

test('Step06 requires completed Z, dry-runs without writes, resumes its session, and renders lean in view_body_nine_axis', async t => {
  const f = await leanFixture(t);
  const options = { name: 'demo', dir: f.root, step: leanStep };
  for (const directory of [f.upstream, f.step, f.planDirectory, f.output]) await writeFile(join(directory, '.completed'), '');
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step05_body-z/);
  await writeFile(join(f.zOutput, '.completed'), '');
  assert.match(await runWorkflow({ ...options, dryRun: true }), /\[dry-run\] body-nine-axis\/step06_body-lean/);
  await assert.rejects(access(f.leanOutput), { code: 'ENOENT' });

  const materialize = async (_output: string, built: { doc: ReturnType<typeof validateBodyNineAxis>; textures: Map<string, string> }) => ({
    ...built,
    paintStack: flatPaintStack(built.doc.parts.map(part => part.id)),
  });
  const sessions: (string | null | undefined)[] = [];
  let allowDelivery = false, turns = 0;
  let sawRulerImage = false, sawKeyframesImage = false, sawSequenceImage = false;
  const agents = {
    async run() { throw Error('use persistent session'); },
    createSession(thread?: string | null) {
      sessions.push(thread);
      return {
        async run(task: AgentTask) {
          turns++;
          assert.equal(task.step, 'body_nine_axis_lean');
          assert.deepEqual(task.tools?.map(tool => tool.name), ['solve_body_lean', 'view_bitmap']);
          assert.deepEqual(task.outputSchema?.required, ['error']);
          if (allowDelivery) {
            const tool = task.tools![0];
            const readRes = await tool.execute({}, t.signal);
            assert.equal(readRes.contentItems[1]?.type, 'inputImage');
            const info = JSON.parse((readRes.contentItems[0] as { text: string }).text);
            assert.equal(info.preview.mode, 'ruler');
            sawRulerImage = true;

            const writeRes = await tool.execute({
              revision: info.revision,
              solveLean: { splitY: info.landmarks.pelvisY, pos: { headScale: 1.1 } },
            }, t.signal);
            assert.equal(writeRes.contentItems[1]?.type, 'inputImage');
            const written = JSON.parse((writeRes.contentItems[0] as { text: string }).text);
            assert.equal(written.preview.mode, 'keyframes');
            assert.equal(written.preview.labels.length, 8);
            sawKeyframesImage = true;

            const seqRes = await tool.execute({ preview: { mode: 'sequence' } }, t.signal);
            assert.equal(seqRes.contentItems[1]?.type, 'inputImage');
            const seq = JSON.parse((seqRes.contentItems[0] as { text: string }).text);
            assert.equal(seq.preview.mode, 'sequence');
            assert.equal(seq.preview.labels.length, 6);
            sawSequenceImage = true;
          }
          return { text: '{"error":null}', images: [], threadId: 'body-lean-session', harness: 'codex' as const };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(() => runWorkflow(options, { agents, materialize }), /缺少 deformers.json 或 lean.json/);
  await access(join(f.leanOutput, '.running'));
  assert.equal((await readStepSession(f.section, leanStep))?.threadId, 'body-lean-session');
  allowDelivery = true;
  await runWorkflow(options, { agents, materialize });
  await access(join(f.leanOutput, '.completed'));
  assert.deepEqual(sessions, [undefined, 'body-lean-session']);
  assert.ok(sawRulerImage && sawKeyframesImage && sawSequenceImage);
  await runWorkflow(options, { agents, materialize });
  assert.equal(turns, 4);

  const savedLean = (await readBodyLeanState(f.leanOutput))!;
  const neutralRig = bodyRigPose(rig, undefined, undefined, 0, undefined, undefined, { value: 0, poses: savedLean.solveLean, diagnostics: savedLean.diagnostics });
  const forwardRig = bodyRigPose(rig, undefined, undefined, 0, undefined, undefined, { value: 10, poses: savedLean.solveLean, diagnostics: savedLean.diagnostics });
  assert.ok(forwardRig.headPivot[1] > neutralRig.headPivot[1] + 2);
  assert.ok(Math.abs(forwardRig.legs!.left.knee[1] - neutralRig.legs!.left.knee[1]) < 1);
  assert.ok((forwardRig.neckBase[1] - forwardRig.headPivot[1]) < (neutralRig.neckBase[1] - neutralRig.headPivot[1]) - 3);
  assert.deepEqual(forwardRig.legs!.left.contact, rig.legs!.left.contact);
});
