import { matchesHash, type ReviewReport } from '../.agents/skills/live2d-maker/shared/part/artifact-facts.ts';
import { throttled, type AgentCall } from './agent-progress.ts';
import type { PartReviewRound } from './progress.js';
import type { ExecutionStatus } from './execution-state.js';

export type ReviewSkip = { skip: boolean; reason: string };

// Display-only skip decision, shared by phase status and review rounds. A flag
// alone is insufficient: the skipped step must have published its outline.
export function partReviewSkip(group: { hiddenInReference?: boolean; outlineFromParent?: unknown },
  prepared: string, hasOutline: boolean): ReviewSkip {
  const reason = group.hiddenInReference === true ? '原图不可见，已跳过描边和轮廓复核'
    : group.outlineFromParent ? '轮廓由父组完成稿框选复制，已跳过描边和轮廓复核' : '';
  return { skip: !!reason && prepared === 'completed' && hasOutline, reason };
}

export function partReviewRounds(groupId: string, report: ReviewReport | undefined, outline: Buffer | undefined,
  calls: AgentCall[], active: boolean, skip: ReviewSkip = { skip: false, reason: '' }, markerStatus?: ExecutionStatus): PartReviewRound[] {
  if (skip.skip) return [{ round: 1,
    review: { status: 'skipped', detail: skip.reason },
    repair: { status: 'skipped', detail: '轮廓复核已跳过，无需返修' },
  }];
  const round: PartReviewRound = { round: 1,
    review: { status: 'pending', detail: '等待轮廓复核' },
    repair: { status: 'pending', detail: '等待轮廓复核意见' },
  };
  const reviews = report?.groupId === groupId && Array.isArray(report.reviews)
    ? report.reviews.flatMap((review, index) => review && ['pass', 'revise', 'blocked'].includes(review.verdict)
      && typeof review.candidateHash === 'string' && typeof review.feedback === 'string' ? [{ review, index }] : []) : [];
  const entry = reviews.find(({ review }) => review.verdict !== 'blocked') ?? reviews.at(-1);
  if (entry) {
    const { review, index } = entry;
    const repaired = !!outline && matchesHash(outline, review.repairedCandidateHash);
    const confirmed = repaired || (!!outline && matchesHash(outline, review.candidateHash));
    const carried: ExecutionStatus = markerStatus && !['failed', 'interrupted'].includes(markerStatus) ? markerStatus : 'pending';
    round.review = { status: review.verdict !== 'blocked' && confirmed ? 'done' : carried, reportIndex: index,
      detail: review.verdict === 'blocked' ? '复核受阻，本次不消耗质量轮次' : review.verdict === 'pass' ? '复核通过' : '已提交返修意见' };
    if (!confirmed && review.verdict !== 'blocked' && markerStatus !== 'done') round.review.detail += ' · 与当前稿未匹配';
    if (review.verdict === 'pass' && (confirmed || markerStatus === 'done')) {
      round.repair = { status: 'skipped', detail: '复核通过，无需返修' };
    } else if (review.verdict === 'revise') {
      round.repair = { status: repaired ? 'done' : review.repairedCandidateHash ? carried : 'pending',
        reportIndex: index, detail: repaired || (review.repairedCandidateHash && markerStatus === 'done') ? '已按复核意见返修并自检'
          : review.repairedCandidateHash ? '已记录返修 · 与当前稿未匹配' : '等待返修并自检' };
    }
  }
  const latest = new Map<'review' | 'repair', AgentCall>();
  for (const call of calls) {
    const mode = call.name === `组轮廓review-${groupId}` ? 'review'
      : call.name === `组轮廓返修-${groupId}` ? 'repair' : undefined;
    if (!mode) continue;
    const submitted = mode === 'review'
      ? reviews.find(({ review }) => Date.parse(review.updatedAt) >= call.mtime)
      : reviews.filter(({ review }) => review.verdict === 'revise' &&
        (!review.updatedAt || Date.parse(review.updatedAt) <= call.mtime)).at(-1);
    const precedingReview = reviews.some(({ review, index }) => review.verdict !== 'blocked' &&
      (submitted ? index < submitted.index : !review.updatedAt || Date.parse(review.updatedAt) < call.mtime));
    if (!precedingReview) latest.set(mode, call);
  }
  for (const [mode, call] of latest) {
    const observation = round[mode];
    if (markerStatus === 'done' || markerStatus === 'pending') continue;
    if (call.failed) { observation.status = 'failed'; observation.detail = '调用失败，请查看运行记录'; }
    else if (active && throttled(call)) { observation.status = 'throttled'; observation.detail = call.retryError!; }
    else if (active && !call.finished) {
      observation.status = 'running'; observation.detail = mode === 'review' ? '正在复核轮廓' : '正在按复核意见返修';
    }
  }
  // These rounds share the outline step's marker. An old or omitted report
  // cannot reopen a completed step or leave an unfinished round running forever.
  // A stop on the shared marker names no round: only a call that really failed
  // (or was interrupted) above carries it, and unstarted rounds stay pending.
  if (markerStatus) for (const mode of ['review', 'repair'] as const) {
    const observation = round[mode];
    if (markerStatus === 'done') {
      if (observation.status !== 'skipped') observation.status = observation.reportIndex === undefined ? 'skipped' : 'done';
    } else if (markerStatus === 'pending') observation.status = 'pending';
  }
  return [round];
}
