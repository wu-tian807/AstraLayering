import type { BodyHeadCoupling, BodyNineAxis, BodyYDynamics, ResolvedBodyYDynamics } from '../../shared/body-nine-axis-model.js';
import type {
  BodyKneeInwardPose, BodyLeanDiagnostics, BodyLeanInputs, BodyLeanPose, BodyLeanPoses,
  BodyRig, BodyRigBinding, BodyRigBindingOptions, BodyRigDiagnostics, BodyRigLeg, BodyRigRegion, BodyRigSide,
  BodyXDiagnostics, BodyXDirection, BodyXInputs, BodyXPlan, BodyXPose, BodyXPoses,
  BodyYDiagnostic, BodyYPose, BodyYPoses,
  BodyZDiagnostics, BodyZInputs, BodyZPlan, BodyZPose, BodyZPoses,
} from '../../shared/body-pose/index.js';

export type {
  BodyKneeInwardPose, BodyLeanDiagnostics, BodyLeanInputs, BodyLeanPose, BodyLeanPoses,
  BodyRig, BodyRigBinding, BodyRigBindingOptions, BodyRigDiagnostics, BodyRigLeg, BodyRigRegion, BodyRigSide,
  BodyXDiagnostics, BodyXDirection, BodyXInputs, BodyXPlan, BodyXPose, BodyXPoses,
  BodyYDiagnostic, BodyYPose, BodyYPoses,
  BodyZDiagnostics, BodyZInputs, BodyZPlan, BodyZPose, BodyZPoses,
};

export {
  BODY_KNEE_INWARD_KEYS, BODY_LEAN_KEYS, BODY_X_KEYS, BODY_Y_KEYS, BODY_Z_KEYS, MIN_BODY_JACOBIAN,
  bodyRigPose, validateBodyKneeInwardPose, validateBodyLeanPose, validateBodyXPose, validateBodyYPose, validateBodyZPose,
} from '../../shared/body-pose/index.js';

export type HeadProportionInput = { headHeightPx?: number; crownTopY?: number };
export type BodyProportionMetrics = {
  framing: BodyRig['framing']; torsoSpanPx: number; neckSpanPx: number;
  headHeightPx: number; headHeightSource: 'head_model' | 'rig_estimate';
  headBodyRatio: number | null; torsoToHeadRatio: number; slenderness: number;
};

export function validateBodyRig(input: unknown, doc?: BodyNineAxis): BodyRig;
export function guessBodyRig(doc: BodyNineAxis): BodyRig;
export function bodyRigBindings(doc: BodyNineAxis, rig?: BodyRig, options?: BodyRigBindingOptions): Record<string, BodyRigBinding | null>;
export function bodyProportionMetrics(rig: BodyRig, headMetrics?: HeadProportionInput): BodyProportionMetrics;
export function persistBodyHeadCoupling(doc: BodyNineAxis, axis: 'x' | 'y' | 'z', requested?: BodyHeadCoupling): void;

export type BodyYSolveInputs = BodyYPoses & {
  kneeInward?: BodyKneeInwardPose;
  yDynamics?: BodyYDynamics;
};
export function suggestBodyY(rig: BodyRig, headMetrics?: HeadProportionInput): {
  down: Required<BodyYPose>;
  up: Required<BodyYPose>;
  kneeInward?: Required<BodyKneeInwardPose>;
  yDynamics: ResolvedBodyYDynamics;
};
export function solveBodyY(source: BodyNineAxis, rig: BodyRig, inputs: BodyYSolveInputs, options?: BodyRigBindingOptions): {
  doc: BodyNineAxis;
  rig: BodyRig;
  poses: BodyYPoses;
  kneeInward?: Required<BodyKneeInwardPose>;
  yDynamics: ResolvedBodyYDynamics;
  diagnostics: BodyRigDiagnostics;
};

export function suggestBodyX(rig: BodyRig, plan: BodyXPlan): BodyXPose;
export function solveBodyX(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses }, plan: BodyXPlan, inputs: BodyXInputs,
  options?: BodyRigBindingOptions & { headCoupling?: BodyHeadCoupling }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyXPoses; diagnostics: BodyXDiagnostics;
};

export function suggestBodyZ(rig: BodyRig, plan: BodyZPlan): BodyZPose;
export function solveBodyZ(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses }, plan: BodyZPlan, inputs: BodyZInputs,
  options?: BodyRigBindingOptions & { headCoupling?: BodyHeadCoupling }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyZPoses; diagnostics: BodyZDiagnostics;
};

export function suggestBodyLean(rig: BodyRig & { solveY?: BodyYPoses }, headMetrics?: HeadProportionInput): BodyLeanPoses;
export function solveBodyLean(source: BodyNineAxis, rig: BodyRig & { solveY?: BodyYPoses; diagnostics?: BodyRigDiagnostics }, inputs: BodyLeanInputs,
  options?: BodyRigBindingOptions & { headMetrics?: HeadProportionInput }): {
  doc: BodyNineAxis; rig: BodyRig; poses: BodyLeanPoses; diagnostics: BodyLeanDiagnostics;
};
