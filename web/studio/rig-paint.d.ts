import type { EvaluatedDrawable, KraLayerSnapshot, LayerOverrideDef } from '../../.agents/skills/live2d-maker/shared/deformer/index.js';

export const blendNames: string[];

type NativeLayer = KraLayerSnapshot & { passThrough?: boolean; nativeBlend?: string };
interface PaintNode {
  id?: string;
  order: number;
  opacity: number;
  inherit: boolean;
  blend: string;
  children?: PaintNode[];
  masks?: NativeLayer[];
  anchor?: NativeLayer;
}

export function paintStack(layers: NativeLayer[], byId: Map<string, EvaluatedDrawable>,
  overrides?: Record<string, LayerOverrideDef>): PaintNode[];
