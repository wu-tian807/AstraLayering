import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { facialRigProgress } from '../facial-rig-progress.ts';

test('五官进度按步骤标记与验证警告生成只读卡片状态', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prepare = join(root, 'facial-rig/step01_preparation');
  const eyes = join(root, 'facial-rig/step02_eyes');
  await mkdir(prepare, { recursive: true });
  await mkdir(eyes, { recursive: true });
  await writeFile(join(prepare, 'parameters.json'), '{}\n');
  await writeFile(join(prepare, 'deformers.json'), '{}\n');
  await writeFile(join(prepare, '.completed'), '');
  await writeFile(join(eyes, '.running'), '');
  await writeFile(join(eyes, 'parameters.json'), '{}\n');
  await writeFile(join(eyes, 'deformers.json'), '{}\n');
  await writeFile(join(eyes, 'validation.json'), JSON.stringify({
    diagnostics: [{ severity: 'warning', code: 'FACIAL_MOUTH_COMBINATION', message: '组合偏差 1.2 px' }],
  }) + '\n');

  const files = new Set([
    'facial-rig/step01_preparation/parameters.json', 'facial-rig/step01_preparation/deformers.json',
    'facial-rig/step02_eyes/parameters.json', 'facial-rig/step02_eyes/deformers.json',
    'facial-rig/step02_eyes/validation.json',
  ]);
  const errors: string[] = [];
  const progress = await facialRigProgress(root, files, errors);

  assert.equal(progress.id, 'facial-rig');
  assert.equal(progress.states.step01_preparation, 'done');
  assert.equal(progress.states.step02_eyes, 'running');
  assert.equal(progress.products.step02_eyes, true);
  assert.equal(progress.messages.step02_eyes, '组合偏差 1.2 px');
  assert.deepEqual(progress.steps, []);
  assert.deepEqual(errors, []);
});
