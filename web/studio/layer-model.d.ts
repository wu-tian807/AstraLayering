export interface Layer {
  id: string;
  uuid?: string | null;
  parentId: string | null;
  depth: number;
  name: string;
  type?: string;
  group?: boolean;
  mask?: boolean;
  visible: boolean;
  opacity: number;
  blend: string;
  inheritAlpha: boolean;
  passThrough: boolean | null;
}
export const layerFields: string[];
export function layerState(layers: Layer[]): any[];
export function stateKey(layers: Layer[]): string;
export function layerTree(layers: Layer[], collapsed?: Set<string>, query?: string): any[];
export const layerTypes: Record<string, string>;
export const blends: Record<string, string>;
export function normalizeLayerUuid(value: any): any;
export function applyBaseLayersToSnapshot(
  snapshotLayers: any[],
  panelLayers: any[],
  hiddenUuids?: ReadonlySet<string> | null,
): any[];
export function rigPaintLayers(layers: any[]): any[];
