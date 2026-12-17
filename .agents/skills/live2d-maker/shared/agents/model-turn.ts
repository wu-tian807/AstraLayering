import { join } from 'node:path';
import { activeExecution } from '../../workflow/executions.ts';
import { asCheck, checkedTurn, type CheckedTurn } from '../harness/checked-turn.ts';
import type { AgentResult, AgentTask } from './dispatcher.ts';
import { reserveWork } from './work.ts';
import { prepareWorkspace, workspacePrompt } from './workspace.ts';

export function completedRounds(order: readonly string[]) {
  const units = activeExecution.getStore()?.execution.units ?? [];
  const done = order.filter(id => units.some(unit => unit.id === id && unit.state === 'completed'));
  if (done.some((id, i) => id !== order[i])) throw Error('模型轮次进度与当前步骤不匹配');
  return done;
}

export async function modelWorkspace(directory: string, owner = 'author') {
  return (await reserveWork(owner))?.workspace ?? join(directory, 'workspace');
}

export async function runModelTurn<T>(agents: CheckedTurn<T>['agents'], input: AgentTask,
  verify: (response: AgentResult) => T | Promise<T>, signal?: AbortSignal, unit = 'main', owner = 'author') {
  signal?.throwIfAborted();
  const { assignment } = await reserveWork(owner) ?? {};
  const task = { ...input, assignment };
  const paths = await prepareWorkspace(task, input.cwd!);
  task.prompt = workspacePrompt(task.prompt, paths);
  return checkedTurn({ agents, task, signal, work: { owner, unit },
    records: join(paths.workspace, 'checks', unit), check: result => asCheck('invalid-output', () => verify(result)) });
}
