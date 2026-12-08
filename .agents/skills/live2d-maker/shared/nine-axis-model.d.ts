export type Point = [number, number];
export type HeadLevel = 'face' | 'hair' | 'accessory';
export interface WarpGrid { id: string; name?: string; level: HeadLevel; parent?: string; mirror?: string; bbox: number[]; cols: number; rows: number; keyforms: Record<string, Point[] | number[][]>; keyformsY?: Record<string, Point[] | number[][]>; keyformsXY?: Record<string, Point[] | number[][]>; interpolation?: 'linear' | 'smooth'; parameterInterpolation?: { x?: 'linear' | 'ellipse' }; status?: string }
export type CastShadow = { casters: string[]; receivers: string[]; blendMode?: 'normal' | 'multiply'; opacity?: number };
export interface HeadDeformer extends WarpGrid { group?: string; texture?: string; textureBounds: number[]; uuid?: string; /** Semantic source part resolved from the native UUID, independently of node ID. */ partId?: string; context?: boolean; material?: 'transparent'; role?: 'mask'; clip?: { by: string[]; invert?: boolean }; shadow?: CastShadow }
export type IndependentAxis = 'x' | 'up' | 'down';
export interface AxisSource { axis: IndependentAxis; doc: HeadNineAxis }
export interface HeadSecondaryCoupling { headXYToZ?: number; curve?: number; headXToZ?: number; lagMs?: number }
export interface ResolvedHeadSecondaryCoupling { headXYToZ: number; curve: number; headXToZ: number; lagMs: number }
export interface HeadCouplingDocument { version: 1; kind: 'head-coupling'; secondaryCoupling: ResolvedHeadSecondaryCoupling; reason: string }
export interface HeadNineAxis { version: 2; kind: 'head-nine-axis'; canvas?: number[]; axis?: number; source?: {document:string; geometryDocument?:string}; view?: { x: number; y: number; width: number; height: number }; parameters?: any[]; levels: { id: string; name?: string; includes: HeadLevel[] }[]; notes?: string; deformers: WarpGrid[]; parts: HeadDeformer[]; /** Complete protected nonrecursive sources; only root parts are drawn. */ axisSources?: AxisSource[]; headRoll?: { pivot: Point; parts: string[] }; secondaryCoupling?: HeadSecondaryCoupling }
export const levelNames: Record<HeadLevel, string>;
export function validateHeadNineAxis(doc: any): HeadNineAxis;
export type NineAxisCapabilities = { x: { keys: number[]; min: number; max: number }; y: { keys: number[]; min: number; max: number }; plane: boolean; region: string; cornerKeys: string[] };
export function nineAxisCapabilities(doc: HeadNineAxis, allowPlane?: boolean): NineAxisCapabilities;
export function keyValues(part: WarpGrid, axis?: 'x' | 'y'): number[];
export function span(keys: number[], value: number): [number, number, number];
export function keyformAt(part: WarpGrid, x: number, y?: number, out?: Float32Array): Float32Array;
export function lattice(part: WarpGrid): Float32Array;
export function warpPoint(part: WarpGrid, points: ArrayLike<number>, x: number, y: number): Point;
export function inverseWarpPoint(part: WarpGrid, points: ArrayLike<number>, x: number, y: number): Point;
export function inversePoint(transform: (x: number, y: number) => Point, x: number, y: number, label?: string): Point;
export function nodes(doc: HeadNineAxis): WarpGrid[];
export function descendants(doc: HeadNineAxis, id: string): Set<string>;
/** Strip derived image paths from KRA-backed author data, including axis snapshots. */
export function kraReferences<T>(doc: T): T;
export const HEAD_ROLL_LIMIT: number;
export const DEFAULT_HEAD_XY_TO_Z: number;
export const DEFAULT_HEAD_COUPLING_CURVE: number;
export const HEAD_SETTLE_EPSILON: number;
export const HEAD_COUPLING_LIMITS: Readonly<{ headXYToZ: readonly [number, number]; curve: readonly [number, number]; headXToZ: readonly [number, number]; lagMs: readonly [number, number] }>;
export function settleHeadZ(current: number, target: number, elapsedMs: number, lagMs: number): number;
export function validateHeadSecondaryCoupling(coupling: unknown): HeadSecondaryCoupling;
export function validateHeadCouplingDocument(input: unknown): HeadCouplingDocument;
export function resolveHeadSecondaryCoupling(source?: HeadNineAxis | HeadSecondaryCoupling | null): ResolvedHeadSecondaryCoupling;
export function headRollLimit(doc?: HeadNineAxis): number;
export type HeadPose = { x: number; y: number; z: number };
export type HeadPoseRanges = Record<keyof HeadPose, { min: number; max: number }>;
export function hasHeadSecondaryCoupling(doc?: HeadNineAxis | null, coupling?: HeadSecondaryCoupling | null): boolean;
export function evaluateHeadCoupledPose(doc?: HeadNineAxis | null, input?: Partial<HeadPose>,
  options?: { secondaryCoupling?: boolean; coupling?: HeadSecondaryCoupling | null; headXYToZ?: number; curve?: number; headXToZ?: number;
    /** Ranges of the selected preview, including nominal head ranges used by Body preview. */
    ranges?: HeadPoseRanges }): HeadPose & { inducedZ: number };
export function evaluatePoints(doc: HeadNineAxis, node: WarpGrid, x: number, y?: number, subdivision?: number, z?: number): Float32Array;
export function deformPoints(doc: HeadNineAxis, node: WarpGrid, samples: Float32Array, x: number, y: number, out?: Float32Array): Float32Array;
/** A single pose snapshot shared across parts. Create again after editing the model. */
export function createPointDeformer(doc: HeadNineAxis, x: number, y: number): (node: WarpGrid, samples: Float32Array, out?: Float32Array) => Float32Array;
export function createGridDeformer<Node extends WarpGrid = WarpGrid>(
  doc: { deformers: Node[] },
  formAt: (node: Node) => Float32Array,
  options?: { independentAxes?: (node: Node) => any; roundRest?: (value: number) => number },
): (node: Node, samples: Float32Array, out?: Float32Array) => Float32Array;
export function rollEvaluatedPoints(doc: HeadNineAxis, node: WarpGrid, points: Float32Array, z: number): Float32Array;
/** Independent source pose of one leaf, before current canvas Warp parents. */
export function axisPoint(doc: HeadNineAxis, node: WarpGrid, x: number, y: number, px: number, py: number): Point;
export function parentPoint(doc: HeadNineAxis, node: WarpGrid, x: number, y: number, px: number, py: number, inverse?: boolean): Point;
export function checkWarpGeometry(node: WarpGrid): void;
export function reparent(doc: HeadNineAxis, ids: string[], parent?: string): void;
export function refine(points: ArrayLike<number>, cols: number, rows: number, n: number, out?: Float32Array, vertical?: number): Float32Array;
export function meshIndices(cols: number, rows: number): Uint32Array;
export function levelParts(doc: HeadNineAxis, levelId: string): HeadDeformer[];
export function dragKeyform(start: number[][], index: number, dx: number, dy: number, radius: number): number[][];
export function deformerTree(doc: HeadNineAxis): { id: HeadLevel; name: string; groups: { id: string; parts: HeadDeformer[] }[] }[];
