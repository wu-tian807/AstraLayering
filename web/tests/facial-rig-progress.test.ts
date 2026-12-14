import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { facialRigProgress } from '../facial-rig-progress.ts';

test('五官进度按步骤标记与验证警告生成只读卡片状态', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mouth = join(root, 'facial-rig/step03_mouth');
  const eyes = join(root, 'facial-rig/step92_legacy-eyes');
  await mkdir(mouth, { recursive: true });
  await mkdir(eyes, { recursive: true });
  await writeFile(join(mouth, 'parameters.json'), '{}\n');
  await writeFile(join(mouth, 'deformers.json'), '{}\n');
  await writeFile(join(mouth, '.completed'), '');
  await writeFile(join(eyes, '.running'), '');
  await writeFile(join(eyes, 'parameters.json'), '{}\n');
  await writeFile(join(eyes, 'deformers.json'), '{}\n');
  await writeFile(join(eyes, 'validation.json'), JSON.stringify({
    diagnostics: [{ severity: 'warning', code: 'FACIAL_MOUTH_COMBINATION', message: '组合偏差 1.2 px' }],
  }) + '\n');

  const files = new Set([
    'facial-rig/step03_mouth/parameters.json', 'facial-rig/step03_mouth/deformers.json',
    'facial-rig/step92_legacy-eyes/parameters.json', 'facial-rig/step92_legacy-eyes/deformers.json',
    'facial-rig/step92_legacy-eyes/validation.json',
  ]);
  const errors: string[] = [];
  const progress = await facialRigProgress(root, files, errors);

  assert.equal(progress.id, 'facial-rig');
  assert.equal(progress.states.step03_mouth, 'done');
  assert.equal(progress.states['step92_legacy-eyes'], 'running');
  assert.equal(progress.products['step92_legacy-eyes'], true);
  assert.equal(progress.messages['step92_legacy-eyes'], '组合偏差 1.2 px');
  assert.deepEqual(progress.steps, []);
  assert.deepEqual(errors, []);
});
