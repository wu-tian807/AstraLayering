import {
  BODY_AXIS_LIMIT, bodyNodes, checkBodyWarpGeometry, validateBodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import { BODY_X_KEYS, object, xPolarity } from '../../shared/body-pose/common.js';
import { X_DEFAULTS, X_LIMITS, bodyXFrame, validateBodyXPose } from '../../shared/body-pose/x.js';
import {
  bodyArmShoulders, bodyRigBindings, persistBodyHeadCoupling, prepareBodyMotion, validateBodyRig,
} from './common.js';

const X_DIRECTIONS = ['neg', 'pos'];
const X_STYLES = {
  c_sway: { chestTurnDeg: 16, pelvisTurnDeg: 8, shiftRatio: .036, armSwingDeg: 7, skirtSweep: .68 },
  s_curve: { chestTurnDeg: 20, pelvisTurnDeg: -10, shiftRatio: .032, armSwingDeg: 8, skirtFollow: .72, skirtSweep: .76 },
  upright: { chestTurnDeg: 12, pelvisTurnDeg: 6, shiftRatio: .018, armSwingDeg: 4, skirtFollow: .46, skirtSweep: .40 },
};

export function suggestBodyX(rig, plan) {
  const polarity = xPolarity(plan);
  if (!Object.hasOwn(X_STYLES, plan.deformationStyle)) throw Error('身体方案的 deformationStyle 无效');
  const { shiftRatio, ...style } = X_STYLES[plan.deformationStyle];
  const restraint = polarity < 0 ? .8 : 1;
  return { ...X_DEFAULTS, ...style,
    chestTurnDeg: style.chestTurnDeg * restraint, pelvisTurnDeg: style.pelvisTurnDeg * restraint,
    torsoShiftX: Math.min(X_LIMITS.torsoShiftX[1], (rig.pelvis[1] - rig.neckBase[1]) * shiftRatio) * restraint,
    footLock: rig.framing === 'full-body' ? 'both' : 'none' };
}

export function solveBodyX(source, calibration, plan, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  if (!object(inputs)) throw Error('solveX 须为对象');
  const { neg = {}, pos = {}, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveX.neg / pos 须为对象');
  const defaults = suggestBodyX(rig, plan);
  const poses = Object.fromEntries(X_DIRECTIONS.map((side, index) => {
    const inherited = calibration.solveY?.[index === 0 ? 'down' : 'up']?.footLock;
    return [side, validateBodyXPose({ ...common, ...{ neg, pos }[side] }, rig.framing,
      { ...defaults, footLock: inherited ?? defaults.footLock })];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const polarity = xPolarity(plan);
  const diagnostics = { x: {} };
  for (const [index, side] of X_DIRECTIONS.entries()) {
    const sign = index === 0 ? -1 : 1, pose = poses[side];
    const result = solve(pose, factor => bodyXFrame(rig, pose, sign * polarity * factor, shoulders), { end: sign * BODY_AXIS_LIMIT });
    for (const [i, { node }] of rows.entries()) {
      node.keyforms[sign * 5] = result.samples[0][i];
      node.keyforms[sign * 10] = result.samples[1][i];
    }
    diagnostics.x[side] = result.diagnostic;
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleX');
  const param = { ...current, id: 'ParamBodyAngleX', name: current?.name ?? '身体旋转 X', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_X_KEYS] };
  delete param.status;
  doc.parameters = current ? parameters.map(p => p === current ? param : p) : [...parameters, param];
  persistBodyHeadCoupling(doc, 'x', options.headCoupling);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}
