export type PhysicsDriveKind = 'passive' | 'active' | 'mixed';

export interface PhysicsKindMeta {
  readonly short: string;
  readonly label: string;
  readonly chip: string;
}

export const PHYSICS_KIND_META: Readonly<Record<PhysicsDriveKind, PhysicsKindMeta>>;

export interface DriveGroupRef {
  id: string;
  name: string;
  kind: PhysicsDriveKind;
}

export interface DriveGroupInputInfo {
  param: string;
  kind: PhysicsDriveKind;
  sources: string[];
  triggerSources: string[];
}

export interface MotionGroupLinks {
  direct: DriveGroupRef[];
  downstream: DriveGroupRef[];
  all: DriveGroupRef[];
}

export interface DriveGraph {
  groupKinds: Map<string, PhysicsDriveKind>;
  kindOfGroup(id: string): PhysicsDriveKind;
  inputsOfGroup(id: string): DriveGroupInputInfo[];
  groupsOfMotion(id: string): MotionGroupLinks;
  groupsForParams(params: readonly string[]): MotionGroupLinks;
  groupById: Map<string, unknown>;
  counts(): { all: number; passive: number; active: number; mixed: number };
}

interface DriveParameter {
  param: string;
  weight?: number;
}

export function buildDriveGraph(input?: {
  motions?: { motions?: Array<{ id: string; name?: string; role: string; source: string }> } | null;
  animations?: Map<string, { Curves?: Array<{ Target: string; Id: string }> }> | Record<string, { Curves?: Array<{ Target: string; Id: string }> }> | null;
  physics?: { groups?: Array<{ id: string; name?: string; inputs?: DriveParameter[]; outputs?: DriveParameter[] }> } | null;
}): DriveGraph;
