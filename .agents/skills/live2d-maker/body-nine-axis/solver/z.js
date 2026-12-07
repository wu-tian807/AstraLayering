import {
  BODY_AXIS_LIMIT, bodyNodes, checkBodyWarpGeometry, evaluateHeadMountPose,
  resolveBodySecondaryCoupling, validateBodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import { BODY_Z_KEYS, clamp, object, zPolarity } from '../../shared/body-pose/common.js';
import { Z_DEFAULTS, bodyZFrame, validateBodyZPose } from '../../shared/body-pose/z.js';
import {
  bodyArmShoulders, bodyRigBindings, persistBodyHeadCoupling, prepareBodyMotion, validateBodyRig,
} from './common.js';

const Z_STYLES = {
  c_sway: { chestTiltDeg: 10.5, pelvisTiltDeg: 5.5, neckTiltDeg: -1.5, shift: .095, skirtFollow: .85 },
  s_curve: { chestTiltDeg: 12, pelvisTiltDeg: -7, neckTiltDeg: -2.5, shift: -.11, skirtFollow: .88 },
  upright: { chestTiltDeg: 6, pelvisTiltDeg: 2.5, neckTiltDeg: -.5, shift: .04, skirtFollow: .60 },
};
const Z_DIRECTIONS = ['neg', 'pos'];
const headMountTiltLimit = 14;

export function suggestBodyZ(rig, plan) {
  zPolarity(plan);
  if (!Object.hasOwn(Z_STYLES, plan.deformationStyle)) throw Error('身体方案的 deformationStyle 无效');
  const { shift, ...style } = Z_STYLES[plan.deformationStyle];
  return { ...Z_DEFAULTS, ...style,
    pelvisShiftX: clamp((rig.pelvis[1] - rig.neckBase[1]) * shift, -80, 80),
    footLock: rig.framing === 'full-body' ? 'both' : 'none' };
}

export function solveBodyZ(source, calibration, plan, inputs, options = {}) {
  const doc = validateBodyNineAxis(structuredClone(source)), rig = validateBodyRig(calibration, doc);
  const mount = doc.parts.find(part => part.id === doc.headMount?.nodeId && part.role === 'head_mount');
  if (!mount) throw Error('身体 Z 轴需要可变形的 head_mount 部件');
  if (!object(inputs)) throw Error('solveZ 须为对象');
  const { neg = {}, pos = {}, ...common } = inputs;
  if (!object(neg) || !object(pos)) throw Error('solveZ.neg / pos 须为对象');
  const defaults = suggestBodyZ(rig, plan);
  const poses = Object.fromEntries(Z_DIRECTIONS.map((side, index) => {
    const footLock = calibration.solveY?.[index === 0 ? 'down' : 'up']?.footLock ?? defaults.footLock;
    const pose = validateBodyZPose({ ...common, ...{ neg, pos }[side] }, rig.framing, { ...defaults, footLock });
    if (pose.chestTiltDeg + pose.neckTiltDeg <= 0) throw Error('胸腔与颈部合计倾角须大于零，以保持 plan.binding.z 的方向');
    return [side, pose];
  }));
  const bindings = bodyRigBindings(doc, rig, options);
  const unassigned = doc.parts.filter(part => !bindings[part.id]).map(part => part.id);
  if (unassigned.length) throw Error('以下图层尚未指定身体归属，请设置 assignments：' + unassigned.join('、'));
  const { rows, solve } = prepareBodyMotion(doc, rig, bindings, { pairedFeet: true, axis: 'z' });
  const shoulders = bodyArmShoulders(doc, rig, bindings);
  const polarity = zPolarity(plan);
  const diagnostics = { z: {} };
  const pivot = doc.headMount.pivot;
  const tangent = [pivot[0], pivot[1] - Math.max(8, (mount.bbox[3] - mount.bbox[1]) * .25)];
  for (const [index, side] of Z_DIRECTIONS.entries()) {
    const sign = index === 0 ? -1 : 1, pose = poses[side];
    const result = solve(pose, factor => bodyZFrame(rig, pose, sign * polarity * factor, shoulders), {
      end: sign * BODY_AXIS_LIMIT,
      inspectPose(node, deform) {
        if (node !== mount) return;
        const a = deform(pivot), b = deform(tangent);
        const angle = Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI;
        if (Math.abs(angle) >= headMountTiltLimit - .01) return 'head-mount-tilt';
      },
    });
    for (const [i, { node }] of rows.entries()) {
      node.keyformsZ ??= {};
      node.keyformsZ[sign * 5] = result.samples[0][i];
      node.keyformsZ[sign * 10] = result.samples[1][i];
    }
    const headMountTiltDeg = evaluateHeadMountPose(doc, 0, 0, sign * BODY_AXIS_LIMIT).rotationDeg;
    diagnostics.z[side] = { ...result.diagnostic, headMountTiltDeg };
  }
  const parameters = doc.parameters ?? [];
  const current = parameters.find(p => p.id === 'ParamBodyAngleZ');
  const parameter = { ...current, id: 'ParamBodyAngleZ', name: current?.name ?? '身体侧倾 Z', default: 0,
    min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, keys: [...BODY_Z_KEYS] };
  delete parameter.status;
  doc.parameters = current ? parameters.map(p => p === current ? parameter : p) : [...parameters, parameter];
  persistBodyHeadCoupling(doc, 'z', options.headCoupling);
  doc.secondaryCoupling = resolveBodySecondaryCoupling(doc);
  for (const node of bodyNodes(doc)) checkBodyWarpGeometry(node);
  return { doc: validateBodyNineAxis(doc), rig, poses, diagnostics };
}
