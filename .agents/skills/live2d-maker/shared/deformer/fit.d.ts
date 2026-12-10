import type { StepSnapshot, Vec2 } from './types.js';

export interface FitFeature {
  id: string;
  /** A paint layer UUID, or a deformer ID in the selected subtree. */
  part: string;
  visibility?: 'visible' | 'occluded';
  weight?: number;
  samples: { from: Vec2; to: Vec2 }[];
}
export interface FitOptions {
  source: string;
  pose: string;
  targetId: string;
  params?: Record<string, number>;
  cols?: number;
  rows?: number;
  smoothness?: number;
  features: FitFeature[];
}
export interface FitErrors { rmsError: number; maxError: number }
export interface FitResult extends FitErrors {
  points: number[];
  cols: number;
  rows: number;
  features: (FitErrors & { id: string; samples: number })[];
  occludedWeightScale: number;
}
export function fitFormToTraces(snapshot: StepSnapshot, options: FitOptions): FitResult;
export function projectTraces(snapshot: StepSnapshot, options: Pick<FitOptions, 'features' | 'params'>):
  { id: string; from: Vec2; to: Vec2; occluded: boolean }[];
