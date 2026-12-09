import type { DeformerTreeDocument, FormGroupDocument, KraLayerSnapshot, ParameterDocument, PhysicsDocument, VTubeDocument } from './types.js';

export class DeformerValidationError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string);
}
type LayerCatalog = Iterable<string | Pick<KraLayerSnapshot, 'uuid'>>;
export function validateDeformerTree(doc: unknown, options?: { layers?: LayerCatalog }): DeformerTreeDocument;
export function validateFormGroup(doc: unknown): FormGroupDocument;
export function validateParameters(doc: unknown, options?: {
  formGroups?: ReadonlyMap<string, FormGroupDocument>;
  deformerTree?: DeformerTreeDocument;
  layers?: LayerCatalog;
}): ParameterDocument;
export function validatePhysics(doc: unknown, parameterDoc?: ParameterDocument): PhysicsDocument;
export function validateVTube(doc: unknown, parameterDoc?: ParameterDocument): VTubeDocument;
