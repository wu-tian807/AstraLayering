import { BODY_AXIS_LIMIT as limit } from '../shared/body-nine-axis-model.js';
import type { PhysicsGroupDef, StepSnapshot, VTubeParameterSetting } from '../shared/deformer/types.js';

const axes = ['X', 'Y', 'Z'] as const;
const range = (maximum: number) => ({ minimum: -maximum, default: 0, maximum });
export const HEAD_INPUT_SMOOTHING = 15;
export const HEAD_ROLL_SMOOTHING = 30;
export const BODY_INPUT_SMOOTHING = 20;
export const DISTANCE_PARAM = 'ParamBodyDistance';
export const DISTANCE_INPUT = 'ParamBodyDistanceInput';
export type BodyDirections = { reverseX: boolean; reverseZ: boolean };

// Head first, then body, then all existing consumers. Each pose has one
// output. Translation moves its suspension point without changing the rest angle.
export function seedBodyDrives(base: StepSnapshot): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  const groups: PhysicsGroupDef[] = [];
  const mappings: VTubeParameterSetting[] = [];
  const replaced = new Set<string>();
  for (const part of ['Head', 'Body']) {
    const body = part === 'Body';
    const radius = body ? 7 : 0.85;
    for (const axis of axes) {
      const target = (body ? 'ParamBodyAngle' : 'ParamAngle') + axis;
      const spec = parameters.find(p => p.id === target);
      if (!spec) throw Error('缺少头身姿势参数 ' + target);
      const param = 'Param' + part + 'Input' + axis;
      parameters.push({ ...spec, id: param });
      replaced.add(target);
      const previous = base.vtube?.ParameterSettings.find(m => m.OutputLive2D === target);
      const input = 'FaceAngle' + axis;
      const face = previous?.Input === input ? previous : undefined;
      mappings.push({
        Input: input, InputRangeLower: face?.InputRangeLower ?? -30, InputRangeUpper: face?.InputRangeUpper ?? 30,
        OutputLive2D: param, OutputRangeLower: previous?.OutputRangeLower ?? spec.min,
        OutputRangeUpper: previous?.OutputRangeUpper ?? spec.max, ClampOutput: true,
        Smoothing: body ? BODY_INPUT_SMOOTHING : axis === 'Z' ? HEAD_ROLL_SMOOTHING : HEAD_INPUT_SMOOTHING,
      });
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
    vtube: { ...base.vtube, ParameterSettings: [
      ...base.vtube?.ParameterSettings.filter(m => !replaced.has(m.OutputLive2D)) ?? [], ...mappings,
    ] } };
}

export function seedBodyDistanceDrive(base: StepSnapshot): StepSnapshot {
  const parameters = [...base.parameters.parameters];
  for (const id of [DISTANCE_PARAM, DISTANCE_INPUT]) {
    if (!parameters.some(p => p.id === id)) {
      parameters.push({ id, min: -limit, max: limit, default: 0 });
    }
  }
  const drive: PhysicsGroupDef = {
    id: 'BodyDriveDistance',
    normalization: { position: range(1), angle: range(limit) },
    inputs: [
      { param: DISTANCE_INPUT, type: 'angle', weight: 100 },
      { param: DISTANCE_INPUT, type: 'x', weight: 36 },
    ],
    vertices: [
      { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
      { position: [0, 7], mobility: 0.77, delay: 1, acceleration: 1, radius: 7 },
    ],
    outputs: [{ param: DISTANCE_PARAM, type: 'angle', vertexIndex: 1, scale: 180 / Math.PI, weight: 100 }],
  };
  const existing = base.physics?.groups.filter(g => g.id !== drive.id) ?? [];
  const vtube = base.vtube ? {
    ...base.vtube,
    ParameterSettings: [
      ...base.vtube.ParameterSettings.filter(m => m.OutputLive2D !== DISTANCE_PARAM && m.OutputLive2D !== DISTANCE_INPUT),
      {
        Input: 'FacePositionZ', OutputLive2D: DISTANCE_INPUT,
        InputRangeLower: -10, InputRangeUpper: 10,
        OutputRangeLower: limit, OutputRangeUpper: -limit,
        ClampOutput: true, Smoothing: BODY_INPUT_SMOOTHING,
      },
    ],
  } : base.vtube;
  return {
    ...base,
    parameters: { ...base.parameters, parameters },
    physics: { version: 2, kind: 'physics3', fps: 60, ...base.physics, groups: [drive, ...existing] },
    vtube,
  };
}

export function setBodyDirections(snapshot: StepSnapshot, directions: BodyDirections) {
  const vtube = snapshot.vtube!;
  const ParameterSettings = vtube.ParameterSettings.map(setting => {
    const reverse = setting.OutputLive2D === 'ParamBodyInputX' ? directions.reverseX :
      setting.OutputLive2D === 'ParamBodyInputZ' ? directions.reverseZ : undefined;
    if (reverse === undefined || reverse === (setting.OutputRangeLower > setting.OutputRangeUpper)) return setting;
    return { ...setting, OutputRangeLower: setting.OutputRangeUpper, OutputRangeUpper: setting.OutputRangeLower };
  });
  return { ...snapshot, vtube: { ...vtube, ParameterSettings } };
}
