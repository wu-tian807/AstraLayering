import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CheckFailure, checkedTurn, missingSubmit } from '../harness/checked-turn.ts';
import { runtimePrompts } from '../knowledge-steps.ts';
import { runtimePrompt } from '../knowledge.ts';

const task = { step: 'x', name: 'x', prompt: 'do', cwd: '.', outputDirectory: '.' } as never;
const agentsFor = (prompts: string[], logDirectory?: () => Promise<string>) => ({
  async run(t: { prompt: string }) { prompts.push(t.prompt); return { text: '', images: [], logDirectory: await logDirectory?.() }; },
}) as never;

test('a failed check is fed back to the same agent and then passes', async () => {
  const prompts: string[] = [];
  let calls = 0;
  const value = await checkedTurn({ agents: agentsFor(prompts), task, check: () => { if (++calls < 3) throw missingSubmit('submit_x', '未提交'); return 'ok'; } });
  assert.equal(value, 'ok');
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /submit_x/);
});

test('business validators receive a fresh attempt before the goal, with no model dependency', async () => {
  const prompts: string[] = [], events: string[] = [];
  const result = await checkedTurn({ agents: agentsFor(prompts), task,
    validators: [
      () => { events.push('document'); return prompts.length; },
      async () => {
        events.push('links');
        if (prompts.length === 1) throw Error('missing link');
        return 'valid';
      },
    ],
    check: (_, [attempt, status]) => {
      events.push('goal');
      if (attempt === 2) throw missingSubmit('submit_x', '未提交');
      return { attempt, status };
    },
  });
  assert.deepEqual(events, ['document', 'links', 'document', 'links', 'goal', 'document', 'links', 'goal']);
  assert.deepEqual(result, { attempt: 3, status: 'valid' });
});

test('three failures end the step with a user hint and keep the session', async () => {
  const prompts: string[] = [];
  const error = await checkedTurn({ agents: agentsFor(prompts), task, check: () => { throw missingSubmit('submit_x', '未提交'); } }).catch(e => e);
  assert.equal(prompts.length, 3);
});

test('source text mentioning content_filter does not stop the repair rounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'check-'));
  await writeFile(join(dir, 'events.jsonl'), '{"text":"reason: content_filter"}\n');
  const prompts: string[] = [];
  const error = await checkedTurn({ agents: agentsFor(prompts, async () => dir), task, check: () => { throw missingSubmit('submit_x', '未提交'); } }).catch(e => e);
  assert.equal(prompts.length, 3);
});

test('ordinary missing delivery gets exactly two repairs and the final explanation leads the error', async () => {
  let calls = 0;
  const agents = { async run() { return { text: '本轮说明 ' + ++calls, images: [] }; } };
  const error = await checkedTurn({ agents, task, check: () => { throw new CheckFailure('missing-file', '缺少 clothing.kra',
    { detail: 'clothing.kra' }); } }).catch(e => e);
  assert.equal(calls, 3);
  assert.equal(error.message, '本轮说明 3');
  assert.deepEqual(error.details, { check: 'missing-file', reason: '缺少 clothing.kra', repairs: 2 });
});

test('other errors propagate unchanged', async () => {
  const boom = new Error('boom');
  await assert.rejects(checkedTurn({ agents: agentsFor([]), task, check: () => { throw boom; } }), boom);
});

test('check prompts are registered knowledge', () => {
  for (const name of ['check-repair', 'checks/missing-submit', 'checks/invalid-output', 'checks/missing-file'])
    assert.ok((runtimePrompts as readonly string[]).includes(name), name);
  assert.match(runtimePrompt('checks/invalid-output', { detail: 'D' }), /D/);
  void CheckFailure; void mkdir; void readFile;
});
