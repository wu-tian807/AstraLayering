import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { activeExecution, steps, type Member } from '../../workflow/executions.ts';
import { fromTaskPath } from '../task-paths.ts';
import { runLayout } from '../run-layout.ts';
import type { AgentResult, AgentTask } from './dispatcher.ts';
import { readNativeSession } from './session-data.ts';
import { AgentBlocked, readDecision } from './system-tools.ts';

// A unit identifies one business result. Several units may share the same
// assignment, while a replacement session can pick up an unfinished unit.
export type AgentWork = { unit: string; owner?: string; revision?: string; targets?: string[] };

export function completedRounds(order: readonly string[]) {
  const units = activeExecution.getStore()?.execution.units ?? [];
  const done = order.filter(id => units.some(unit => unit.id === id && unit.state === 'completed'));
  if (done.some((id, i) => id !== order[i])) throw Error('轮次进度与当前步骤不匹配');
  return done;
}

export async function workDirectory(directory: string, owner = 'author') {
  return (await reserveWork(owner))?.workspace ?? join(directory, 'workspace');
}

// Reserve before building tools whose paths depend on this session.
export async function reserveWork(owner: string) {
  const current = activeExecution.getStore(), dispatch = steps.getStore();
  if (!current || !dispatch) return;
  const { execution, root } = current;
  const { step, executionId, dir } = execution;
  const prior = execution.units.find(item => item.replace && (item.owner ?? item.id) === owner);
  const { assignment, previous } = await dispatch({ kind: 'assign', request: {
    step, executionId, dir, work: owner, id: randomUUID(),
    ...(prior?.assignment ? { reason: prior.replace!, replaces: prior.assignment }
      : { reason: execution.retryOf ? 'retry' as const : 'start' as const }),
  } });
  if (!assignment) throw new Error('未获得会话分配');
  const layout = runLayout(root);
  const workspace = await layout.workspace(assignment);
  await mkdir(workspace, { recursive: true });
  const session = await readNativeSession(await layout.session(assignment.sessionId)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  return { assignment, workspace, session, previousWorkspace: previous ? await layout.workspace(previous) : undefined };
}

export async function registerWork(task: AgentTask, work?: AgentWork) {
  const current = activeExecution.getStore(), dispatch = steps.getStore();
  if (!current || !dispatch) return;
  const { execution, root } = current;
  const { executionId } = execution;
  const unit = work?.unit ?? task.name;
  const owner = work?.owner ?? task.assignment?.work ?? unit;
  const { session, assignment, workspace } = (await reserveWork(owner))!;
  if (task.assignment && assignment.id !== task.assignment.id) throw new Error('工作区对应的会话已改变');
  const prior = execution.units.find(item => item.id === unit);
  const layout = runLayout(root);
  const scope = { executionId, unit, assignment: assignment.id, ...(work?.revision ? { revision: work.revision } : {}) };
  const binding = { id: unit, owner, targets: work?.targets, ...(task.role ? { role: task.role } : {}), assignment: assignment.id, revision: work?.revision };
  let last: Member = prior ?? { ...binding, state: 'pending' };
  let saved: AgentResult | undefined;
  if (prior?.requestId && prior.assignment === assignment.id && prior.revision === work?.revision) {
    const directory = await layout.request(assignment.sessionId, prior.requestId);
    const decision = await readDecision(directory, task.role === 'review', scope);
    if (decision?.verdict === 'blocked') throw new AgentBlocked(decision.summary, decision.evidence);
    const bytes = await readFile(join(directory, 'result.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const data = bytes && JSON.parse(bytes);
    if (decision || data?.status === 'completed') {
      saved = { logDirectory: directory, harness: session?.harness, threadId: session?.threadId,
        text: data?.finalResponse ?? '', images: (data?.images ?? []).map((image: { savedPath: string }) =>
          ({ savedPath: fromTaskPath(root, image.savedPath) })) };
    } else if (!session && !data) throw new Error('请求已登记，无法确认原会话是否启动。请检查该请求后恢复。');
  }
  const update = async (record: Member) => {
    await dispatch({ kind: 'update', executionId, unit: record });
    last = record;
    const i = execution.units.findIndex(value => value.id === unit);
    if (i < 0) execution.units.push(record);
    else execution.units[i] = record;
  };
  return {
    workspace, session, saved, repairsUsed: last.repairsUsed ?? 0,
    bind(input: AgentTask, repairsUsed: number): AgentTask {
      return { ...input, assignment, scope, onRequest: async requestId => {
        await update({ ...binding, requestId, repairsUsed, state: 'running' });
        await input.onRequest?.(requestId);
      } };
    },
    async finish(state: Member['state']) { await update({ ...last, ...binding, state }); },
  };
}

// A tool can publish a complete result just before its CLI disconnects. Only
// the step that validated that delivery may retire the outstanding request.
export async function acceptRecoveredOutput() {
  const execution = activeExecution.getStore()?.execution;
  if (!execution) return;
  for (const unit of execution.units) {
    if (unit.role === 'review' || !['running', 'pending', 'interrupted'].includes(unit.state)) continue;
    await steps.getStore()!({ kind: 'update', executionId: execution.executionId, unit: { ...unit, state: 'skipped' } });
  }
}
