import { writeFile } from 'node:fs/promises';
import { dressupDecisionPath } from '../part/dressup.ts';
import { stageStep } from '../part/preparation-steps.ts';
import { managedTask } from './managed-task.ts';

export async function markBaseStep(root: string, dressed?: boolean, manager?: Awaited<ReturnType<typeof managedTask>>) {
  const task = manager ?? await managedTask(root);
  const id = stageStep('base'), key = 'part-layering/' + id;
  if (task.state.executions?.[key]) await task.recover(key, 'retry');
  if (dressed !== undefined) await writeFile(dressupDecisionPath(root), JSON.stringify({ version: 1, dressed, reason: 'fixture' }));
  await task.seed('part-layering', dressed === undefined ? [] : ['dressup.json'], id);
  return task.state.executions!;
}
