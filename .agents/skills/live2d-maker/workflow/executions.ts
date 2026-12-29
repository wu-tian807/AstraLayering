import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { AgentIndex, type Allocation, type Assignment } from '../shared/agents/assignments.ts';
import { atomicJson } from '../shared/atomic-json.ts';
import { runLayout, workspaceKey } from '../shared/run-layout.ts';
import { hasFile } from '../shared/step-section.ts';
import { partFiles, partSteps } from '../shared/step-paths.js';
import type { TaskRun } from './state.ts';
import type { FileVersions, TaskHistory } from './task-history.ts';

export type Member = {
  id: string; owner?: string; role?: 'review' | 'reviewed'; assignment?: string; requestId?: string; revision?: string; repairsUsed?: number; replace?: 'resume' | 'retry'; targets?: string[];
  state: 'pending' | 'running' | 'interrupted' | 'completed' | 'skipped' | 'failed' | 'blocked';
};
export type Execution = {
  executionId: string; step: string; dir: string; baseCommit: string;
  state: Member['state'] | 'saving'; units: Member[];
  sources?: Record<string, string>;
  inputs?: string[]; outputs?: string[]; optional?: string[]; retryOf?: string; drafts?: FileVersions;
  retained?: string[]; partBases?: Record<string, string>;
  delivery?: { files: string[]; summary: string };
};

export async function readExecution(root: string, id: string): Promise<Execution> {
  const data: Execution = JSON.parse(await readFile(await runLayout(root).progress(id), 'utf8'));
  if (data.executionId !== id || !Array.isArray(data.units) || !/^[a-f0-9]{40}$/.test(data.baseCommit))
    throw new Error('步骤进度与执行 ID 不匹配：' + id);
  return data;
}

type Begin = { kind: 'begin'; dir: string; step: string; sources?: readonly string[]; inputs?: string[]; outputs?: string[] };
type Action = Begin | { kind: 'assign'; request: Allocation }
  | { kind: 'update'; executionId: string; unit: Member }
  | { kind: 'outputs'; executionId: string; files: string[] }
  | { kind: 'save'; executionId: string; files: string[]; summary: string; optional?: string[] }
  | { kind: 'stop'; executionId: string; files?: readonly string[]; state: 'interrupted' | 'blocked' | 'failed' };
type Reply = { execution: Execution; assignment?: Assignment; previous?: Assignment };
export type Coordinator = ((action: Action) => Promise<Reply>) & { history?: TaskHistory; run?: TaskRun };
export const steps = new AsyncLocalStorage<Coordinator>();
export const activeExecution = new AsyncLocalStorage<{ root: string; execution: Execution }>();

// Tools know dynamic names before the manifest exists. Record them before
// writing, even if the process dies before stop. Save replaces this provisional
// list with only the files selected for delivery.
export async function reserveOutputs(files: string[]) {
  const current = activeExecution.getStore(), dispatch = steps.getStore();
  if (!current || !dispatch) return;
  const { execution } = current;
  const added = files.filter(file => !execution.outputs?.includes(file));
  if (!added.length) return;
  const reply = await dispatch({ kind: 'outputs', executionId: execution.executionId, files: added });
  execution.outputs = reply.execution.outputs;
}

// Drafts owned by step code (e.g. an interrupted image conversion) are
// independent of agent assignments. A retry gets a fresh execution.
export async function stepDraft(section: string, id: string) {
  const current = activeExecution.getStore();
  const path = join(dirname(section), 'workspace', basename(section), id, 'step-' + (current?.execution.executionId ?? 'local'));
  await mkdir(path, { recursive: true });
  return path;
}

export async function writeExecution(root: string, execution: Execution) {
  const path = await runLayout(root).progress(execution.executionId);
  await mkdir(dirname(path), { recursive: true });
  await atomicJson(path, execution);
}

// One durable plan per retry, covering every affected writer. A restore
// commit is a checkpoint, never a successful delivery of the replacement.
export async function finishRestore(root: string, history: TaskHistory, run: TaskRun, persist: () => Promise<void>) {
  const plan = run.restoring;
  if (!plan) return;
  const item = await readExecution(root, run.executions![plan.step]);
  if (item.step !== plan.step || item.state !== 'pending' || !item.retryOf) throw Error('无效的重试还原记录');
  if (!plan.commit || !await history.find(item.executionId, item.dir, 'Restore-Id')) {
    for (const [base, files] of Object.entries(plan.byBase)) await history.restore(base, files);
    if (plan.commit) await history.commit({
      dir: item.dir, executionId: item.executionId, restoreOf: item.retryOf,
      summary: '重试前还原产物', files: Object.values(plan.byBase).flatMap(files => Object.keys(files)),
    });
  }
  delete run.restoring;
  await persist();
}

