import { isDeepStrictEqual } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { basename, join } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';
import { atomicJson } from '../atomic-json.ts';
import { type FunctionTool, textResult } from '../harness/function-tools.ts';
import { safeTaskPath, toTaskPath } from '../task-paths.ts';
import { visibleTaskFile } from '../run-layout.ts';
import { AgentCallError } from './runtime.ts';
import type { AgentTask } from './dispatcher.ts';
import { workspaceTool, type ExecutionPaths } from './workspace.ts';

export type RequestScope = { executionId: string; unit: string; assignment: string; revision?: string };
type Review = { verdict: 'pass' | 'revise' | 'blocked'; summary: string;
  issues?: { id: string; description: string }[]; evidence?: string[] };
type Receipt = { tool: 'submit_review' | 'report_blocker'; requestId: string; scope?: RequestScope; result: Review };
export type ReviewSource = { directory: string; scope?: RequestScope };

export class AgentBlocked extends AgentCallError {
  readonly files: string[];
  constructor(reason: string, files: string[] = []) {
    super(reason, 'localError');
    this.name = 'AgentBlocked';
    this.files = files;
    if (files.length) this.details = { files };
  }
}

export const blockerSink = new AsyncLocalStorage<(error: AgentBlocked) => void>();

export function findBlocker(error: unknown) {
  const seen = new Set<Error>();
  while (error instanceof Error && !seen.has(error)) {
    if (error instanceof AgentBlocked) return error;
    seen.add(error);
    error = error.cause;
  }
}

const string = { type: 'string', minLength: 1 };
const paths = { type: 'array', items: string };
const schema = (properties: object, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const definitions = {
  report_blocker: {
    description: '发现确定的上游缺陷，且必须由其他步骤或用户处理才能继续时，提交阻断并停止本轮。reason 说明缺陷、影响和需要的修正，files 可列出相关任务文件。接受后停止工作流，保留现场，不会自动返修。本步能修的问题请自行解决。超时、工具报错、尚未完成或缺少本步交付均不属于上游阻断。',
    inputSchema: schema({ reason: string, files: paths }, ['reason']),
  },
  submit_review: {
    description: '完成对当前版本的审查后提交一次结论。pass 表示通过，revise 表示制作方可修，blocked 表示上游问题令审查无法完成。summary 写明结论依据。revise 必须在 issues 逐条给出编号和可执行的修改意见。evidence 可列出当前工作区的证据图。接受后结论即保存，制作方和预览台可直接读取，无需另写报告。',
    inputSchema: schema({ verdict: { type: 'string', enum: ['pass', 'revise', 'blocked'] }, summary: string,
      issues: { type: 'array', items: schema({ id: string, description: string }, ['id', 'description']) }, evidence: paths }, ['verdict', 'summary']),
  },
  read_review: {
    description: '修复时读取本轮对应的审阅结论、问题和证据图。无须传入路径或轮次。只有已分配的修复任务可以读取对应意见。',
    inputSchema: schema({}, []),
  },
};

function fields(input: unknown, names: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !names.includes(key)))
    throw new Error('无效的提交字段');
  return input as Record<string, unknown>;
}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('需要非空说明或编号');
  return value.trim();
}

function review(input: unknown): Review {
  const { verdict, summary, issues, evidence } = fields(input, ['verdict', 'summary', 'issues', 'evidence']);
  if (verdict !== 'pass' && verdict !== 'revise' && verdict !== 'blocked') throw new Error('审阅结论无效');
  const result: Review = { verdict, summary: required(summary) };
  if (issues !== undefined) {
    if (!Array.isArray(issues)) throw new Error('问题清单无效');
    result.issues = issues.map(entry => {
      const { id, description } = fields(entry, ['id', 'description']);
      return { id: required(id), description: required(description) };
    });
    if (new Set(result.issues.map(issue => issue.id)).size !== issues.length) throw new Error('问题编号重复');
  }
  if (verdict === 'revise' && !result.issues?.length) throw new Error('请提供具体修改意见');
  if (evidence !== undefined) {
    if (!Array.isArray(evidence)) throw new Error('文件列表无效');
    result.evidence = evidence.map(required);
  }
  return result;
}

function file(directory: string, reviewer: boolean) {
  return join(directory, reviewer ? 'review.json' : 'blocker.json');
}

