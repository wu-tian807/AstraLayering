export type Vec2 = [number, number];
export type Color = [number, number, number];
/** Canvas edges in [left, top, right, bottom] order. */
export type Bbox = [number, number, number, number];
export type BlendMode = 'normal' | 'multiply' | 'add';
export interface ClipDef { by: string[]; invert?: boolean }

interface DeformerDef {
  id: string;
  name?: string;
  parent: string | null;
  mirror?: string;
}
export interface WarpDeformerDef extends DeformerDef {
  kind: 'warp';
  bbox: Bbox;
  /** Cell counts [columns, rows] shared by all local keys and deltas. */
  divisions: Vec2;
  quad?: boolean;
}
export interface RotationDeformerDef extends DeformerDef {
  kind: 'rotation';
  pivot: Vec2;
  baseAngle?: number;
}
export interface LayerOverrideDef {
  doubleSided?: boolean;
  textureRepeat?: boolean;
  clip?: ClipDef;
  blendMode?: BlendMode;
  mirror?: string;
  mesh?: [number, number];
}
export interface GluePairDef {
  id: string;
  uvA: Vec2;
  uvB: Vec2;
  weightA: number;
  weightB: number;
}
export interface GlueDef {
  id: string;
  meshA: string;
  meshB: string;
  intensity: number;
  pairs: GluePairDef[];
}
export type LegacyWarpDeformerDef = Omit<WarpDeformerDef, 'divisions'> & { divisions?: never };
export interface DeformerTreeDocument<P extends ParameterDocument = ObjectParameters> {
  version: 3;
  kind: 'deformer-tree';
  axis?: number;
  deformers: (RotationDeformerDef | (P extends LegacyParameters ? LegacyWarpDeformerDef : WarpDeformerDef))[];
  parents?: Record<string, string>;
  layerOverrides?: Record<string, LayerOverrideDef>;
  glues?: GlueDef[];
}

export interface RotationPoseForm {
  origin?: Vec2;
  translate?: Vec2;
  angle?: number;
  scale?: number;
  reflectX?: boolean;
  reflectY?: boolean;
}
export interface NodePoseForm {
  /** Only ArtMesh samples and legacy forms carry per-pose dimensions. */
  cols?: number;
  rows?: number;
  points?: Vec2[] | number[];
  rotation?: RotationPoseForm;
  visible?: boolean;
  opacity?: number;
  drawOrder?: number;
  multiplyColor?: Color;
  screenColor?: Color;
  glueIntensity?: number;
}
export interface FormGroupDocument {
  version: 1;
  kind: 'form-group';
  id: string;
  poses: Record<string, Record<string, NodePoseForm>>;
}
export interface ParameterSpec {
  /** Required in parameters.json v2. Legacy v1 has no parameter-level kind. */
  kind?: 'ordinary' | 'blend_shape';
  description?: string;
  id: string;
  name?: string;
  min: number;
  max: number;
  default: number;
  repeat?: boolean;
}
export interface BindingAxis {
  parameterId: string;
  keys: number[];
  interpolation?: 'linear' | 'step';
  outOfRange?: 'disable' | 'clamp';
}
export interface BlendShapeConstraint {
  parameterId: string;
  keys: number[];
  weights: number[];
}
/** Ownership is the object ID. A slot points at that object's geometry in a named pose. */
export interface KeyformGrid {
  source: string;
  axes: BindingAxis[];
  keyforms: Record<string, string>;
}
export interface BlendShape {
  source: string;
  deltas: { value: number; pose: string }[];
  constraints?: BlendShapeConstraint[];
}
export interface ObjectForms {
  grid?: KeyformGrid;
  blendShapes?: Record<string, BlendShape>;
}
export type TypedParameter = ParameterSpec & { kind: 'ordinary' | 'blend_shape' };
export interface ObjectParameters {
  version: 2;
  kind: 'parameters';
  parameters: TypedParameter[];
  /** Indexed by deformer ID, paint layer UUID or Glue ID. */
  objects: Record<string, ObjectForms>;
}

/** Legacy named groups and bindings belong only to v1 projects. */
export type ParameterBinding = KeyformGrid & { id: string } & (
  | { mode: 'primary'; constraints?: never; baseKeyIndex?: never }
  | { mode: 'blend'; constraints?: BlendShapeConstraint[]; baseKeyIndex?: number }
);
export interface LegacyParameters {
  version: 1;
  kind: 'parameters';
  parameters: ParameterSpec[];
  bindings: ParameterBinding[];
}
export type ParameterDocument = ObjectParameters | LegacyParameters;
export type LegacySnapshot = StepSnapshot<LegacyParameters>;
export type ObjectSnapshot = StepSnapshot<ObjectParameters>;

