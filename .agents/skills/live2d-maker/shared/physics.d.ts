import type { createPointDeformer, HeadNineAxis, Point } from './nine-axis-model.js';

export type PhysicsInput = {
  param: string; type: 'x' | 'y' | 'angle'; weight: number; reflect?: boolean; scale?: number;
  normalization?: { min: number; center: number; max: number };
};
export type PhysicsWorldMotion = { x?: number; y?: number; angle?: number };
export type PhysicsPendulumLink = { length: number; gain?: number; mobility: number; delay: number; acceleration: number };
export type PhysicsOutput = { id: string; vertex: number; scale: number; weight: number; reflect?: boolean; type?: 'angle' | 'x' | 'y' };
export type PhysicsSwayPrimitive = { partId: string; followShadows?: boolean;
  type: 'sway'; anchor: Point | [Point, Point]; direction: Point; fixedRatio: number; segments: number; ends?: number[]; response?: number[]; maxAngle: number;
  outputX?: string; outputY?: string; verticalAmplitude?: number; flare?: number };
export type PhysicsRigidPrimitive = { partId: string; followShadows?: boolean;
  type: 'rigid'; anchor: Point; maxAngle: number;
  outputX?: string; outputY?: string; verticalAmplitude?: number };
export type PhysicsJellyPrimitive = { partId: string; followShadows?: boolean;
  type: 'jelly'; anchor: Point; fixedRatio?: number; maxAngle: number; squash: number;
  outputX?: string; outputY?: string; verticalAmplitude?: number };
export type PhysicsCushionPrimitive = {
  type: 'cushion'; partId: string; center: Point; radius: Point; rotation?: number;
  amplitude?: Point; squash?: number; followShadows?: boolean;
  outputX?: never; outputY?: never; verticalAmplitude?: never;
};
export type PhysicsPrimitive = PhysicsSwayPrimitive | PhysicsRigidPrimitive | PhysicsJellyPrimitive | PhysicsCushionPrimitive;
export const CUSHION_ANGLE: number;
// Authoring accepts a pad without an angle. Validation supplies its internal
// swing normalization, so all validated primitives expose a numeric range.
export type PhysicsGroup<P extends PhysicsPrimitive = PhysicsPrimitive & { maxAngle: number }> = { id: string; name: string; enabled?: boolean; gravity?: Point; wind?: Point; inputs: PhysicsInput[]; pendulum: PhysicsPendulumLink[];
  outputs: PhysicsOutput[]; primitives: P[] };
export type PhysicsRecipe = { version: 1; kind: 'physics'; fps?: 60; gravity?: Point; wind?: Point; groups: PhysicsGroup<PhysicsPrimitive>[] };
export type PhysicsDocument = Omit<PhysicsRecipe, 'groups'> & { groups: PhysicsGroup[] };
type ChannelValues = Record<string, number>;
export type PhysicsSnapshot = { fps: number; settled: boolean; groups: { id: string; nodes: Point[]; angles: number[];
  outputs: ChannelValues; maxOutputPercent: ChannelValues; vertical?: number; squash?: number }[] };
export const jointChannel: unique symbol;
export const verticalChannel: unique symbol;
export const squashChannel: unique symbol;
export type PhysicsScene = {
  canvas?: number[]; headRoll?: { pivot: Point }; view?: { x: number; width: number };
  parameters: { id: string; min: number; max: number; default: number }[];
  parts: { id: string; uuid?: string; bbox: number[]; mesh?: Point; shadow?: { casters: string[] } }[];
};
export type PoseDeformer = ReturnType<typeof createPointDeformer>;
export type PhysicsEvaluator = {
  affects(partId: string, casterId?: string): boolean;
  states(): { partId: string; groupId: string; angles: number[]; lift: number; squash?: number }[];
  anchors(deform: PoseDeformer, guides?: boolean): { partId: string; groupId: string; type: PhysicsPrimitive['type']; points: number[]; direction?: number[]; fixed?: number[]; radius?: number; fixedRadius?: number }[];
  apply(partId: string, points: Float32Array, deform: PoseDeformer, casterId?: string, out?: Float32Array): Float32Array;
};

export function validatePhysics(physicsDoc: unknown, nineAxisDoc?: HeadNineAxis | PhysicsScene): PhysicsDocument & { fps: number };
export function resolvePhysicsOutput(groups: PhysicsGroup[], group: PhysicsGroup, reference?: string): { group: PhysicsGroup; output: PhysicsOutput } | undefined;
export class PhysicsSimulation {
  constructor(physicsDoc: PhysicsRecipe, nineAxisDoc?: HeadNineAxis | PhysicsScene);
  readonly document: PhysicsDocument & { fps: number };
  readonly states: { angles: number[] }[];
  readonly stepDt: number;
  readonly active: boolean;
  needsStep(params: ChannelValues, motion?: PhysicsWorldMotion): boolean;
  step(dt: number, params?: ChannelValues, motion?: PhysicsWorldMotion): boolean;
  reset(params?: ChannelValues, motion?: PhysicsWorldMotion): void;
  resetMotion(): void;
  snapshot(): PhysicsSnapshot;
  evaluator(): PhysicsEvaluator | undefined;
}
export function createPhysicsEvaluator(nineAxisDoc: HeadNineAxis | PhysicsScene, physicsDoc: PhysicsRecipe, channels: Record<string, ChannelValues>): PhysicsEvaluator;
export function physicsExportChannels(doc: HeadNineAxis, physicsDoc: PhysicsDocument): {
  group: string; kind: 'lift' | 'squash' | 'joint' | 'output'; channel: string | number;
  negative: PhysicsEvaluator; positive: PhysicsEvaluator;
}[];
export function checkPhysicsGeometry(nineAxisDoc: HeadNineAxis, physicsDoc: PhysicsDocument, options?: { poses?: Point[]; subdivision?: number }): true;
