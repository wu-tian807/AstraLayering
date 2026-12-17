import { angleScale } from '../../nine-axis/angles.ts';
import { BODY_AXIS_LIMIT } from '../body-nine-axis-model.js';
import { BREATH_PARAM_SPEC, facialParameterSpecs, POSE_AXES } from './parameter-catalog.js';
import type { ParameterSpec } from './types.js';

// The Z parameter range is independent of the artwork's actual rotation.
export const HEAD_Z_PARAMETER_LIMIT = 30;

// A first binding uses the same defaults as the corresponding pose stage.
// A driver follows its target's actual range when that pose already exists.
export function standardParameter(id: string, current: readonly ParameterSpec[]): ParameterSpec | undefined {
  if (id === BREATH_PARAM_SPEC.id) return { ...BREATH_PARAM_SPEC };
  const face = facialParameterSpecs.find(p => p.id === id);
  if (face) return { ...face };
  for (const axes of Object.values(POSE_AXES)) {
    for (const axis of Object.values(axes)) {
      if (id !== axis.id && id !== axis.driver) continue;
      const target = current.find(p => p.id === axis.id);
      if (target) return { id, min: target.min, max: target.max, default: target.default };
      if (axis === POSE_AXES.head.X || axis === POSE_AXES.head.Y) {
        const [min, max] = angleScale()[axis === POSE_AXES.head.X ? 'x' : 'y'];
        return { id, min, max, default: 0 };
      }
      const max = axis === POSE_AXES.head.Z ? HEAD_Z_PARAMETER_LIMIT : BODY_AXIS_LIMIT;
      return { id, min: -max, max, default: 0 };
    }
  }
}