export interface PhysicsRange { minimum: number; maximum: number; default: number }
export interface PhysicsInputDef {
  param: string;
  type: 'x' | 'y' | 'angle';
  weight: number;
  reflect?: boolean;
}
export interface PhysicsVertexDef {
  position: Vec2;
  mobility: number;
  delay: number;
  acceleration: number;
  radius: number;
}
export interface PhysicsOutputDef {
  param: string;
  vertexIndex: number;
  type: 'angle';
  scale: number;
  weight: number;
  reflect?: boolean;
}
export interface PhysicsGroupDef {
  id: string;
  name?: string;
  normalization: { position: PhysicsRange; angle: PhysicsRange };
  inputs: PhysicsInputDef[];
  vertices: PhysicsVertexDef[];
  outputs: PhysicsOutputDef[];
}
export interface PhysicsDocument {
  version: 2;
  kind: 'physics3';
  fps?: number;
  gravity?: Vec2;
  wind?: Vec2;
  groups: PhysicsGroupDef[];
}
export interface VTubeParameterSetting {
  Folder?: string;
  Name?: string;
  Input: string;
  InputRangeLower: number;
  InputRangeUpper: number;
  OutputRangeLower: number;
  OutputRangeUpper: number;
  ClampInput?: boolean;
  ClampOutput?: boolean;
  UseBlinking?: boolean;
  UseBreathing?: boolean;
  OutputLive2D: string;
  Smoothing?: number;
  Minimized?: boolean;
}
export interface VTubeModelPositionMovement {
  Use: boolean;
  X: number;
  Y: number;
  Z: number;
  SmoothingX: number;
  SmoothingY: number;
  SmoothingZ: number;
}

export interface HostTransform {
  /** Normalized canvas-width shift (+x moves model screen-right, -x moves model screen-left). */
  x: number;
  /** Normalized canvas-height shift (+y moves model screen-up, -y moves model screen-down). */
  y: number;
  /** Uniform model scale around canvas center (1 = rest). */
  scale: number;
}

export interface VTubeDocument {
  [key: string]: unknown;
  Version?: string;
  Name?: string;
  ModelPositionMovement?: VTubeModelPositionMovement;
  ParameterSettings: VTubeParameterSetting[];
}

/** Native catalog entry with the canvas bounds of its drawable, when available. */
export interface KraLayerSnapshot {
  uuid: string;
  name: string;
  nodeType: string;
  parentUuid: string | null;
  order: number;
  visible: boolean;
  effectiveVisible: boolean;
  opacity: number;
  effectiveOpacity: number;
  blendMode: BlendMode | 'other';
  alphaInherit: boolean;
  alphaInheritedFrom: string[];
  bbox?: Bbox;
  /** Coverage of a group mask or masked paint projection. Canvas coordinates, null if empty, absent if unknown. */
  maskBounds?: Bbox | null;
}
export interface EvaluatedDrawable {
  groupMasks?: ReadonlyMap<string, Pick<EvaluatedDrawable, 'positions' | 'uvs' | 'indices'>>;
  opacityFades?: ReadonlyMap<number, number>;
  id: string;
  /** Optional atlas page and raw mask coverage supplied by the native Core renderer. */
  textureId?: string;
  maskOpacity?: number;
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  enabled: boolean;
  visible: boolean;
  opacity: number;
  drawOrder: number;
  multiplyColor: Color;
  screenColor: Color;
  blendMode: BlendMode;
  doubleSided: boolean;
  textureRepeat: boolean;
  clip?: ClipDef & { rawMasks?: ReadonlySet<string> };
}
export interface EvaluatedRigFrame {
  modelOpacity?: number;
  parameters: Record<string, number>;
  drawables: EvaluatedDrawable[];
}
export interface StepSnapshot<P extends ParameterDocument = ParameterDocument> {
  canvas: Vec2;
  layers: KraLayerSnapshot[];
  deformers: DeformerTreeDocument<P>;
  forms: Map<string, FormGroupDocument>;
  parameters: P;
  physics?: PhysicsDocument;
  vtube?: VTubeDocument;
  motions?: MotionDocument;
  animations?: Map<string, Motion3Document>;
  expressions?: ExpressionDocument;
  expressionDocs?: Map<string, Expression3Document>;
}

export interface Motion3Counts {
  CurveCount: number;
  TotalSegmentCount: number;
  TotalPointCount: number;
  UserDataCount: number;
  TotalUserDataSize: number;
}
export interface Motion3Meta extends Partial<Motion3Counts> {
  Duration: number;
  Fps: number;
  Loop: boolean;
  AreBeziersRestricted: boolean;
  FadeInTime?: number;
  FadeOutTime?: number;
}
export interface Motion3Curve {
  Target: 'Parameter' | 'PartOpacity' | 'Model';
  Id: string;
  FadeInTime?: number;
  FadeOutTime?: number;
  Segments: number[];
}
export interface Motion3Document {
  Version: 3;
  Meta: Motion3Meta;
  Curves: Motion3Curve[];
  UserData?: Array<{ Time: number; Value: string }>;
}
export type NormalizedMotion3Document = Motion3Document & { Meta: Motion3Meta & Motion3Counts };
export interface MotionRef {
  id: string;
  name?: string;
  source: string;
  role: 'idle' | 'trigger';
  loop?: boolean;
  fadeIn?: number;
  fadeOut?: number;
  blend?: 'override' | 'add';
}
export interface MotionDocument {
  version: 1;
  kind: 'motions';
  motions: MotionRef[];
}

export type ExpressionBlend = 'Add' | 'Overwrite' | 'Multiply';
export interface ExpressionParameter {
  Id: string;
  Value: number;
  Blend?: ExpressionBlend;
}
export interface Expression3Document {
  [key: string]: unknown;
  Type: 'Live2D Expression';
  FadeInTime?: number;
  FadeOutTime?: number;
  IsModelCustomizationExpression?: boolean;
  Parameters: ExpressionParameter[];
}
export interface ExpressionRef {
  id: string;
  name?: string;
  source: string;
  defaultActive?: boolean;
  fadeIn?: number;
  fadeOut?: number;
}
export interface ExpressionDocument {
  version: 1;
  kind: 'expressions';
  expressions: ExpressionRef[];
}
