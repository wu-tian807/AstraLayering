import type {
  BindingAxis, DeformerTreeDocument, FormGroupDocument, GlueDef, LayerOverrideDef, NodePoseForm,
  ParameterBinding, ParameterDocument, ParameterSpec, PhysicsDocument, PhysicsGroupDef, RotationDeformerDef,
  RotationPoseForm, Vec2, StepPolicy, StepSnapshot, VTubeDocument, VTubeParameterSetting, WarpDeformerDef,
} from './types.js';
import type { validateDeformerTree, validateParameters } from './validate.js';
import type { resampleGrid } from './uv-grid.js';

type TreeOptions = Parameters<typeof validateDeformerTree>[1];
type BindingOptions = Parameters<typeof validateParameters>[1];
type SpaceOptions = { params?: Record<string, number> };
type CascadeOptions = { cascade?: boolean };

export function createWarp(tree: DeformerTreeDocument, def: WarpDeformerDef, options?: TreeOptions): DeformerTreeDocument;
export function createRotation(tree: DeformerTreeDocument, def: RotationDeformerDef, options?: TreeOptions): DeformerTreeDocument;
/** Preserves authored geometry at params. Throws REPRESENTATION if implicit rest or the
 * available lattice cannot express the required world geometry. */
export function reparent(snapshot: StepSnapshot, targetId: string, newParentId: string | null,
  options?: SpaceOptions & { preserveWorld?: boolean }): StepSnapshot;
export function removeDeformer(snapshot: StepSnapshot, deformerId: string, options?: CascadeOptions): StepSnapshot;
export function setLayerOverride(tree: DeformerTreeDocument, layerId: string, override: LayerOverrideDef,
  options?: TreeOptions): DeformerTreeDocument;
export function removeLayerOverride(tree: DeformerTreeDocument, layerId: string): DeformerTreeDocument;
export function setGlue(tree: DeformerTreeDocument, glue: GlueDef, options?: TreeOptions): DeformerTreeDocument;
export function removeGlue(snapshot: StepSnapshot, glueId: string, options?: CascadeOptions): StepSnapshot;

export function createFormGroup(id: string, poses?: FormGroupDocument['poses']): FormGroupDocument;
export function setNodePose(group: FormGroupDocument, poseName: string, nodeId: string, pose: NodePoseForm): FormGroupDocument;
export function removeNodePose(group: FormGroupDocument, poseName: string, nodeId: string): FormGroupDocument;
export function setNodePoseWorld(snapshot: StepSnapshot, formSource: string, poseName: string, nodeId: string,
  worldPose: NodePoseForm | (RotationPoseForm & Omit<NodePoseForm, 'cols' | 'rows' | 'points' | 'rotation'>), options?: SpaceOptions): StepSnapshot;
export function resampleNodePose(group: FormGroupDocument, poseName: string, nodeId: string,
  toCols: number, toRows: number, options?: Parameters<typeof resampleGrid>[5]): FormGroupDocument;

export function defineParameter(paramDoc: ParameterDocument, spec: ParameterSpec): ParameterDocument;
export function updateParameterRange(paramDoc: ParameterDocument, parameterId: string,
  patch: Partial<Omit<ParameterSpec, 'id'>>): ParameterDocument;
export function removeParameter(snapshot: StepSnapshot, parameterId: string): StepSnapshot;
export function setBinding(paramDoc: ParameterDocument, binding: ParameterBinding, options?: BindingOptions): ParameterDocument;
export function removeBinding(paramDoc: ParameterDocument, bindingId: string): ParameterDocument;
/** A subdivision that changes a discrete visibility threshold or activation interval
 * throws INTERPOLATION, keeping the original binding and group intact. */
export function insertKeyform(snapshot: StepSnapshot, bindingId: string, axisIndex: number,
  keyValue: number, options?: { posePrefix?: string }): StepSnapshot;
export function expandBindingAxis(snapshot: StepSnapshot, bindingId: string, axis: BindingAxis,
  options?: { defaultKeyIndex?: number }): StepSnapshot;
export function removeKeyform(snapshot: StepSnapshot, bindingId: string, axisIndex: number, keyIndex: number): StepSnapshot;

export function setPhysicsGroup(physicsDoc: PhysicsDocument, group: PhysicsGroupDef,
  parameterDoc?: ParameterDocument): PhysicsDocument;
export function removePhysicsGroup(physicsDoc: PhysicsDocument, groupId: string): PhysicsDocument;
export function setVTubeParameterSetting(vtubeDoc: VTubeDocument, setting: VTubeParameterSetting,
  options?: { index?: number; parameterDoc?: ParameterDocument }): VTubeDocument;
export function removeVTubeParameterSetting(vtubeDoc: VTubeDocument, index: number): VTubeDocument;

/** Changes to groups using protected inputs or outputs (including solver globals) and to
 * mappings writing protected outputs are forbidden. Independent settings and metadata are editable. */
export function assertStepPolicy(upstream: StepSnapshot, next: StepSnapshot, policy: StepPolicy): void;
/** @internal Shared with the Node persistence boundary. */
export function validateSnapshot(snapshot: StepSnapshot): StepSnapshot;
/** @internal Uses the same source lookup rules as parameter validation. */
export function resolveGroup(forms: ReadonlyMap<string, FormGroupDocument>, source: string,
  options?: { createLocal?: boolean }): FormGroupDocument;
/** @internal Compare the manifest and all referenced clips, including inherited ones. */
export function equalMotions(a: StepSnapshot, b: StepSnapshot): boolean;
/** @internal Compare the expressions manifest and all referenced exp3 docs, including inherited ones. */
export function equalExpressions(a: StepSnapshot, b: StepSnapshot): boolean;
/** @internal Structural JSON comparison independent of object key order. */
export function equalJson(a: unknown, b: unknown): boolean;


/** Parameter-resolved geometry before post-deformation Glue. */
export function rigGeometry(snapshot: StepSnapshot, params?: Record<string, number>,
  override?: { id: string; form: NodePoseForm }): {
  point(id: string, rest: Vec2): Vec2;
  pointBefore(id: string, ancestor: string, rest: Vec2): Vec2;
  parentSpace(id: string): { point(p: Vec2): Vec2; inverse(p: Vec2): Vec2; angle(p: Vec2): number; scale: number };
  deformerSpace(id: string | null): ReturnType<ReturnType<typeof rigGeometry>['parentSpace']>;
  terms(id: string): [NodePoseForm, number][];
};
