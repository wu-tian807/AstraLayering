import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Page, Route } from 'playwright';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { flatPaintStack } from '../../.agents/skills/live2d-maker/shared/tests/paint-stack-fixture.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

const png = (color: string, size = 64) => sharp({
  create: { width: size, height: size, channels: 4, background: color },
}).png().toBuffer();

function project(name: string) {
  return { folder: '/' + name, name, previewMode: 'mask', files: {
    document: { available: true, path: 'model.kra', version: '1' }, normal: { available: false }, depth: { available: false }, bindings: { available: false },
  }, nineAxis: { available: true, path: 'head.json', version: name + '-1' } };
}

async function fixture(t: TestContext, page: Page) {
  const { url } = await startWorkbench(t, {});
  const projects = [project('A'), project('B')];
  const image = await png('#dd795a');
  const doc = Buffer.from(zipSync({
    'maindoc.xml': strToU8('<DOC><IMAGE width="64" height="64"><layers><layer name="Paint" nodetype="paintlayer" visible="1" uuid="face"/></layers></IMAGE></DOC>'),
    'mergedimage.png': image,
  }));
  await page.route('**/api/studio/projects?*', r => r.fulfill({ json: { projects } }));
  await page.route('**/api/studio/project?*', r => {
    const folder = new URL(r.request().url()).searchParams.get('folder');
    return r.fulfill({ json: projects.find(p => p.folder === folder) });
  });
  await page.route('**/studio-artifact?*', r => r.fulfill({ body: doc }));
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: false } }));
  const rest = [[16, 16], [48, 16], [16, 48], [48, 48]];
  const head = { version: 2, kind: 'head-nine-axis', canvas: [64, 64], view: { x: 0, y: 0, width: 64, height: 64 },
    levels: [{ id: 'face', includes: ['face'] }], deformers: [],
    parts: [{ id: 'face', uuid: 'face', level: 'face', textureBounds: [16, 16, 32, 32], bbox: [16, 16, 48, 48], cols: 1, rows: 1,
      keyforms: { '-30': rest, '0': rest, '30': rest } }],
    parameters: [{ id: 'ParamAngleX', keys: [-30, 0, 30], min: -30, max: 30 }],
  };
  const materialRequests: string[] = [];
  await page.route('**/api/studio/nine-axis/materials?*', r => {
    const folder = new URL(r.request().url()).searchParams.get('folder')!;
    materialRequests.push(folder);
    return r.fulfill({ json: { doc: head, version: projects.find(p => p.folder === folder)!.nineAxis.version,
      paintStack: flatPaintStack(['face']), studioLayers: [], textures: ['data:image/png;base64,' + image.toString('base64')] } });
  });
  const open = async (workspace = 'nine-axis') => {
    await page.goto(url + '/studio?folder=/A&workspace=' + workspace);
    await page.waitForFunction(() => (window as any).studioDiagnostics?.().nineAxis.loaded);
  };
  return { open, projects, materialRequests };
}

const selectFace = (page: Page) => page.locator('[data-part="face"]').click();
const selectKey = (page: Page, key: number) => page.locator(`#nine-axis-keys [data-key="${key}"]`).click();
async function grid(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  return page.locator('#nine-axis-overlay .nine-grid').getAttribute('d');
}
const pixels = (page: Page) => page.locator('#stage').evaluate((el: HTMLCanvasElement) => el.toDataURL());
async function drag(page: Page, dx: number) {
  const point = page.locator('#nine-axis-overlay circle[data-index="0"]');
  await point.hover();
  const box = (await point.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + 2);
  await page.mouse.up();
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.edited.length > 0);
}

