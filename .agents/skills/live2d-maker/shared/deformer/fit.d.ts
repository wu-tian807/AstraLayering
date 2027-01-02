import type { ObjectSnapshot, Vec2 } from './types.js';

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
  /** Only paint layers take a per-pose size. */
  cols?: number;
  rows?: number;
  smoothness?: number;
  features: FitFeature[];
}
export interface FitErrors { rmsError: number; maxError: number }
export interface FitFeatureErrors extends FitErrors {
  id: string;
  visibility: NonNullable<FitFeature['visibility']>;
  weight: number;
  samples: number;
  sampleCount: number;
  beforeMeanError: number;
  beforeMaxError: number;
  afterMeanError: number;
  afterMaxError: number;
}
export interface FitResult extends FitErrors {
  points: number[];
  cols: number;
  rows: number;
  beforeRmsError: number;
  beforeMaxError: number;
  beforeMeanError: number;
  meanError: number;
  features: FitFeatureErrors[];
  occludedWeightScale: number;
}
export function fitFormToTraces(snapshot: ObjectSnapshot, options: FitOptions): FitResult;
export function projectTraces(snapshot: ObjectSnapshot, options: Pick<FitOptions, 'features' | 'params'>):
  { id: string; from: Vec2; to: Vec2; occluded: boolean }[];