// This queue belongs to the task lock owner. No worker independently allocates
// numbers, changes run.json or stages paths in the shared task repository.
export async function coordinator(root: string, history: TaskHistory, run: TaskRun, persist: () => Promise<void>): Promise<Coordinator> {
  const index = await AgentIndex.open(root, 'write');
  const ids = run.executions ??= {};
  const write = (execution: Execution) => writeExecution(root, execution);
  await finishRestore(root, history, run, persist);
  async function publish(execution: Execution) {
    if (!execution.delivery) throw new Error('缺少本次交付的文件范围');
    const removed = Object.keys(execution.partBases ?? {}).filter(file => !execution.delivery!.files.includes(file));
    const tracked = removed.length ? [...(await history.tree(await history.head(), removed, false)).keys()] : [];
    const stale: string[] = [];
    for (const file of tracked) {
      if (!await hasFile(join(root, file))) stale.push(file);
    }
    await history.commit({ ...execution.delivery, files: [...execution.delivery.files, ...stale],
      dir: execution.dir, executionId: execution.executionId });
    execution.state = 'completed';
    delete execution.delivery;
    delete execution.drafts;
    if (execution.partBases) {
      for (const file of stale) delete execution.partBases[file];
      if (!Object.keys(execution.partBases).length) delete execution.partBases;
    }
    await write(execution);
  }
  async function handle(action: Action): Promise<Reply> {
    if (action.kind === 'begin') {
      workspaceKey({ dir: action.dir, agentNo: 1 });
      if (!action.step.startsWith(action.dir.split('/')[0] + '/')) throw new Error('步骤与所属 Section 不匹配');
      const sources = action.sources && Object.fromEntries(action.sources.map(key => {
        if (!ids[key]) throw new Error('缺少指定版本的输入步骤 ' + key);
        return [key, ids[key]];
      }));
      const prior = ids[action.step] && await readExecution(root, ids[action.step]);
      if (prior && prior.state === 'saving') await publish(prior);
      if (prior && prior.state === 'pending') {
        prior.baseCommit = await history.head();
        prior.sources = sources;
        prior.inputs = action.inputs;
        prior.outputs = action.outputs;
        prior.state = 'running';
        prior.dir = action.dir;
        await write(prior);
        return { execution: prior };
      }
      if (prior) {
        if (prior.dir !== action.dir && prior.state !== 'completed') throw new Error('在途执行所属步骤已改变');
        if (prior.state === 'interrupted') {
          prior.state = 'running';
          if (prior.drafts && prior.retained?.length) {
            const kept: FileVersions = Object.create(null);
            for (const file of prior.retained) if (Object.hasOwn(prior.drafts, file)) kept[file] = prior.drafts[file];
            if (Object.keys(kept).length) prior.drafts = kept;
            else delete prior.drafts;
          } else delete prior.drafts;
          await write(prior);
        }
        if (prior.state !== 'completed' && prior.state !== 'running') throw new Error('步骤已停止，请显式继续、恢复或重试');
        return { execution: prior };
      }
      const execution: Execution = { executionId: randomUUID(), dir: action.dir, step: action.step, sources, inputs: action.inputs, outputs: action.outputs,
        baseCommit: await history.head(), state: 'running', units: [] };
      await write(execution);
      ids[action.step] = execution.executionId;
      await persist();
      return { execution };
    }
    const id = action.kind === 'assign' ? action.request.executionId : action.executionId;
    const execution = await readExecution(root, id);
    if (ids[execution.step] !== id) throw new Error('本次执行已被替代');
    if (action.kind === 'save') {
      if (execution.state === 'completed') return { execution };
      if (execution.state !== 'saving') {
        if (execution.state !== 'running' || execution.units.some(unit => !['completed', 'skipped'].includes(unit.state)))
          throw new Error('仍有待处理的工作，不能提交');
        execution.outputs = action.files;
        if (action.optional?.length) execution.optional = action.optional;
        execution.state = 'saving';
        execution.delivery = { files: action.files, summary: action.summary };
        await write(execution);
      }
      await publish(execution);
      return { execution };
    }
    if (execution.state === 'completed' || execution.state === 'saving') throw new Error('步骤已结束制作');
    if (action.kind === 'assign') {
      const request = action.request;
      if (execution.dir !== request.dir || execution.step !== request.step || execution.state !== 'running')
        throw new Error('分配与当前执行不匹配');
      const owner = index.current(request);
      const assignment = owner && (!request.replaces && (request.reason === 'start' || request.reason === 'retry')
        || request.replaces && request.replaces === owner.replaces) ? owner : await index.allocate(request);
      const previous = assignment.reason === 'resume' && assignment.replaces ? index.assignment(assignment.replaces) : undefined;
      return { execution, assignment, previous };
    }
    if (action.kind === 'outputs' || action.kind === 'stop') {
      if (action.kind === 'outputs' && execution.state !== 'running') throw new Error('步骤已停止写入');
      execution.outputs = [...new Set([...(execution.outputs ?? []), ...(action.files ?? [])])];
      if (action.kind === 'stop') {
        execution.state = action.state;
        const priorDrafts = execution.drafts;
        const retained = new Set(execution.retained ?? []);
        const drafts = await history.versions(execution.outputs.filter(file => !retained.has(file)));
        for (const file of retained) {
          if (priorDrafts && Object.hasOwn(priorDrafts, file)) drafts[file] = priorDrafts[file];
        }
        execution.drafts = drafts;
      }
    } else {
      const unit = action.unit;
      const previous = execution.units.findIndex(item => item.id === unit.id);
      if (unit.assignment) {
        const owner = index.assignment(unit.assignment);
        if (!owner || owner.executionId !== id || index.current(owner) !== owner)
          throw new Error('进度所指的会话分配已失效');
      }
      if (!unit.id || unit.requestId && !unit.assignment) throw new Error('缺少工作标识或请求归属');
      if (previous < 0) execution.units.push(unit);
      else {
        const retired = execution.dir.endsWith('/' + partSteps.outline)
          ? (execution.units[previous].targets ?? []).filter(id => !unit.targets?.includes(id))
          : [];
        if (retired.length) {
          const prefix = partFiles(execution.dir.split('/')[0]).parts + '/';
          const keep = new Set(execution.retained ?? []);
          for (const id of retired) {
            for (const ext of ['.svg', '.png']) {
              const path = prefix + id + ext;
              if (execution.outputs?.includes(path)) keep.add(path);
            }
          }
          if (keep.size) execution.retained = [...keep];
        }
        execution.units[previous] = unit;
      }
      if (unit.state === 'failed' || unit.state === 'blocked') execution.state = unit.state;
    }
    await write(execution);
    return { execution };
  }
  let queue = Promise.resolve();
  const dispatch: Coordinator = action => {
    const result = queue.then(() => handle(action));
    queue = result.then(() => {}, () => {});
    return result;
  };
  dispatch.history = history;
  dispatch.run = run;
  return dispatch;
}

