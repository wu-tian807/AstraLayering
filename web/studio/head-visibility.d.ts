import type { StepSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/types.js';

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

export declare function headVisibilityButtons(compact?: boolean): string;
export declare class HeadVisibility {
  readonly presets: HeadVisibilityPresetState[];
  readonly activeId: HeadVisibilityPresetSpec['id'] | null;
  reset(): void;
  update(layers: readonly StudioLayerLike[], stepDir?: string | null, snapshot?: StepSnapshot | null, focusHead?: boolean): void;
  select(id: string | null): boolean;
  toggle(id: string): boolean;
  locksParameter(id: string): boolean;
  constrainPose(params: Record<string, number>): Record<string, number>;
  visibilityMap(baseline?: Map<string, boolean> | null): Map<string, boolean> | null;
  syncButtons(root: ParentNode | null, enabled: boolean, toggle: (id: string) => void): void;
}

export declare function layerVisibilityKey(layer: StudioLayerLike): string;
export declare function classifyHeadComponent(
  layer: StudioLayerLike,
  byId?: Map<string, StudioLayerLike> | null,
): HeadVisibilityComponent | null;
export declare function analyzeHeadVisibility(layers?: readonly StudioLayerLike[], authoredHairIds?: ReadonlySet<string>): {
  byComponent: Map<HeadVisibilityComponent, Set<string>>;
  presets: HeadVisibilityPresetState[];
};
