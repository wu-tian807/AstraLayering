import type { BodyNineAxis, BodyGuides } from './body-nine-axis-model.js';
import type { Point } from './nine-axis-model.js';

export type BodyRigRegion = 'upper_body' | 'pelvis' | 'legs' | 'leg_left' | 'leg_right' | 'arm_left' | 'arm_right' | 'skirt' | 'neck' | 'head_mount';
export type BodyRigBinding = { region: BodyRigRegion; depth?: 'front' | 'mid' | 'back' | number };
export type BodyRigBindingOptions = { attachments?: ReadonlyMap<string, readonly string[]> | Record<string, readonly string[]> };
export type BodyRigSide = 'left' | 'right';
export type BodyRigLeg = { hip: Point; knee: Point; ankle: Point; contact: Point; kneeBendSign?: -1 | 1; softness?: number };
export type BodyRig = {
  framing: BodyGuides['framing'];
  pelvis: Point;
  chest: Point;
  neckBase: Point;
  headPivot: Point;
  legs?: Record<BodyRigSide, BodyRigLeg>;
  arms?: Partial<Record<BodyRigSide, { shoulder: Point; elbow: Point; wrist: Point }>>;
  assignments?: Record<string, BodyRigBinding>;
};
export type BodyYPose = { pelvisDrop: number; upperPitch?: number; shoulderShift?: number; footLock?: 'both' | BodyRigSide | 'none'; skirtFollow?: number };
export type BodyYPoses = Partial<Record<'down' | 'up', BodyYPose>>;
export type BodyYDiagnostic = {
  clamped: boolean;
  factor: number;
  limitReason: string | null;
  legs?: Record<BodyRigSide, { hipDeg: number; kneeDeg: number; ankleDeg: number; anchorErrorPx: number; locked: boolean }>;
  anchorErrorPx: number;
  minJacobian: number;
  legClearancePx: number | null;
};
export type BodyRigDiagnostics = { y: Partial<Record<'down' | 'up', BodyYDiagnostic>> };
export const BODY_Y_KEYS: readonly number[];
export const MIN_BODY_JACOBIAN: number;
export function validateBodyRig(input: unknown, doc?: BodyNineAxis): BodyRig;
export function guessBodyRig(doc: BodyNineAxis): BodyRig;
export function bodyRigBindings(doc: BodyNineAxis, rig?: BodyRig, options?: BodyRigBindingOptions): Record<string, BodyRigBinding | null>;
export function validateBodyYPose(pose: unknown, framing: BodyRig['framing']): Required<BodyYPose>;
export function solveBodyY(source: BodyNineAxis, rig: BodyRig, poses: BodyYPoses, options?: BodyRigBindingOptions): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyYPoses; diagnostics: BodyRigDiagnostics;
};
export function bodyRigPose(rig: BodyRig, poses: BodyYPoses | undefined, diagnostics: BodyRigDiagnostics | undefined, y: number): {
  pelvis: Point; chest: Point; neckBase: Point; headPivot: Point;
  legs?: Record<BodyRigSide, Pick<BodyRigLeg, 'hip' | 'knee' | 'ankle' | 'contact'> & { locked: boolean }>;
};
