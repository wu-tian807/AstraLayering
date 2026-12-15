import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { exportFixture } from '../../.agents/skills/live2d-maker/workflow/tests/export-fixture.ts';
import { startWorkbench } from './workbench-server.ts';

test('Cubism HTTP preflight reads KRA metadata and refuses lossy export before needing Krita', async t => {
  const fixture = await exportFixture(t);
  const xml = `<DOC><IMAGE width="8" height="8"><layers><layer uuid="${randomUUID()}"
    name="Sample" nodetype="paintlayer" visible="1" opacity="255" compositeop="overlay"/></layers></IMAGE></DOC>`;
  await fixture.put('shadow/step01_mask/character-shadowed.kra', zipSync({ 'maindoc.xml': strToU8(xml) }));
  const { url } = await startWorkbench(t, { defaultDir: fixture.dir, settingsPath: join(fixture.base, 'settings.json') });
  const params = new URLSearchParams({ name: fixture.name, dir: fixture.dir });
  const preflight = await fetch(`${url}/api/export/cmo3/inspect?${params}`);
  assert.equal(preflight.status, 200);
  const result = await preflight.json();
  assert.equal(result.ok, false);
  assert.equal(result.hasBlocker, true);
  assert.equal(result.diagnostics[0].severity, 'blocker');
  assert.equal(result.summary.meshes, 1);
  assert.equal(result.diagnostics[0].code, 'KRA_BLEND_UNSUPPORTED');
  const blocked = await fetch(`${url}/api/export/cmo3?${params}`);
  assert.equal(blocked.status, 422);
  assert.equal((await blocked.json()).report.summary.layers, 1);
  params.set('dir', fixture.base);
  assert.equal((await fetch(`${url}/api/export/cmo3/inspect?${params}`)).status, 409);
  const badFormat = await fetch(`${url}/api/export/cmo3/inspect?${new URLSearchParams({ name: fixture.name, dir: fixture.dir, format: 'psd' })}`);
  assert.equal(badFormat.status, 400);
  assert.ok((await badFormat.json()).error);
  const badMode = await fetch(`${url}/api/export/cmo3?${new URLSearchParams({ name: fixture.name, dir: fixture.dir, deformerMode: 'unknown' })}`);
  assert.equal(badMode.status, 400);
  assert.ok((await badMode.json()).error);
  assert.equal((await fetch(`${url}/cubism-export-dialog.js`)).status, 200);
});
