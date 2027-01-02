import type { EvaluatedRigFrame, LayerOverrideDef, Vec2 } from './types.js';
import type { PreviewTile } from './material-layout.ts';
import type { PaintLayer } from './paint.js';

export const SUPPORTED_BLENDS: readonly string[];
export function createRigBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement>;

export class RigRenderer {
  constructor(canvas: HTMLCanvasElement, renderer?: import('three').WebGLRenderer | null);
  readonly renderer: import('three').WebGLRenderer;
  readonly supportedLayers: Set<string>;
  readonly supportedBlends: readonly string[];
  readonly blendWarnings: string[];
  setTextures(canvasSize: Vec2, bitmapMap: ReadonlyMap<string, ImageBitmap | HTMLImageElement>, layers?: readonly PaintLayer[],
    layout?: Readonly<Record<string, PreviewTile>>): void;
  renderFrame(frame: EvaluatedRigFrame, frameRect?: { x0: number; y0: number; width: number; height: number } | null,
    layers?: readonly PaintLayer[] | null, overrides?: Record<string, LayerOverrideDef> | null): void;
  dispose(): void;
}
