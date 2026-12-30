import type { RigEvaluator } from './evaluate.js';
import type { createShadowVisibility } from './shadow-visibility.js';
import type { Bbox, EvaluatedRigFrame, HostTransform, StepSnapshot } from './types.js';

type FrameRect = { x0: number; y0: number; width: number; height: number };

export function paintBounds(frame: EvaluatedRigFrame, snapshot: StepSnapshot): Bbox | null;
export function previewFraming(snapshot: StepSnapshot, evaluator: RigEvaluator,
  projections: ReturnType<typeof createShadowVisibility>, mode?: 'full' | 'half' | 'head',
  visibility?: { selected?: ReadonlySet<string>; enabled?: boolean }): {
  include(frame: EvaluatedRigFrame, hostTransform?: HostTransform): void;
  fit(width: number, height: number): FrameRect;
};
