import type { BlendShape, BindingAxis, FormGroupDocument, KeyformGrid, ObjectForms, ObjectParameters, ParameterDocument, ParameterSpec, PhysicsDocument, PhysicsInputDef, StepSnapshot, VTubeModelPositionMovement, VTubeParameterSetting } from './types.js';

export function blendAxis(parameterId: string, shape: BlendShape): BindingAxis;
export function objectAxes(object: ObjectForms): IterableIterator<BindingAxis>;
export function gridEntries(snapshot: Pick<StepSnapshot, 'parameters' | 'forms'>): IterableIterator<[string, KeyformGrid]>;
export function keyedTargets(snapshot: Pick<StepSnapshot, 'parameters' | 'forms'>): Set<string>;
export function objectTables(object: ObjectForms): IterableIterator<KeyformGrid | BlendShape>;
export function poseNames(table: KeyformGrid | BlendShape): string[];
export function formTables(doc: ParameterDocument): IterableIterator<KeyformGrid | BlendShape>;
export function findFormGroup(forms: ReadonlyMap<string, FormGroupDocument>, source: string): FormGroupDocument | null | undefined;
export function formSources(doc: ParameterDocument): Set<string>;
export const facialParameterSpecs: readonly (ParameterSpec & { name: string })[];
export const BREATH_PARAM_SPEC: ParameterSpec & { name: string };
export const FACE_PARAM_GROUPS: { id: string; label: string; ids: string[] }[];
export const FACE_PARAM_IDS: ReadonlySet<string>;
export const POSE_AXIS_IDS: ReadonlySet<string>;
export function requireAuthoringParameters(doc: unknown): void;
export function appendParameters(doc: ObjectParameters, specs: readonly ParameterSpec[]): ObjectParameters;
export const STANDARD_PARAM_IDS: ReadonlySet<string>;
interface PoseAxis { id: string; label: string; description: string }
export const POSE_AXES: {
  head: Record<'X' | 'Y' | 'Z', PoseAxis>;
  body: Record<'X' | 'Y' | 'Z', PoseAxis>;
  position: { PosX: PoseAxis; PosZ: PoseAxis };
};
export type ParameterGroup = 'face' | 'head' | 'body' | 'position' | 'other';
export function standardParameterIds(group?: ParameterGroup | 'vtube'): Partial<Record<ParameterGroup, string[]>>;
export const PARAMETER_GROUPS: Record<ParameterGroup | 'vtube', string>;
export function parameterDescription(spec: ParameterSpec): string | undefined;
export interface CatalogEntry {
  description?: string;
  spec: ParameterSpec;
  grids: Map<string, KeyformGrid>;
  axes: BindingAxis[];
  keys: Map<number, string[]>;
  group: ParameterGroup;
  driver?: string;
  role?: string;
  reason?: '物理输出';
  physicsInput?: PhysicsInputDef['type'];
  mappings: VTubeParameterSetting[];
}
interface CatalogGroup { key: ParameterGroup; label: string; items: CatalogEntry[] }
export function clampParameter(spec: ParameterSpec, value: number): number;
export function physicsOutputIds(physics?: PhysicsDocument): Set<string>;
export function buildParameterCatalog(snapshot: Pick<StepSnapshot, 'parameters' | 'physics' | 'vtube'>): {
  groups: CatalogGroup[];
  views: Record<'inputs' | 'outputs' | 'all', { label: string; groups: CatalogGroup[]; count: number }>;
  byId: Map<string, CatalogEntry>;
  inputs: CatalogEntry[];
  outputs: Set<string>;
  settings: VTubeParameterSetting[];
  signals: Map<string, VTubeParameterSetting[]>;
  inactive: { input: string; target: string; reason: string }[];
  positionMovement: VTubeModelPositionMovement;
};
