import { managedTask } from './managed-task.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { dressupDecisionPath, readDressup } from '../part/dressup.ts';
import { markBaseStep } from './dressup-fixture.ts';
import { resolveShadowInput } from '../../shadow/input.ts';

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dressup-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, task: join(root, 'case') };
}
const png = (red: number) => sharp({ create: { width: 2, height: 2, channels: 4, background: { r: red, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();

test('换装判断在素体步骤完成后才生效，按记录读取', async t => {
  const f = await fixture(t);
  assert.equal(await readDressup(f.task), undefined);
  await markBaseStep(f.task, false);
  assert.equal(await readDressup(f.task), false);
  await markBaseStep(f.task, true);
  assert.equal(await readDressup(f.task), true);
  await writeFile(dressupDecisionPath(f.task), JSON.stringify({ version: 1, dressed: 'no' }));
  await assert.rejects(readDressup(f.task), Error);
});

test('没有判断记录时不按像素推断换装', async t => {
  const f = await fixture(t), references = f.task;
  await markBaseStep(f.task);
  assert.equal(await readDressup(f.task), undefined);
  await mkdir(references, { recursive: true });
  await writeFile(join(references, 'simplified-subject.png'), await png(200));
  await writeFile(join(references, 'base-subject.png'), await png(200));
  assert.equal(await readDressup(f.task), undefined);
  await writeFile(join(references, 'base-subject.png'), await png(10));
  assert.equal(await readDressup(f.task), undefined);
});

test('未换装时阴影只读取人物结构；换装后读取两组结构', async t => {
  const f = await fixture(t);
  for (const path of ['character.kra', 'character.png',
    'simplified-subject.png', 'groups.json', 'occlusion.json']) {
    await mkdir(join(f.task, path, '..'), { recursive: true }); await writeFile(join(f.task, path), 'x');
  }
  await markBaseStep(f.task, false);
  const manager = await managedTask(f.task);
  await manager.seed('character-assembly', ['character.kra', 'character.png'], 'step01');
  const files = () => manager.run(async () => (await resolveShadowInput('case', f.root)).structureFiles.map(path => relative(f.task, path)));
  assert.deepEqual(await files(), ['groups.json', 'occlusion.json']);
  for (const name of ['groups.json', 'occlusion.json']) {
    await mkdir(join(f.task, 'clothing-part-layering'), { recursive: true }); await writeFile(join(f.task, 'clothing-' + name), 'x');
  }
  assert.equal((await files()).length, 2);
  await markBaseStep(f.task, true);
  assert.equal((await files()).length, 4);
});
