import {
  BODY_AXIS_LIMIT, bodyKeyformAt, bodyNodes, checkBodyWarpGeometry, resolveBodySquatShadowStyle,
  resolveBodyYDynamics, validateBodyNineAxis, validateBodyYDynamics,
} from '../../shared/body-nine-axis-model.js';
import { BODY_KNEE_INWARD_KEYS, clamp, object } from '../../shared/body-pose/common.js';
import { bodyKneeInwardFrame, bodyYFrame, validateBodyKneeInwardPose, validateBodyYPose } from '../../shared/body-pose/y.js';
import {
  bodyArmShoulders, bodyProportionMetrics, bodyRigBindings, persistBodyHeadCoupling,
  prepareBodyMotion, subdivide, validateBodyRig,
} from './common.js';

export function suggestBodyY(rig, headMetrics) {
  const full = rig.framing === 'full-body';
  const footLock = full ? 'both' : 'none';
  const { torsoSpanPx, neckSpanPx, headHeightPx } = bodyProportionMetrics(rig, headMetrics);
  const footY = rig.legs ? Math.max(rig.legs.left.contact[1], rig.legs.right.contact[1]) : null;
  const crownTopY = Number.isFinite(headMetrics?.crownTopY) ? headMetrics.crownTopY : Math.max(0, rig.headPivot[1] - headHeightPx * .85);
  const totalH = footY ? Math.max(torsoSpanPx * 2, footY - crownTopY) : torsoSpanPx * 3;
  const downDrop = full ? Math.round(clamp(totalH * .036, 14, 56)) : Math.round(clamp(torsoSpanPx * .14, 8, 32));
  const upDrop = full ? -Math.round(clamp(totalH * .016, 6, 24)) : -Math.round(clamp(torsoSpanPx * .08, 4, 18));
  const legSpan = rig.legs
    ? Math.min(rig.legs.left.ankle[1] - rig.legs.left.hip[1], rig.legs.right.ankle[1] - rig.legs.right.hip[1])
    : 0;
  const hipGap = rig.legs ? Math.abs(rig.legs.left.knee[0] - rig.legs.right.knee[0]) : 0;
  const kneeInwardPx = full
    ? Math.round(clamp(Math.min(legSpan * .055, Math.max(8, hipGap * .26)), 6, 36))
    : 0;
  return {
    down: {
      pelvisDrop: downDrop,
      upperPitch: 4,
      shoulderShift: Math.round(clamp(torsoSpanPx * .03, 2, 7)),
      headDropPx: Math.round(clamp(neckSpanPx * .18, 4, 14)),
      thighRatio: .68,
      skirtDrop: 1.0,
      armLiftDeg: 3,
      skirtFlare: .03,
      muscleFlow: .6,
      footLock,
    },
    up: {
      pelvisDrop: upDrop,
      upperPitch: -3,
      shoulderShift: -Math.round(clamp(torsoSpanPx * .02, 1, 5)),
      headDropPx: -Math.round(clamp(neckSpanPx * .08, 2, 6)),
      thighRatio: .68,
      skirtDrop: 1.0,
      armLiftDeg: -2,
      skirtFlare: -.015,
      muscleFlow: .6,
      footLock,
    },
    ...(full ? {
      kneeInward: {
        kneeInwardPx,
        thighFollow: .65,
        skirtInwardFollow: .25,
        footLock,
      },
    } : {}),
    yDynamics: {
      downMax: -6.8,
      upMax: 6.8,
      squatKneeInward: 0,
      squatShadow: full ? .4 : 0,
      yDamping: .85,
    },
  };
}

