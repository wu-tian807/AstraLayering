import type { EvaluatedDrawable, KraLayerSnapshot, LayerOverrideDef } from './types.js';

export type PaintLayer = KraLayerSnapshot & { passThrough?: boolean; nativeBlend?: string };
export type PaintEntry = { order: number; opacity: number; blend: string; inherit: boolean } & (
  { id: string; children?: never; masks?: never; anchor?: never; inline?: never } |
  { id?: never; children: PaintEntry[]; masks: PaintLayer[]; anchor: PaintLayer | null; inline: boolean }
);
export const blendNames: readonly string[];
type Derived = 'effectiveVisible' | 'effectiveOpacity' | 'alphaInheritedFrom';
export function resolvePaintLayers<T extends Omit<PaintLayer, Derived>>(layers: readonly T[]): (T & Pick<PaintLayer, Derived>)[];
export function paintHierarchy(layers: readonly PaintLayer[]): {
  siblings: Map<string | null, PaintLayer[]>;
  groups: Map<string, { masks: PaintLayer[]; anchor: PaintLayer | null; empty: boolean }>;
};
export function paintStack(layers: readonly PaintLayer[], byId: ReadonlyMap<string, EvaluatedDrawable>,
  overrides?: Record<string, LayerOverrideDef> | null): PaintEntry[];
