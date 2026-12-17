import { prepareClothing as prepareReferences, recorded, interruptStep, draftDirectory } from '../../shared/tests/isolated.ts';
import { managedTask } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { createPreparationSteps, getPreparationDirectory, loadPreparedReferences } from '../preparation.ts';
import { taskDirectory, sectionDirectory } from '../../shared/paths.ts';
import { clothingPreparationStep, partSteps } from '../../shared/step-paths.js';
import { readRoleSession } from '../../shared/tests/isolated.ts';
import { referencePaths } from '../../shared/tests/prompt-input.ts';

// The person part steps the clothing preparation is built on.
const personSteps = [partSteps.standard, partSteps.simplified, partSteps.base];
async function markPerson(runName: string, step: string) {
  const task = await managedTask(taskDirectory(runName));
  await task.seed('part-layering', [], step);
}

async function fixture(t: TestContext) {
  const temporary = await mkdtemp(join(tmpdir(), 'clothing-preparation-'));
  const runName = `fixture-${randomUUID()}`, directory = getPreparationDirectory(runName);
  t.after(async () => { await rm(temporary, { recursive: true, force: true }); await rm(taskDirectory(runName), { recursive: true, force: true }); });
  const input = join(temporary, 'simplified-character.png'), generated = join(temporary, 'generated.png');
  await sharp({ create: { width: 96, height: 128, channels: 4, background: '#c0c0c0' } }).png().toFile(input);
  await sharp({ create: { width: 96, height: 128, channels: 4, background: '#80a0c080' } }).png().toFile(generated);
  const upstream = join(directory, 'simplified-subject.png');
  await mkdir(dirname(upstream), { recursive: true });
  await copyFile(input, upstream);
  await copyFile(input, join(dirname(upstream), 'standard.png'));
  const base = join(dirname(upstream), 'base-subject.png');
  await sharp({ create: { width: 96, height: 128, channels: 4, background: '#a0b0c0' } }).png().toFile(base);
  for (const step of personSteps) await markPerson(runName, step);
  const calls: AgentTask[] = [];
  const steps = createPreparationSteps({ async run(task) {
    calls.push(task);
    return { text: JSON.stringify({ error: null }), images: [{ savedPath: generated }] };
  } });
  return { temporary, directory, runName, input, upstream, base, generated, calls, steps };
}

test('preparation sends clothed and base references in order through one configured image task and resumes without external input', async t => {
  const f = await fixture(t);
  const refs = await prepareReferences({ runName: f.runName }, f.steps);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0].prompt, /\{image_generation_tool_name\}/);
  assert.deepEqual(referencePaths(f.calls[0].prompt), [refs.originalImage, f.base]);
  assert.equal(f.calls[0].step, 'clothing_preparation');
  assert.deepEqual(await readFile(refs.originalImage!), await readFile(f.input));
  assert.deepEqual(await readFile(refs.baseSubject), await readFile(f.generated));
  assert.equal(refs.baseSubject, refs.simplifiedSubject);
  assert.equal((await recorded(join(f.directory, 'clothing-part-layering', clothingPreparationStep))).state, 'completed');
  await rm(f.input);
  f.calls.length = 0;
  assert.deepEqual(await prepareReferences({ runName: f.runName }, f.steps), refs);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await loadPreparedReferences(f.runName), refs);
});

test('2K 的衣服参考在交付前超分，后处理失败后沿用已生成的 PNG', async t => {
  const f = await fixture(t);
  const standard = join(dirname(f.upstream), 'standard.png');
  await sharp({ create: { width: 1536, height: 2048, channels: 4, background: '#c0c0c0' } }).png().toFile(standard);
  const input = { runName: f.runName, size: '2K' as const };
  let attempts = 0;
  const upscale = async (bytes: Buffer) => {
    if (++attempts === 1) throw new Error('测试超分中断');
    return sharp(bytes).resize(384, 512).png().toBuffer();
  };
  await assert.rejects(prepareReferences(input, f.steps, undefined, { upscale }), Error);
  await assert.rejects(readFile(join(f.directory, 'clothing.png')), { code: 'ENOENT' });
  const refs = await prepareReferences(input, f.steps, undefined, { upscale });
  const metadata = await sharp(refs.baseSubject).metadata();
  assert.deepEqual([metadata.width, metadata.height], [1536, 2048]);
  assert.equal((await sharp(refs.baseSubject).stats()).isOpaque, false);
  assert.equal(f.calls.length, 1);
  assert.equal(attempts, 2);
});

