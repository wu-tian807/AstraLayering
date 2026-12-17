import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../shared/body-nine-axis.ts';
import { BODY_AXIS_LIMIT as limit } from '../shared/body-nine-axis-model.js';
import { createFormGroup, resolveGroup } from '../shared/deformer/mutate.js';
import type { ParameterBinding, StepSnapshot } from '../shared/deformer/types.js';

export const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
const axes = {
  [bodyTurnStep]: [drivers.x, 'left', 'right'],
  [bodyVerticalStep]: [drivers.y, 'down', 'up'],
  [bodyTiltStep]: [drivers.angle, 'left', 'right'],
  [bodyXposStep]: [POSE_AXES.position.PosX.id, 'left', 'right'],
} as const;
type PoseStep = keyof typeof axes;
const axis = (parameterId: string) => ({ parameterId, keys: [-limit, 0, limit] });
export const strideKeys = [-limit, -limit / 2, 0, limit / 2, limit] as const;

export function seedBodyPose(base: StepSnapshot, id: PoseStep, source: string): StepSnapshot {
  const [driver, negative, positive] = axes[id];
  const parameters = [...base.parameters.parameters];
  if (!parameters.some(p => p.id === driver)) {
    parameters.push({ id: driver, min: -limit, max: limit, default: 0 });
  }
  const local: ParameterBinding[] = [
    { id: source, source, axes: [axis(driver)], mode: 'blend', keyforms: { '0': negative, '1': 'rest', '2': positive } },
  ];
  if (id === bodyXposStep) {
    // A passing foot adds clearance to the interpolated stride. Torso travel
    // and both landing poses stay intact when only the leg is edited.
    local.push({ id: 'bodyStep', source, mode: 'blend', axes: [{ parameterId: driver, keys: [...strideKeys] }],
      keyforms: { '0': 'rest', '1': 'passLeft', '2': 'rest', '3': 'passRight', '4': 'rest' } });
  }
  if (id === bodyVerticalStep || id === bodyXposStep) {
    const pitch = id === bodyVerticalStep;
    local.push({ id: pitch ? 'bodyXY' : 'bodyXPosX', source,
      axes: [axis(drivers.x), axis(driver)], mode: 'blend', keyforms: {
      '0,0': pitch ? 'leftDown' : 'leftShiftLeft', '0,1': 'rest', '0,2': pitch ? 'leftUp' : 'leftShiftRight',
      '1,0': 'rest', '1,1': 'rest', '1,2': 'rest',
      '2,0': pitch ? 'rightDown' : 'rightShiftLeft', '2,1': 'rest', '2,2': pitch ? 'rightUp' : 'rightShiftRight',
    } });
  }
  const names = local.flatMap(b => Object.values(b.keyforms)).filter(p => p !== 'rest');
  const forms = new Map(base.forms);
  forms.set(source, createFormGroup(source, Object.fromEntries(names.map(name => [name, {}]))));
  return { ...base, forms, parameters: { ...base.parameters, parameters, bindings: [...base.parameters.bindings, ...local] } };
}

export function seedBodyShading(base: StepSnapshot): StepSnapshot {
  const source = 'bodyShading';
  const local: ParameterBinding[] = [
    { id: 'bodyShadeY', source, mode: 'primary', axes: [axis(drivers.y)], keyforms: { '0': 'pitchDown', '1': 'rest', '2': 'pitchUp' } },
    { id: 'bodyShadeX', source, mode: 'primary', axes: [axis(drivers.x)], keyforms: { '0': 'left', '1': 'rest', '2': 'right' } },
    { id: 'bodyShadeZ', source, mode: 'primary', axes: [axis(drivers.angle)], keyforms: { '0': 'tiltLeft', '1': 'rest', '2': 'tiltRight' } },
  ];
  if (base.parameters.parameters.some(p => p.id === POSE_AXES.position.PosX.id)) {
    local.push({ id: 'bodyShadePosX', source, mode: 'primary', axes: [axis(POSE_AXES.position.PosX.id)],
      keyforms: { '0': 'shiftLeft', '1': 'rest', '2': 'shiftRight' } });
  }
  const poses = local.flatMap(b => Object.values(b.keyforms)).filter(p => p !== 'rest');
  const forms = new Map(base.forms);
  forms.set(source, createFormGroup(source, Object.fromEntries(poses.map(name => [name, {}]))));
  return { ...base, forms, parameters: { ...base.parameters, bindings: [...base.parameters.bindings, ...local] } };
}

export function finishBodyPose(snapshot: StepSnapshot, id: PoseStep, source: string) {
  const { poses } = resolveGroup(snapshot.forms, source);
  const populated = (name: string) => Object.keys(poses[name] ?? {}).length > 0;
  if (id === bodyXposStep && !Object.keys(poses).some(populated)) {
    const parameters = snapshot.parameters.parameters.filter(p => p.id !== POSE_AXES.position.PosX.id);
    const bindings = snapshot.parameters.bindings.filter(b => b.source !== source);
    return { ...snapshot, parameters: { ...snapshot.parameters, parameters, bindings } };
  }
  for (const name of axes[id].slice(1)) {
    if (!populated(name)) throw Error(id + ' 缺少关键形：' + name);
  }
  const bindings = snapshot.parameters.bindings.filter(b =>
    b.source !== source || !['bodyXY', 'bodyXPosX', 'bodyStep'].includes(b.id) || Object.values(b.keyforms).some(populated));
  return { ...snapshot, parameters: { ...snapshot.parameters, bindings } };
}
