import type { Expression3Document, ExpressionDocument, ExpressionRef, VTubeDocument } from './types.js';

export function resolveExpressionFade(
  ref?: Pick<ExpressionRef, 'fadeIn' | 'fadeOut'>,
  doc?: Pick<Expression3Document, 'FadeInTime' | 'FadeOutTime'>,
): { fadeIn: number; fadeOut: number };

export interface ExpressionPlayer {
  readonly activeIds: string[];
  readonly active: boolean;
  readonly fading: boolean;
  reset(): void;
  setActive(ids: Iterable<string>, immediate?: boolean): void;
  toggle(id: string, next?: boolean): boolean;
  fadeFor(id: string): { fadeIn: number; fadeOut: number };
  /** Positive contributions to this parameter, or each expression's largest contribution. */
  weights(parameterId?: string): { id: string; weight: number }[];
  step(dt: number): void;
  apply(values: Record<string, number>, defaults?: Record<string, number>,
    trace?: (parameterId: string, source: 'expression', result: number, id: string,
      weight: number, blend: 'Add' | 'Multiply' | 'Overwrite') => void): Record<string, number>;
}

export function createExpressionPlayer(
  expressionsDoc: ExpressionDocument,
  expressionDocsMap: ReadonlyMap<string, Expression3Document>,
  vtube?: VTubeDocument | null,
): ExpressionPlayer;