export function solveBodyY(source, calibration, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  if (!object(inputs) || (!inputs.down && !inputs.up && !inputs.kneeInward && !inputs.yDynamics)) {
    throw Error('solveY 需要 down、up、kneeInward 或 yDynamics');
  }
  const poses = {};
  for (const direction of ['down', 'up']) {
    if (inputs[direction] === undefined) continue;
    const pose = validateBodyYPose(inputs[direction], rig.framing);
    if (direction === 'down' ? pose.pelvisDrop < 0 : pose.pelvisDrop > 0) throw Error('down 的 pelvisDrop 须为非负，up 须为非正');
    poses[direction] = pose;
  }
  const kneeInwardPose = inputs.kneeInward !== undefined
    ? validateBodyKneeInwardPose(inputs.kneeInward, rig.framing)
    : undefined;
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) {
    throw Error('以下图层尚未指定身体归属，请在 rig.assignments 中显式配置：' + unassigned.join('、'));
  }
  const signs = new Set(Object.keys(poses).map(side => side === 'down' ? -1 : 1));
  if (signs.size || kneeInwardPose) {
    for (const part of doc.parts) {
      const region = bindings[part.id].region;
      if (rig.legs && (region === 'legs' || region.startsWith('leg_') || region === 'skirt')) {
        subdivide(part, signs, region === 'legs' ? 8 : 0);
      }
    }
  }
  const diagnostics = { y: {} };
  if (signs.size) {
    const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true });
    const shoulders = bodyArmShoulders(doc, rig, bindings);
    const solved = Object.fromEntries(Object.entries(poses).map(([side, pose]) => [
      side, solve(pose, factor => bodyYFrame(rig, pose, factor, shoulders), {
        reject: factor => Math.abs(pose.shoulderShift * factor) > (rig.pelvis[1] - rig.neckBase[1]) * .08 ? 'shoulder-shift' : null,
      }),
    ]));
    const keys = Object.entries(solved).flatMap(([side, value]) => value.samples.map((grid, i) =>
      [(side === 'down' ? -1 : 1) * BODY_AXIS_LIMIT * (i + 1) / 2, grid]));
    for (const { node } of rows) {
      // Keep authored corner offsets relative to their prior single-axis pose.
      for (const [field, index] of [['keyformsXY', 1], ['keyformsYZ', 0]]) {
        for (const [key, form] of Object.entries(node[field] ?? {})) {
          const y = Number(key.split(',')[index]);
          const before = bodyKeyformAt(node, 0, y);
          node[field][key] = form.map((p, i) => [p[0] - before[i * 2], p[1] - before[i * 2 + 1]]);
        }
      }
    }
    for (const node of bodyNodes(doc)) {
      for (const key of Object.keys(node.keyformsY ?? {})) if (signs.has(Math.sign(Number(key)))) delete node.keyformsY[key];
    }
    if (doc.headMount) doc.headMount.pivot = [...rig.headPivot];
    for (const [i, { node }] of rows.entries()) {
      node.keyformsY ??= {};
      for (const [y, grid] of keys) node.keyformsY[y] = grid[i];
      for (const [field, index] of [['keyformsXY', 1], ['keyformsYZ', 0]]) {
        for (const [key, form] of Object.entries(node[field] ?? {})) {
          const y = Number(key.split(',')[index]);
          const after = bodyKeyformAt(node, 0, y);
          node[field][key] = form.map((p, i) => [p[0] + after[i * 2], p[1] + after[i * 2 + 1]]);
        }
      }
    }
    const yKeys = [...new Set([0, ...rows.flatMap(({ node }) => Object.keys(node.keyformsY).map(Number))])].sort((a, b) => a - b);
    const parameters = doc.parameters ?? [];
    const current = parameters.find(p => p.id === 'ParamBodyAngleY');
    const param = {
      ...current, id: 'ParamBodyAngleY', name: current?.name ?? '身体上下 Y', default: 0,
      min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: yKeys,
    };
    delete param.status;
    doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
    for (const [side, value] of Object.entries(solved)) diagnostics.y[side] = value.diagnostic;
  }

  let resolvedKneeInward = kneeInwardPose;
  if (kneeInwardPose !== undefined) {
    if (rig.framing === 'full-body' && rig.legs) {
      const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true, axis: 'kneeInward' });
      const solvedInward = solve(kneeInwardPose, factor => bodyKneeInwardFrame(rig, kneeInwardPose, factor), { end: BODY_AXIS_LIMIT });
      for (const node of bodyNodes(doc)) delete node.keyformsKneeInward;
      const inwardKeys = solvedInward.samples.map((grid, i) => [BODY_AXIS_LIMIT * (i + 1) / 2, grid]);
      for (const [i, { node }] of rows.entries()) {
        node.keyformsKneeInward = {};
        for (const [k, grid] of inwardKeys) node.keyformsKneeInward[k] = grid[i];
      }
      const parameters = doc.parameters ?? [];
      const current = parameters.find(p => p.id === 'ParamBodyKneeInward');
      const param = {
        ...current, id: 'ParamBodyKneeInward', name: current?.name ?? '腿部内扣', default: 0,
        min: 0, max: BODY_AXIS_LIMIT, keys: [...BODY_KNEE_INWARD_KEYS],
      };
      delete param.status;
      doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
      diagnostics.kneeInward = solvedInward.diagnostic;
    } else {
      for (const node of bodyNodes(doc)) delete node.keyformsKneeInward;
      if (doc.parameters) doc.parameters = doc.parameters.filter(p => p.id !== 'ParamBodyKneeInward');
      resolvedKneeInward = undefined;
    }
  }

  if (rig.framing === 'full-body' && rig.legs) {
    const legParts = doc.parts
      .filter(part => !part.role && !part.shadow && (bindings[part.id]?.region === 'legs' || bindings[part.id]?.region?.startsWith('leg_')))
      .map(part => part.id);
    const round1 = v => Math.round(v * 10) / 10;
    const hipY = round1((rig.legs.left.hip[1] + rig.legs.right.hip[1]) / 2);
    const kneeY = round1((rig.legs.left.knee[1] + rig.legs.right.knee[1]) / 2);
    const ankleY = round1((rig.legs.left.ankle[1] + rig.legs.right.ankle[1]) / 2);
    const partBands = {};
    for (const id of legParts) {
      const region = bindings[id]?.region;
      const side = region === 'leg_left' ? 'left' : region === 'leg_right' ? 'right' : null;
      const leg = side && rig.legs[side];
      if (leg && leg.knee[1] > leg.hip[1] && leg.ankle[1] > leg.knee[1]) {
        partBands[id] = [round1(leg.hip[1]), round1(leg.knee[1]), round1(leg.ankle[1])];
      }
    }
    if (legParts.length && kneeY > hipY && ankleY > kneeY) {
      doc.squatShadow = {
        parts: legParts, hipY, kneeY, ankleY,
        ...(Object.keys(partBands).length ? { partBands } : {}),
        ...resolveBodySquatShadowStyle(doc.squatShadow),
      };
    } else {
      delete doc.squatShadow;
    }
  } else {
    delete doc.squatShadow;
  }
  const baseDynamics = resolveBodyYDynamics(doc);
  const nextDynamics = inputs.yDynamics !== undefined
    ? { ...baseDynamics, ...validateBodyYDynamics(inputs.yDynamics) }
    : baseDynamics;
  if (rig.framing !== 'full-body') {
    nextDynamics.squatKneeInward = 0;
    nextDynamics.squatShadow = 0;
  }
  doc.yDynamics = nextDynamics;
  const effectiveGainY = Math.max(Math.abs(nextDynamics.downMax), nextDynamics.upMax) / BODY_AXIS_LIMIT;
  persistBodyHeadCoupling(doc, 'y', { gain: { y: Math.round(effectiveGainY * 100) / 100 } });
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return {
    doc: validateBodyNineAxis(doc),
    rig,
    poses,
    kneeInward: resolvedKneeInward,
    yDynamics: nextDynamics,
    diagnostics,
  };
}
