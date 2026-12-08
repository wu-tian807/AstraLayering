import type { BodyNineAxis, BodyWarpGrid } from '../shared/body-nine-axis-model.js';

export type BodyFormField = 'keyforms' | 'keyformsY' | 'keyformsZ' | 'keyformsLean' | 'keyformsXY' | 'keyformsXZ' | 'keyformsYZ';
export function bodyFormKey(x?: number, y?: number, z?: number, lean?: number): [BodyFormField, string];
export function initializeBodyKeyforms(node: BodyWarpGrid, poses: readonly (readonly [number, number, number, number?])[]): void;
export function initializeBodyEditKeyform(doc: BodyNineAxis, node: BodyWarpGrid, x?: number, y?: number, z?: number, lean?: number): [BodyFormField, string];
export function editBodyNineAxis(
  doc: BodyNineAxis,
  operations: any[],
  checkMirror?: (doc: BodyNineAxis, target: BodyWarpGrid, source: BodyWarpGrid, x: number, y: number, z: number, lean: number) => void,
): BodyNineAxis;
