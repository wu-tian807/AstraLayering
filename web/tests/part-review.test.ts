import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partReviewRounds, partReviewSkip } from '../part-review.ts';
import { groupArtifacts, groupReviewSteps, groupStagePreviewArtifacts, reviewReportText } from '../progress.js';
import { svgHash, type Review, type ReviewReport } from '../../.agents/skills/live2d-maker/shared/part/artifact-facts.ts';
import type { AgentCall } from '../agent-progress.ts';

const initial = Buffer.from('<svg>initial</svg>'), repaired1 = Buffer.from('<svg>repair1</svg>'), repaired2 = Buffer.from('<svg>repair2</svg>');
const review = (candidate: Buffer, verdict: Review['verdict'], time: number, repaired?: Buffer): Review => ({
  candidateHash: svgHash(candidate), verdict, feedback: `意见 ${time}`, observations: [], updatedAt: new Date(time).toISOString(),
  ...(repaired ? { repairedCandidateHash: svgHash(repaired) } : {}),
});
const call = (mode: 'review' | 'repair', time: number, finished = false, failed = false): AgentCall => ({
  name: `组轮廓${mode === 'review' ? 'review' : '返修'}-face`, step: '', request: `agents/${time}/request.json`, mtime: time, finished, failed,
});
const observe = (reviews: Review[], outline = initial, calls: AgentCall[] = [], active = false, maxRounds = 1) =>
  partReviewRounds(maxRounds, 'face', { groupId: 'face', reviews }, outline, calls, active);
const states = (rounds: ReturnType<typeof observe>) => rounds.flatMap(round => [round.review.status, round.repair.status]);

test('one skip decision covers different reasons and requires a completed outline', () => {
  assert.deepEqual(partReviewSkip({}, 'completed', true), { skip: false, reason: '' });
  for (const group of [{ hiddenInReference: true },
    { outlineFromParent: { x: 0, y: 0, width: 10, height: 10 } }]) {
    for (const status of ['absent', 'unmarked', 'running']) assert.equal(partReviewSkip(group, status, true).skip, false);
    assert.equal(partReviewSkip(group, 'completed', false).skip, false);
    const decision = partReviewSkip(group, 'completed', true);
    assert.equal(decision.skip, true);
    const rounds = partReviewRounds(1, 'face', undefined, initial,
      [call('review', 10, true, true), call('repair', 20)], true, decision);
    assert.deepEqual(states(rounds), ['skipped', 'skipped']);
    assert.ok(rounds.every(round => round.review.detail === decision.reason));
    assert.ok(rounds.every(round => round.review.reportIndex === undefined && round.repair.reportIndex === undefined));
  }
});

test('one review remains active until its call finishes and a repaired outline needs no further review', () => {
  assert.deepEqual(states(observe([], initial, [call('review', 10)], true)), ['running', 'pending']);
  const first = review(initial, 'revise', 20);
  assert.deepEqual(states(observe([first], initial, [call('review', 10)], true)), ['running', 'pending']);
  assert.deepEqual(states(observe([first], initial, [call('review', 10, true), call('repair', 30)], true)), ['done', 'running']);
  first.repairedCandidateHash = svgHash(repaired1);
  assert.deepEqual(states(observe([first], repaired1, [call('repair', 30)], true)), ['done', 'running']);
  assert.deepEqual(states(observe([first], repaired1, [call('repair', 30, true)], true)), ['done', 'done']);
});

test('only the first quality review and its repair are displayed', () => {
  const reviews = [review(initial, 'revise', 20, repaired1), review(repaired1, 'revise', 50, repaired2)];
  const rounds = partReviewRounds(1, 'face', { groupId: 'face', reviews }, repaired2, [], false, undefined, 'done');
  assert.deepEqual(states(rounds), ['done', 'done']);
  assert.equal(rounds[0].review.reportIndex, 0);
  assert.equal(rounds[0].repair.reportIndex, 0);
});

test('a pass skips its repair and any later rounds', () => {
  const pass = review(initial, 'pass', 20);
  assert.deepEqual(states(observe([pass])), ['done', 'skipped']);
  assert.deepEqual(states(observe([pass], initial, [call('review', 30, true, true)], true, 2)),
    ['done', 'skipped', 'skipped', 'skipped']);
  const afterRepair = [review(initial, 'revise', 20, repaired1), review(repaired1, 'pass', 50)];
  assert.deepEqual(states(observe(afterRepair, repaired1, [], false, 2)), ['done', 'done', 'done', 'skipped']);
});

