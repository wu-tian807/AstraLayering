import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import { runSection } from '../../shared/step-section.ts';
import { applyStepAction, listSteps, validStepId } from '../step-actions.ts';
import { readRun } from '../state.ts';

test('重做角度再重做头发，从最新上游接手，撤出本步新增文件，保留视频', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'axes-recovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  stubHistoryReader(t);
  const root = join(dir, 'case');
  await mkdir(root);
  const manager = await managedTask(root);
  const section = 'nine-axis', angles = 'step03_angles', hair = 'step04_hair';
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
