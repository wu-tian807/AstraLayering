import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bodyPhysicsStep } from '../../shared/body-nine-axis.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { runContinuation } from '../../shared/step-continuation.ts';

// The integrated native-hair fixture covers task persistence and export.
// Check each interruption boundary on the actual prompts independently here.
test('body physics resumes each unit with its own prompt, including a no-op soft tissue turn', async () => {
  const step = stepKnowledge('body-nine-axis', bodyPhysicsStep);
  const rounds = step.rounds('main');
  const ids = ['initial', 'garments', 'soft-tissue', 'combined'];
  assert.deepEqual(rounds.map(r => r.id), ids);
  const prompts = rounds.map(round => step.render('main', {}, { round }));
  assert.ok(prompts.every(p => p.trim()));
  assert.equal(new Set(prompts).size, rounds.length);
  for (const [index, unit] of ids.entries()) {
    const completed: string[] = [], seen: string[] = [];
    let interrupt = true;
    const resume = () => runContinuation({
      rounds, completed,
      async run(round, { first, last }) {
        assert.equal(first, round.id === ids[0]);
        assert.equal(last, round.id === ids.at(-1));
        seen.push(round.id);
        if (round.id === unit && interrupt) {
          interrupt = false;
          throw Error('interrupted');
        }
      },
      async commit(round) { completed.push(round.id); },
    });
    await assert.rejects(resume(), /interrupted/);
    assert.deepEqual(completed, ids.slice(0, index));
    await resume();
    assert.deepEqual(seen, [...ids.slice(0, index + 1), ...ids.slice(index)]);
    assert.deepEqual(completed, ids);
  }
});
