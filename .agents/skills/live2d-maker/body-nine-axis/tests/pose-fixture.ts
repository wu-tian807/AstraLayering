import { POSE_AXES } from '../../shared/deformer/parameter-catalog.js';
import { bodyZposStep, bodyXposStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep } from '../../shared/body-nine-axis.ts';
import { BODY_AXIS_LIMIT as limit } from '../../shared/body-nine-axis-model.js';
import { createFormGroup } from '../../shared/deformer/mutate.js';
import type { LegacySnapshot, ParameterBinding, StepSnapshot } from '../../shared/deformer/types.js';

const drivers = { x: POSE_AXES.body.X.id, y: POSE_AXES.body.Y.id, angle: POSE_AXES.body.Z.id };
const axes = {
  [bodyTurnStep]: [drivers.x, 'left', 'right'],
  [bodyVerticalStep]: [drivers.y, 'down', 'up'],
  [bodyTiltStep]: [drivers.angle, 'left', 'right'],
  [bodyZposStep]: [POSE_AXES.position.PosZ.id, 'near', 'far'],
  [bodyXposStep]: [POSE_AXES.position.PosX.id, 'left', 'right'],
} as const;
type PoseStep = keyof typeof axes;
const axis = (parameterId: string) => ({ parameterId, keys: [-limit, 0, limit] });

export function fixturePose(base: StepSnapshot, id: PoseStep, source: string, combined = true): LegacySnapshot {
  if (base.parameters.version !== 1) throw Error('This fixture uses legacy multi-axis blend bindings');
  const [driver, negative, positive] = axes[id];
  const parameters = [...base.parameters.parameters];
  if (!parameters.some(p => p.id === driver)) {
    parameters.push({ id: driver, min: -limit, max: limit, default: 0 });
  }
  const local: ParameterBinding[] = [
    { id: source, source, axes: [axis(driver)], mode: 'blend', keyforms: { '0': negative, '1': 'rest', '2': positive } },
  ];
  if (combined && (id === bodyVerticalStep || id === bodyXposStep)) {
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
