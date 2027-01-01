import type { DeformerTreeDocument, Expression3Document, ExpressionDocument, FormGroupDocument, KraLayerSnapshot, MotionDocument, Motion3Counts, Motion3Curve, Motion3Document,
  NormalizedMotion3Document, StepSnapshot, ParameterDocument, ObjectParameters, LegacyParameters, PhysicsDocument, VTubeDocument } from './types.js';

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
export function validateSnapshot<P extends ParameterDocument>(snapshot: StepSnapshot<P>): StepSnapshot<P>;
export function readDisplayModel(data: Pick<StepSnapshot, 'layers' | 'parameters' | 'deformers'> & {
  forms?: Record<string, FormGroupDocument>;
}): Pick<StepSnapshot, 'parameters' | 'deformers' | 'forms'>;
export function validateParameters(doc: ObjectParameters, options?: ParameterOptions): ObjectParameters;
export function validateParameters(doc: LegacyParameters, options?: ParameterOptions): LegacyParameters;
export function validateParameters(doc: unknown, options?: ParameterOptions): ParameterDocument;
export function validatePhysics(doc: unknown, parameterDoc?: ParameterDocument): PhysicsDocument;
export function validateVTube(doc: unknown, parameterDoc?: ParameterDocument): VTubeDocument;


export function validateMotionDocument(doc: unknown): MotionDocument;
export function validateMotion3Document(doc: unknown, parameters?: ParameterDocument): NormalizedMotion3Document;
export function animationSource(source: string, path?: string): string;
export function motionCounts(curves: Motion3Curve[], events?: Motion3Document['UserData']): Motion3Counts;
export function expressionSource(source: string, path?: string): string;
export function validateExpressionDocument(doc: unknown): ExpressionDocument;
export function validateExpression3Document(doc: unknown, parameters?: ParameterDocument): Expression3Document;