type Message = { type: 'step-request'; id: string; action: Action };
type Answer = { type: 'step-reply'; id: string; reply?: Reply; error?: string };

export function attachSteps(worker: ChildProcess, dispatch: Coordinator) {
  worker.on('message', message => {
    const request = message as Message;
    if (request?.type !== 'step-request') return;
    const respond = (body: Partial<Answer>) => {
      if (worker.connected) worker.send({ type: 'step-reply', id: request.id, ...body } satisfies Answer, () => {});
    };
    void dispatch(request.action).then(reply => respond({ reply }), error => respond({ error: String(error) }));
  });
}

export function workerSteps(): Coordinator {
  const pending = new Map<string, PromiseWithResolvers<Reply>>();
  process.on('message', value => {
    const answer = value as Answer;
    if (answer?.type !== 'step-reply') return;
    const item = pending.get(answer.id);
    pending.delete(answer.id);
    if (answer.reply) item?.resolve(answer.reply);
    else item?.reject(new Error(answer.error || '步骤调度失败'));
  });
  return action => {
    if (!process.connected || !process.send) throw new Error('调度进程已断开');
    const id = randomUUID(), item = Promise.withResolvers<Reply>();
    pending.set(id, item);
    process.send({ type: 'step-request', action, id } satisfies Message, error => {
      if (error) { pending.delete(id); item.reject(error); }
    });
    return item.promise;
  };
}
