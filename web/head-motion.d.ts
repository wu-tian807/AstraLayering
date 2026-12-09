export type HeadPoint = { x: number; y: number };
export type HeadAxes = { x: { min: number; max: number }; y: { min: number; max: number }; plane: boolean };
export function headSideLimit(y: number): number;
export function headPointerPosition(x: number, y: number, width: number, height: number): HeadPoint;
export function constrainHeadPoint(point: HeadPoint): HeadPoint;
export function followHeadPointer(pointer: HeadPoint, current: HeadPoint, previous?: HeadPoint | null): HeadPoint;
export function headPreviewAngles(point: HeadPoint, axes: HeadAxes): HeadPoint;
export function normalizedAngles(axes: HeadAxes, x: number, y: number): HeadPoint;
export function followElapsedMs(now: number, previous?: number): number;
export function followLagMs(lagMs: number): number;
export function pointerAngles(pointer: HeadPoint, axes: HeadAxes): HeadPoint;
export function projectNineAxisAngles(axes: HeadAxes, x: number, y: number, preferredAxis?: 'x' | 'y'): HeadPoint | null;
export class HeadPoseState {
  basePose: HeadPoint & { z: number };
  pose: HeadPoint & { z: number };
  pointerXY: HeadPoint;
  reset(): void;
  combined(axes: HeadAxes, pointer?: HeadPoint): HeadPoint;
  constrain(axes: HeadAxes, roll: number): void;
}
