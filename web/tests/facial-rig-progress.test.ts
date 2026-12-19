import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { recordStep, putFile } from './execution-fixture.ts';
import { modelProgress } from '../model-progress.ts';

test('五官进度按执行索引与验证警告生成只读卡片状态', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-progress-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await recordStep(root, 'facial-rig/step03_mouth', 'completed', {outputs: ['parameters.json', 'deformers.json']});
  const eyes = await recordStep(root, 'facial-rig/step06_eyes', 'running', {name:'eyes'});
  const validation = eyes.workspace + '/validation.json';
  await putFile(root, validation, { diagnostics: [{severity:'warning',message:'组合偏差 1.2 px'}] });
  const files = new Set([validation, 'parameters.json', 'deformers.json']);
  const errors: string[] = [];
  const progress = (await modelProgress(root, files, errors, 'facial-rig', { active: true })).section;

  assert.equal(progress.id, 'facial-rig');
  assert.equal(progress.states.step03_mouth, 'done');
  assert.equal(progress.states.step06_eyes, 'running');
  assert.equal(progress.products.step06_eyes, true);
  assert.equal(progress.messages.step06_eyes, '组合偏差 1.2 px');
  assert.deepEqual(progress.steps.map(step => [step.id, step.status]), [
    ['step03_mouth', 'completed'], ['step06_eyes', 'running'],
  ]);
  assert.deepEqual(errors, []);
});
