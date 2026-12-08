import {
  BODY_AXIS_LIMIT, bodyKeyformAt, bodyNodes, checkBodyWarpGeometry, validateBodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import { clamp, object } from '../../shared/body-pose/common.js';
import { bodyYFrame, validateBodyYPose } from '../../shared/body-pose/y.js';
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
  const downDrop = full ? Math.round(clamp(totalH * .034, 14, 52)) : Math.round(clamp(torsoSpanPx * .14, 8, 32));
  const upDrop = full ? -Math.round(clamp(totalH * .015, 6, 24)) : -Math.round(clamp(torsoSpanPx * .08, 4, 18));
  return {
    down: {
      pelvisDrop: downDrop,
      upperPitch: 4,
      shoulderShift: Math.round(clamp(torsoSpanPx * .03, 2, 7)),
      headDropPx: Math.round(clamp(neckSpanPx * .18, 4, 14)),
      kneeStyle: full ? 'inward' : 'straight',
      kneeBend: full ? .55 : 0,
      armLiftDeg: 3,
      skirtFollow: .65,
      skirtFlare: .03,
      muscleFlow: .7,
      footLock,
    },
    up: {
      pelvisDrop: upDrop,
      upperPitch: -3,
      shoulderShift: -Math.round(clamp(torsoSpanPx * .02, 1, 5)),
      headDropPx: -Math.round(clamp(neckSpanPx * .08, 2, 6)),
      kneeStyle: 'straight',
      kneeBend: 0,
      armLiftDeg: -2,
      skirtFollow: .55,
      skirtFlare: -.015,
      muscleFlow: .7,
      footLock,
    },
  };
}

export function solveBodyY(source, calibration, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  if (!object(inputs) || !inputs.down && !inputs.up) throw Error('solveY 需要 down 或 up');
  const poses = {};
  for (const direction of ['down', 'up']) {
    if (inputs[direction] === undefined) continue;
    const pose = validateBodyYPose(inputs[direction], rig.framing);
    if (direction === 'down' ? pose.pelvisDrop < 0 : pose.pelvisDrop > 0) throw Error('down 的 pelvisDrop 须为非负，up 须为非正');
    poses[direction] = pose;
  }
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) {
    throw Error('以下图层尚未指定身体归属，请在 rig.assignments 中显式配置：' + unassigned.join('、'));
  }
  const signs = new Set(Object.keys(poses).map(side => side === 'down' ? -1 : 1));
  for (const part of doc.parts) {
    const region = bindings[part.id].region;
    if (rig.legs && (region === 'legs' || region.startsWith('leg_') || region === 'skirt')) {
      subdivide(part, signs, region === 'legs' ? 8 : 0);
    }
  }
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const solved = Object.fromEntries(Object.entries(poses).map(([side, pose]) => [
    side, solve(pose, factor => bodyYFrame(rig, pose, factor, shoulders), {
      reject: factor => Math.abs(pose.shoulderShift * factor) > (rig.pelvis[1] - rig.neckBase[1]) * .08 ? 'shoulder-shift' : null,
    }),
  ]));
  const keys = Object.entries(solved).flatMap(([side, value]) => value.samples.map((grid, i) =>
    [(side === 'down' ? -1 : 1) * BODY_AXIS_LIMIT * (i + 1) / 2, grid]));
  for (const {node} of rows) {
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
  for (const [i, {node}] of rows.entries()) {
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
  const yKeys = [...new Set([0, ...rows.flatMap(({node}) => Object.keys(node.keyformsY).map(Number))])].sort((a,b) => a-b);
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleY');
  const param = { ...current, id: 'ParamBodyAngleY', name: current?.name ?? '身体上下 Y', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: yKeys };
  delete param.status;
  doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
  persistBodyHeadCoupling(doc, 'y');
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses,
    diagnostics: { y: Object.fromEntries(Object.entries(solved).map(([side,v]) => [side, v.diagnostic])) } };
}
