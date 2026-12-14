import { BODY_AXIS_LIMIT as limit } from '../shared/body-nine-axis-model.js';
import type { PhysicsGroupDef, StepSnapshot } from '../shared/deformer/types.js';

const axes = ['X', 'Y', 'Z'] as const;
const range = (maximum: number) => ({ minimum: -maximum, default: 0, maximum });
// Pose drives precede all existing consumers. Each pose has one
// output. Translation moves its suspension point without changing the rest angle.
export function seedBodyDrives(base: StepSnapshot): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  const groups: PhysicsGroupDef[] = [];
  for (const suffix of ['PosX', 'PosY', 'Distance']) {
    const target = 'ParamBody' + suffix;
    const spec = parameters.find(p => p.id === target);
    if (!spec) throw Error('缺少身体姿势参数 ' + target);
    const param = suffix === 'Distance' ? 'ParamBodyDistanceInput' : 'ParamBodyPosInput' + suffix.at(-1);
    parameters.push({ ...spec, id: param });
    // Cushion the planted squat in its own drive, without feeding in head or torso pitch.
    const vertical = suffix === 'PosY';
    groups.push({
      id: 'BodyDrive' + suffix,
      normalization: { position: range(vertical ? 0.58 : 1), angle: range(limit) },
      inputs: [{ param, type: 'angle', weight: 100 }, { param, type: 'x', weight: vertical ? 45 : 36 }],
      vertices: [
        { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
        { position: [0, 7], mobility: vertical ? 0.7 : 0.77, delay: 1, acceleration: vertical ? 2.2 : 1, radius: 7 },
      ],
      outputs: [{ param: target, type: 'angle', vertexIndex: 1, scale: 180 / Math.PI, weight: 100 }],
    });
  }
  for (const part of ['Head', 'Body']) {
    const body = part === 'Body';
    const radius = body ? 7 : 0.85;
    for (const axis of axes) {
      const target = (body ? 'ParamBodyAngle' : 'ParamAngle') + axis;
      const spec = parameters.find(p => p.id === target);
      if (!spec) throw Error('缺少头身姿势参数 ' + target);
      const param = 'Param' + part + 'Input' + axis;
      parameters.push({ ...spec, id: param });
      // Keep cross-axis impulses above the particle solver's near-zero snap
      // threshold, including at small tracking angles. The position range
      // sets their travel independently of the steady angle.
      const cross = body && axis !== 'X';
      const travel = cross ? (axis === 'Y' ? 0.58 : 0.89) : 1;
      const inputs: PhysicsGroupDef['inputs'] = [{ param, type: 'angle', weight: 100 }];
      if (body) {
        inputs.push({ param, type: 'x', weight: cross ? 45 : 36 });
        if (cross) inputs.push({ param: 'ParamAngleX', type: 'x', weight: 42 });
      }
      groups.push({
        id: part + 'Drive' + axis,
        normalization: { position: range(travel), angle: range(spec.max) },
        inputs,
        vertices: [
          { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
          { position: [0, radius], mobility: cross ? 0.7 : body ? 0.77 : 0.4,
            delay: 1, acceleration: cross ? 2.2 : body ? 1 : 2, radius },
        ],
        outputs: [{ param: target, type: 'angle', vertexIndex: 1, scale: 180 / Math.PI, weight: 100 }],
      });
    }
  }
  return { ...base, parameters: { ...base.parameters, parameters },
    physics: { version: 2, kind: 'physics3', fps: 60, ...base.physics, groups: [...groups, ...base.physics?.groups ?? []] },
  };
}

export function checkBodyDrives(base: StepSnapshot, next: StepSnapshot) {
  const groups = next.physics!.groups;
  for (const drive of base.physics!.groups.slice(0, 9)) {
    const target = drive.outputs[0].param;
    const group = groups.find(g => g.id === drive.id);
    if (!group?.inputs.some(i => i.param === drive.inputs[0].param && i.type === 'angle' && i.weight > 0)
      || (drive.id === 'BodyDrivePosY' && group.inputs.some(i => i.param !== 'ParamBodyPosInputY'))
      || (drive.id === 'BodyDriveY' && group.inputs.some(i => i.param === 'ParamBodyPosInputY' || i.param === 'ParamBodyPosY'))
      || !group.outputs.some(o => o.param === target && o.weight > 0)
      || groups.flatMap(g => g.outputs).filter(o => o.param === target).length !== 1) {
      throw Error('必须保留独立驱动 ' + drive.id + ' → ' + target);
    }
  }
}
