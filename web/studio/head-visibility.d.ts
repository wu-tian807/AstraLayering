export type HeadVisibilityComponent = 'face' | 'hair' | 'head_accessories';

export interface HeadVisibilityPresetSpec {
  id: 'face' | 'face-hair' | 'face-hair-accessories';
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

export declare function headVisibilityButtons(): string;
export declare class HeadVisibility {
  readonly presets: HeadVisibilityPresetState[];
  readonly activeId: HeadVisibilityPresetSpec['id'] | null;
  reset(): void;
  update(layers: readonly StudioLayerLike[], stepDir?: string | null): void;
  select(id: string | null): boolean;
  toggle(id: string): boolean;
  visibilityMap(baseline?: Map<string, boolean> | null): Map<string, boolean> | null;
  syncButtons(root: ParentNode | null, enabled: boolean, toggle: (id: string) => void): void;
}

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
