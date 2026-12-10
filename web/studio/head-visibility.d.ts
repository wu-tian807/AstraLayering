export type HeadVisibilityComponent = 'face' | 'neck' | 'hair' | 'head_accessories';

export interface HeadVisibilityPresetSpec {
  id: 'face-neck' | 'face-neck-hair' | 'face-neck-hair-accessories';
  label: string;
  components: readonly HeadVisibilityComponent[];
}

export interface HeadVisibilityPresetState extends HeadVisibilityPresetSpec {
  available: boolean;
  missing: HeadVisibilityComponent[];
  matchedIds: Set<string>;
}

export interface StudioLayerLike {
  id: string;
  uuid?: string;
  name: string;
  parentId?: string | null;
  type?: string;
  group?: boolean;
  mask?: boolean;
  visible?: boolean;
}

export declare const HEAD_VISIBILITY_COMPONENTS: readonly HeadVisibilityComponent[];
export declare const HEAD_COMPONENT_LABELS: Record<HeadVisibilityComponent, string>;
export declare const HEAD_VISIBILITY_PRESETS: readonly HeadVisibilityPresetSpec[];

export declare function layerVisibilityKey(layer: StudioLayerLike): string;
export declare function classifyHeadComponent(
  layer: StudioLayerLike,
  byId?: Map<string, StudioLayerLike> | null,
): HeadVisibilityComponent | null;
export declare function analyzeHeadVisibility(layers?: readonly StudioLayerLike[]): {
  byComponent: Map<HeadVisibilityComponent, Set<string>>;
  presets: HeadVisibilityPresetState[];
};
export declare function buildPresetVisibilityMap(
  layers?: readonly StudioLayerLike[],
  presetId?: string,
  baselineByKey?: Map<string, boolean> | null,
): Map<string, boolean> | null;