test('a save acknowledges its submitted keyforms and ignores a late response after switching projects', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects } = await fixture(t, page);
  await open();
  // Observe completion of the actual button handler, including discarded responses.
  await page.evaluate(async () => {
    const module = '/studio/nine-axis-panel.js';
    const { prototype } = (await import(module)).HeadNineAxisPanel;
    const save = prototype.save;
    prototype.save = function () { return (window as any).lastSave = save.call(this); };
  });
  let submitted = Promise.withResolvers<Route>();
  await page.route('**/api/studio/nine-axis/save', route => submitted.resolve(route));
  const save = page.locator('#nine-axis-save'), reset = page.locator('#nine-axis-reset');
  const submit = async () => {
    submitted = Promise.withResolvers<Route>();
    await save.click();
    return submitted.promise;
  };
  const acknowledge = async (route: Route, version: string) => {
    await route.fulfill({ json: { version } });
    await page.evaluate(() => (window as any).lastSave);
  };
  await selectFace(page);
  await selectKey(page, -30);
  await drag(page, 12);
  const persisted = await grid(page);
  const first = await submit();
  assert.equal(first.request().postDataJSON().version, 'A-1');
  await selectKey(page, 30);
  const originalB = await grid(page);
  await drag(page, -10);
  assert.notEqual(await grid(page), originalB);
  assert.ok(await reset.isEnabled());
  projects[0].nineAxis.version = 'A-2';
  await acknowledge(first, 'A-2');
  assert.ok(await save.isEnabled());
  assert.ok(await reset.isEnabled());
  assert.match(await page.locator('#nine-axis-status').innerText(), /未保存/);
  await selectKey(page, -30);
  assert.ok(await reset.isDisabled());
  assert.equal(await grid(page), persisted);
  await selectKey(page, 30);
  await reset.click();
  assert.equal(await grid(page), originalB);
  assert.ok(await save.isDisabled());

  await drag(page, 9);
  const submittedGrid = await grid(page);
  const second = await submit();
  assert.equal(second.request().postDataJSON().version, 'A-2');
  await reset.click();
  assert.equal(await grid(page), originalB);
  projects[0].nineAxis.version = 'A-3';
  await acknowledge(second, 'A-3');
  assert.ok(await save.isEnabled());
  await reset.click();
  assert.equal(await grid(page), submittedGrid);
  assert.ok(await save.isDisabled());

  await drag(page, 6);
  const late = await submit();
  await page.locator('#open-task').click();
  await page.locator('[data-project="B"]').click();
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.project === 'B' && d.nineAxis.loaded;
  });
  await selectFace(page);
  await drag(page, 7);
  const statusB = await page.locator('#nine-axis-status').innerText();
  await acknowledge(late, 'A-4');
  assert.equal(await page.locator('#nine-axis-status').innerText(), statusB);
  assert.ok(await reset.isEnabled());
  const b = await submit();
  assert.equal(b.request().postDataJSON().version, 'B-1');
  assert.equal(b.request().postDataJSON().folder, '/B');
  await acknowledge(b, 'B-2');
  assert.ok(await save.isDisabled());
});

test('missing documents, invalid KRA files and invalid maps leave the installed project and edits intact', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects: [, candidate], materialRequests } = await fixture(t, page);
  await open();
  await selectFace(page);
  const original = await grid(page);
  await drag(page, 12);
  const edited = await grid(page), canvas = await pixels(page);
  const diagnostics = () => page.evaluate(() => (window as any).studioDiagnostics());
  const before = await diagnostics();
  const choose = page.locator('[data-project="B"]');
  await page.locator('#open-task').click();
  candidate.files.document.available = false;
  await choose.click();
  await page.locator('#project-status').filter({ hasText: '尚未生成' }).waitFor();

  candidate.files.document.available = true;
  const badKra = '**/studio-artifact?*folder=%2FB*path=model.kra*';
  await page.route(badKra, r => r.fulfill({ body: 'corrupt archive' }));
  await choose.click();
  await page.waitForFunction(() => !(window as any).studioDiagnostics().busy &&
    !document.querySelector('#project-status')!.textContent!.includes('尚未生成'));
  await page.unroute(badKra);

  Object.assign(candidate.files.normal, { available: true, path: 'normal.png', version: '2' });
  const small = await png('#8080ff', 8);
  await page.route('**/studio-artifact?*path=normal.png*', r => r.fulfill({ body: small }));
  await choose.click();
  await page.locator('#project-status').filter({ hasText: '尺寸必须完全一致' }).waitFor();
  await page.locator('#task-dialog .dialog-close').click();
  const after = await diagnostics();
  assert.equal(after.project, 'A');
  assert.equal(after.workspace, before.workspace);
  assert.deepEqual(after.layerStates, before.layerStates);
  assert.deepEqual(after.nineAxis, before.nineAxis);
  assert.equal(await grid(page), edited);
  assert.equal(await pixels(page), canvas);
  assert.ok(!materialRequests.includes('/B'));
  await page.locator('#nine-axis-reset').click();
  assert.equal(await grid(page), original);
  assert.ok(await page.locator('#nine-axis-save').isDisabled());
});