// Readers address exactly one already registered request. A corrupt receipt must
// stop recovery, even if the raw transport log looks like a successful call.
export async function readDecision(directory: string, reviewer: boolean, scope?: RequestScope): Promise<Review | undefined> {
  const path = file(directory, reviewer);
  const info = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (!info) return;
  if (!info.isFile()) throw new Error('提交记录必须为普通文件');
  const receipt: Receipt = JSON.parse(await readFile(path, 'utf8'));
  if (receipt.requestId !== basename(directory) || !isDeepStrictEqual(receipt.scope, scope) ||
    !(receipt.tool === 'report_blocker' && receipt.result.verdict === 'blocked' || reviewer && receipt.tool === 'submit_review'))
    throw new Error('提交记录与当前请求不匹配');
  return review(receipt.result);
}

async function evidence(input: string[], context: ExecutionPaths, reviewer: boolean) {
  const files = [];
  for (const value of input) {
    const key = toTaskPath(context.root, value);
    if (!visibleTaskFile(key) || reviewer && !key.startsWith(toTaskPath(context.root, context.workspace) + '/'))
      throw new Error('文件不在可引用范围内');
    const path = await safeTaskPath(context.root, key);
    if (!(await lstat(path)).isFile()) throw new Error('请引用普通文件');
    files.push(key);
  }
  return files;
}

// Each transport owns one instance per request. Only the live tool implementation
// publishes a decision. The workflow never interprets messages as tool calls.
export function systemTurn(task: AgentTask, context: ExecutionPaths, permittedImages = true) {
  const reviewer = task.role === 'review';
  const notify = blockerSink.getStore();
  let directory: string | undefined, closed = false, accepted: Receipt | undefined, storageError: AgentCallError | undefined;
  let writes = Promise.resolve();
  const tools = (task.tools ?? [])
    .filter(tool => !Object.hasOwn(definitions, tool.name) && (permittedImages || tool.name !== 'imagegen'))
    .map(tool => workspaceTool(tool, context));
  function add(name: keyof typeof definitions, execute: FunctionTool['execute']) {
    tools.push({ name, ...definitions[name], async execute(input, signal) {
      signal.throwIfAborted();
      if (closed || !directory) throw new Error('当前请求已结束或尚未登记');
      return execute(input, signal);
    } });
  }
  function submit(tool: Receipt['tool']) {
    add(tool, async (input, signal) => {
      const data = tool === 'report_blocker' ? fields(input, ['reason', 'files']) : undefined;
      const result = review(data ? { verdict: 'blocked', summary: data.reason, evidence: data.files } : input);
      const operation = writes.then(async () => {
        if (storageError) throw storageError;
        if (result.evidence) result.evidence = await evidence(result.evidence, context, tool === 'submit_review');
        signal.throwIfAborted();
        const receipt: Receipt = { tool, requestId: basename(directory!), scope: task.scope, result };
        if (accepted) {
          if (!isDeepStrictEqual(accepted, receipt)) throw new Error('本次请求已经提交其他结论');
          return;
        }
        const path = file(directory!, reviewer);
        try {
          await atomicJson(path, receipt);
          accepted = receipt;
          if (result.verdict === 'blocked') notify?.(new AgentBlocked(result.summary, result.evidence));
        } catch (cause) {
          storageError = new AgentCallError('无法保存本轮工具提交', 'localError', { cause });
          throw storageError;
        }
      });
      writes = operation.catch(() => {});
      await operation;
      return textResult({ accepted: true, verdict: result.verdict });
    });
  }
  submit('report_blocker');
  if (reviewer) submit('submit_review');
  else if (task.role === 'reviewed') add('read_review', async input => {
    fields(input, []);
    if (!task.feedback) throw new Error('本轮没有分配审阅意见');
    const { directory, scope } = task.feedback;
    const result = await readDecision(directory, true, scope);
    if (result?.verdict !== 'revise') throw new Error('本轮修复的审阅意见不可用');
    return textResult(result);
  });
  return {
    tools,
    bind(path: string) { directory = path; },
    async finish() {
      closed = true;
      await writes;
      if (storageError) throw storageError;
      const result = accepted?.result;
      if (result?.verdict === 'blocked') throw new AgentBlocked(result.summary, result.evidence);
      return result;
    },
  };
}
