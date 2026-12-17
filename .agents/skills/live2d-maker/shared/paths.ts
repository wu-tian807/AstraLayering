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
export const sectionIds = ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'normal-depth', 'nine-axis'] as const;
export type SectionId = typeof sectionIds[number];

export type WorkflowSectionId = SectionId | 'body-nine-axis' | 'facial-rig' | 'default-motion';
export type SectionDependency<T extends string = SectionId> = { id: T; prepared?: true };
export type WorkflowSectionNode = {
  id: WorkflowSectionId;
  dependsOn: readonly SectionDependency<WorkflowSectionId>[];
  orchestrated: boolean;
};

// Single source of truth for cross-section workflow dependencies.
// The character and clothing lanes consume the same prepared character.
export const sectionDependencies: Record<SectionId, readonly SectionDependency[]> = {
  'part-layering': [],
  'raster-layering': [{ id: 'part-layering' }],
  'clothing-part-layering': [{ id: 'part-layering', prepared: true }],
  'clothing-raster-layering': [{ id: 'clothing-part-layering' }],
  'character-assembly': [{ id: 'raster-layering' }, { id: 'clothing-raster-layering' }],
  'shadow': [{ id: 'character-assembly' }],
  'normal-depth': [{ id: 'character-assembly' }],
  'nine-axis': [{ id: 'shadow' }],
};

export const workflowGraph: readonly WorkflowSectionNode[] = [
  ...sectionIds.map(id => ({ id, dependsOn: sectionDependencies[id], orchestrated: true })),
  { id: 'body-nine-axis', dependsOn: [{ id: 'nine-axis' }], orchestrated: false },
  { id: 'facial-rig', dependsOn: [{ id: 'nine-axis' }], orchestrated: false },
  { id: 'default-motion', dependsOn: [{ id: 'facial-rig' }], orchestrated: false },
];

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
