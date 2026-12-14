import type { ParameterDocument, VTubeDocument } from './types.js';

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
