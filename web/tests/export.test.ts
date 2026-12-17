import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { exportFixture } from '../../.agents/skills/live2d-maker/workflow/tests/export-fixture.ts';
import { exportCompletedRun } from '../../.agents/skills/live2d-maker/workflow/export.ts';
import { startWorkbench } from './workbench-server.ts';
import { snapshot } from '../snapshot.ts';

test('exported snapshot preserves section statuses and KRA previews without private sessions', async t => {
  const f = await exportFixture(t), destination = join(f.base, 'archive/case');
  const before = await snapshot(f.root, f.name, f.dir);
  await exportCompletedRun({ name: f.name, dir: f.dir, output: destination });
  const after = await snapshot(destination, f.name, join(f.base, 'archive'));
  assert.deepEqual(after.errors, []); assert.equal(after.canExport, true); assert.equal(after.canStop, false);
  assert.equal(after.sections.length, before.sections.length);
  assert.equal(after.files.some(path => path.includes('workspace')), false);
  for (const [index, section] of after.sections.entries()) {
    assert.equal(section.status, before.sections[index].status);
  }
  assert.ok(after.files.includes('character.kra'));
  assert.ok(after.files.includes('character.png'));
  assert.equal(after.files.some(path => path.startsWith('agents/')), false);
  assert.equal(after.sections[1].replies?.step01, undefined);
});

test('HTTP export downloads the shared ZIP; incomplete and stale-directory requests are refused', async t => {
  const f = await exportFixture(t);
  const { url: base } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.base, 'settings.json') });
  const url = base + '/api/export?' + new URLSearchParams({ dir: f.dir, name: f.name });
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition')!, /case.zip/);
  const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
  assert.deepEqual(Buffer.from(zip['case/character.kra']), f.kra);
  assert.ok(zip['case/preview.svg']);
  assert.equal((await fetch(base + '/api/export?' + new URLSearchParams({ dir: f.base, name: f.name }))).status, 409);
  await f.put('run.json', JSON.stringify({ ...f.run, status: 'failed' }));
  assert.equal((await fetch(url)).status, 400);
});
