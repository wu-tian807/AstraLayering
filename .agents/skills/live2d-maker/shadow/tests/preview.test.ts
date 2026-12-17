import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { inspectDraftPreview } from '../preview.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra-shadow-draft-')), task = join(root, 'case');
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = task, output = join(task, 'lighting');
  const refs = task;
  for (const dir of [source, output, refs, join(task, 'shadow')]) await mkdir(dir, { recursive: true });
  await writeFile(join(source, 'character.kra'), 'original KRA');
  for (const section of ['part-layering', 'clothing-part-layering']) {
    await mkdir(join(task, section), { recursive: true });
    await writeFile(join(task, section, 'groups.json'), '{"groups":[]}'); await writeFile(join(task, section, 'occlusion.json'), '{"layers":[]}');
  }

  const color = await sharp({ create: { width: 64, height: 96, channels: 4, background: { r: 200, g: 170, b: 140, alpha: .7 } } }).png().toBuffer();
  await writeFile(join(source, 'character.png'), color);
  await writeFile(join(refs, 'simplified-subject.png'), color);
  for (const [name, rgb] of [['normal', [128,128,255]], ['depth', [180,180,180]]] as const) {
    await sharp({ create: { width: 64, height: 96, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } } }).png().toFile(join(output, name + '.png'));
  }
  await writeFile(join(task, 'shadow/selection.json'), '{"mode":"mask","accepted":true}');
  return { root, task, source, output };
}
test('Unified studio discovers pending maps read-only, without changing inputs, coverage or completion', async t => {
  const f = await fixture(t), before = await readdir(f.output);
  const normal = await readFile(join(f.output, 'normal.png')), selection = await readFile(join(f.task, 'shadow/selection.json'));
  const result = await inspectDraftPreview('case', f.root);
  assert.equal(result?.status, 'draft-awaiting-visual-review'); assert.equal(result.width, 64); assert.equal(result.height, 96);
  assert.ok(result.normalLengthMaxError < 0.001);
  assert.deepEqual(await readdir(f.output), before);
  assert.deepEqual(await readFile(join(f.output, 'normal.png')), normal);
  assert.deepEqual(await readFile(join(f.task, 'shadow/selection.json')), selection);
  await mkdir(join(f.task, 'agents/progress'), { recursive: true });
  await mkdir(join(f.task, '.cache'), { recursive: true });
  await mkdir(join(f.task, '.cache/assembly'));
  for (const name of ['character.png','character.kra']) await writeFile(join(f.task, '.cache/assembly', name), await readFile(join(f.task, name)));
  await writeFile(join(f.task, 'run.json'), JSON.stringify({ version: 2, executions: { 'normal-depth/step01_normal-depth': 'e' } }));
  await writeFile(join(f.task, 'agents/progress/e.json'), JSON.stringify({ executionId: 'e', state: 'saving', baseCommit: 'a'.repeat(40), units: [] }));
  assert.equal((await inspectDraftPreview('case', f.root))?.status, 'awaiting-publication');
});
test('Invalid normals are not exposed as pending maps', async t => {
  const f = await fixture(t);
  await sharp({ create: { width: 64, height: 96, channels: 3, background: 'white' } }).png().toFile(join(f.output, 'normal.png'));
  assert.equal(await inspectDraftPreview('case', f.root), undefined);
});
