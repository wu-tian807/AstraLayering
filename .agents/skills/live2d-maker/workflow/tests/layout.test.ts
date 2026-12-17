import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LayoutError } from '../layout.ts';
import { acquireTaskLock, configureRun, readRun, saveRun } from '../state.ts';

test('old layouts are detected without editing the task', async t => {
  const root = await mkdtemp(join(tmpdir(), 'old-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = join(root, 'run.json'), content = '{"version":1,"pipelines":{}}';
  await writeFile(run, content);
  await assert.rejects(readRun(root), LayoutError);
  assert.equal(await readFile(run, 'utf8'), content);
  assert.deepEqual(await readdir(root), ['run.json']);

  const references = join(root, 'part-layering', 'references');
  await mkdir(references, { recursive: true });
  await writeFile(join(references, 'preparation.json'), '{}');
  await assert.rejects(readRun(root), Error);
  await rm(run);
  await assert.rejects(acquireTaskLock(root), LayoutError);
  assert.deepEqual(await readdir(root), ['part-layering']);
});

test('versioned tasks round trip and incompatible tasks are rejected before acquiring a lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'task-version-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const run = await configureRun({ name: 'version', standard: false }, root);
  await saveRun(root, run);
  assert.equal((await readRun(root))?.version, 2);
  for (const version of [1, 3, undefined]) {
    const contents = JSON.stringify({ ...run, version });
    await writeFile(join(root, 'run.json'), contents);
    await assert.rejects(acquireTaskLock(root), LayoutError);
    await assert.rejects(configureRun({ name: 'version' }, root), LayoutError);
    assert.equal(await readFile(join(root, 'run.json'), 'utf8'), contents);
    assert.deepEqual(await readdir(root), ['run.json']);
  }
});
