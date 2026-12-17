import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runLayout, workspaceKey, type WorkspaceOwner } from '../run-layout.ts';

export type Work = { step: string; executionId: string; work: string };
export type Allocation = Work & {
  id: string; dir: string;
  reason: 'start' | 'retry' | 'resume' | 'replace' | 'reuse';
  replaces?: string; reuse?: string;
};
export type Assignment = Allocation & WorkspaceOwner & { sessionId: string };

const key = ({ step, executionId, work }: Work) => JSON.stringify([step, executionId, work]);
const counter = (step: string) => step.split('/').slice(0, 2).join('/');
const identifier = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value);

// The task lock owner holds one instance. Work order, not the order in which
// CLI processes start, determines the next number within a stable step.
export class AgentIndex {
  private readonly latest = new Map<string, Assignment>();
  private readonly byId = new Map<string, Assignment>();
  private readonly sessions = new Map<string, Assignment>();
  private readonly maximum = new Map<string, number>();
  private queue = Promise.resolve();
  private failure?: Error;
  private file = '';

  static async open(root: string, mode: 'read' | 'write' = 'read') {
    const index = new AgentIndex();
    const file = await runLayout(root).assignments();
    const bytes = await readFile(file).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return Buffer.alloc(0);
    });
    const length = bytes.lastIndexOf(10) + 1;
    for (const line of bytes.subarray(0, length).toString('utf8').split('\n').slice(0, -1)) {
      const row: Assignment = JSON.parse(line);
      index.validate(row);
      index.record(row);
    }
    if (mode === 'write') {
      await mkdir(dirname(file), { recursive: true });
      if (bytes.length !== length) {
        // The scheduler never releases a reservation before its newline is
        // durable. Preserve a complete final object if only the newline tore.
        let row: Assignment | undefined;
        try { row = JSON.parse(bytes.subarray(length).toString('utf8')); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
        if (row !== undefined) index.validate(row);
        // Windows append handles cannot truncate a torn record.
        const handle = await open(file, row === undefined ? 'r+' : 'a+');
        try {
          if (row !== undefined) { await handle.appendFile('\n'); index.record(row); }
          else await handle.truncate(length);
          await handle.sync();
        } finally { await handle.close(); }
      }
      index.file = file;
    }
    return index;
  }

  current(work: Work) { return this.latest.get(key(work)); }
  assignment(id: string) { return this.byId.get(id); }
  entries() { return this.byId.values(); }

  private validate(row: Assignment) {
    if (!row || !identifier(row.id) || !identifier(row.executionId) || !identifier(row.sessionId)
      || row.sessionId.toLowerCase() === 'progress' || !row.step || !row.work
      || typeof row.step !== 'string' || typeof row.work !== 'string'
      || !['start', 'retry', 'resume', 'replace', 'reuse'].includes(row.reason)) throw new Error('无效的 Agent 分配记录');
    workspaceKey(row);
    if (this.byId.has(row.id)) throw new Error('重复分配 ID：' + row.id);
    const previous = this.current(row);
    if (previous?.id !== row.replaces || Boolean(previous) !== (['replace', 'resume'].includes(row.reason) || row.reason === 'retry' && !!row.replaces))
      throw new Error('会话分配已改变，不能替换过期工作：' + row.work);
    if (row.reason === 'reuse') {
      const owner = row.reuse && this.byId.get(row.reuse);
      if (!owner || this.current(owner) !== owner || owner.step !== row.step || owner.executionId !== row.executionId
        || owner.dir !== row.dir || owner.sessionId !== row.sessionId || owner.agentNo !== row.agentNo)
        throw new Error('不能跨步骤、跨执行或从失效分配复用会话');
    } else if (row.reuse || this.sessions.has(row.sessionId) || row.agentNo <= (this.maximum.get(counter(row.step)) ?? 0)) {
      throw new Error('Agent 会话或编号冲突：' + row.step);
    }
  }

  private record(row: Assignment) {
    Object.freeze(row);
    this.byId.set(row.id, row);
    this.latest.set(key(row), row);
    this.sessions.set(row.sessionId, row);
    this.maximum.set(counter(row.step), Math.max(this.maximum.get(counter(row.step)) ?? 0, row.agentNo));
  }

  allocate(input: Allocation): Promise<Assignment> {
    const request = { ...input };
    const operation = this.queue.then(async () => {
      if (!this.file) throw new Error('只读会话索引不能分配工作');
      if (this.failure) throw this.failure;
      const prior = this.byId.get(request.id);
      if (prior) {
        const { sessionId, agentNo, ...original } = prior;
        if (!isDeepStrictEqual(request, original)) throw new Error('相同分配 ID 的请求不同');
        return prior;
      }
      const owner = request.reuse && this.byId.get(request.reuse);
      const row: Assignment = { ...request,
        sessionId: owner ? owner.sessionId : randomUUID(),
        agentNo: owner ? owner.agentNo : (this.maximum.get(counter(request.step)) ?? 0) + 1 };
      this.validate(row);
      try {
        const handle = await open(this.file, 'a', 0o600);
        try { await handle.appendFile(JSON.stringify(row) + '\n'); await handle.sync(); }
        finally { await handle.close(); }
      } catch (cause) {
        // A partial append makes subsequent allocations ambiguous until reopen.
        throw this.failure = new Error('无法保存会话分配，已停止派发', { cause });
      }
      this.record(row);
      return row;
    });
    this.queue = operation.then(() => {}, () => {});
    return operation;
  }
}
