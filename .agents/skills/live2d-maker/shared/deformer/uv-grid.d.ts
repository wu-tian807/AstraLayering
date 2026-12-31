import type { Bbox, NodePoseForm, Vec2 } from './types.js';

type Grid = ArrayLike<number> | readonly Vec2[];
type Bounds = Readonly<Bbox>;
export interface WarpBasis { center: Vec2; dpdu: Vec2; dpdv: Vec2 }
export interface InverseWarpOptions {
  quad?: boolean;
  tolerance?: number;
  maxIterations?: number;
  /** Normalized UV used to select the nearest candidate in the requested domain. */
  initialUV?: Vec2;
  domain?: 'preferInterior' | 'interior' | 'any';
}
export const MAX_GRID_VERTICES: number;
export function assertGridCapacity(cols: number, rows: number): void;

export function buildRestLattice(bbox: Bounds, cols: number, rows: number): Float32Array;
export function warpExtrapBasis(points: Grid, cols: number, rows: number): WarpBasis;
export function warpPointUV(points: Grid, cols: number, rows: number, u: number, v: number, quad?: boolean): Vec2;
export { warpPointUV as sampleGridUV };
export function warpDivisions(forms: Iterable<Pick<NodePoseForm, 'points' | 'cols' | 'rows'>>): { cols: number; rows: number } | undefined;
export function worldWarpGrid(bbox: Bounds, quad: boolean, density: { cols: number; rows: number },
  terms: readonly [NodePoseForm, number][], project: (x: number, y: number) => Vec2): { cols: number; rows: number; points: Float64Array };
export function warpPoints(points: Grid, cols: number, rows: number, uvs: ArrayLike<number>, quad?: boolean): Float32Array;
export function accumulateBlendedWarp(
  sumP: ArrayLike<number>,
  cols: number,
  rows: number,
  uvs: ArrayLike<number>,
  quad: boolean,
  sumW: number,
  base: ArrayLike<number>,
  accum: Float64Array,
  len?: number,
): void;
export function accumulateTermWarp(
  pts: ArrayLike<number>,
  cols: number,
  rows: number,
  uvs: ArrayLike<number>,
  quad: boolean,
  weight: number,
  base: ArrayLike<number>,
  accum: Float64Array,
  len?: number,
): void;
export function accumulateBlendedWarpBbox(
  sumP: ArrayLike<number>,
  cols: number,
  rows: number,
  left: number,
  top: number,
  invW: number,
  invH: number,
  quad: boolean,
  sumW: number,
  base: ArrayLike<number>,
  accum: Float64Array,
  len: number,
): void;
export function accumulateTermWarpBbox(
  pts: ArrayLike<number>,
  cols: number,
  rows: number,
  left: number,
  top: number,
  invW: number,
  invH: number,
  quad: boolean,
  weight: number,
  base: ArrayLike<number>,
  accum: Float64Array,
  len: number,
): void;
export function evaluateWarpPoint(restBbox: Bounds, posedPoints: Grid, cols: number, rows: number, px: number, py: number, quad?: boolean): Vec2;
/** With exact enabled, requires lossless piecewise reproduction across the [0, 1]^2 lattice domain. */
export function resampleGrid(points: Grid, fromCols: number, fromRows: number, toCols: number, toRows: number, optionsOrQuad?: boolean | { quad?: boolean; exact?: boolean }): Float32Array;
/** Returns rest-canvas coordinates. Throws when the selected domain has no nonsingular root or the choice is ambiguous. */
export function inverseWarpPoint(restBbox: Bounds, posedPoints: Grid, cols: number, rows: number, worldX: number, worldY: number, options?: InverseWarpOptions): Vec2;
export function gridMinJacobian(restPoints: Grid, posedPoints: Grid, cols: number, rows: number, quad?: boolean): number;
export function gridJacobianMinimum(restPoints: Grid, posedPoints: Grid, cols: number, rows: number, quad?: boolean): {
  value: number; row: number; col: number;
};
export function checkGridSafety(restPoints: Grid, posedPoints: Grid, cols: number, rows: number, minJacobian?: number, quad?: boolean): boolean;
export function resolveRenderDensity(formsList: Iterable<NodePoseForm>, defaultCols?: number, defaultRows?: number): { cols: number; rows: number };
export function buildRegularMeshTopology(cols: number, rows: number): { uvs: Float32Array; indices: Uint32Array };
export function prepareGroupMask(mask: Bbox, anchor?: Bbox, anchorUVs?: Float32Array, texture?: Bbox):
  (points?: Float32Array | Float64Array) => ReturnType<typeof groupMaskGeometry>;
export function groupMaskGeometry(mask: Bbox, anchor?: Bbox, mesh?: { positions: Float32Array; uvs: Float32Array }):
  { positions: Float32Array; uvs: Float32Array; indices: Uint32Array };
