export type ProgressStatus = 'unrecorded' | 'pending' | 'running' | 'throttled' | 'available' | 'done' | 'failed' | 'interrupted' | 'saving' | 'unconfirmed';
export type GroupPhase = 'outline' | 'children';
export interface ProgressGroup {
  webPhases?: Partial<Record<GroupPhase, string>>;
  webDetails?: Partial<Record<GroupPhase, string>>;
  groups?: ProgressGroup[];
}
export interface Artifact {
  path: string;
  label: string;
  kind: 'image' | 'file' | 'video';
}
export interface ProgressStep {
  id: string;
  title: string;
  status: string;
  children: ProgressStep[];
  note: string;
  childrenMode?: 'alternative' | 'parallel';
  processDirectory?: string;
}
export const groupPhases: [GroupPhase, string][];
export const statusNames: Record<ProgressStatus, string>;
export function displayStatus(status?: string, hasArtifacts?: boolean): ProgressStatus;
export function statusLabel(status?: string): string;
export function groupSummary(group: ProgressGroup): { status: ProgressStatus; text: string };
export function groupPreviewArtifacts(group: ProgressGroup, phaseFiles: Record<GroupPhase, Artifact[]>,
  files: Set<string>, versions?: Record<string, string>): Artifact[];
export function groupStagePreviewArtifacts(phase: GroupPhase, phaseFiles: Record<GroupPhase, Artifact[]>,
  files: Set<string>, versions?: Record<string, string>): Artifact[];
export function groupStageNodes(group: ProgressGroup): { id: GroupPhase; title: string; status: string; detail: string }[];
export function groupLayers<T extends { groups?: T[] }>(groups: T[]): T[][];
export function groupArtifacts(section: string, group: { id: string }, depth?: number): Record<GroupPhase, Artifact[]>;
export interface ArtifactGroup { id: string; groups?: ArtifactGroup[] }
export function replacementGroupDraft(path: string, section: string, groups: ArtifactGroup[],
  files: Set<string>, versions?: Record<string, string>): Artifact | null | undefined;
export const sectionSteps: ProgressStep[][];
export const nativeBodySteps: ProgressStep[];
export const stepArtifacts: Record<string, Artifact[]>[];
export function publishedSvg(path: string, files: ReadonlySet<string>): Artifact | undefined;

export function workflowSectionHasProducts(id: string, files: ReadonlySet<string>, versions?: Record<string, string>): boolean;
export function workflowView(models: readonly { id: string; name: string; steps: readonly string[]; output: string }[], sections: readonly string[]): {
  stages: { id: string; name: string }[];
  stepTemplates: ProgressStep[][];
  stepArtifacts: Record<string, Artifact[]>[];
  mergeStages: number[];
  liveRoute: string[];
  workflowSectionVisible(id: string,
    run: { from: string; to: string; live?: boolean; normalDepth?: boolean; clothingMode?: 'auto' | 'off' } | undefined, observed: boolean): boolean;
};
