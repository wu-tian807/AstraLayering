import { POSE_AXES } from './parameter-catalog.js';
import type { ParameterDocument, VTubeDocument, VTubeParameterSetting } from './types.js';
import { equalJson } from './mutate.js';
import { validateVTube } from './validate.js';

const weights = { off: 0, minimal: 1, seated: 2 } as const;
export const movementModes = Object.keys(weights) as (keyof typeof weights)[];
export type BodyDirections = { reverseX: boolean; reverseZ: boolean; movement: keyof typeof weights };
const angles = { X: [-25, 25], Y: [-18, 20], Z: [-25, 25] } as const;

export function trackingMap(parameters: ParameterDocument, body?: BodyDirections) {
  const ParameterSettings: VTubeParameterSetting[] = [];
  function map(Input: string, OutputLive2D: string, [InputRangeLower, InputRangeUpper]: readonly number[],
    Smoothing: number, reverse = false) {
    const spec = parameters.parameters.find(p => p.id === OutputLive2D);
    if (!spec) throw Error('面捕映射缺少参数 ' + OutputLive2D);
    ParameterSettings.push({ Input, OutputLive2D, InputRangeLower, InputRangeUpper,
      OutputRangeLower: reverse ? spec.max : spec.min, OutputRangeUpper: reverse ? spec.min : spec.max,
      ClampOutput: true, Smoothing });
  }
  for (const axis of ['X', 'Y', 'Z'] as const) {
    map('FaceAngle' + axis, body ? POSE_AXES.head[axis].driver : POSE_AXES.head[axis].id, angles[axis], axis === 'Z' ? 30 : 15);
    if (body) map('FaceAngle' + axis, POSE_AXES.body[axis].driver, axis === 'Y' ? [-30, 30] : angles[axis], 20,
      axis === 'X' ? body.reverseX : axis === 'Z' && body.reverseZ);
  }
  if (!body) return validateVTube({ ParameterSettings }, parameters);
  map('FacePositionX', POSE_AXES.position.PosX.driver, [-3.5, 3.5], 18);
  map('FacePositionY', POSE_AXES.position.PosY.driver, [-2.5, 2.5], 18);
  map('FacePositionZ', POSE_AXES.position.Distance.driver, [-3, 3], 20, true);
  const weight = weights[body.movement];
  return validateVTube({ ParameterSettings, ModelPositionMovement: {
    Use: weight > 0, X: weight, Y: weight, Z: 0, SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20,
  } }, parameters);
}

/** An interrupted final publication may still contain only the inherited head map. */
export function checkBodyTracking(parameters: ParameterDocument, vtube?: VTubeDocument) {
  const reversed = (axis: 'X' | 'Z') => {
    const setting = vtube?.ParameterSettings.find(s => s.OutputLive2D === POSE_AXES.body[axis].driver);
    return !!setting && setting.OutputRangeLower > setting.OutputRangeUpper;
  };
  const reverseX = reversed('X'), reverseZ = reversed('Z');
  if (!movementModes.some(movement => equalJson(vtube, trackingMap(parameters, { reverseX, reverseZ, movement })))) {
    throw Error('身体面捕映射缺失或与当前参数不符，请重试身体面捕收尾。');
  }
}
