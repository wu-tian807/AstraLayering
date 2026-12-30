import type { DeformerTreeDocument, Expression3Document, ExpressionDocument, FormGroupDocument, KraLayerSnapshot, MotionDocument, Motion3Counts, Motion3Curve, Motion3Document,
  NormalizedMotion3Document, ParameterDocument, ParameterBinding, ParameterFileV2, PhysicsDocument, VTubeDocument } from './types.js';

export class DeformerValidationError extends Error {
  readonly code: string;
  readonly path: string;
  constructor(code: string, path: string, message: string);
}
type LayerCatalog = Iterable<string | Pick<KraLayerSnapshot, 'uuid'>>;
export function validateDeformerTree(doc: unknown, options?: { layers?: LayerCatalog }): DeformerTreeDocument;
export function validateFormGroup(doc: unknown): FormGroupDocument;
interface ParameterOptions {
  formGroups?: ReadonlyMap<string, FormGroupDocument>;
  deformerTree?: DeformerTreeDocument;
  layers?: LayerCatalog;
}
export function compileGrid(value: unknown, path?: string): Extract<ParameterBinding, { mode: 'primary' }>;
export function compileBlendShape(value: unknown, path?: string): Extract<ParameterBinding, { mode: 'blend' }>;
export function authoredBindings(bindings: readonly ParameterBinding[]): Pick<ParameterFileV2, 'grids' | 'blendShapes'>;
export function parameterFile(state: ParameterDocument): ParameterFileV2 | (ParameterDocument & { version: 1 });
export function validateParameters(doc: unknown, options?: ParameterOptions): ParameterDocument;
export function validateParameterState(state: unknown, options?: ParameterOptions): ParameterDocument;
export function validatePhysics(doc: unknown, parameterDoc?: ParameterDocument): PhysicsDocument;
export function validateVTube(doc: unknown, parameterDoc?: ParameterDocument): VTubeDocument;


// Validate channel ownership for a draft form before a binding references it.
export function validatePoseTarget(snapshot: import('./types.js').StepSnapshot, node: string,
  form: import('./types.js').NodePoseForm): void;

export function validateMotionDocument(doc: unknown): MotionDocument;
export function validateMotion3Document(doc: unknown, parameters?: ParameterDocument): NormalizedMotion3Document;
export function animationSource(source: string, path?: string): string;
export function motionCounts(curves: Motion3Curve[], events?: Motion3Document['UserData']): Motion3Counts;
export function expressionSource(source: string, path?: string): string;
export function validateExpressionDocument(doc: unknown): ExpressionDocument;
export function validateExpression3Document(doc: unknown, parameters?: ParameterDocument): Expression3Document;
