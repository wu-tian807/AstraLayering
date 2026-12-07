import {
  BODY_AXIS_LIMIT, bodyNodes, checkBodyWarpGeometry, evaluateHeadMountPose, validateBodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import { BODY_LEAN_KEYS, clamp, distance, mix, object } from '../../shared/body-pose/common.js';
import { LEAN_DEFAULTS, bodyLeanFrame, validateBodyLeanPose } from '../../shared/body-pose/lean.js';
import {
  bodyArmShoulders, bodyProportionMetrics, bodyRigBindings, prepareBodyMotion, validateBodyRig,
} from './common.js';

const LEAN_DIRECTIONS = ['neg', 'pos'];
const HEAD_MOUNT_SCALE_RANGE = [0.82, 1.42];

export function suggestBodyLean(rig, headMetrics) {
  const full = rig.framing === 'full-body';
  const footLock = full ? 'both' : 'none';
  const { neckSpanPx, slenderness } = bodyProportionMetrics(rig, headMetrics);
  const round3 = value => Math.round(value * 1000) / 1000;
  // Concentrate effective perspective bloom on the upper body (chest/shoulders/head) while
  // keeping waist, skirt, and lower body nearly stationary (pelvisScale ~1.015-1.025).
  // Adapt head-to-chest ratio to the character's torso-to-head proportion (~1.04 chibi, ~1.065 tall).
  const pelvisScale = round3(mix(1.025, 1.015, slenderness) + (full ? 0 : .015));
  const chestScale = round3(mix(1.145, 1.135, slenderness));
  const headScale = round3(mix(1.19, 1.21, slenderness));
  return {
    pos: {
      ...LEAN_DEFAULTS,
      headScale,
      headDropPx: Math.round(clamp(neckSpanPx * .45, 10, 36)),
      chestScale,
      pelvisScale,
      torsoCompress: .015,
      pelvisDrop: 0,
      depthParallax: .65,
      armSpreadDeg: 0,
      skirtFollow: .2,
      skirtFlare: .005,
      footLock,
    },
    neg: {
      ...LEAN_DEFAULTS,
      // Backward rebound keeps body width nearly unchanged, relying on upward chest arch,
      // soft-tissue counter-flow, and restrained head pull-back.
      headScale: round3(1 - (headScale - 1) * .28),
      headDropPx: -Math.round(clamp(neckSpanPx * .09, 2, 8)),
      chestScale: round3(1 - (chestScale - 1) * .18),
      pelvisScale: round3(1 - (pelvisScale - 1) * .20),
      torsoCompress: -.015,
      pelvisDrop: 0,
      depthParallax: .55,
      armSpreadDeg: 0,
      skirtFollow: .2,
      skirtFlare: 0,
      footLock,
    },
  };
}

export function solveBodyLean(source, calibration, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  const mount = doc.parts.find(part => part.id === doc.headMount?.nodeId && part.role === 'head_mount');
  if (!mount) throw Error('身体前倾需要可变形的 head_mount 部件');
  if (!object(inputs)) throw Error('solveLean 须为对象');
  const { neg = {}, pos = {}, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveLean.neg / pos 须为对象');
  const defaults = suggestBodyLean({ ...rig, solveY: calibration.solveY }, options.headMetrics);
  const poses = Object.fromEntries(LEAN_DIRECTIONS.map((side, index) => {
    const inherited = calibration.solveY?.[index === 0 ? 'up' : 'down']?.footLock;
    const pose = validateBodyLeanPose({ ...common, ...{ neg, pos }[side] }, rig.framing,
      { ...defaults[side], footLock: inherited ?? defaults[side].footLock });
    if (side === 'pos' && pose.headScale < 1) throw Error('前倾（pos）的 headScale 须不小于 1');
    if (side === 'neg' && pose.headScale > 1) throw Error('后仰（neg）的 headScale 须不大于 1');
    return [side, pose];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true, axis: 'lean' });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const diagnostics = { lean: {} };
  const pivot = doc.headMount.pivot;
  const spanY = Math.max(8, (mount.bbox[3] - mount.bbox[1]) * .25);
  const spanX = Math.max(8, (mount.bbox[2] - mount.bbox[0]) * .25);
  const up = [pivot[0], pivot[1] - spanY], right = [pivot[0] + spanX, pivot[1]];
  for (const [index, side] of LEAN_DIRECTIONS.entries()) {
    const sign = index === 0 ? -1 : 1, pose = poses[side];
    const result = solve(pose, factor => bodyLeanFrame(rig, pose, factor, shoulders), {
      end: sign * BODY_AXIS_LIMIT,
      inspectPose(node, deform) {
        if (node !== mount) return;
        const a = deform(pivot), b = deform(up), c = deform(right);
        const sy = distance(a, b) / spanY, sx = distance(a, c) / spanX;
        if (Math.abs(sx - sy) > .05) return 'head-mount-distortion';
        const scale = (sx + sy) / 2;
        if (scale < HEAD_MOUNT_SCALE_RANGE[0] || scale > HEAD_MOUNT_SCALE_RANGE[1]) return 'head-mount-scale';
      },
    });
    for (const [i, { node }] of rows.entries()) {
      node.keyformsLean ??= {};
      node.keyformsLean[sign * 5] = result.samples[0][i];
      node.keyformsLean[sign * 10] = result.samples[1][i];
    }
    const mountPose = evaluateHeadMountPose(doc, 0, 0, 0, sign * BODY_AXIS_LIMIT);
    const finalFrame = bodyLeanFrame(rig, pose, result.diagnostic.factor, shoulders);
    const probeW = Math.max(12, (rig.pelvis[1] - rig.neckBase[1]) * .3);
    const chestLeft = finalFrame.map({ region: 'upper_body', depth: 'mid' }, [rig.chest[0] - probeW, rig.chest[1]]);
    const chestRight = finalFrame.map({ region: 'upper_body', depth: 'mid' }, [rig.chest[0] + probeW, rig.chest[1]]);
    const pelvisLeft = finalFrame.map({ region: 'pelvis', depth: 'mid' }, [rig.pelvis[0] - probeW, rig.pelvis[1]]);
    const pelvisRight = finalFrame.map({ region: 'pelvis', depth: 'mid' }, [rig.pelvis[0] + probeW, rig.pelvis[1]]);
    const chestScaleActual = Math.max(1e-4, (chestRight[0] - chestLeft[0]) / (2 * probeW));
    const pelvisScaleActual = Math.max(1e-4, (pelvisRight[0] - pelvisLeft[0]) / (2 * probeW));
    const torsoWidthScaleAvg = .5 * (chestScaleActual + pelvisScaleActual);
    const torsoSpanRest = Math.max(1, rig.pelvis[1] - rig.chest[1]);
    const torsoHeightScaleActual = Math.max(1e-4, (finalFrame.pelvis[1] - finalFrame.chest[1]) / torsoSpanRest);
    diagnostics.lean[side] = {
      ...result.diagnostic,
      headMountScale: mountPose.scale,
      headMountDropPx: mountPose.offset[1],
      headToChestScaleRatio: Math.round((mountPose.scale / chestScaleActual) * 1000) / 1000,
      headToPelvisScaleRatio: Math.round((mountPose.scale / pelvisScaleActual) * 1000) / 1000,
      torsoAspectRatio: Math.round((torsoWidthScaleAvg / torsoHeightScaleActual) * 1000) / 1000,
    };
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyDistance');
  const parameter = { ...current, id: 'ParamBodyDistance', name: current?.name ?? '身体前倾', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_LEAN_KEYS] };
  delete parameter.status;
  doc.parameters = current ? parameters.map(p => p === current ? parameter : p) : [...parameters, parameter];
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}
