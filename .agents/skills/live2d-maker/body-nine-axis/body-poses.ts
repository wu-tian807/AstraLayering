import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { standardParameter } from '../shared/deformer/parameter-defaults.ts';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { createFormGroup, resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
export const bodyAxes = {
  [bodyTurnStep]: drivers.x, [bodyVerticalStep]: drivers.y, [bodyTiltStep]: drivers.angle,
  [bodyZposStep]: POSE_AXES.position.PosZ.id,
  [bodyXposStep]: POSE_AXES.position.PosX.id,
} as const;

export function seedBodyPose(base: StepSnapshot, id: keyof typeof bodyAxes, source: string): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  const driver = bodyAxes[id];
  if (!parameters.some(p => p.id === driver)) parameters.push(standardParameter(driver, parameters)!);
  return { ...base, forms: new Map(base.forms).set(source, createFormGroup(source)),
    parameters: { ...base.parameters, parameters } };
}

export function finishBodyPose(snapshot: StepSnapshot, id: keyof typeof bodyAxes, source: string) {
  const { poses } = resolveGroup(snapshot.forms, source);
  const populated = (name: string) => Object.keys(poses[name] ?? {}).length > 0;
  const driver = bodyAxes[id];
  const local = snapshot.parameters.bindings.filter(b => b.source === source);
  if (id === bodyXposStep && !Object.keys(poses).some(populated)) {
    const parameters = snapshot.parameters.parameters.filter(p => p.id !== driver);
    const bindings = snapshot.parameters.bindings.filter(b => b.source !== source);
    return { ...snapshot, parameters: { ...snapshot.parameters, parameters, bindings } };
  }
  if (!local.some(b => b.axes.some(a => a.parameterId === driver) && Object.values(b.keyforms).some(populated))) {
    throw Error(id + ' 缺少已绑定的关键形：' + driver);
  }
  return snapshot;
}

export function seedBodyShading(base: StepSnapshot): StepSnapshot {
  return { ...base, forms: new Map(base.forms).set('bodyShading', createFormGroup('bodyShading')) };
}
