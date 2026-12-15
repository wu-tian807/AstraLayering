import { FACE_PARAM_GROUPS, FACE_PARAM_IDS } from '../../.agents/skills/live2d-maker/shared/deformer/parameter-catalog.js';
export { FACE_PARAM_GROUPS, FACE_PARAM_IDS };
export type FacialParamGroup = typeof FACE_PARAM_GROUPS[number];

export declare const FACE_QUICK_ACTIONS: { id: string; label: string; patch: Record<string, number> }[];

export declare const FACE_HEAD_POSES: { id: string; label: string; patch: Record<string, number> }[];

export type FacialVisibilityPreset = {
  id: string;
  label: string;
  mode: 'hide' | 'isolate';
  test: (path: string) => boolean;
};

export type FacialVisibilityState = FacialVisibilityPreset & { matchedIds: Set<string>; available: boolean };

export declare const FACIAL_VISIBILITY_PRESETS: FacialVisibilityPreset[];

export declare function facialVisibilityState(layers?: readonly any[]): FacialVisibilityState[];

export declare function buildFacialVisibilityMap(
  layers?: readonly any[],
  presetId?: string,
  baselineByKey?: Map<string, boolean> | null,
): Map<string, boolean> | null;

export declare class FacialPanel {
  constructor(options: { rig: any; layers: any; onVisibilityChange?: () => void });
  sync(progress?: { complete: boolean; accepted: string[] }): void;
  syncValues(): void;
  reset(): void;
  toggleVisibility(presetId: string): void;
  cancelVisibility(): void;
  clearVisibility(): void;
  dispose(): void;
}
