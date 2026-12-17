import { POSE_AXES } from './parameter-catalog.js';
import type { ParameterDocument, VTubeDocument, VTubeParameterSetting } from './types.js';
import { equalJson } from './mutate.js';
import { validateVTube } from './validate.js';

export const movementModes = ['off', 'model', 'host'] as const;
export type BodyDirections = { reverseX: boolean; reverseZ: boolean; movement: typeof movementModes[number] };
const angles = { X: [-25, 25], Y: [-18, 20], Z: [-25, 25] } as const;

export function trackingMap(parameters: ParameterDocument, body: BodyDirections) {
  const ParameterSettings: VTubeParameterSetting[] = [];
  function map(Input: string, OutputLive2D: string, [InputRangeLower, InputRangeUpper]: readonly number[],
    Smoothing: number, reverse = false) {
    const spec = parameters.parameters.find(p => p.id === OutputLive2D);
    if (!spec) throw Error('面捕映射缺少参数 ' + OutputLive2D);
    // Keep neutral tracking on the authored rest key for off-centre poses.
    if (spec.min + spec.max !== 2 * spec.default) {
      const span = InputRangeUpper - InputRangeLower;
      const lower = reverse ? spec.max - spec.default : spec.default - spec.min;
      InputRangeLower = -span * lower / (spec.max - spec.min);
      InputRangeUpper = span + InputRangeLower;
    }
    ParameterSettings.push({ Input, OutputLive2D, InputRangeLower, InputRangeUpper,
      OutputRangeLower: reverse ? spec.max : spec.min, OutputRangeUpper: reverse ? spec.min : spec.max,
      ClampOutput: true, Smoothing });
  }
  for (const axis of ['X', 'Y', 'Z'] as const) {
    map('FaceAngle' + axis, POSE_AXES.head[axis].driver, angles[axis], axis === 'Z' ? 30 : 15);
    map('FaceAngle' + axis, POSE_AXES.body[axis].driver, axis === 'Y' ? [-30, 30] : angles[axis], 20,
      axis === 'X' ? body.reverseX : axis === 'Z' && body.reverseZ);
  }
  if (body.movement === 'model') map('FacePositionX', POSE_AXES.position.PosX.driver, [-3.5, 3.5], 18);
  const host = body.movement === 'host';
  return validateVTube({ ParameterSettings, ModelPositionMovement: {
    Use: host, X: host ? 2 : 0, Y: 0, Z: 0, SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20,
  } }, parameters);
}

export function checkBodyTracking(parameters: ParameterDocument, vtube?: VTubeDocument) {
  const reversed = (axis: 'X' | 'Z') => {
    const setting = vtube?.ParameterSettings.find(s => s.OutputLive2D === POSE_AXES.body[axis].driver);
    return !!setting && setting.OutputRangeLower > setting.OutputRangeUpper;
  };
  const reverseX = reversed('X'), reverseZ = reversed('Z');
  const hasShift = parameters.parameters.some(p => p.id === POSE_AXES.position.PosX.driver);
  if (!movementModes.some(movement => (movement !== 'model' || hasShift)
    && equalJson(vtube, trackingMap(parameters, { reverseX, reverseZ, movement })))) {
    throw Error('身体面捕映射缺失或与当前参数不符，请重试身体面捕收尾。');
  }
}
