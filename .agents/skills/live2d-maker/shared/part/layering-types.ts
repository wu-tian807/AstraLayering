import type { PartProfile } from './profile.ts';
import type { PreparationReferences } from './preparation-types.ts';

export const groupStages = ['outline', 'children'] as const;
export type GroupStage = typeof groupStages[number];

export type SvgArtifact = { path: string; note?: string };
export type StepProgress<T> = {
  status: 'pending' | 'running' | 'completed' | 'failed';
  output?: T;
  message?: string;
  updatedAt?: string;
};
export type StepResult<T> =
  | { status: 'completed'; output: T }
  | { status: 'pending'; message: string };

export type GroupStageOutputs = {
  outline: SvgArtifact;
  children: { ids: string[] };
};
export type GroupProgress = { [S in GroupStage]: StepProgress<GroupStageOutputs[S]> };

// 初始层仍只识别 group；后续直属节点明确区分可递归的 group 与终止的 part。
export type GroupSeed = {
  id: string;
  kind?: 'group' | 'part';
  name?: string;
  note?: string;
  metadata?: Record<string, unknown>;
  hiddenInReference?: boolean;
  outOfParent?: boolean;
  splitReason?: string;
};
export type GroupInput = GroupSeed & { groups?: GroupInput[]; steps?: Partial<GroupProgress> };
export type GroupNode = GroupSeed & { groups: GroupNode[]; steps: GroupProgress };
export type InitialGrouping = { groups: GroupSeed[] };
export type ChildrenAnalysis = { groups: GroupSeed[]; note: string };
export type GroupsDocument = {
  version: 1;
  groups: GroupNode[];
  merge: StepProgress<SvgArtifact>;
};

export type InitialContext = { profile: PartProfile; directory: string; references: PreparationReferences };
export type OcclusionContext = InitialContext & { groups: GroupNode[]; preview: SvgArtifact };

export type SvgMergeContext = {
  directory: string;
  outputPath: string;
  groups: GroupNode[];
  parts: { groupId: string; svg: SvgArtifact }[];
};
// 合并只绘制终止叶节点，保留逻辑树，生成 preview.svg；不调用 agent。
export type SvgMerger = (context: SvgMergeContext) => Promise<StepResult<SvgArtifact>>;

export type LayeringResult = {
  status: 'pending' | 'completed';
  stoppedAt?: string;
  statePath: string;
  groupsPath: string;
  groups: GroupNode[];
  output?: string;
  occlusionPath?: string;
};
