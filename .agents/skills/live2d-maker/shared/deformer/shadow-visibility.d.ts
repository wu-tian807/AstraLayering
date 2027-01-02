import type { EvaluatedRigFrame } from './types.js';

export type ShadowRelation = {
  shadowLayerUuid: string;
  casterLayerUuids?: string[];
  receiverLayerUuids?: string[];
  clipBaseLayerUuid?: string;
};

export type ShadowLink = Required<Pick<ShadowRelation, 'shadowLayerUuid' | 'casterLayerUuids' | 'receiverLayerUuids'>>;

type Layer = {
  id?: string;
  uuid?: string;
  parentId?: string | null;
  parentUuid?: string | null;
  type?: string;
  nodeType?: string;
  group?: boolean;
  mask?: boolean;
  visible?: boolean;
  opacity?: number;
  maskBounds?: readonly number[] | null;
};

export function shadowUuid(value: unknown): string;
export function readShadowTable(value: unknown): { version: number; shadows: ShadowRelation[] };
export function shadowRelations(document: unknown): ShadowRelation[];
export function shadowLayerIds(document: unknown): Set<string>;
export function createShadowVisibility(layers: readonly Layer[], document: unknown): {
  relations: { id: string; caster: string[] | null; receiver: string[] | null; clipBase: string | null }[];
  casters: Map<string, string[]>;
  hidden(isVisible?: (id: string) => boolean, enabled?: boolean, frameVisibility?: boolean): Set<string>;
  apply(frame: EvaluatedRigFrame, options?: { selected?: ReadonlySet<string>; enabled?: boolean }): EvaluatedRigFrame;
};
export function includeVisibleShadows(
  layers: readonly Layer[], document: unknown, visibility: Map<string, boolean> | null, baseline?: ReadonlyMap<string, boolean>,
): Map<string, boolean> | null;
