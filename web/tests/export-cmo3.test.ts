import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { exportFixture } from '../../.agents/skills/live2d-maker/workflow/tests/export-fixture.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

test('Cubism HTTP preflight reads KRA metadata and refuses lossy export before needing Krita', async t => {
  const xml = `<DOC><IMAGE width="8" height="8"><layers><layer uuid="${randomUUID()}"
    name="Sample" nodetype="paintlayer" visible="1" opacity="255" compositeop="overlay"/></layers></IMAGE></DOC>`;
  const fixture = await exportFixture(t, zipSync({ 'maindoc.xml': strToU8(xml) }));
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

test('Zipzi uses the task preflight and downloads a single editable file', async t => {
  const xml = `<DOC><IMAGE width="8" height="8"><layers><layer uuid="${randomUUID()}"
    name="Sample" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/></layers></IMAGE></DOC>`;
  const fixture = await exportFixture(t, zipSync({ 'maindoc.xml': strToU8(xml) }));
  const { url } = await startWorkbench(t, { defaultDir: fixture.dir, settingsPath: join(fixture.base, 'settings.json') });
  const page = await openPage(t, { locale: 'en' });
  if (!page) return;
  await page.goto(`${url}/?name=${fixture.name}&page=preview`);
  await page.locator('.flow-toolbar [data-cubism-export]').click();
  const dialog = page.locator('#cubism-export-dialog');
  const format = dialog.locator('select[name=format]');
  assert.deepEqual(await format.locator('option').evaluateAll(items => items.map(item => item.getAttribute('value'))),
    ['cmo3', 'moc3', 'zipzi', 'archive']);
  await format.selectOption('archive');
  assert.equal(await dialog.locator('[data-deformer-field]').isHidden(), true);
  await format.selectOption('zipzi');
  assert.equal(await dialog.locator('[data-deformer-field]').isHidden(), false);
  const action = dialog.locator('[data-check]');
  // Only the material pass needs Krita. Stub it to exercise the single-click preflight + download.
  await page.route('**/api/export/cmo3?*', route => route.fulfill({ body: Buffer.from('fixture') }));
  const inspected = page.waitForResponse('**/api/export/cmo3/inspect?*');
  const download = page.waitForEvent('download');
  await action.click();
  const response = await inspected;
  assert.equal(new URL(response.url()).searchParams.get('format'), 'zipzi');
  assert.equal((await response.json()).ok, true);
  assert.equal((await download).suggestedFilename(), fixture.name + '.zipzi');
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('.flow-toolbar [data-cubism-export]').click();
  await format.selectOption('moc3');
  await page.route('**/api/export/cmo3/inspect?*', route => route.fulfill({ json: {
    ok: true, hasBlocker: false, diagnostics: [{ severity: 'warning', message: 'Visible approximation' },
      { severity: 'info', message: 'Internal detail' }],
  } }));
  const runtime = page.waitForEvent('download');
  await action.click();
  assert.equal((await runtime).suggestedFilename(), fixture.name + '-moc3.zip');
  assert.deepEqual(await dialog.locator('ul li').allTextContents(), ['Visible approximation']);
  assert.ok(await dialog.isVisible());
  await format.selectOption('cmo3');
  assert.ok(await dialog.locator('ul').isHidden());
});

test('Studio export endpoints serve deliverables archive and preflight by folder', async t => {
  const xml = `<DOC><IMAGE width="8" height="8"><layers><layer uuid="${randomUUID()}"
    name="Sample" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/></layers></IMAGE></DOC>`;
  const fixture = await exportFixture(t, zipSync({ 'maindoc.xml': strToU8(xml) }));
  const { url } = await startWorkbench(t, { defaultDir: fixture.dir, settingsPath: join(fixture.base, 'settings.json') });
  const folder = join(fixture.dir, fixture.name);
  const project = await (await fetch(`${url}/api/studio/project?${new URLSearchParams({ folder })}`)).json();
  assert.equal(project.canExport, true);
  const inspect = await fetch(`${url}/api/studio/export/cmo3/inspect?${new URLSearchParams({ folder, format: 'zipzi' })}`);
  assert.equal(inspect.status, 200);
  assert.equal((await inspect.json()).ok, true);
  const archive = await fetch(`${url}/api/studio/export?${new URLSearchParams({ folder })}`);
  assert.equal(archive.status, 200);
  assert.equal(archive.headers.get('content-type'), 'application/zip');
});
