import {
  BODY_AXIS_LIMIT, bodyNodes, checkBodyWarpGeometry, evaluateHeadMountPose, resolveBodyLeanDynamics, validateBodyNineAxis,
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
  const { neckSpanPx, torsoSpanPx, slenderness } = bodyProportionMetrics(rig, headMetrics);
  const round3 = value => Math.round(value * 1000) / 1000;

  // Reference starting point only (`splitY` stays `null` so the agent inspects the character
  // and decides the true pelvis/hip bend boundary line explicitly):
  // - Full-body: pure standing forward lean (`pelvisDrop = 0`) so `ParamBodyDistance` stays
  //   orthogonal to `Body Y`. Forward crouch is driven declaratively via `leanDynamics.forwardBodyYMax`.
  //   Upper body magnifies cleanly (`headScale` & `chestScale`) while front garments drape downward.
  const pelvisScale = full ? round3(mix(1.02, 1.01, slenderness)) : round3(mix(1.05, 1.04, slenderness));
  const chestScale = full ? round3(mix(1.16, 1.17, slenderness)) : round3(mix(1.15, 1.16, slenderness));
  const headScale = round3(mix(1.19, 1.21, slenderness));
  const torsoCompress = full ? 0.06 : 0.05;
  const pelvisDrop = full ? 0 : Math.round(clamp(torsoSpanPx * 0.14, 14, 34));

  return {
    pos: {
      ...LEAN_DEFAULTS,
      splitY: null,
      headScale,
      headDropPx: Math.round(clamp(neckSpanPx * (full ? .18 : .26), 6, 16)),
      chestScale,
      pelvisScale,
      torsoCompress,
      pelvisDrop,
      drapeDropPx: full ? Math.round(clamp(torsoSpanPx * .12, 14, 28)) : 0,
      depthParallax: .75,
      armSpreadDeg: 2,
      skirtFollow: .10,
      skirtFlare: .035,
      footLock,
    },
    neg: {
      ...LEAN_DEFAULTS,
      splitY: null,
      // Backward lean mirrors the standing forward lean (~45% amplitude) with no upward Body Y stretch.
      headScale: round3(1 - (headScale - 1) * .45),
      headDropPx: -Math.round(clamp(neckSpanPx * .18, 4, 12)),
      chestScale: round3(1 - (chestScale - 1) * .42),
      pelvisScale: full ? .985 : round3(1 - (pelvisScale - 1) * .40),
      torsoCompress: -0.045,
      pelvisDrop: full ? 0 : -Math.round(clamp(torsoSpanPx * 0.08, 8, 18)),
      drapeDropPx: full ? -Math.round(clamp(torsoSpanPx * .05, 6, 12)) : 0,
      depthParallax: .7,
      armSpreadDeg: -2,
      skirtFollow: .10,
      skirtFlare: -.025,
      footLock,
    },
  };
}

