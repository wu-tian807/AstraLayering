import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { standardParameter } from '../shared/deformer/parameter-defaults.ts';
import { bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
export const bodyAxes = {
  [bodyTurnStep]: drivers.x, [bodyVerticalStep]: drivers.y, [bodyTiltStep]: drivers.angle,
  [bodyXposStep]: POSE_AXES.position.PosX.id,
} as const;

export function seedBodyPose(base: StepSnapshot, id: keyof typeof bodyAxes): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  const driver = bodyAxes[id];
  if (!parameters.some(p => p.id === driver)) parameters.push(standardParameter(driver, parameters)!);
  return { ...base, parameters: { ...base.parameters, parameters } };
}

export function finishBodyPose(snapshot: StepSnapshot, id: keyof typeof bodyAxes) {
  const driver = bodyAxes[id];
  const local = snapshot.parameters.bindings.filter(b => b.axes.some(a => a.parameterId === driver));
  const populated = local.some(b => {
    const poses = resolveGroup(snapshot.forms, b.source).poses;
    return Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).length > 0);
  });
  if (id === bodyXposStep && !populated) {
    const parameters = snapshot.parameters.parameters.filter(p => p.id !== driver);
    const bindings = snapshot.parameters.bindings.filter(b => !b.axes.some(a => a.parameterId === driver));
    return { ...snapshot, parameters: { ...snapshot.parameters, parameters, bindings } };
  }
  if (!populated) {
    throw Error(id + ' 缺少已绑定的关键形：' + driver);
  }
  return snapshot;
}
