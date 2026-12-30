import { appendParameters, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { standardParameter } from '../shared/deformer/parameter-defaults.ts';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { authoredPoses } from '../shared/tools/rig-context.ts';
import type { ParameterDocument, StepSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
export const bodyAxes = {
  [bodyTurnStep]: drivers.x, [bodyVerticalStep]: drivers.y, [bodyTiltStep]: drivers.angle,
  [bodyZposStep]: POSE_AXES.position.PosZ.id,
  [bodyXposStep]: POSE_AXES.position.PosX.id,
} as const;

export function seedBodyPose<P extends ParameterDocument>(base: StepSnapshot<P>, id: keyof typeof bodyAxes): StepSnapshot<P> {
  const driver = bodyAxes[id], specs = base.parameters.parameters;
  const parameters = appendParameters(base.parameters, specs.some(p => p.id === driver) ? [] : [standardParameter(driver, specs)!]);
  return { ...base, parameters };
}

export function isBodyPosePopulated(snapshot: StepSnapshot, id: keyof typeof bodyAxes): boolean {
  const driver = bodyAxes[id];
  return !authoredPoses(snapshot, [driver]).next().done;
}

export function finishBodyPose(snapshot: StepSnapshot, id: keyof typeof bodyAxes) {
  // V2 starts with just the parameter. Even an empty table was explicitly
  // authored, and can be populated in a later edit.
  if (snapshot.parameters.version === 2 || isBodyPosePopulated(snapshot, id)) return snapshot;
  const driver = bodyAxes[id];
  const bindings = snapshot.parameters.bindings.filter(b => !b.axes.some(a => a.parameterId === driver));
  return bindings.length === snapshot.parameters.bindings.length
    ? snapshot
    : { ...snapshot, parameters: { ...snapshot.parameters, bindings } };
}