test('blocked inspections do not consume a quality round or hide their feedback', () => {
  let reviews = [review(initial, 'blocked', 20)];
  let rounds = observe(reviews);
  assert.equal(rounds[0].review.status, 'pending');
  assert.deepEqual(states(observe(reviews, initial, [call('review', 30)], true)), ['running', 'pending']);
  assert.equal(rounds[0].review.reportIndex, 0);
  reviews.push(review(initial, 'revise', 40, repaired1));
  rounds = observe(reviews, repaired1);
  assert.deepEqual(states(rounds), ['done', 'done']);
  assert.equal(rounds[0].review.reportIndex, 1);
});

test('stale or mismatched reports cannot mark current artwork complete or skip work', () => {
  assert.deepEqual(states(observe([review(initial, 'pass', 20)], repaired2)), ['pending', 'pending']);
  const reviews = [review(initial, 'revise', 20, repaired1)];
  assert.deepEqual(states(observe(reviews, Buffer.from('<svg>unrelated</svg>'))), ['pending', 'pending']);
  assert.deepEqual(states(partReviewRounds(1, 'face', { groupId: 'other', reviews }, repaired2, [], false)), ['pending', 'pending']);
});

test('repair retries, failures and replacement calls stay on the repair card', () => {
  const reviews = [review(initial, 'revise', 20)];
  const calls = [call('repair', 25, true), call('repair', 30, true), call('repair', 60, true, true)];
  assert.deepEqual(states(observe(reviews, initial, calls)), ['done', 'failed']);
  calls.push(call('repair', 70));
  assert.deepEqual(states(observe(reviews, initial, calls, true)), ['done', 'running']);
  assert.deepEqual(states(observe(reviews, initial, calls, false)), ['done', 'pending'], 'stopped requests do not stay running');
});

for (const [section, maxRounds] of [['part-layering', 1], ['clothing-part-layering', 2]] as const) test(`${section}: each card links to its own round and stage previews follow drafts`, () => {
  const reviews = [review(initial, 'revise', 20, repaired1), review(repaired1, 'revise', 50, repaired2)].slice(0, maxRounds);
  const rounds = observe(reviews, maxRounds === 1 ? repaired1 : repaired2, [], false, maxRounds);
  const steps = groupReviewSteps({ webReviewRounds: rounds }, section, 'face');
  assert.deepEqual(steps.map(step => step.status), maxRounds === 1 ? ['done', 'done'] : ['done', 'done', 'done', 'done']);
  assert.deepEqual(steps.map(step => step.artifacts[0].reviewIndex), maxRounds === 1 ? [0, 0] : [0, 0, 1, 1]);
  const report: ReviewReport = { groupId: 'face', reviews };
  assert.ok(reviewReportText(JSON.stringify(report), steps[0].artifacts[0]).includes(report.reviews[0].feedback));
  assert.ok(reviewReportText(JSON.stringify(report), steps[1].artifacts[0]).includes('已按本轮意见返修并自检'));
  const artifacts = groupArtifacts(section, { id: 'face' }, 0);
  const outline = `${section}/step09_outline/face/outline.svg`, draft = `${section}/parts/face.draft.svg`, final = `${section}/parts/face.svg`;
  const files = new Set([outline, draft, final]);
  const versions = { [outline]: '10:1', [draft]: '30:1', [final]: '20:1' };
  assert.equal(groupStagePreviewArtifacts('outline', artifacts, files, versions)[0].path, outline);
  assert.equal(groupStagePreviewArtifacts('completion', artifacts, files, versions)[0].path, draft);
  files.delete(draft);
  assert.equal(groupStagePreviewArtifacts('completion', artifacts, files, versions)[0].path, final);
  // A reduction rewritten after the part does not replace it in the completion panel.
  const reduced = `${section}/step10_reduce/depth01/face.svg`;
  files.add(reduced); Object.assign(versions, { [reduced]: '40:1' });
  assert.equal(groupStagePreviewArtifacts('completion', artifacts, files, versions)[0].path, final);
  files.delete(final);
  assert.equal(groupStagePreviewArtifacts('completion', artifacts, files, versions)[0].path, reduced);
  files.delete(reduced);
  assert.equal(groupStagePreviewArtifacts('completion', artifacts, files, versions)[0].path, outline);
});
