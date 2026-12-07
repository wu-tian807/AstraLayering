import type { BodyHeadCoupling, BodyNineAxis, BodyGuides } from './body-nine-axis-model.js';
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
export type BodyKneeStyle = 'inward' | 'straight' | 'outward';
export type BodyYPose = {
  pelvisDrop: number; upperPitch?: number; shoulderShift?: number;
  footLock?: 'both' | BodyRigSide | 'none'; skirtFollow?: number;
  kneeStyle?: BodyKneeStyle; kneeBend?: number;
  headDropPx?: number; armLiftDeg?: number; skirtFlare?: number; muscleFlow?: number;
};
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
export type BodyXPlan = { deformationStyle: 'c_sway' | 's_curve' | 'upright'; binding: { x: 'forward' | 'reverse' } };
export type BodyXPose = {
  chestTurnDeg: number; pelvisTurnDeg: number; torsoShiftX: number; parallaxScale: number;
  perspective: number; verticalPerspective: number; armSwingDeg: number;
  skirtFollow: number; skirtSweep: number; footLock: NonNullable<BodyYPose['footLock']>;
};
export type BodyXDirection = 'neg' | 'pos';
export type BodyXInputs = Partial<BodyXPose> & Partial<Record<BodyXDirection, Partial<BodyXPose>>>;
export type BodyXPoses = Record<BodyXDirection, BodyXPose>;
export type BodyXDiagnostics = { x: Record<BodyXDirection, BodyYDiagnostic> };
export type BodyZPlan = { deformationStyle: BodyXPlan['deformationStyle']; binding: { z: 'forward' | 'reverse' } };
export type BodyZPose = {
  chestTiltDeg: number; pelvisTiltDeg: number; pelvisShiftX: number; neckTiltDeg: number;
  armGravity: number; skirtFollow: number; footLock: NonNullable<BodyYPose['footLock']>;
};
export type BodyZInputs = Partial<BodyZPose> & Partial<Record<BodyXDirection, Partial<BodyZPose>>>;
export type BodyZPoses = Record<BodyXDirection, BodyZPose>;
export type BodyZDiagnostics = { z: Record<BodyXDirection, BodyYDiagnostic & { headMountTiltDeg: number }> };
export type BodyLeanPose = {
  headScale: number; headDropPx: number; chestScale: number; pelvisScale: number;
  torsoCompress: number; pelvisDrop: number; depthParallax: number;
  armSpreadDeg: number; skirtFollow: number; skirtFlare: number; footLock: NonNullable<BodyYPose['footLock']>;
};
export type BodyLeanInputs = Partial<BodyLeanPose> & Partial<Record<BodyXDirection, Partial<BodyLeanPose>>>;
export type BodyLeanPoses = Record<BodyXDirection, BodyLeanPose>;
export type HeadProportionInput = { headHeightPx?: number; crownTopY?: number };
export type BodyProportionMetrics = {
  framing: BodyRig['framing']; torsoSpanPx: number; neckSpanPx: number;
  headHeightPx: number; headHeightSource: 'head_model' | 'rig_estimate';
  headBodyRatio: number | null; torsoToHeadRatio: number; slenderness: number;
};
export type BodyLeanDiagnostics = {
  lean: Record<BodyXDirection, BodyYDiagnostic & {
    headMountScale: number; headMountDropPx: number;
    headToChestScaleRatio?: number; headToPelvisScaleRatio?: number; torsoAspectRatio?: number;
  }>;
};
export const BODY_X_KEYS: readonly number[];
export const BODY_Y_KEYS: readonly number[];
export const BODY_Z_KEYS: readonly number[];
export const BODY_LEAN_KEYS: readonly number[];
export const MIN_BODY_JACOBIAN: number;
export function validateBodyRig(input: unknown, doc?: BodyNineAxis): BodyRig;
export function guessBodyRig(doc: BodyNineAxis): BodyRig;
export function bodyRigBindings(doc: BodyNineAxis, rig?: BodyRig, options?: BodyRigBindingOptions): Record<string, BodyRigBinding | null>;
export function suggestBodyY(rig: BodyRig, headMetrics?: HeadProportionInput): { down: Required<BodyYPose>; up: Required<BodyYPose> };
export function validateBodyYPose(pose: unknown, framing: BodyRig['framing']): Required<BodyYPose>;
export function persistBodyHeadCoupling(doc: BodyNineAxis, axis: 'x' | 'y' | 'z', requested?: BodyHeadCoupling): void;
export function solveBodyY(source: BodyNineAxis, rig: BodyRig, poses: BodyYPoses, options?: BodyRigBindingOptions): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyYPoses; diagnostics: BodyRigDiagnostics;
};
export function suggestBodyX(rig: BodyRig, plan: BodyXPlan): BodyXPose;
export function validateBodyXPose(input: unknown, framing: BodyRig['framing'], defaults?: Partial<BodyXPose>): BodyXPose;
export function solveBodyX(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses }, plan: BodyXPlan, inputs: BodyXInputs,
  options?: BodyRigBindingOptions & { headCoupling?: BodyHeadCoupling }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyXPoses; diagnostics: BodyXDiagnostics;
};
export function suggestBodyZ(rig: BodyRig, plan: BodyZPlan): BodyZPose;
export function validateBodyZPose(input: unknown, framing: BodyRig['framing'], defaults?: Partial<BodyZPose>): BodyZPose;
export function solveBodyZ(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses }, plan: BodyZPlan, inputs: BodyZInputs,
  options?: BodyRigBindingOptions & { headCoupling?: BodyHeadCoupling }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyZPoses; diagnostics: BodyZDiagnostics;
};
export function bodyProportionMetrics(rig: BodyRig, headMetrics?: HeadProportionInput): BodyProportionMetrics;
export function suggestBodyLean(rig: BodyRig & { solveY?: BodyYPoses }, headMetrics?: HeadProportionInput): BodyLeanPoses;
export function validateBodyLeanPose(input: unknown, framing: BodyRig['framing'], defaults?: Partial<BodyLeanPose>): BodyLeanPose;
export function solveBodyLean(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses }, inputs: BodyLeanInputs,
  options?: BodyRigBindingOptions & { headMetrics?: HeadProportionInput }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyLeanPoses; diagnostics: BodyLeanDiagnostics;
};
export function bodyRigPose(rig: BodyRig, poses: BodyYPoses | undefined, diagnostics: BodyRigDiagnostics | undefined, y: number,
  xState?: { value: number; poses: BodyXPoses; plan: BodyXPlan; diagnostics?: BodyXDiagnostics },
  zState?: { value: number; poses: BodyZPoses; plan: BodyZPlan; diagnostics?: BodyZDiagnostics },
  leanState?: { value: number; poses: BodyLeanPoses; diagnostics?: BodyLeanDiagnostics }): {
  pelvis: Point; chest: Point; neckBase: Point; headPivot: Point;
  legs?: Record<BodyRigSide, Pick<BodyRigLeg, 'hip' | 'knee' | 'ankle' | 'contact'> & { locked: boolean }>;
};
