import type { EvaluatedDrawable, GlueDef } from './types.js';

type GlueDrawable = Pick<EvaluatedDrawable, 'id' | 'positions' | 'uvs' | 'enabled' | 'visible'>;
type ById<T> = Pick<ReadonlyMap<string, T>, 'get' | 'values'> | Readonly<Record<string, T>>;
export interface GlueOptions {
  intensityByGlueId?: ById<number>;
  /** Include hidden geometry in finite-coordinate validation. Only visible, enabled ends pull. */
  includeHidden?: boolean;
}
/** Updates the supplied position buffers in pair order, using the nearest row-major regular UV vertex (coordinate tolerance 1e-5). */
export function evaluateGlues(drawablesById: ById<GlueDrawable>, glues: readonly GlueDef[], options?: GlueOptions): void;
