import type { HeadNineAxis, Point, WarpGrid } from './nine-axis-model.js';

export const HEAD_PHYSICS_PATH: 'nine-axis/physics.json';
export type PhysicsInput = {
  param: string; type: 'x' | 'y' | 'angle'; weight: number; reflect?: boolean;
  normalization?: { min: number; center: number; max: number };
};
export type PhysicsLink = { length: number; mobility: number; delay: number; acceleration: number };
export type PhysicsOutput = { id: string; vertex: number; scale: number; weight: number; reflect?: boolean; type?: 'angle' | 'x' | 'y' };
export type PhysicsPrimitive = { partId: string; followShadows?: boolean;
  type: 'sway'; anchor: Point | [Point, Point]; direction: Point; fixedRatio: number; segments: 1 | 2 | 3; maxAngle: number;
  outputX?: string; outputY?: string; verticalAmplitude?: number };
export type PhysicsGroup = { id: string; name: string; enabled?: boolean; gravity?: Point; wind?: Point; inputs: PhysicsInput[]; pendulum: PhysicsLink[];
  outputs: PhysicsOutput[]; primitives: PhysicsPrimitive[] };
export type HeadPhysicsDocument = { version: 1; kind: 'head-physics'; fps?: 60; gravity?: Point; wind?: Point; groups: PhysicsGroup[] };
type ChannelValues = Record<string, number>;
export type PhysicsSnapshot = { fps: number; settled: boolean; groups: { id: string; nodes: Point[]; angles: number[];
  outputs: ChannelValues; maxOutputPercent: ChannelValues }[] };
type PoseDeformer = (node: WarpGrid, samples: ArrayLike<number>, out?: Float32Array) => Float32Array;
export type PhysicsEvaluator = {
  affects(partId: string, casterId?: string): boolean;
  anchors(deform: PoseDeformer): { partId: string; groupId: string; type: PhysicsPrimitive['type']; points: number[] }[];
  apply(partId: string, points: Float32Array, deform: PoseDeformer, casterId?: string, out?: Float32Array): Float32Array;
};

export function validateHeadPhysics(physicsDoc: unknown, nineAxisDoc?: HeadNineAxis): HeadPhysicsDocument & { fps: number };
export function resolvePhysicsOutput(groups: PhysicsGroup[], group: PhysicsGroup, reference?: string): { group: PhysicsGroup; output: PhysicsOutput } | undefined;
export class HeadPhysicsSimulation {
  constructor(physicsDoc: HeadPhysicsDocument, nineAxisDoc?: HeadNineAxis);
  readonly document: HeadPhysicsDocument & { fps: number };
  readonly stepDt: number;
  readonly active: boolean;
  needsStep(params: ChannelValues): boolean;
  step(dt: number, params?: ChannelValues): boolean;
  reset(params?: ChannelValues): void;
  resetMotion(): void;
  snapshot(): PhysicsSnapshot;
  evaluator(): PhysicsEvaluator | undefined;
}
export function createHeadPhysicsEvaluator(nineAxisDoc: HeadNineAxis, physicsDoc: HeadPhysicsDocument, channels: Record<string, ChannelValues>): PhysicsEvaluator;
export function checkPhysicsGeometry(nineAxisDoc: HeadNineAxis, physicsDoc: HeadPhysicsDocument, options?: { poses?: Point[]; subdivision?: number }): true;
