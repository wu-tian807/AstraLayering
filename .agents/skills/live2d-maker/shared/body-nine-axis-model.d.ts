import type { CastShadow, HeadNineAxis, HeadSecondaryCoupling, Point } from './nine-axis-model.js';

export type BodyLevel = 'body' | 'clothing';
export type BodyHeadCoupling = { gain?: Partial<Record<'x' | 'y' | 'z', number>>; lagMs?: number };
export type ResolvedBodyHeadCoupling = { gain: Record<'x' | 'y' | 'z', number>; lagMs: number };
export type BodySecondaryCoupling = { bodyXToZ?: { gain?: number; lagMs?: number }; bodyXToY?: number };
export type ResolvedBodySecondaryCoupling = { bodyXToZ: { gain: number; lagMs: number }; bodyXToY: number };

export interface BodyWarpGrid {
  id: string;
  name?: string;
  level: BodyLevel;
  parent?: string;
  mirror?: string;
  bbox: number[];
  cols: number;
  rows: number;
  keyforms: Record<string, Point[] | number[][]>;
  keyformsY?: Record<string, Point[] | number[][]>;
  keyformsZ?: Record<string, Point[] | number[][]>;
  keyformsLean?: Record<string, Point[] | number[][]>;
  keyformsKneeInward?: Record<string, Point[] | number[][]>;
  keyformsXY?: Record<string, Point[] | number[][]>;
  keyformsXZ?: Record<string, Point[] | number[][]>;
  keyformsYZ?: Record<string, Point[] | number[][]>;
  interpolation?: 'linear' | 'smooth';
  status?: string;
}

export interface BodyDeformer extends BodyWarpGrid {
  group?: string;
  texture?: string;
  textureBounds: number[];
  uuid?: string;
  partId?: string;
  material?: 'transparent';
  role?: 'mask' | 'head_mount';
  clip?: { by: string[]; invert?: boolean };
  shadow?: CastShadow;
}

export interface BodyGuides {
  framing: 'full-body' | 'half-body' | 'bust';
  axis: number;
  neckBounds?: number[];
  headPivot: Point;
  waistY: number;
  bottomAnchorY: number;
  bodyBounds: number[];
}

export interface BodyYDynamics {
  downMax?: number;
  upMax?: number;
  squatKneeInward?: number;
  squatShadow?: number;
  yDamping?: number;
}
export type ResolvedBodyYDynamics = Required<BodyYDynamics>;

export interface BodySquatShadowStyle {
  tint: [number, number, number];
  upperWeight: number;
  kneeWeight: number;
  maxShade: number;
  castBoost: number;
}

export interface BodySquatShadowSpec {
  parts: string[];
  hipY: number;
  kneeY: number;
  ankleY: number;
  partBands?: Record<string, [number, number, number]>;
  tint?: [number, number, number];
  upperWeight?: number;
  kneeWeight?: number;
  maxShade?: number;
  castBoost?: number;
}

export interface BodyLeanDynamics {
  holdStiffness?: number;
  holdDamping?: number;
  returnStiffness?: number;
  returnDamping?: number;
  nodImpulse?: number;
  nodStiffness?: number;
  nodDamping?: number;
  maxNodDeg?: number;
  forwardMax?: number;
  forwardBodyYMax?: number;
  backwardMax?: number;
}
export type ResolvedBodyLeanDynamics = Required<BodyLeanDynamics>;

export interface BodyNineAxis {
  version: 2;
  kind: 'body-nine-axis';
  canvas?: number[];
  axis?: number;
  source?: {
    document: string;
    upstreamHeadModel?: string;
    upstreamHeadPhysics?: string;
  };
  view?: { x: number; y: number; width: number; height: number };
  guides?: BodyGuides;
  headMount?: { nodeId: string; pivot: Point };
  headCoupling?: BodyHeadCoupling;
  secondaryCoupling?: BodySecondaryCoupling;
  yDynamics?: BodyYDynamics;
  squatShadow?: BodySquatShadowSpec;
  leanDynamics?: BodyLeanDynamics;
  parameters?: any[];
  levels: { id: string; name?: string; includes: BodyLevel[] }[];
  notes?: string;
  deformers: BodyWarpGrid[];
  parts: BodyDeformer[];
}

export const BODY_AXIS_LIMIT: number;
export const bodyLevelNames: Record<BodyLevel, string>;
export function bodyNodes(doc: BodyNineAxis): BodyWarpGrid[];
export function bodyDescendants(doc: BodyNineAxis, id: string): Set<string>;
export function validateBodyNineAxis(doc: any): BodyNineAxis;
export function validateBodyHeadCoupling(coupling: unknown): BodyHeadCoupling;
export const DEFAULT_BODY_Y_DYNAMICS: Readonly<ResolvedBodyYDynamics>;
export const DEFAULT_BODY_SQUAT_SHADOW_STYLE: Readonly<BodySquatShadowStyle>;
export const DEFAULT_BODY_LEAN_DYNAMICS: Readonly<ResolvedBodyLeanDynamics>;
export function resolveBodySquatShadowStyle(spec?: Partial<BodySquatShadowStyle>): BodySquatShadowStyle;
export function resolveBodyHeadCoupling(doc?: Pick<BodyNineAxis, 'headCoupling'>): ResolvedBodyHeadCoupling;
export function resolveBodySecondaryCoupling(doc?: Pick<BodyNineAxis, 'secondaryCoupling'>): ResolvedBodySecondaryCoupling;
export function resolveBodyYDynamics(doc?: Pick<BodyNineAxis, 'yDynamics' | 'headCoupling'>): ResolvedBodyYDynamics;
export function validateBodyYDynamics(value: unknown): BodyYDynamics;
export function evaluateBodyYSquatKneeInward(doc: BodyNineAxis, y?: number,
  options?: { secondaryCoupling?: boolean; dynamics?: BodyYDynamics }): number;
