import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { beginStep, checkStep, completeStep, readStep } from '../step-chain.ts';
import { requireStepInputs, runSection } from '../step-section.ts';

async function folder(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'step-chain-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'step01');
}

test('只看标记：缺失则运行，.running 续跑，.completed 沿用', async t => {
  const step = await folder(t);
  assert.deepEqual(await checkStep(step), { action: 'run', status: 'absent' });
  await beginStep(step, 'absent');
  await writeFile(join(step, 'draft.svg'), 'draft');
  assert.deepEqual(await checkStep(step), { action: 'continue', status: 'running' });
  // 续跑不动已有草稿。
  await beginStep(step, 'running');
  assert.equal(await readFile(join(step, 'draft.svg'), 'utf8'), 'draft');
  await completeStep(step);
  assert.deepEqual(await checkStep(step), { action: 'keep', status: 'completed' });
  assert.equal(await readFile(join(step, '.completed'), 'utf8'), '');
  await assert.rejects(beginStep(step, 'completed'), Error);
});

test('无标记的目录补上运行标记并保留已有文件', async t => {
  const step = await folder(t);
  await mkdir(step);
  await writeFile(join(step, 'leftover.svg'), 'old');
  assert.deepEqual(await checkStep(step), { action: 'continue', status: 'unmarked' });
  await beginStep(step, 'unmarked');
  assert.equal(await readFile(join(step, 'leftover.svg'), 'utf8'), 'old');
  assert.equal((await readStep(step)).status, 'running');
});

test('只在消费方检查实际使用的输入，保留已完成的生产步骤', async t => {
  const producer = await folder(t), directory = join(producer, '..'), consumer = join(directory, 'step02');
  await mkdir(producer);
  await mkdir(consumer);
  await writeFile(join(producer, '.completed'), '');
  await writeFile(join(consumer, 'draft.txt'), 'saved draft');
  const steps = [{ number: 1, requiredFiles: ['input.txt', 'unused.txt'] }, { number: 2, requiredFiles: ['result.txt'] }];
  const run = () => runSection({ directory, steps, async step(step, status) {
    if (step.id === 'step01') { assert.equal(status, 'completed'); return; }
    return async () => {
      await requireStepInputs(step.id, producer, ['input.txt']);
      await writeFile(join(consumer, 'result.txt'), await readFile(join(consumer, 'draft.txt')));
    };
  } });
  await assert.rejects(run(), error => error instanceof Error && error.message.includes('step02') && error.message.includes(join(producer, 'input.txt')));
  assert.equal((await readStep(consumer)).status, 'running');
  assert.equal((await readStep(producer)).status, 'completed');
  await writeFile(join(producer, 'input.txt'), 'recovered');
  await run();
  assert.equal(await readFile(join(consumer, 'result.txt'), 'utf8'), 'saved draft');
  assert.equal((await readStep(consumer)).status, 'completed');
  await assert.rejects(readFile(join(producer, 'unused.txt')), { code: 'ENOENT' });
});

test('旧 JSON 标记照常读作完成或运行中', async t => {
  const step = await folder(t);
  await mkdir(step);
  await writeFile(join(step, '.running'), JSON.stringify({ inputs: {} }));
  assert.equal((await readStep(step)).status, 'running');
  await rm(join(step, '.running'));
  await writeFile(join(step, '.completed'), JSON.stringify({ stamp: 's', inputs: {}, outputs: {} }));
  assert.equal((await readStep(step)).status, 'completed');
});

test('步骤路径与标记必须是普通目录和普通文件', async t => {
  const step = await folder(t);
  await writeFile(step, 'not a directory');
  await assert.rejects(readStep(step), Error);
  await rm(step);
  await mkdir(join(step, '.completed'), { recursive: true });
  await assert.rejects(readStep(step), Error);
});
