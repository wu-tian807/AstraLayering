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

async function fixture(t: TestContext, page: Page, extraLayers = '') {
  const { url } = await startWorkbench(t, {});
  const projects = [project('A'), project('B')];
  const image = await png('#dd795a');
  const doc = Buffer.from(zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="64" height="64"><layers>${extraLayers}<layer name="Paint" nodetype="paintlayer" visible="1" uuid="face"/></layers></IMAGE></DOC>`),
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
  return { open, projects, materialRequests, url, head, image };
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

test('mesh drags, reset and restore are preview-only', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open } = await fixture(t, page);
  await open();
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes('nine-axis')) writes.push(request.url());
  });
  assert.equal(await page.locator('#nine-axis-save').count(), 0);
  await selectFace(page);
  await selectKey(page, -30);
  const original = await grid(page);
  await drag(page, 12);
  assert.notEqual(await grid(page), original);
  await page.locator('#nine-axis-reset').click();
  assert.equal(await grid(page), original);
  await drag(page, -8);
  await page.locator('#nine-axis-restore').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.edited.length === 0);
  await selectFace(page);
  assert.equal(await grid(page), original);
  assert.deepEqual(writes, []);
});

test('a parent grid, edit hint, hit target and physics pause follow its visible descendants', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, head } = await fixture(t, page);
  const face = head.parts[0];
  Object.assign(face, { parent: 'warp' });
  Object.assign(head, { deformers: [{ id: 'warp', level: 'face', bbox: face.bbox, cols: 1, rows: 1, keyforms: face.keyforms }] });
  await open();
  await page.locator('[data-part="warp"]').click();
  const eye = page.locator('[data-layer="face"] [data-eye]');
  const editable = () => page.evaluate(() => (window as any).studioDiagnostics().nineAxis.editingKeyform);
  assert.equal(await editable(), true);
  await drag(page, 8);
  assert.deepEqual(await page.evaluate(() => (window as any).studioDiagnostics().nineAxis.edited), ['warp']);
  await eye.click();
  await page.locator('#nine-axis-overlay circle').first().waitFor({ state: 'detached' });
  assert.equal(await editable(), false);
  assert.equal(await page.locator('#nine-axis-reset').isDisabled(), true);
  await eye.click();
  await page.locator('#nine-axis-overlay circle').first().waitFor({ state: 'attached' });
  assert.equal(await editable(), true);
  await page.locator('#nine-axis-grid').uncheck();
  assert.equal(await editable(), false);
  await page.locator('#nine-axis-overlay circle').first().waitFor({ state: 'detached' });
});

test('invalid base documents preserve the installed edits and an invalid optional map permits the new base to open', async t => {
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
  assert.ok(await page.locator('#nine-axis-reset').isDisabled());
  await page.locator('#open-task').click();
  Object.assign(candidate.files.normal, { available: true, path: 'normal.png', version: '2' });
  const small = await png('#8080ff', 8);
  await page.route('**/studio-artifact?*path=normal.png*', r => r.fulfill({ body: small }));
  await choose.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().project === 'B');
  assert.equal((await diagnostics()).artifacts.normal.status, 'error');
  assert.equal((await diagnostics()).maps.normal, false);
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

test('a project without models discovers its first head and map, and retries physics without reloading either', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { projects: [a], url, image, materialRequests } = await fixture(t, page);
  a.nineAxis.available = false;
  await page.goto(url + '/studio?folder=/A&workspace=lighting');
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().artifacts?.nineAxis?.status === 'missing');
  a.nineAxis.available = true;
  Object.assign(a.files.normal, { available: true, path: 'normal.png', version: 'map-1' });
  Object.assign(a, { physics: { available: true, path: 'physics.json', version: '1' } });
  let mapReads = 0, physicsReads = 0;
  await page.route('**/studio-artifact?*path=normal.png*', r => { mapReads++; return r.fulfill({ body: image }); });
  await page.route('**/studio-artifact?*path=physics.json*', r => ++physicsReads === 1
    ? r.fulfill({ status: 503 }) : r.fulfill({ json: { version: 1, kind: 'physics', groups: [] } }));
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.maps.normal && d.nineAxis.loaded && d.artifacts.physics?.status === 'error';
  }, undefined, { timeout: 12_000 });
  await page.locator('#refresh-project').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().artifacts.physics.status === 'ready');
  assert.deepEqual([materialRequests, mapReads, physicsReads], [['/A'], 1, 2]);
});

test('same-document refresh preserves the layer session, both histories, lighting, tool and view when mixed becomes unavailable', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects: [a], image } = await fixture(t, page);
  a.previewMode = 'mixed';
  Object.assign(a.files.normal, { available: true, path: 'normal.png', version: '1' });
  await page.route('**/studio-artifact?*path=normal.png*', r => r.fulfill({ body: image }));
  const layer = { id: 'face', uuid: 'face', name: 'Paint', type: 'paintlayer', depth: 0, visible: true, opacity: 255, blend: 'normal' };
  let opens = 0;
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: true } }));
  await page.route('**/api/studio/layers/open?*', r => r.fulfill({ json: { session: 'session-' + ++opens, revision: 0, layers: [layer], baseline: true } }));
  await page.route('**/api/studio/layers/edit', r => {
    const { revision, state } = r.request().postDataJSON();
    return r.fulfill({ json: { revision: revision + 1, layers: [{ ...layer, ...state[0] }], baseline: true } });
  });
  await open('lighting');
  await page.waitForFunction(() => !!(window as any).studioDiagnostics().layerSession);
  await page.locator('[data-eye]').first().click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 1);
  await page.locator('[data-eye]').first().click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 2);
  await page.locator('#layer-undo').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 3);
  await page.locator('[data-view="color"]').click();
  await page.locator('[data-tool="light"]').click();
  const input = page.locator('#number-lightX');
  await input.fill('36'); await input.press('Enter');
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const before = await diag();
  assert.deepEqual([before.view, before.tool], ['lit', 'light']);
  a.previewMode = 'normal-depth';
  await page.route('**/api/studio/project?*', r => new URL(r.request().url()).searchParams.has('preview')
    ? r.fulfill({ status: 400, json: { error: 'mixed is stale' } }) : r.fulfill({ json: a }));
  await page.locator('#refresh-project').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().previewMode === 'normal-depth');
  const after = await diag();
  assert.deepEqual([after.settings, after.tool, after.view, after.layerStates, after.layerSession],
    [before.settings, before.tool, before.view, before.layerStates, before.layerSession]);
  assert.equal(opens, 1);
  assert.ok(await page.locator('#layer-undo').isEnabled());
  assert.ok(await page.locator('#layer-redo').isEnabled());
  await page.locator('#layer-undo').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 4);
  assert.ok(await page.locator('#layer-undo').isDisabled());
  a.files.document.version = '2';
  await page.locator('#refresh-project').click();
  await page.locator('#artifact-status').filter({ hasText: '保留当前编辑' }).waitFor();
  assert.equal(opens, 1, 'a redo-only history guards the base revision');
});

test('revision conflicts rediscover the base once, half framing permits reload, and picker switches clear head query intent', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { url, projects: [a] } = await fixture(t, page);
  const versions: string[] = [];
  await page.route('**/studio-artifact?*folder=%2FA*path=model.kra*', r => {
    versions.push(new URL(r.request().url()).searchParams.get('version')!);
    if (versions.length > 1) return r.fallback();
    a.files.document.version = '2';
    return r.fulfill({ status: 409 });
  });
  const requests: URL[] = [];
  page.on('request', req => { const u = new URL(req.url()); if (u.pathname.endsWith('/studio/project')) requests.push(u); });
  await page.goto(url + '/studio?folder=/A&workspace=nine-axis&nineStage=up&nineLevel=face');
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().nineAxis.loaded);
  assert.deepEqual(versions, ['1', '2']);
  assert.ok(requests.every(req => req.searchParams.get('nineStage') === 'up'));
  await page.locator('[data-framing="half"]').click();
  a.files.document.version = '3';
  await page.locator('#refresh-project').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().camera.mode === 'free');
  assert.equal(versions.at(-1), '3');
  await page.locator('#open-task').click();
  await page.locator('[data-project="B"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().project === 'B');
  const params = new URL(page.url()).searchParams;
  assert.equal(params.has('nineStage') || params.has('nineLevel'), false);
  assert.ok(requests.filter(u => u.searchParams.get('folder') === '/B').every(u => !u.searchParams.has('nineStage')));
  await page.locator('[data-nine-level="face"]').click();
  assert.equal(new URL(page.url()).searchParams.get('nineLevel'), 'face');
});

test('a superseded missing-directory response cannot clear the new picker base or show its warning', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open } = await fixture(t, page);
  await open();
  const key = 'astra-studio-project-base', first = Promise.withResolvers<Route>();
  await page.route('**/api/studio/projects?*', r => new URL(r.request().url()).searchParams.get('dir') === '/old'
    ? first.resolve(r) : r.fulfill({ json: { directory: '/new', default: '/runs', projects: [] } }));
  await page.evaluate(k => localStorage.setItem(k, '/old'), key);
  await page.locator('#open-task').click();
  const obsolete = await first.promise;
  await page.locator('#task-dialog .dialog-close').click();
  await page.evaluate(k => localStorage.setItem(k, '/new'), key);
  await page.locator('#open-task').click();
  await page.locator('#project-directory').filter({ hasText: '/new' }).waitFor();
  await obsolete.fulfill({ status: 404, json: { missing: true, error: 'obsolete' } });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), '/new');
  assert.doesNotMatch(await page.locator('#toast').textContent() ?? '', /obsolete/);
});

test('repaired bindings reach a dirty head while malformed coupling remains isolated', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects: [a] } = await fixture(t, page);
  const binding = { available: true, path: 'bindings.json', version: '1' };
  Object.assign(a.files, { bindings: binding });
  Object.assign(a, { headCoupling: { available: true, path: 'coupling.json', version: '1' } });
  await page.route('**/studio-artifact?*path=coupling.json*', r => r.fulfill({ json: { corrupt: true } }));
  await page.route('**/studio-artifact?*path=bindings.json*', r => new URL(r.request().url()).searchParams.get('version') === '1'
    ? r.fulfill({ body: 'invalid' }) : r.fulfill({ json: { version: 2, shadows: [{ id: 'shade', shadowLayerUuid: 'shade', receiverPartIds: ['face'] }] } }));
  await open();
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  await page.waitForFunction(() => (window as any).studioDiagnostics().artifacts.headCoupling?.status === 'error');
  assert.equal((await diag()).artifacts.bindings.status, 'error');
  await selectFace(page);
  await drag(page, 6);
  const edited = await grid(page);
  binding.version = '2';
  const refreshed = page.waitForRequest(req => new URL(req.url()).searchParams.get('bindings') === '2');
  await page.locator('#refresh-project').click();
  await refreshed;
  await page.waitForFunction(() => (window as any).studioDiagnostics().artifacts['nine-axis.projections']?.status === 'ready');
  assert.equal((await diag()).projections, 1);
  assert.equal(await grid(page), edited);
  assert.ok(await page.locator('#nine-axis-reset').isEnabled());
});

test('a persistent base revision conflict stops after one rediscovery', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { url } = await fixture(t, page);
  let reads = 0;
  await page.route('**/studio-artifact?*path=model.kra*', r => { reads++; return r.fulfill({ status: 409 }); });
  await page.goto(url + '/studio?folder=/A');
  await page.locator('#toast').filter({ hasText: '409' }).waitFor();
  assert.equal(reads, 2);
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().document), undefined);
});

async function withMapsAndShadows(t: TestContext, page: Page) {
  const f = await fixture(t, page, '<layer name="Shadow" nodetype="paintlayer" visible="1" uuid="shade"/>');
  const [project] = f.projects;
  project.previewMode = 'mixed';
  const normal = await png('#8080ff'), depth = await png('#707070');
  const bindings = { version: 2, shadows: [{ id: 'shade', shadowLayerUuid: 'shade', casterLayerUuids: ['face'], receiverLayerUuids: ['face'],
    casterPartId: 'face', receiverPartIds: ['face'] }] };
  for (const [name, ext] of [['normal', 'png'], ['depth', 'png'], ['bindings', 'json']]) {
    Object.assign(project.files, { [name]: { available: true, path: name + '.' + ext, version: '1' } });
  }
  await page.route('**/studio-artifact?*path=normal.png*', r => r.fulfill({ body: normal }));
  await page.route('**/studio-artifact?*path=depth.png*', r => r.fulfill({ body: depth }));
  await page.route('**/studio-artifact?*path=bindings.json*', r => r.fulfill({ json: bindings }));
  await page.route('**/api/studio/nine-axis/materials?*', async r => {
    const stack = flatPaintStack(['face', 'shade']);
    Object.assign(stack[0], { blend: 'screen', name: 'Paint' });
    stack[1].parts = ['__studio__/shade'];
    const image = 'data:image/png;base64,' + f.image.toString('base64');
    await r.fulfill({ json: { doc: f.head, paintStack: stack, version: project.nineAxis.version, textures: [image, image],
      studioLayers: [{ uuid: 'shade', bounds: [16, 16, 12, 12], projection: { casters: ['face'], receivers: ['face'] } }] } });
  });
  return f;
}

async function afterDraw(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

function transition(page: Page, type: 'pagehide' | 'pageshow', persisted = true) {
  return page.evaluate(([type, persisted]) => {
    window.dispatchEvent(new PageTransitionEvent(type, { persisted }));
  }, [type, persisted] as const);
}

test('BFCache pauses discovery and input, resumes the acknowledged native frame and releases the session on unload', async t => {
  const page = await openPage(t);
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.stack ?? e.message));
  const f = await withMapsAndShadows(t, page);
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const layer = { id: 'face', uuid: 'face', name: 'face', depth: 0, visible: true, opacity: 255,
    type: 'paintlayer', blend: 'normal', inheritAlpha: false, passThrough: null };
  let edits = 0, opens = 0, reads = 0, polls = 0;
  page.on('request', r => { if (new URL(r.url()).pathname === '/api/studio/project') polls++; });
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: true } }));
  await page.route('**/api/studio/layers/open?*', r => {
    opens++;
    return r.fulfill({ json: { session: 'kept', revision: 0, baseline: true, layers: [layer] } });
  });
  await page.route('**/api/studio/layers/edit', r => {
    edits++;
    return r.fulfill({ json: { revision: 1, baseline: false, layers: [{ ...layer, ...r.request().postDataJSON().state[0] }] } });
  });
  const delayed = Promise.withResolvers<Route>();
  await page.route('**/studio-layer-asset?*', r => ++reads === 1 ? delayed.resolve(r) : r.fulfill({ body: f.image }));
  await page.clock.install();
  await f.open();
  await selectFace(page);
  await selectKey(page, -30);
  await drag(page, 8);
  await page.locator('[data-workspace="lighting"]').click();
  await page.locator('[data-view="lit"]').click();
  await page.locator('#effect-nine-axis').check();
  await page.locator('[data-eye]').first().click();
  const frame = await delayed.promise;
  const before = await diag(), beforePolls = polls;
  assert.deepEqual([before.layerRevision, before.layerRenderedRevision], [1, 0]);
  await transition(page, 'pagehide');
  await page.mouse.move(5, 5);
  await page.clock.fastForward(12_000);
  await frame.fulfill({ body: f.image });
  const hidden = await diag();
  assert.equal(polls, beforePolls);
  assert.deepEqual([hidden.layerSession, hidden.layerRenderedRevision, hidden.nineAxis, hidden.settings],
    ['kept', 0, before.nineAxis, before.settings]);
  await transition(page, 'pageshow');
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 1);
  const restored = await diag();
  assert.ok(polls > beforePolls);
  assert.deepEqual([restored.layerSession, restored.nineAxis, restored.workspace, restored.effects.follow],
    ['kept', before.nineAxis, 'lighting', true]);
  assert.deepEqual([opens, edits, reads], [1, 1, 2]);
  assert.ok(await page.locator('#layer-undo').isEnabled());
  const nextPoll = page.waitForRequest('**/api/studio/project?*');
  await page.clock.fastForward(4100);
  await nextPoll;
  const close = page.waitForRequest('**/api/studio/layers/close');
  await transition(page, 'pagehide', false);
  assert.deepEqual((await close).postDataJSON(), { session: 'kept' });
  await transition(page, 'pageshow');
  const unloaded = await diag();
  assert.deepEqual(errors, []);
  assert.deepEqual([unloaded.nineAxis.loaded, unloaded.layerSession, unloaded.document, unloaded.source], [false, null, undefined, null]);
});

test('explicit diagnostic views keep a held pose and static eyes reflect the installed frame without Krita', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await withMapsAndShadows(t, page);
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  await f.open();
  await selectKey(page, -30);
  await page.locator('[data-workspace="mask"]').click();
  const eye = page.locator('[data-layer="shade"] [data-eye]'), projection = page.locator('[data-shadow="shade"] input');
  await afterDraw(page);
  assert.equal((await diag()).presentation, 'head');
  assert.match(await page.locator('#gpu-blends').innerText(), /Paint.*screen/);
  assert.ok(await projection.isEnabled());
  await projection.uncheck();
  assert.equal(await eye.getAttribute('aria-pressed'), 'false');
  const held = (await diag()).nineAxis.basePose;
  await page.locator('[data-view="lit"]').click();
  await afterDraw(page);
  assert.equal((await diag()).presentation, 'static');
  assert.ok(await eye.isDisabled());
  assert.equal(await eye.getAttribute('aria-pressed'), 'true');
  assert.ok(await projection.isChecked());
  assert.ok(await projection.isDisabled());
  assert.ok(await page.locator('#effect-shadows').isDisabled());
  assert.match(await page.locator('#layer-note').innerText(), /待同步/);
  await page.locator('[data-workspace="nine-axis"]').click();
  const channels = new Set<string>();
  for (const channel of ['lit', 'normal', 'depth', 'split']) {
    await page.locator(`[data-view="${channel}"]`).click();
    await afterDraw(page);
    const d = await diag();
    assert.deepEqual([d.presentation, d.view, d.effects.posed], ['static', channel, false]);
    assert.deepEqual(d.nineAxis.basePose, held);
    channels.add(await pixels(page));
  }
  assert.equal(channels.size, 4);
  await page.locator('[data-workspace="lighting"]').click();
  await page.locator('[data-tool="light"]').click();
  await afterDraw(page);
  const lit = await pixels(page);
  await page.locator('[data-position="left"]').click();
  await afterDraw(page);
  assert.notEqual(await pixels(page), lit);
  await page.getByText('诊断', { exact: true }).click();
  await page.locator('#show-shading').check();
  assert.equal((await diag()).view, 'shading');
  await page.locator('[data-view="color"]').click();
  await afterDraw(page);
  assert.deepEqual([(await diag()).presentation, (await diag()).tool], ['head', 'move']);
  assert.deepEqual((await diag()).nineAxis.basePose, held);
  assert.equal(await eye.getAttribute('aria-pressed'), 'false');
  assert.ok(await eye.isEnabled());
  assert.ok(await page.locator('#layer-undo').isEnabled());

  // A newly connected Krita session consumes the same visibility intent.
  const native = ['face', 'shade'].map(id => ({ id, uuid: id, name: id, type: 'paintlayer',
    visible: true, opacity: 255, depth: 0, blend: 'normal', inheritAlpha: false, passThrough: null }));
  const edits: { id: string; visible: boolean }[][] = [];
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: true } }));
  await page.route('**/api/studio/layers/open?*', r => r.fulfill({ json: { session: 'native', revision: 0, baseline: true, layers: native } }));
  await page.route('**/api/studio/layers/edit', r => {
    const { state } = r.request().postDataJSON();
    edits.push(state);
    return r.fulfill({ json: { revision: 1, baseline: false, layers: native.map((l, i) => ({ ...l, ...state[i] })) } });
  });
  await page.route('**/studio-layer-asset?*', r => r.fulfill({ body: f.image }));
  await page.locator('[data-view="lit"]').click();
  await page.locator('#layer-retry').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 1);
  assert.equal(edits.length, 1);
  assert.equal(edits[0].find(l => l.id === 'shade')?.visible, false);
  assert.equal(await eye.getAttribute('aria-pressed'), 'false');
  assert.ok(await page.locator('#layer-undo').isEnabled());
});

test('surface preview owns its shadow-filtered snapshot and hands the canvas back on workspace exit', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await withMapsAndShadows(t, page);
  const filtered = await png('#449933');
  const layers = ['face', 'shade'].map(id => ({ id, uuid: id, name: id, depth: 0, visible: true, opacity: 255, type: 'paintlayer',
    blend: 'normal', inheritAlpha: false, passThrough: null }));
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: true } }));
  await page.route('**/api/studio/layers/open?*', r => r.fulfill({ json: { session: 'surface', revision: 0, baseline: true, layers } }));
  await page.route('**/api/studio/layers/preview', r => r.fulfill({ body: filtered }));
  const requests: string[][] = [];
  const interrupted = Promise.withResolvers<Route>();
  await page.route('**/api/studio/layers/surfaces', r => {
    requests.push(r.request().postDataJSON().hidden);
    if (requests.length === 1) return interrupted.resolve(r);
    return r.fulfill({ json: { width: 64, height: 64, color: 'composite.png', variant: 'filtered', layers: [{
      id: 'face', partId: 'face', name: 'face', visible: true, opacity: 255, bounds: { x: 0, y: 0, width: 64, height: 64 },
      original: 'part-0-original.png', masked: 'part-0-masked.png' }] } });
  });
  await page.route('**/studio-surface-asset?*', r => {
    assert.equal(new URL(r.request().url()).searchParams.get('variant'), 'filtered');
    return r.fulfill({ body: filtered, contentType: 'image/png' });
  });
  await f.open();
  await selectKey(page, -30);
  await page.locator('[data-workspace="lighting"]').click();
  await page.locator('[data-view="color"]').click();
  await page.locator('#effect-shadows').uncheck();
  await afterDraw(page);
  const original = await pixels(page);
  await page.locator('#surface-panel summary').click();
  await page.locator('#surface-prepare').click();
  const pending = await interrupted.promise;
  await transition(page, 'pagehide');
  await pending.fulfill({ status: 503 });
  await transition(page, 'pageshow');
  await page.locator('#surface-close').waitFor({ state: 'visible' });
  await afterDraw(page);
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  assert.deepEqual(requests, [['shade'], ['shade']]);
  assert.deepEqual([(await diag()).presentation, (await diag()).effects.posed], ['surface', false]);
  assert.ok(await page.locator('.layer-panel').evaluate((el: HTMLElement) => el.inert));
  const rest = await pixels(page);
  assert.notEqual(rest, original);
  await page.locator('#surface-visible').uncheck();
  await transition(page, 'pagehide');
  await transition(page, 'pageshow');
  assert.deepEqual(requests, [['shade'], ['shade']]);
  assert.equal((await diag()).surface.poses.face.visible, false);
  await page.waitForFunction(rest => (document.querySelector('#stage') as HTMLCanvasElement).toDataURL() !== rest, rest);
  await page.locator('[data-workspace="mask"]').click();
  await afterDraw(page);
  assert.equal((await diag()).presentation, 'head');
  assert.equal((await diag()).surface.active, false);
  assert.equal(await page.locator('.layer-panel').evaluate((el: HTMLElement) => el.inert), false);
  assert.equal((await diag()).nineAxis.value, -30);
  assert.equal(await pixels(page), original);
});
