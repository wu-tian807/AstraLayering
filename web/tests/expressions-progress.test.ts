import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { expressionsProgress } from '../expressions-progress.ts';

test('表情差分进度按步骤标记、警告和总览生成只读卡片', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prepare = join(root, 'expressions/step01_preparation');
  const verify = join(root, 'expressions/step04_verify');
  await mkdir(prepare, { recursive: true });
  await mkdir(verify, { recursive: true });
  await writeFile(join(prepare, 'parameters.json'), '{}\n');
  await writeFile(join(prepare, 'deformers.json'), '{}\n');
  await writeFile(join(prepare, '.completed'), '');
  await writeFile(join(verify, '.running'), '');
  await writeFile(join(verify, 'deformers.json'), '{}\n');
  await writeFile(join(verify, 'parameters.json'), '{}\n');
  await writeFile(join(verify, 'validation.json'), JSON.stringify({
    diagnostics: [
      { severity: 'warning', code: 'EXPRESSION_ASSET_MISSING', message: '表情 吐舌 缺少素材：缺少姿势 tongue' },
      { severity: 'error', code: 'GALLERY_FAILED', message: '出图失败' },
    ],
  }) + '\n');
  await writeFile(join(verify, 'expressions-overview.svg'), '<svg/>\n');

  const files = new Set([
    'expressions/step01_preparation/parameters.json',
    'expressions/step01_preparation/deformers.json',
    'expressions/step04_verify/parameters.json',
    'expressions/step04_verify/deformers.json',
    'expressions/step04_verify/validation.json',
    'expressions/step04_verify/expressions-overview.svg',
  ]);
  const errors: string[] = [];
  const progress = await expressionsProgress(root, files, errors);

  assert.equal(progress.id, 'expressions');
  assert.equal(progress.states.step01_preparation, 'done');
  assert.equal(progress.states.step04_verify, 'running');
  assert.equal(progress.products.step04_verify, true);
  assert.equal(progress.messages.step04_verify, '表情 吐舌 缺少素材：缺少姿势 tongue\n出图失败');
  await writeFile(join(verify, 'expressions-overview.png'), 'png');
  files.add('expressions/step04_verify/expressions-overview.png');
  assert.equal((await expressionsProgress(root, files, errors)).previews.step04_verify.path,
    'expressions/step04_verify/expressions-overview.png');
  assert.equal(progress.previews.step04_verify.path, 'expressions/step04_verify/expressions-overview.svg');
  assert.deepEqual(progress.steps, []);
  assert.deepEqual(errors, []);
});
