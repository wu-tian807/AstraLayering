import type { RigEvaluator } from './evaluate.js';
import type { createShadowVisibility } from './shadow-visibility.js';
import type { Bbox, EvaluatedRigFrame, StepSnapshot, Vec2 } from './types.js';

type FrameRect = { x0: number; y0: number; width: number; height: number };

export function artworkHalfBodyRect(source: { contentBounds: { x: number; y: number; width: number; height: number } },
  neckY?: number): { x: number; y: number; width: number; height: number; anchorBottom: true; margin: 1 };
export function paintBounds(frame: EvaluatedRigFrame, snapshot: StepSnapshot): Bbox | null;
export function previewFraming(snapshot: StepSnapshot, evaluator: RigEvaluator,
  projections: ReturnType<typeof createShadowVisibility>,
  visibility?: { selected?: ReadonlySet<string>; enabled?: boolean }): {
  fit(width: number, height: number, options?: {
    framing?: 'full' | 'half' | 'head'; zoom?: number; center?: Vec2; vtube?: StepSnapshot['vtube'] | null;
  }): FrameRect;
};