export function solveBodyLean(source, calibration, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  const mount = doc.parts.find(part => part.id === doc.headMount?.nodeId && part.role === 'head_mount');
  if (!mount) throw Error('身体前倾需要可变形的 head_mount 部件');
  if (!object(inputs)) throw Error('solveLean 须为对象');
  const { neg = {}, pos = {}, forwardMax, forwardBodyYMax, backwardMax, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveLean.neg / pos 须为对象');
  for (const [key, val, min, max] of [
    ['forwardMax', forwardMax, 0, BODY_AXIS_LIMIT],
    ['forwardBodyYMax', forwardBodyYMax, -BODY_AXIS_LIMIT, 0],
    ['backwardMax', backwardMax, -BODY_AXIS_LIMIT, 0],
  ]) {
    if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max)) {
      throw Error(`Body Lean ${key} 须在 ${min} 至 ${max} 之间`);
    }
  }
  const defaults = suggestBodyLean({ ...rig, solveY: calibration.solveY }, options.headMetrics);
  const minAnkleY = rig.legs ? Math.min(rig.legs.left.ankle[1], rig.legs.right.ankle[1]) : null;
  const poses = Object.fromEntries(LEAN_DIRECTIONS.map((side, index) => {
    const inherited = calibration.solveY?.[index === 0 ? 'up' : 'down']?.footLock;
    const pose = validateBodyLeanPose({ ...common, ...{ neg, pos }[side] }, rig.framing,
      { ...defaults[side], footLock: inherited ?? defaults[side].footLock });
    if (pose.splitY !== null) {
      if (pose.splitY <= rig.chest[1] + 4) throw Error('Body Lean splitY 须位于胸腔以下（大于 chest.y + 4）');
      if (minAnkleY !== null && pose.splitY >= minAnkleY - 4) throw Error('Body Lean splitY 须位于脚踝以上（小于 ankle.y - 4）');
    }
    if (side === 'pos' && pose.headScale < 1) throw Error('前倾（pos）的 headScale 须不小于 1');
    if (side === 'neg' && pose.headScale > 1) throw Error('后仰（neg）的 headScale 须不大于 1');
    return [side, pose];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true, axis: 'lean' });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const metrics = bodyProportionMetrics(rig, options.headMetrics);
  const full = rig.framing === 'full-body';
  const resolvedLeanDynamics = resolveBodyLeanDynamics({
    leanDynamics: {
      ...doc.leanDynamics,
      forwardMax: forwardMax ?? doc.leanDynamics?.forwardMax ?? BODY_AXIS_LIMIT,
      forwardBodyYMax: forwardBodyYMax ?? doc.leanDynamics?.forwardBodyYMax ?? (full ? -5.5 : 0),
      backwardMax: backwardMax ?? doc.leanDynamics?.backwardMax ?? -BODY_AXIS_LIMIT,
    },
  });
  const bodyYDownHeadDrop = (calibration.solveY?.down?.headDropPx ?? 0) * (calibration.diagnostics?.y?.down?.factor ?? 1);
  const neckSpanSafe = Math.max(12, metrics.neckSpanPx);
  const diagnostics = { lean: {} };
  const pivot = doc.headMount.pivot;
  const spanY = Math.max(8, (mount.bbox[3] - mount.bbox[1]) * .25);
  const spanX = Math.max(8, (mount.bbox[2] - mount.bbox[0]) * .25);
  const up = [pivot[0], pivot[1] - spanY], right = [pivot[0] + spanX, pivot[1]];
  const round3 = value => Math.round(value * 1000) / 1000;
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
    const actualSplitY = finalFrame.splitY;
    const probeW = Math.max(12, (rig.pelvis[1] - rig.neckBase[1]) * .3);
    const chestLeft = finalFrame.map({ region: 'upper_body', depth: 'mid' }, [rig.chest[0] - probeW, rig.chest[1]]);
    const chestRight = finalFrame.map({ region: 'upper_body', depth: 'mid' }, [rig.chest[0] + probeW, rig.chest[1]]);
    const splitLeft = finalFrame.map({ region: 'pelvis', depth: 'mid' }, [rig.pelvis[0] - probeW, actualSplitY]);
    const splitRight = finalFrame.map({ region: 'pelvis', depth: 'mid' }, [rig.pelvis[0] + probeW, actualSplitY]);
    const chestScaleActual = Math.max(1e-4, (chestRight[0] - chestLeft[0]) / (2 * probeW));
    const splitScaleActual = Math.max(1e-4, (splitRight[0] - splitLeft[0]) / (2 * probeW));
    const torsoWidthScaleAvg = .5 * (chestScaleActual + splitScaleActual);
    const torsoSpanRest = Math.max(1, actualSplitY - rig.chest[1]);
    const splitTarget = finalFrame.map({ region: 'pelvis', depth: 'mid' }, [rig.pelvis[0], actualSplitY]);
    const torsoHeightScaleActual = Math.max(1e-4, (splitTarget[1] - finalFrame.chest[1]) / torsoSpanRest);
    const effectiveLeanHeadDrop = pose.headDropPx * result.diagnostic.factor;
    const neckDropRatio = round3(effectiveLeanHeadDrop / neckSpanSafe);
    const defaultLeanFraction = side === 'pos'
      ? resolvedLeanDynamics.forwardMax / BODY_AXIS_LIMIT
      : Math.abs(resolvedLeanDynamics.backwardMax) / BODY_AXIS_LIMIT;
    const coupledBodyYHeadDrop = side === 'pos'
      ? bodyYDownHeadDrop * (Math.abs(resolvedLeanDynamics.forwardBodyYMax) / BODY_AXIS_LIMIT)
      : 0;
    const coupledNeckDropRatio = round3((effectiveLeanHeadDrop * defaultLeanFraction + coupledBodyYHeadDrop) / neckSpanSafe);
    diagnostics.lean[side] = {
      ...result.diagnostic,
      splitY: Math.round(actualSplitY * 10) / 10,
      headMountScale: mountPose.scale,
      headMountDropPx: mountPose.offset[1],
      neckDropRatio,
      coupledNeckDropRatio,
      headToChestScaleRatio: round3(mountPose.scale / chestScaleActual),
      headToPelvisScaleRatio: round3(mountPose.scale / splitScaleActual),
      torsoAspectRatio: round3(torsoWidthScaleAvg / torsoHeightScaleActual),
    };
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyDistance');
  const parameter = { ...current, id: 'ParamBodyDistance', name: current?.name ?? '身体前倾', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_LEAN_KEYS] };
  delete parameter.status;
  doc.parameters = current ? parameters.map(p => p === current ? parameter : p) : [...parameters, parameter];
  doc.leanDynamics = resolvedLeanDynamics;
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}
