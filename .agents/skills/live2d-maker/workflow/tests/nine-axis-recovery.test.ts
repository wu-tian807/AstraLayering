import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import { runSection } from '../../shared/step-section.ts';
import { applyStepAction, applyTaskAction, listSteps, validStepId } from '../step-actions.ts';
import { acquireTaskLock, readRun } from '../state.ts';
import { runTask } from '../runner.ts';
import { modelSection } from '../model-section.ts';

test('v1 cannot start, continue, resume or retry, even via a standalone model section', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'v1-readonly-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  stubHistoryReader(t);
  const task = { dir, name: 'case' }, root = join(dir, task.name);
  const manager = await managedTask(root);
  const section = 'nine-axis', step = 'step02_angles', key = section + '/' + step;
  const raw = JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] });
  await writeFile(join(root, 'parameters.json'), raw);
  await manager.seed(section, ['parameters.json'], step);
  const head = await manager.history.head(), before = await readFile(join(root, 'run.json'));
  const execute = async (): Promise<never> => assert.fail('Unexpected dispatch');
  await assert.rejects(runTask(task, { execute }), /v1/);
  await assert.rejects(modelSection(root, { id: section, step }, execute), /v1/);
  for (const action of ['continue', 'resume', 'retry'] as const) {
    await assert.rejects(applyTaskAction({ ...task, action }), /v1/);
    await assert.rejects(applyStepAction({ ...task, section, step, action }), /v1/);
    await assert.rejects(modelSection(root, { id: section, step, key, recovery: action }, execute), /v1/);
  }
  const release = await acquireTaskLock(root);
  await release();
  assert.equal(await manager.history.head(), head);
  assert.deepEqual(await readFile(join(root, 'run.json')), before);
  assert.equal(await readFile(join(root, 'parameters.json'), 'utf8'), raw);
  assert.equal((await listSteps(root, section))[0].id, step);
});

test('重做角度再重做头发，从最新上游接手，撤出本步新增文件，保留视频', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'axes-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  stubHistoryReader(t);
  const root = join(dir, 'case');
  await mkdir(root);
  const manager = await managedTask(root);
  const section = 'nine-axis', angles = 'step02_angles', hair = 'step03_hair';
  const model = 'deformers.json', extra = 'physics.json';
  const write = (file: string, value: string) => writeFile(join(root, file), value);
  const retry = async (step: string) => {
    await applyStepAction({ dir, name: 'case', section, step, action: 'retry' });
    Object.assign(manager.state, await readRun(root));
  };
  const run = (value: string) => manager.run(() => runSection({
    directory: join(root, section),
    steps: [{ id: angles, number: 3, outputs: [model] },
      { id: hair, number: 4, inputs: [model], outputs: [model, extra] }],
    async step(step, status) {
      if (status === 'completed') return;
      return async () => {
        await write(model, value + step.id);
        if (step.id === hair) await write(extra, value);
      };
    },
  }));
  await write('videos.json', 'videos');
  await manager.seed(section, ['videos.json'], 'step01_video');
  await run('first');
  const first = await manager.history.head();
  await retry(angles);
  assert.deepEqual((await listSteps(root, section)).map(row => row.id), ['step01_video']);
  await run('second');
  await retry(hair);
  assert.equal(await readFile(join(root, model), 'utf8'), 'second' + angles);
  await assert.rejects(readFile(join(root, extra)), { code: 'ENOENT' });
  assert.equal((await manager.history.read(first, extra)).toString(), 'first');
  assert.equal(await readFile(join(root, 'videos.json'), 'utf8'), 'videos');
  assert.equal(validStepId(section, angles + '/left'), false);
});