test('a failed composite keeps the acknowledged edit and both history stacks, then retries only the frame', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open } = await fixture(t, page);
  const layer = { id: 'face', name: 'Paint', depth: 0, type: 'paintlayer', uuid: 'face',
    visible: true, opacity: 255, blend: 'normal', inheritAlpha: false, passThrough: null };
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: true } }));
  await page.route('**/api/studio/layers/open?*', r => r.fulfill({ json: { session: 'krita', revision: 0, layers: [layer], baseline: true } }));
  const edits: number[] = [], frames: number[] = [];
  const superseded = Promise.withResolvers<Route>();
  await page.route('**/api/studio/layers/edit', r => {
    const { state, revision } = r.request().postDataJSON();
    edits.push(revision);
    return r.fulfill({ json: { revision: revision + 1, layers: [{ ...layer, ...state[0] }], baseline: false } });
  });
  const colors = await Promise.all(['#336699', '#202020', '#43ae71'].map(c => png(c)));
  await page.route('**/studio-layer-asset?*', r => {
    const revision = Number(new URL(r.request().url()).searchParams.get('revision'));
    frames.push(revision);
    if (revision === 3 && frames.length === 3) return r.fulfill({ status: 503 });
    if (revision === 3 && frames.length === 4) return r.fulfill({ body: 'invalid PNG' });
    if (revision === 4) return superseded.resolve(r);
    return r.fulfill({ body: colors[(revision - 1) % colors.length], contentType: 'image/png' });
  });
  await open('mask');
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 0);
  const eye = page.locator('[data-eye]').first(), undo = page.locator('#layer-undo'), redo = page.locator('#layer-redo');
  await eye.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 1);
  await eye.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 2);
  const oldCanvas = await pixels(page);
  await undo.click();
  const retry = page.locator('#layer-retry');
  await page.locator('#layer-note').filter({ hasText: '读取失败' }).waitFor();
  const stale = await page.evaluate(() => (window as any).studioDiagnostics());
  assert.deepEqual([stale.layerRevision, stale.layerRenderedRevision, stale.layerBusy], [3, 2, true]);
  assert.equal(stale.layerStates[0].visible, false);
  assert.ok(await undo.isEnabled());
  assert.ok(await redo.isEnabled());
  assert.equal(await pixels(page), oldCanvas);
  await retry.click();
  await page.locator('#layer-note').filter({ hasText: /decoded|解码/i }).waitFor();
  assert.equal(await pixels(page), oldCanvas);
  await retry.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 3);
  assert.deepEqual(edits, [0, 1, 2]);
  assert.deepEqual(frames, [1, 2, 3, 3, 3]);
  assert.notEqual(await pixels(page), oldCanvas);
  assert.ok(await undo.isEnabled());
  assert.ok(await redo.isEnabled());
  assert.ok(await retry.isHidden());
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().layerBusy), false);

  await redo.click();
  const staleFrame = await superseded.promise;
  await eye.click();
  await staleFrame.fulfill({ status: 503 });
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 5);
  assert.deepEqual(edits, [0, 1, 2, 3, 4]);
  assert.deepEqual(frames.slice(-2), [4, 5]);
  assert.equal(await eye.getAttribute('aria-pressed'), 'false');
});
