import {
  BODY_AXIS_LIMIT, BODY_KNEE_INWARD_KEYS, BODY_LEAN_KEYS, BODY_X_KEYS, BODY_Y_KEYS, BODY_Z_KEYS, MIN_BODY_JACOBIAN,
  SIDES, clamp, xPolarity, zPolarity,
} from './common.js';
import { bodyKneeInwardFrame, bodyYFrame, validateBodyKneeInwardPose, validateBodyYPose } from './y.js';
import { bodyXFrame, validateBodyXPose } from './x.js';
import { bodyZFrame, validateBodyZPose } from './z.js';
import { bodyLeanFrame, validateBodyLeanPose } from './lean.js';

export {
  BODY_KNEE_INWARD_KEYS, BODY_LEAN_KEYS, BODY_X_KEYS, BODY_Y_KEYS, BODY_Z_KEYS, MIN_BODY_JACOBIAN,
  bodyKneeInwardFrame, bodyLeanFrame, bodyXFrame, bodyYFrame, bodyZFrame,
  validateBodyKneeInwardPose, validateBodyLeanPose, validateBodyXPose, validateBodyYPose, validateBodyZPose,
  xPolarity, zPolarity,
};

export function bodyRigPose(rig, poses, diagnostics, y, xState, zState, leanState, kneeInwardState) {
  const side = y < 0 ? 'down' : 'up';
  const pose = poses?.[side] ?? validateBodyYPose({ pelvisDrop: 0 }, rig.framing);
  const factor = diagnostics?.y?.[side]?.factor ?? 1;
  const frame = bodyYFrame(rig, pose, clamp(Math.abs(y) / BODY_AXIS_LIMIT) * factor);
  const kneeInward = kneeInwardState?.value ?? 0;
  const kneeInwardPose = kneeInward > 0 && kneeInwardState?.pose;
  const kneeInwardFrame = kneeInwardPose && bodyKneeInwardFrame(
    rig, kneeInwardPose, clamp(kneeInward / BODY_AXIS_LIMIT) * (kneeInwardState.diagnostics?.kneeInward?.factor ?? 1),
  );
  const x = xState?.value ?? 0, xSide = x < 0 ? 'neg' : 'pos';
  const xPose = x && xState?.poses[xSide];
  const xFrame = xPose && bodyXFrame(rig, xPose, clamp(x / BODY_AXIS_LIMIT, -1, 1) * xPolarity(xState.plan) *
    (xState.diagnostics?.x[xSide]?.factor ?? 1));
  const z = zState?.value ?? 0, zSide = z < 0 ? 'neg' : 'pos';
  const zPose = z && zState?.poses[zSide];
  const zFrame = zPose && bodyZFrame(rig, zPose, clamp(z / BODY_AXIS_LIMIT, -1, 1) * zPolarity(zState.plan) *
    (zState.diagnostics?.z[zSide]?.factor ?? 1));
  const lean = leanState?.value ?? 0, leanSide = lean < 0 ? 'neg' : 'pos';
  const leanPose = lean && leanState?.poses[leanSide];
  const leanFrame = leanPose && bodyLeanFrame(rig, leanPose, clamp(Math.abs(lean) / BODY_AXIS_LIMIT) *
    (leanState.diagnostics?.lean[leanSide]?.factor ?? 1));
  const add = (rest, point, ...others) => others.reduce((p, other) => other
    ? [p[0] + other[0] - rest[0], p[1] + other[1] - rest[1]] : p, point);
  const spine = Object.fromEntries(['pelvis', 'chest', 'neckBase', 'headPivot'].map(key => [
    key, add(rig[key], frame[key], xFrame && xFrame[key], zFrame && zFrame[key], leanFrame && leanFrame[key]),
  ]));
  const legs = frame.legs && Object.fromEntries(SIDES.map(side => {
    const points = Object.fromEntries(['hip', 'knee', 'ankle', 'contact'].map(key => [
      key, add(
        rig.legs[side][key], frame.legs[side][key],
        kneeInwardFrame && kneeInwardFrame.legs?.[side]?.[key],
        xFrame && xFrame.legs[side][key], zFrame && zFrame.legs[side][key], leanFrame && leanFrame.legs[side][key],
      ),
    ]));
    const locked = (y !== 0 || !xFrame && !zFrame && !leanFrame ? frame.legs[side].locked : true) &&
      (!kneeInwardFrame || kneeInwardFrame.legs?.[side]?.locked !== false) &&
      (!xFrame || xFrame.legs[side].locked) && (!zFrame || zFrame.legs[side].locked) && (!leanFrame || leanFrame.legs[side].locked);
    return [side, { ...points, locked }];
  }));
  return { ...spine, legs };
}
