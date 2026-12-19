import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { stepPattern } from '../shared/step-paths.js';
import { registeredSectionIds, workflowGraph } from '../shared/workflow-graph.ts';
import type { TaskRun } from './state.ts';

export const runVersion = 2;
export class LayoutError extends Error {}

// Only portable step identities may leave the task. Depth is the only occurrence key.
export function portableStep(key: string) {
  if (typeof key !== 'string') return false;
  const [section, step, depth, ...extra] = key.split('/');
  return (registeredSectionIds as readonly string[]).includes(section) && stepPattern.test(step)
    && !extra.length && (depth === undefined || /^depth\d+$/.test(depth));
}

export function archivedSteps(run: TaskRun): string[] {
  if (!run.archive) return [];
  const keys = Array.isArray(run.completedSteps) ? run.completedSteps
    : Object.entries(run.delivered ?? {}).filter(([, files]) => Array.isArray(files)).map(([key]) => key);
  return [...new Set(keys.filter(portableStep))].sort();
}

// Check the envelope before taking a lock, starting a worker or applying a
// recovery action. A missing file is normal during creation, an old one is not.
export async function requireCurrentLayout(directory: string): Promise<TaskRun | undefined> {
  const file = join(directory, 'run.json');
  const info = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return;
  if (!info.isFile()) throw new LayoutError('任务记录必须是普通文件：' + file);
  const run = JSON.parse(await readFile(file, 'utf8'));
  if (run?.version !== runVersion) {
    throw new LayoutError(`任务格式不兼容（需要版本 ${runVersion}）。已保留原目录，请使用新任务名：${directory}`);
  }
  return run;
}

// A standalone run of a previous release could have steps but no run.json.
// Never initialize a repository or write a lock over such a task.
export async function checkNewDirectory(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  for (const entry of entries) {
    if (!workflowGraph.some(section => section.id === entry.name)) continue;
    if (entry.isDirectory()) {
      const children = await readdir(join(directory, entry.name));
      if (!children.some(name => /^step\d\d(?:_|$)/.test(name) || name === 'references' || name === 'agents')) continue;
    }
    throw new LayoutError('发现旧版步骤目录，保留原任务，请使用新任务名：' + directory);
  }
}
