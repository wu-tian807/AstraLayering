import { join } from 'node:path';
import { ensureGit } from '../shared/git.ts';
import { requireStepInputs } from '../shared/step-section.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readExecution, steps } from './executions.ts';
import { requireCurrentLayout } from './layout.ts';
import { taskHistory, type TaskHistory } from './task-history.ts';

// Both consumers require the same unshadowed drawing, even when the mask
// producer already wrote a later character.kra into the working tree.
export async function assemblyVersion(root: string, files: string[], repository?: TaskHistory) {
  const step = 'character-assembly/step01';
  const run = await requireCurrentLayout(root);
  const id = run?.executions?.[step];
  if (!run) {
    await requireStepInputs('阴影与贴图', root, files.map(path => ({ path, source: step })));
    return { directory: root };
  }
  if (!id || (await readExecution(root, id)).state !== 'completed') throw new Error('缺少已完成的组装步骤 ' + step);
  const history = repository ?? steps.getStore()?.history ?? taskHistory(root, await ensureGit({ installedOnly: true }));
  const commit = await history.find(id, step);
  if (!commit) throw new Error('未找到组装步骤对应的提交 ' + id);
  const destination = '.cache/assembly';
  for (const file of files) {
    const path = await safeTaskPath(root, destination + '/' + file, { allowMissing: true });
    await writeAtomic(path, await history.read(commit, file));
  }
  return { directory: join(root, destination), commit };
}
