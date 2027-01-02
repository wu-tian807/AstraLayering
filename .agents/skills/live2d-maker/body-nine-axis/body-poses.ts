import { appendParameters, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { standardParameter } from '../shared/deformer/parameter-defaults.ts';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { authoredPoses } from '../shared/tools/rig-context.ts';
import type { ObjectSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
export const bodyAxes = {
  [bodyTurnStep]: drivers.x, [bodyVerticalStep]: drivers.y, [bodyTiltStep]: drivers.angle,
  [bodyZposStep]: POSE_AXES.position.PosZ.id,
  [bodyXposStep]: POSE_AXES.position.PosX.id,
} as const;

export function seedBodyPose(base: ObjectSnapshot, id: keyof typeof bodyAxes): ObjectSnapshot {
  const driver = bodyAxes[id], specs = base.parameters.parameters;
  const parameters = appendParameters(base.parameters, specs.some(p => p.id === driver) ? [] : [standardParameter(driver, specs)!]);
  return { ...base, parameters };
}

export function isBodyPosePopulated(snapshot: ObjectSnapshot, id: keyof typeof bodyAxes): boolean {
  const driver = bodyAxes[id];
  return !authoredPoses(snapshot, [driver]).next().done;
}
