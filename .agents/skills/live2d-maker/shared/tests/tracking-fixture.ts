import { formTables, POSE_AXES } from '../deformer/parameter-catalog.js';
import type { ParameterDocument, VTubeParameterSetting } from '../deformer/types.js';
import { validateVTube } from '../deformer/validate.js';

const movementModes = ['off', 'model', 'host'] as const;
type BodyDirections = { reverseX: boolean; reverseZ: boolean; movement: typeof movementModes[number] };
const angles = { X: [-25, 25], Y: [-18, 20], Z: [-25, 25] } as const;

export function fixtureTracking(parameters: ParameterDocument, body: BodyDirections) {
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
    map('FaceAngle' + axis, POSE_AXES.head[axis].id, angles[axis], axis === 'Z' ? 30 : 15);
    map('FaceAngle' + axis, POSE_AXES.body[axis].id, axis === 'Y' ? [-30, 30] : angles[axis], 20,
      axis === 'X' ? body.reverseX : axis === 'Z' && body.reverseZ);
  }
  if (body.movement === 'model') {
    const posX = POSE_AXES.position.PosX.id;
    if (![...formTables(parameters)].some(grid => 'axes' in grid && grid.axes.some(a => a.parameterId === posX))) {
      throw Error('面捕映射缺少横移绑定 ' + posX);
    }
    map('FacePositionX', posX, [-3.5, 3.5], 18);
  }
  const depth = POSE_AXES.position.PosZ.id;
  if (parameters.parameters.some(p => p.id === depth)) map('FacePositionZ', depth, [-2, 8], 20);
  const host = body.movement === 'host';
  return validateVTube({ ParameterSettings, ModelPositionMovement: {
    Use: host, X: host ? 2 : 0, Y: 0, Z: 0, SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20,
  } }, parameters);
}
