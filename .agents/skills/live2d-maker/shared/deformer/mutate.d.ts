import type {
  Bbox, BindingAxis, DeformerTreeDocument, FormGroupDocument, GlueDef, LayerOverrideDef, NodePoseForm,
  KeyformGrid, ObjectParameters, ObjectSnapshot, ParameterSpec, PhysicsDocument, PhysicsGroupDef, RotationDeformerDef,
  RotationPoseForm, Vec2, StepSnapshot, VTubeDocument, VTubeParameterSetting, WarpDeformerDef,
} from './types.js';
import type { validateDeformerTree } from './validate.js';
import type { resampleGrid } from './uv-grid.js';

type TreeOptions = Parameters<typeof validateDeformerTree>[1];
type SpaceOptions = { params?: Record<string, number> };
type CascadeOptions = { cascade?: boolean };

export function createWarp(tree: DeformerTreeDocument, def: WarpDeformerDef, options?: TreeOptions): DeformerTreeDocument;
export function createRotation(tree: DeformerTreeDocument, def: RotationDeformerDef, options?: TreeOptions): DeformerTreeDocument;
/** Preserves authored geometry at params. Throws REPRESENTATION if implicit rest or the
 * available lattice cannot express the required world geometry. */
export function reparent(snapshot: ObjectSnapshot, targetId: string, newParentId: string | null,
  options?: SpaceOptions & { preserveWorld?: boolean }): ObjectSnapshot;
export function removeDeformer(snapshot: ObjectSnapshot, deformerId: string, options?: CascadeOptions): ObjectSnapshot;
export function setLayerOverride(tree: DeformerTreeDocument, layerId: string, override: LayerOverrideDef,
  options?: TreeOptions): DeformerTreeDocument;
export function removeLayerOverride(tree: DeformerTreeDocument, layerId: string): DeformerTreeDocument;
export function setGlue(tree: DeformerTreeDocument, glue: GlueDef, options?: TreeOptions): DeformerTreeDocument;
export function removeGlue(snapshot: ObjectSnapshot, glueId: string, options?: CascadeOptions): ObjectSnapshot;

export function createFormGroup(id: string, poses?: FormGroupDocument['poses']): FormGroupDocument;
export function setNodePose(group: FormGroupDocument, poseName: string, nodeId: string, pose: NodePoseForm): FormGroupDocument;
export function removeNodePose(group: FormGroupDocument, poseName: string, nodeId: string): FormGroupDocument;
export function setNodePoseWorld(snapshot: ObjectSnapshot, formSource: string, poseName: string, nodeId: string,
  worldPose: NodePoseForm | (RotationPoseForm & Omit<NodePoseForm, 'cols' | 'rows' | 'points' | 'rotation'>), options?: SpaceOptions): ObjectSnapshot;
type LatticeSize = Pick<NodePoseForm, 'cols' | 'rows'>;
export function editLattice(snapshot: ObjectSnapshot, id: string, previous?: NodePoseForm, requested?: LatticeSize):
  { bbox: Bbox; quad: boolean; cols: number; rows: number; size: LatticeSize; points?: NodePoseForm['points'] };
export function resampleNodePose(group: FormGroupDocument, poseName: string, nodeId: string,
  toCols: number, toRows: number, options?: Parameters<typeof resampleGrid>[5]): FormGroupDocument;

export function defineParameter(paramDoc: ObjectParameters, spec: ParameterSpec): ObjectParameters;
export function updateParameterRange(paramDoc: ObjectParameters, parameterId: string,
  patch: Partial<Omit<ParameterSpec, 'id'>>): ObjectParameters;
export function removeParameter(snapshot: ObjectSnapshot, parameterId: string): ObjectSnapshot;
export function setPhysicsGroup(physicsDoc: PhysicsDocument, group: PhysicsGroupDef,
  parameterDoc?: ObjectParameters): PhysicsDocument;
export function removePhysicsGroup(physicsDoc: PhysicsDocument, groupId: string): PhysicsDocument;
export function setVTubeParameterSetting(vtubeDoc: VTubeDocument, setting: VTubeParameterSetting,
  options?: { index?: number; parameterDoc?: ObjectParameters }): VTubeDocument;
export function removeVTubeParameterSetting(vtubeDoc: VTubeDocument, index: number): VTubeDocument;

/** @internal Uses the same source lookup rules as parameter validation. */
export function resolveGroup(forms: ReadonlyMap<string, FormGroupDocument>, source: string,
  options?: { createLocal?: boolean }): FormGroupDocument;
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
export function insertion(axis: BindingAxis, keyValue: number, spec: ParameterSpec):
  { index: number; lo: number; hi: number; t: number; keys: number[] };
export function insertSlice(grid: KeyformGrid, axisIndex: number, atKey: ReturnType<typeof insertion>,
  synthesize: (left: string, right: string) => string): Pick<KeyformGrid, 'axes' | 'keyforms'>;
export function removeSlice(grid: KeyformGrid, axisIndex: number, keyIndex: number): Pick<KeyformGrid, 'axes' | 'keyforms'>;
export function interpolatePose(snapshot: StepSnapshot, id: string, left: NodePoseForm, right: NodePoseForm, t: number,
  meshDensity: ReturnType<typeof densityLookup>): NodePoseForm;
export function densityLookup(snapshot: StepSnapshot): (node: string) => { cols: number; rows: number };
export function combineLocalGeometry(snapshot: StepSnapshot, id: string, a: NodePoseForm, b: NodePoseForm, rest: NodePoseForm,
  meshDensity?: ReturnType<typeof densityLookup>): NodePoseForm;
