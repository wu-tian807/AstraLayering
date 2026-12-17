import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readStep } from '../step-chain.ts';
import { runSection, StepInputError } from '../step-section.ts';
import { managedTask } from './managed-task.ts';

test('可插入新步骤，工作草稿和旧标记均不能冒充交付，输入只在消费时检查', async t => {
  const root = await mkdtemp(join(tmpdir(), 'step-chain-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = await managedTask(root);
  const directory = join(root, 'example');
  const step = join(directory, 'step02_new');
  await mkdir(step, { recursive: true });
  await writeFile(join(step, '.completed'), 'ignored');
  assert.equal((await readStep(step)).status, 'absent');
  const events: string[] = [];
  const run = () => task.run(() => runSection({ directory, steps: [
    { number: 1, outputs: ['source.txt'] },
    { number: 2, note: 'new', inputs: ['source.txt'], outputs: ['output.txt'], optionalOutputs: ['preview.png'] },
  ], async step(current, status) {
    if (status === 'completed') return;
    return async () => {
      events.push(current.id);
      if (current.id === 'step01') await writeFile(join(root, 'source.txt'), 'upstream');
      else await writeFile(join(root, 'output.txt'), await readFile(join(root, 'source.txt')));
    };
  }, async finished(current) {
    if (current.id === 'step01') await writeFile(join(root, 'unused.txt'), 'not a delivery');
    return true;
  } }));
  await run();
  assert.equal((await readStep(step)).status, 'completed');
  assert.equal(await readFile(join(root, 'output.txt'), 'utf8'), 'upstream');
  const head = await task.history.head();
  await assert.rejects(task.history.read(head, 'unused.txt'));
  await task.recover('example/step02_new', 'retry');
  await rm(join(root, 'source.txt'));
  await assert.rejects(run(), StepInputError);
  assert.equal((await readStep(step)).status, 'absent');
  assert.equal((await readStep(join(directory, 'step01'))).status, 'completed');
  await writeFile(join(root, 'source.txt'), 'recovered');
  await run();
  assert.equal(await readFile(join(root, 'output.txt'), 'utf8'), 'recovered');
  assert.deepEqual(events, ['step01', 'step02_new', 'step02_new']);
});
