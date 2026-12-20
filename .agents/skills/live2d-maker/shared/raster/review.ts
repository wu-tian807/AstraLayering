import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { activeExecution } from '../../workflow/executions.ts';
import { AgentIndex } from '../agents/assignments.ts';
import { AgentBlocked, readDecision, type ReviewSource } from '../agents/system-tools.ts';
import { missingSubmit } from '../harness/checked-turn.ts';
import { stepKnowledge } from '../knowledge.ts';
import type { PromptRound } from '../prompt-rounds.ts';
import { runLayout } from '../run-layout.ts';
import type { StepDefinition } from './steps.ts';

export const reviewRounds = [1, 2].map(round => ({
  round, review: 'review-0' + round, repair: 'repair-0' + round,
}));

type ReviewTask = { kind: 'review' | 'repair'; round: number };
export function buildReviewPrompt(step: StepDefinition, task: ReviewTask, round?: PromptRound, taskRoot?: string) {
  return stepKnowledge(step.knowledge.section, step.knowledge.step)
    .render(task.kind, { review_round: String(task.round) }, { round, taskRoot });
}

export async function revisionOf(path: string) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest('hex');
}

export function member(unit: string) {
  return activeExecution.getStore()?.execution.units.find(item => item.id === unit);
}

export async function savedSource(unit: string, context = activeExecution.getStore()): Promise<ReviewSource> {
  const record = context?.execution.units.find(item => item.id === unit);
  if (!context || !record?.assignment || !record.requestId || !record.revision) throw new Error('缺少审阅请求索引 ' + unit);
  const assignment = (await AgentIndex.open(context.root)).assignment(record.assignment);
  if (!assignment || assignment.executionId !== context.execution.executionId) throw new Error('审阅会话与执行不符');
  return { directory: await runLayout(context.root).request(assignment.sessionId, record.requestId),
    scope: { executionId: assignment.executionId, assignment: assignment.id, unit, revision: record.revision } };
}

type Invoke = (prompt: string, unit: string, verify: (directory?: string) => Promise<void>,
  revision?: string, feedback?: ReviewSource) => Promise<unknown>;

// A completed review always addresses the original request, even after the
// painter starts changing the artwork. Each later review binds the new bytes.
export async function runReviews(options: {
  step: StepDefinition; root: string; document: string; invoke: Invoke; validate(): Promise<void>;
  progress?: (message: string) => void; signal?: AbortSignal;
}) {
  const { step, root, document, invoke, validate } = options;
  for (const { round, review, repair } of reviewRounds) {
    options.signal?.throwIfAborted();
    let source: ReviewSource | undefined;
    const done = member(review)?.state === 'completed';
    if (done) source = await savedSource(review);
    else {
      const revision = await revisionOf(document);
      const verify = async (directory?: string) => {
        source = activeExecution.getStore() ? await savedSource(review) :
          directory ? { directory, scope: undefined } : undefined;
        if (!source || !await readDecision(source.directory, true, source.scope))
          throw missingSubmit('submit_review', '缺少审阅结论');
        if (revision !== await revisionOf(document)) throw new Error('被审阅的工程在审阅期间已变化');
      };
      await invoke(buildReviewPrompt(step, { kind: 'review', round }, undefined, root), review, verify, revision);
    }
    if (!source) throw new Error('缺少审阅请求 ' + review);
    const result = await readDecision(source.directory, true, source.scope);
    if (!result) throw new Error('审阅记录丢失 ' + review);
    if (result.verdict === 'blocked') throw new AgentBlocked(result.summary, result.evidence);
    if (done && !member(repair) && source.scope?.revision !== await revisionOf(document)) throw new Error('审阅版本与当前工程不符');
    options.progress?.(review + ' ' + result.summary);
    if (result.verdict === 'pass') return 'pass';
    for (const phase of stepKnowledge(step.knowledge.section, step.knowledge.step).rounds('repair')) {
      const unit = phase.id === 'initial' ? repair : repair + '-' + phase.id;
      if (member(unit)?.state === 'completed') continue;
      await invoke(buildReviewPrompt(step, { kind: 'repair', round }, phase, root), unit, validate, undefined, source);
    }
  }
  options.progress?.('已修复，未经再次审阅');
  return 'repaired';
}
