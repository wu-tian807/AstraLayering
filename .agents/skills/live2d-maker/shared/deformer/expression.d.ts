import type { Expression3Document, ExpressionDocument, ExpressionRef } from './types.js';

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
  step(dt: number): void;
  apply(values: Record<string, number>, defaults?: Record<string, number>): Record<string, number>;
}

export function createExpressionPlayer(
  expressionsDoc: ExpressionDocument,
  expressionDocsMap: ReadonlyMap<string, Expression3Document>,
): ExpressionPlayer;
