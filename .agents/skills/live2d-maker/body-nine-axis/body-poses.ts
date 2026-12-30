import { parameterForDocument, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { standardParameter } from '../shared/deformer/parameter-defaults.ts';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
export const bodyAxes = {
  [bodyTurnStep]: drivers.x, [bodyVerticalStep]: drivers.y, [bodyTiltStep]: drivers.angle,
  [bodyZposStep]: POSE_AXES.position.PosZ.id,
  [bodyXposStep]: POSE_AXES.position.PosX.id,
} as const;

export function seedBodyPose(base: StepSnapshot, id: keyof typeof bodyAxes): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  const driver = bodyAxes[id];
  if (!parameters.some(p => p.id === driver)) parameters.push(parameterForDocument(base.parameters, standardParameter(driver, parameters)!));
  return { ...base, parameters: { ...base.parameters, parameters } };
}

export function isBodyPosePopulated(snapshot: StepSnapshot, id: keyof typeof bodyAxes): boolean {
  const driver = bodyAxes[id];
  const local = snapshot.parameters.bindings.filter(b => b.axes.some(a => a.parameterId === driver));
  return local.some(b => {
    const poses = resolveGroup(snapshot.forms, b.source).poses;
    return Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).length > 0);
  });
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
