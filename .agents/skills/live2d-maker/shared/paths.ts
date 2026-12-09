import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const workflowsDirectory = fileURLToPath(new URL('../', import.meta.url));
// The repository marker is specific to this application, not an arbitrary enclosing Git repo.
export function defaultRunsDirectory(skill: string): string {
  const repository = resolve(skill, '../../..');
  return existsSync(join(repository, 'web/server.ts')) && existsSync(join(repository, 'pnpm-workspace.yaml'))
    ? join(repository, '.run') : resolve(skill, '../.run');
}
export const runsDirectory = defaultRunsDirectory(workflowsDirectory);

export function resolveRunsDirectory(dir = runsDirectory): string {
  if (!isAbsolute(dir)) throw new Error('--dir 必须是运行根目录的绝对路径。');
  return resolve(dir);
}
export type WorkflowDependency = { id: WorkflowSectionId; prepared?: true };
export type WorkflowSectionSpec = {
  readonly dependsOn: readonly WorkflowDependency[];
  readonly orchestrated: boolean;
  readonly primaryArtwork?: boolean;
};

// Single source of truth for workflow topology, orchestrator scheduling, and
// KRA lineage. In-progress pipelines live here with `orchestrated: false` until
// they join the default orchestrator run.
export const workflowGraph = {
  'part-layering': { dependsOn: [], orchestrated: true },
  'raster-layering': { dependsOn: [{ id: 'part-layering' }], orchestrated: true },
  'clothing-part-layering': { dependsOn: [{ id: 'part-layering', prepared: true }], orchestrated: true },
  'clothing-raster-layering': { dependsOn: [{ id: 'clothing-part-layering' }], orchestrated: true, primaryArtwork: false },
  'character-assembly': { dependsOn: [{ id: 'raster-layering' }, { id: 'clothing-raster-layering' }], orchestrated: true },
  'shadow': { dependsOn: [{ id: 'character-assembly' }], orchestrated: true },
  'normal-depth': { dependsOn: [{ id: 'character-assembly' }], orchestrated: true, primaryArtwork: false },
  'nine-axis': { dependsOn: [{ id: 'shadow' }], orchestrated: true },
  'body-nine-axis': { dependsOn: [{ id: 'nine-axis' }], orchestrated: false },
} as const;

export type WorkflowSectionId = keyof typeof workflowGraph;
export const workflowSectionIds = Object.keys(workflowGraph) as readonly WorkflowSectionId[];
export const sectionIds = [
  'part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering',
  'character-assembly', 'shadow', 'normal-depth', 'nine-axis',
] as const satisfies readonly {
  [K in WorkflowSectionId]: (typeof workflowGraph)[K]['orchestrated'] extends true ? K : never;
}[WorkflowSectionId][];
export type SectionId = typeof sectionIds[number];

export type SectionDependency = { id: SectionId; prepared?: true };
export const sectionDependencies = Object.fromEntries(
  sectionIds.map(id => [id, workflowGraph[id].dependsOn as readonly SectionDependency[]]),
) as unknown as Record<SectionId, readonly SectionDependency[]>;

export function taskDirectory(name: string, root = runsDirectory): string {
  if (!name || name === '.' || name === '..' || /[\\/:]/.test(name)) throw new Error('--name 必须是单个目录名。');
  if (name === '.runtime') throw new Error('--name 不能使用共享运行环境保留目录 .runtime。');
  const directory = resolve(resolveRunsDirectory(root), name);
  const skill = resolve(workflowsDirectory);
  if (directory === skill || directory.startsWith(skill + sep)) throw new Error('任务目录必须位于 live2d-maker skill 之外；请更换 --name 或 --dir。');
  return directory;
}

export function sectionDirectory(name: string, section: SectionId, root = runsDirectory): string {
  // The part entrypoints historically accept any single directory name. Keep
  // raster's stricter startup rule local to those sections when sharing paths.
  if ((section === 'raster-layering' || section === 'clothing-raster-layering' || section === 'character-assembly' || section === 'shadow' || section === 'normal-depth')
    && !/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,127}$/u.test(name)) {
    throw new Error('--name 必须是单个任务名，以字母或数字开头，只含字母、数字、点、下划线或短横线（最多 128 字符）。');
  }
  return join(taskDirectory(name, root), section);
}

// All user-supplied input paths use the named task as their base, regardless of cwd.
export function resolveInput(name: string, path: string, root = runsDirectory): string {
  return isAbsolute(path) ? resolve(path) : resolve(taskDirectory(name, root), path);
}
