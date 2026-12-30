import type { BindingAxis, BlendShapeConstraint, NodePoseForm, StepSnapshot, EvaluatedRigFrame, EvaluatedDrawable } from './types.js';
import type { PhysicsRuntime } from './physics.js';

type Definitions = StepSnapshot['deformers']['deformers'];
export function topologicalOrder(defs: Definitions): Definitions;

/** Preview, world-space editing and export index the same per-object geometry. */
export interface ParameterCurve { axes: BindingAxis[]; constraints?: BlendShapeConstraint[] }
export function localPlan(parameters: StepSnapshot['parameters'], forms: StepSnapshot['forms'], only?: string): {
  curves: ParameterCurve[];
  tracks: Map<string, { curve: number; channels: Set<string>; poses: (NodePoseForm | undefined)[]; blend: boolean }[]>;
  grids: Map<string, Set<NodePoseForm>>;
};

type Values = Record<string, number>;
export function localAppearance(snapshot: Pick<StepSnapshot, 'parameters' | 'forms'>, id: string, layer?: StepSnapshot['layers'][number]):
  (params: Values) => Pick<EvaluatedDrawable, 'opacity' | 'multiplyColor' | 'screenColor'>;
export interface EvaluateOptions {
  /** Elapsed seconds. An omitted dt reads a persistent solver's current angles. */
  dt?: number;
  applyPhysics?: boolean;
  /** Evaluate world positions for hidden or disabled meshes. Glue still requires visible, enabled ends. */
  includeHiddenGeometry?: boolean;
  physicsRuntime?: PhysicsRuntime;
  /** Caller guarantees it will not mutate returned uvs/indices or static rest positions. */
  readonlyBuffers?: boolean;
}
export interface RigEvaluator {
  gridSizes(): Map<string, { cols: number; rows: number }>;
  /** Drawables are in ascending draw order with stable catalog order on ties. */
  evaluate(params?: Values, options?: EvaluateOptions): EvaluatedRigFrame;
  stabilize(params?: Values): Values;
  resetPhysics(params?: Values): Values;
}
/** The persistent solver starts in equilibrium at the default parameters. */
export function createRigEvaluator(snapshot: StepSnapshot): RigEvaluator;
/** Evaluate local paint for RigRenderer, which composites the original KRA layer hierarchy. */
export function createPaintEvaluator(snapshot: StepSnapshot): RigEvaluator;
/** With its own solver a single frame starts at equilibrium for the supplied parameters, then advances by dt. */
export function evaluateRig(snapshot: StepSnapshot, params?: Values, options?: EvaluateOptions): EvaluatedRigFrame;