test('a missing clothing reference is reported by the consumer; removing its marker allows preparation', async t => {
  const f = await fixture(t);
  const refs = await prepareReferences({ runName: f.runName }, f.steps);
  const root = join(f.directory, 'clothing-part-layering');
  const prior = join(f.directory, 'parts/clothing/coat.svg');
  await mkdir(dirname(prior), { recursive: true });
  await writeFile(prior, '{}');
  const manager = await managedTask(f.directory);
  await manager.agent('clothing-part-layering/' + partSteps.outline, 'prior-reference', ['parts/clothing/coat.svg'], true, 'draw');
  await rm(refs.baseSubject);
  await assert.rejects(loadPreparedReferences(f.runName), Error);
  await prepareReferences({ runName: f.runName }, f.steps);
  assert.equal(f.calls.length, 1);
  assert.equal((await readRoleSession(root, 'draw'))?.threadId, 'prior-reference');
  const outline = await manager.execution('clothing-part-layering/' + partSteps.outline);
  await (await import('../../workflow/executions.ts')).writeExecution(f.directory, { ...outline, inputs: ['clothing.png'] });
  await manager.recover('clothing-part-layering/' + clothingPreparationStep, 'retry');
  await prepareReferences({ runName: f.runName }, f.steps);
  assert.equal(f.calls.length, 2);
  assert.equal(await readRoleSession(root, 'draw'), undefined);
  await assert.rejects(readFile(prior), { code: 'ENOENT' });
  await loadPreparedReferences(f.runName);
});

test('missing native image tool leaves a retryable preparation without fake output', async t => {
  const f = await fixture(t);
  const failed = createPreparationSteps({ async run() { throw new Error('image_generation unavailable'); } });
  await assert.rejects(prepareReferences({ runName: f.runName }, failed), Error);
  await readFile(f.upstream);
  await assert.rejects(readFile(join(f.directory, 'simplified-character.png')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.directory, 'clothing.png')), { code: 'ENOENT' });
  assert.notEqual((await recorded(join(f.directory, 'clothing-part-layering', clothingPreparationStep))).state, 'completed');
  await prepareReferences({ runName: f.runName }, f.steps);
  assert.equal(f.calls.length, 1);
});

test('reject invalid or empty-foreground images, normalize differing dimensions', async t => {
  for (const mode of ['invalid', 'opaque', 'wrong-size'] as const) {
    await t.test(mode, async t => {
      const f = await fixture(t);
      if (mode === 'invalid') await writeFile(f.generated, 'not an image');
      else if (mode === 'opaque') await copyFile(f.input, f.generated);
      else await sharp({ create: { width: 32, height: 32, channels: 4, background: '#aabbcc80' } }).png().toFile(f.generated);
      if (mode === 'wrong-size') {
        const refs = await prepareReferences({ runName: f.runName }, f.steps);
        const m = await sharp(refs.baseSubject).metadata();
        assert.equal(m.width, 96); assert.equal(m.height, 128);
      } else {
        await assert.rejects(prepareReferences({ runName: f.runName }, f.steps));
        assert.notEqual((await recorded(join(f.directory, 'clothing-part-layering', clothingPreparationStep))).state, 'completed');
      }
    });
  }
});

test('loading missing references does not write', async t => {
  const f = await fixture(t);
  await assert.rejects(loadPreparedReferences(f.runName));
  await assert.rejects(readdir(join(f.directory, 'clothing-part-layering')), { code: 'ENOENT' });
});

test('new clothing generation requires the base reference before calling an agent', async t => {
  const f = await fixture(t);
  await rm(f.base);
  await assert.rejects(prepareReferences({ runName: f.runName }, f.steps), error => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.includes(f.base));
    return true;
  });
  assert.equal(f.calls.length, 0);
  await assert.rejects(readFile(join(f.directory, 'clothing.png')), { code: 'ENOENT' });
});

test('上游人物 preparation 未完成时不生成衣服参考', async t => {
  const f = await fixture(t);
  await interruptStep(join(sectionDirectory(f.runName, 'part-layering'), partSteps.base));
  await assert.rejects(prepareReferences({ runName: f.runName }, f.steps), Error);
  assert.equal(f.calls.length, 0);
});

test('衣服 preparation 不接受人物标准化选项', async t => {
  const f = await fixture(t);
  for (const standard of [true, false]) {
    await assert.rejects(prepareReferences({ runName: f.runName, standard }, f.steps), Error);
  }
  assert.equal(f.calls.length, 0);
});

test('衣服输出采用 standard 尺寸而非 simplified 尺寸，并记录自动处理', async t => {
  const f = await fixture(t);
  await sharp({ create: { width: 200, height: 200, channels: 4, background: '#8888' } }).png().toFile(join(dirname(f.upstream), 'standard.png'));
  const refs = await prepareReferences({ runName: f.runName }, f.steps);
  const m = await sharp(refs.baseSubject).metadata();
  assert.equal(m.width, 200); assert.equal(m.height, 200);
  const archive = join(await draftDirectory(join(f.directory, 'clothing-part-layering'), clothingPreparationStep), 'generation');
  const entries = await readdir(archive);
  assert.equal(entries.length, 1);
  assert.deepEqual(await readFile(join(archive, entries[0], 'original.png')), await readFile(f.generated));
  const report = JSON.parse(await readFile(join(archive, entries[0], 'normalization.json'), 'utf8'));
  assert.deepEqual(report.target, [200, 200]);
  await rm(archive, { recursive: true });
  await prepareReferences({ runName: f.runName }, f.steps);
  assert.equal(f.calls.length, 1);
  await loadPreparedReferences(f.runName);
  assert.equal((await sharp(join(f.directory, 'standard.png')).metadata()).width, 200);
});