export function evaluateBodyYSquatShadow(doc: BodyNineAxis, y?: number,
  options?: { dynamics?: BodyYDynamics }): number;
export function settleBodyYSpring(current: number, velocity: number, target: number, ms: number, lagMs: number,
  range?: { min: number; max: number }, damping?: number): { value: number; velocity: number; settled: boolean };
export function resolveBodyLeanDynamics(doc?: Pick<BodyNineAxis, 'leanDynamics'>): ResolvedBodyLeanDynamics;
export function evaluateBodyLeanCoupledY(doc: BodyNineAxis, baseY: number, lean?: number,
  options?: { secondaryCoupling?: boolean; dynamics?: BodyLeanDynamics }): number;
export type BodyPose = { x: number; y: number; z: number };
export type BodyCoupledPoseInput = Partial<BodyPose> & { kneeInward?: number; head?: Partial<BodyPose> };
export type BodyCoupledPose = BodyPose & {
  yBase: number;
  bodyXToY: number;
  kneeInward: number;
  squatShadow: number;
  head: BodyPose;
  channels: { inducedHeadZ: number; bodyZPrimary: number; bodyZSecondary: number };
  timing: { primaryLagMs: number; secondaryLagMs: number; yDamping: number };
};
export function bodyCouplingHeadRanges(headDoc?: HeadNineAxis): Record<keyof BodyPose, { min: number; max: number }>;
export function hasBodySecondaryCoupling(doc?: BodyNineAxis): boolean;
export function evaluateBodyZPrimary(doc: BodyNineAxis, headDoc: HeadNineAxis | null | undefined, headZ: number): number;
export function evaluateBodyCoupledPose(doc: BodyNineAxis, headDoc?: HeadNineAxis, input?: BodyCoupledPoseInput,
  options?: { coupleHead?: boolean; secondaryCoupling?: boolean; headSecondaryCoupling?: boolean; headCoupling?: HeadSecondaryCoupling | null; yDynamics?: BodyYDynamics }): BodyCoupledPose;
export function bodyAxisForms(part: BodyWarpGrid, axis?: 'x' | 'y' | 'z' | 'lean' | 'kneeInward'): Record<string, Point[] | number[][]>;
export function bodyKeyValues(part: BodyWarpGrid, axis?: 'x' | 'y' | 'z' | 'lean' | 'kneeInward'): number[];
export function bodyKeyformAt(part: BodyWarpGrid, x?: number, y?: number, z?: number, lean?: number | Float32Array, kneeInward?: number | Float32Array, out?: Float32Array): Float32Array;
export function bodyParentPoint(doc: BodyNineAxis, node: BodyWarpGrid, x: number, y: number, z: number, px: number, py: number, inverse?: boolean, lean?: number, kneeInward?: number): Point;
export function createBodyPointDeformer(doc: BodyNineAxis, x?: number, y?: number, z?: number, lean?: number, kneeInward?: number): (node: BodyWarpGrid, samples: Float32Array, out?: Float32Array) => Float32Array;
export function evaluateBodyPoints(doc: BodyNineAxis, node: BodyWarpGrid, x?: number, y?: number, z?: number, subdivision?: number, lean?: number, kneeInward?: number): Float32Array;
export interface HeadMountPose {
  pivot: Point;
  target: Point;
  offset: Point;
  rotationRad: number;
  rotationDeg: number;
  scale: number;
  transformPoint(hx: number, hy: number): Point;
  transformPoints(points: Float32Array, target?: Float32Array): Float32Array;
}
export function evaluateHeadMountPose(doc: BodyNineAxis | undefined, x?: number, y?: number, z?: number, lean?: number, kneeInward?: number): HeadMountPose | null;
export function bodyReparent(doc: BodyNineAxis, ids: string[], parent?: string): void;
export function checkBodyWarpGeometry(node: BodyWarpGrid): void;
export function bodyLevelParts(doc: BodyNineAxis, levelId: string): BodyDeformer[];
export function bodyCapabilities(doc: BodyNineAxis): {
  x: { keys: number[]; min: number; max: number };
  y: { keys: number[]; min: number; max: number };
  z: { keys: number[]; min: number; max: number };
  lean: { keys: number[]; min: number; max: number };
  kneeInward: { keys: number[]; min: number; max: number };
};
export function lattice(part: { bbox: number[]; cols: number; rows: number }): Float32Array;
export { dragKeyform, inversePoint, inverseWarpPoint, meshIndices, refine, warpPoint } from './nine-axis-model.js';
