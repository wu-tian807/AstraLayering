import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimePrompt, type KnowledgeValues } from '../knowledge.ts';
import { agentOutcomeError } from './diagnostics.ts';
import { registerWork, type AgentWork } from '../agents/work.ts';
import { findBlocker } from '../agents/system-tools.ts';
import type { AgentResult, AgentSession, AgentTask, AgentDispatcher } from '../agents/dispatcher.ts';

// Program checks after an agent turn. A check that finds something the agent can
// fix throws CheckFailure; the same thread then gets the problem as its next turn
// (at most `maxRepairs` times) before the step fails. The wording the agent sees is
// knowledge/shared/prompts/runtime/checks/<code>.md; the code passes values only.
export type CheckCode = 'missing-submit' | 'invalid-output' | 'missing-file';
export const maxRepairs = 2;

export class CheckFailure extends Error {
  readonly code: CheckCode;
  readonly values: KnowledgeValues;
  constructor(code: CheckCode, message: string, values: KnowledgeValues = {}, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.values = values;
  }
}

// An error the check hit while reading the product counts as a problem to repair.
export async function asCheck<T>(code: CheckCode, check: () => T | Promise<T>): Promise<T> {
  try { return await check(); }
  catch (error) {
    if (error instanceof CheckFailure) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new CheckFailure(code, message, { detail: message }, { cause: error });
  }
}

export const missingSubmit = (tool: string, message: string, detail = '') =>
  new CheckFailure('missing-submit', message, { tool, detail });

type Runner = { run: AgentSession['run'] } & Partial<Pick<AgentDispatcher, 'createSession'>>;
export type TurnValidator<T = void> = () => T | Promise<T>;
export type CheckedTurn<T, Data extends unknown[] = []> = {
  // A real AgentDispatcher opens one session for the turn and its repairs. A caller that
  // keeps its own session (saved thread) passes that session's `run` here, and every
  // repair then continues it.
  agents: Runner;
  task: AgentTask;
  work?: AgentWork;
  validators?: { [K in keyof Data]: TurnValidator<Data[K]> };
  check: (response: AgentResult, data: Data) => T | Promise<T>;
  // <records>/<round>/{problems.txt,prompt.txt}
  records?: string;
  signal?: AbortSignal;
};

export async function checkedTurn<T, Data extends unknown[] = []>(turn: CheckedTurn<T, Data>): Promise<T> {
  turn.signal?.throwIfAborted();
  const { task, work } = turn;
  const record = await registerWork(task, work);
  const records = turn.records ?? (record && work ? join(record.workspace, 'checks', work.unit) : undefined);
  const session: Pick<AgentSession, 'run'> & Partial<Pick<AgentSession, 'close'>> = turn.agents.createSession
    ? turn.agents.createSession(record?.session?.threadId, { resumeHarness: record?.session?.harness }) : { run: (task, signal) => (turn.agents.run as AgentSession['run'])(task, signal) };
  try {
    const used = record?.repairsUsed ?? 0;
    const run = (task: AgentTask, repairs: number) => session.run(record?.bind(task, repairs) ?? task, turn.signal);
    let response = record?.saved ?? await run(task, used);
    for (let round = used + 1; ; round++) {
      try {
        const values: unknown[] = [];
        for (const validate of turn.validators ?? []) values.push(await asCheck('invalid-output', validate));
        const result = await turn.check(response, values as Data);
        await record?.finish('completed');
        return result;
      }
      catch (error) {
        if (!(error instanceof CheckFailure)) throw error;
        if (round > maxRepairs) {
          const failure = agentOutcomeError(response.text.trim() || error.message, response, error);
          failure.details = { check: error.code, reason: error.message, repairs: maxRepairs };
          throw failure;
        }
        const problems = runtimePrompt(`checks/${error.code}`, error.values);
        const repair = runtimePrompt('check-repair', { problems, round: String(round), max: String(maxRepairs) });
        if (records) {
          const directory = join(records, String(round));
          await mkdir(directory, { recursive: true });
          await writeFile(join(directory, 'problems.txt'), problems);
          await writeFile(join(directory, 'prompt.txt'), repair);
        }
        response = await run({ ...task, prompt: repair, recoveryPrompt: undefined,
          resumeContext: task.resumeContext ?? task.recoveryPrompt ?? task.prompt }, round);
      }
    }
  } catch (error) {
    await record?.finish(findBlocker(error) ? 'blocked' : turn.signal?.aborted ? 'interrupted' : 'failed');
    throw error;
  } finally { await session.close?.(); }
}
