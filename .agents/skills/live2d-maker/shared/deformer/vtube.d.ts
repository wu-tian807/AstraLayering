import type { HostTransform, ParameterDocument, Vec2, VTubeDocument, VTubeModelPositionMovement } from './types.js';

type Values = Record<string, number>;
interface MapperOptions { parameterDoc?: ParameterDocument }
export interface VTubeMapOptions {
  /** Seconds since the last sample. Smoothing uses tau = Smoothing / 240 seconds (VTS 0–100 scale). */
  dt?: number;
  baseParams?: Values;
  blink?: number;
  breath?: number;
}
export function evaluateVTubeMapping(vtubeDoc: VTubeDocument, inputs: Values,
  options?: MapperOptions & Pick<VTubeMapOptions, 'baseParams' | 'blink' | 'breath'>): Values;
export function createVTubeMapper(vtubeDoc: VTubeDocument, options?: MapperOptions): {
  map(inputs: Values, options?: VTubeMapOptions): Values;
  reset(): void;
};
export function normalizePositionMovement(vtubeDoc?: VTubeDocument | null): VTubeModelPositionMovement;
export function createPositionMovementMapper(vtubeDoc?: VTubeDocument | null): {
  readonly active: boolean;
  readonly config: VTubeModelPositionMovement;
  map(inputs?: Values, options?: Pick<VTubeMapOptions, 'dt'>): HostTransform;
  reset(): void;
};
export function applyPositionMovementRect<T extends { x0: number; y0: number; width: number; height: number }>(
  rect: T, offset: HostTransform | undefined, canvasSize: Vec2): T;
