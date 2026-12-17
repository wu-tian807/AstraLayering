import { readExecution } from '../workflow/executions.ts';
import { requireCurrentLayout } from '../workflow/layout.ts';
import { basename, dirname } from 'node:path';

// Managed tasks resolve progress by execution ID. Files and sessions cannot
// mark a step complete or revive an invalidated delivery.
export type ChainStep = { id: string; directory: string };
export type StepStatus = 'absent' | 'unmarked' | 'running' | 'completed';

export async function readStep(directory: string): Promise<{ status: StepStatus }> {
  const occurrence = /^depth\d+$/.test(basename(directory)) && /^step\d\d/.test(basename(dirname(directory)));
  const step = occurrence ? dirname(directory) : directory;
  const section = dirname(step), root = dirname(section);
  const key = basename(section) + '/' + basename(step) + (occurrence ? '/' + basename(directory) : '');
  const run = await requireCurrentLayout(root);
  if (run?.archive) return { status: run.delivered?.[key] ? 'completed' : 'absent' };
  const id = run?.executions?.[key];
  if (id) {
    const execution = await readExecution(root, id);
    if (execution.step !== key) throw Error('步骤记录与执行不符：' + key);
    return { status: execution.state === 'pending' ? 'absent' : execution.state === 'completed' ? 'completed' : 'running' };
  }
  return { status: 'absent' };
}
