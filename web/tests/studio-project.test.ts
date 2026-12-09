import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, realpath, readFile, writeFile, stat, symlink, rm, utimes } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { openPage } from './browser-page.ts';
import { startWorkbench } from "./workbench-server.ts";
import { studioArtifacts } from "../../.agents/skills/live2d-maker/shared/studio-artifacts.ts";
import { steps } from "../../.agents/skills/live2d-maker/character-assembly/steps.ts";
import { shadowArtifacts } from '../../.agents/skills/live2d-maker/shared/shadow.ts';
import { nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { DEFAULT_HEAD_XY_TO_Z, evaluateHeadCoupledPose, HEAD_ROLL_LIMIT, type HeadNineAxis, type HeadPose } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';
import { bodyNineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { flatPaintStack } from '../../.agents/skills/live2d-maker/shared/tests/paint-stack-fixture.ts';
import sharp from 'sharp';

async function fixture(t: any) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "astra-project-"))),
    dir = join(root, "runs"),
    name = "角色",
    project = join(dir, name);
  await mkdir(project, { recursive: true });
  const { url: base } = await startWorkbench(t, {
    defaultDir: dir,
    settingsPath: join(root, "settings.json"),
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const get = (override = {}) =>
    fetch(
      base +
        "/api/studio/project?" +
        new URLSearchParams({ folder: project, ...override }),
    );
  const put = async (path: string, value: string | Uint8Array = "fixture") => {
    const file = join(project, path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, value);
  };
  return { root, dir, name, project, base, get, put };
}
async function linkOutput(target: string, link: string) {
  if (process.platform === 'win32') {
    await mkdir(target, { recursive: true });
    await symlink(target, link, 'junction');
  } else {
    await writeFile(target, 'private');
    await symlink(target, link);
  }
}

test('project discovery skips artwork reads without provenance and shares digests until a file revision changes', async t => {
  const f = await fixture(t);
  await f.put(studioArtifacts.document, 'AAAA');
  await f.put(studioArtifacts.color, 'BBBB');
  const paths = [studioArtifacts.document, studioArtifacts.color].map(path => join(f.project, path));
  const fixed = new Date('2020-01-01');
  await utimes(paths[0], fixed, fixed);
  const reads = t.mock.method(fs, 'readFile');
  syncBuiltinESMExports();
  t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
  const counts = () => paths.map(path => reads.mock.calls.filter(call => call.arguments[0] === path).length);
  const discover = async () => {
    const r = await f.get();
    assert.equal(r.status, 200);
    return r.json();
  };
  await discover();
  assert.deepEqual(counts(), [0, 0]);
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  await f.put(shadowArtifacts.selection, JSON.stringify({
    version: 1, mode: 'mask', sourceKraHash: hash('AAAA'), sourceColorHash: hash('BBBB'),
  }));
  const polls = await Promise.all([discover(), discover(), discover()]);
  assert.ok(polls.every(p => p.maskStale === false));
  assert.deepEqual(counts(), [1, 1]);
  await f.put(studioArtifacts.document, 'CCCC');
  await utimes(paths[0], fixed, fixed);
  assert.equal((await discover()).maskStale, true);
  await discover();
  assert.deepEqual(counts(), [2, 1], 'ctime invalidates a same-size rewrite with restored mtime');
});

test('browser Back restores the installed Studio page and framing from the history cache', async t => {
  const page = await openPage(t, undefined, { channel: 'chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  if (!page) return;
  page.setDefaultTimeout(15_000);
  const f = await fixture(t);
  const image = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#f68256' } }).png().toBuffer();
  await f.put(studioArtifacts.document, zipSync({
    'maindoc.xml': strToU8('<DOC><IMAGE width="32" height="32"><layers><layer name="Paint" nodetype="paintlayer" visible="1" uuid="face"/></layers></IMAGE></DOC>'),
    'mergedimage.png': image,
  }));
  await f.put('run.json', '{"version":1,"status":"ready","sections":{}}');
  await page.goto(f.base + '/studio?folder=' + encodeURIComponent(f.project));
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.artifacts?.nineAxis && !d.layerBusy;
  });
  await page.locator('[data-framing="full"]').click();
  await page.waitForFunction(() => !(window as any).studioDiagnostics().camera.moving);
  const camera = await page.evaluate(() => (window as any).studioDiagnostics().camera);
  await page.evaluate(() => {
    addEventListener('pageshow', e => { (window as any).restored = e.persisted; }, { once: true });
  });
  await page.goto(f.base + '/studio/styles.css');
  await page.evaluate(() => history.back());
  await page.waitForURL('**/studio?*', { waitUntil: 'commit' });
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().document);
  const restored = await page.evaluate(() => ({ persisted: (window as any).restored, camera: (window as any).studioDiagnostics().camera }));
  assert.deepEqual(restored, { persisted: true, camera });
});

test('studio serves the shared physics module and panel', async t => {
  const { base } = await fixture(t);
  for (const name of ['model', 'recipe', 'renderer', 'cases']) {
    const path = `/studio/physics-${name}.js`;
    assert.equal((await fetch(base + path)).status, 404, path);
  }
  assert.equal((await fetch(`${base}/studio/head-physics.js`)).status, 404);
  for (const name of ['physics', 'physics-panel']) assert.equal((await fetch(`${base}/studio/${name}.js`)).status, 200);
});

test('studio discovers physics only at the standard artifact path', async t => {
  const f = await fixture(t), path = nineAxisArtifacts.headPhysics, legacy = 'nine-axis/physics.json';
  const config = { version: 1, kind: 'physics', groups: [] };
  await f.put('run.json', JSON.stringify({ version: 1, sections: {}, status: 'ready' }));
  await f.put(legacy, JSON.stringify(config));
  const project = await f.get();
  assert.equal(project.status, 200);
  assert.deepEqual((await project.json()).physics, { path, available: false, version: null, status: 'missing' });
  const artifact = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  assert.equal((await artifact(legacy)).status, 400);
  await f.put(path, '');
  assert.equal((await (await f.get()).json()).physics.available, false);
  await f.put(path, JSON.stringify(config));
  const delivered = (await (await f.get()).json()).physics;
  assert.deepEqual([delivered.path, delivered.available], [path, true]);
  assert.ok(delivered.version);
  assert.deepEqual(await (await artifact(path)).json(), config);
});

test('studio discovers preparation and then Body XYZ without changing the source or head and physics selection', async t => {
  const f = await fixture(t);
  const project = async () => {
    const response = await f.get();
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const { preparationDeformers, bodyYDeformers, bodyYRig } = bodyNineAxisArtifacts;
  await f.put(studioArtifacts.document);
  await f.put(nineAxisArtifacts.headPhysics, '{}');
  await f.put(nineAxisArtifacts.preparationDeformers, '{}');
  const before = await project();
  assert.deepEqual(before.bodyNineAxis, { path: preparationDeformers, available: false, version: null, stage: 'preparation', status: 'missing' });
  await f.put(preparationDeformers, JSON.stringify({ source: { document: studioArtifacts.document } }));
  await f.put(bodyYDeformers, '');
  const neutral = await project();
  assert.equal(neutral.bodyNineAxis.path, preparationDeformers);
  assert.equal(neutral.bodyNineAxis.available, true);
  assert.equal(neutral.bodyNineAxis.stage, 'preparation');
  await f.put(bodyYDeformers, '{}');
  const bodyY = await project();
  assert.deepEqual({ ...bodyY.bodyNineAxis, version: null }, { path: bodyYDeformers, available: true, version: null, stage: 'bodyY', status: 'ready' });
  await f.put(bodyYRig, '{}');
  const updated = await project();
  assert.notEqual(updated.bodyNineAxis.version, bodyY.bodyNineAxis.version);
  for (const key of ['files', 'nineAxis', 'physics']) assert.deepEqual(updated[key], before[key]);
  assert.equal(updated.bodyGeometryVersion, bodyY.bodyGeometryVersion);
  assert.notEqual(updated.bodyRecords.rig.version, bodyY.bodyRecords.rig.version);
  for (const path of ['body-nine-axis-model', 'body-nine-axis-render', 'body-pose/index', 'body-nine-axis-panel']) assert.equal((await fetch(f.base + '/studio/' + path + '.js')).status, 200);
});

test('physics opens as an empty editor and leaves workspace and canvas controls usable', async t => {
  const page = await openPage(t, { viewport: { width: 1400, height: 950 } });
  if (!page) return;
  const f = await fixture(t);
  const size = 64;
  const png = (background: string) => sharp({ create: { width: size, height: size, channels: 4, background } }).png().toBuffer();
  await f.put('run.json', JSON.stringify({ version: 1, sections: {}, status: 'ready' }));
  await f.put(studioArtifacts.document, zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="${size}" height="${size}"><layers><layer name="Paint" nodetype="paintlayer" visible="1"/></layers></IMAGE></DOC>`),
    'mergedimage.png': await png('#ce956b'),
  }));
  await f.put(studioArtifacts.normal, await png('#8080ff'));
  await f.put(studioArtifacts.depth, await png('#808080'));
  await page.route(f.base + '/api/studio/layers', route => route.fulfill({ json: { available: false } }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

  const physics = page.getByRole('tab', { name: '物理', exact: true });
  const placeholder = page.locator('#physics-workspace');
  const diagnostics = () => page.evaluate(() => (window as any).studioDiagnostics());
  await page.goto(f.base + '/studio?workspace=physics');
  const chooser = page.locator('#task-dialog');
  await chooser.locator('[data-project]').first().waitFor();
  assert.deepEqual(await chooser.locator('[data-project]').evaluateAll(items => items.map(item => item.getAttribute('data-project'))), [f.name]);
  assert.equal(await page.locator('[data-workspace="physics"]').getAttribute('aria-selected'), 'true');
  const [opened] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/studio/project'),
    chooser.locator('[data-project]').click(),
  ]);
  assert.ok(opened.ok(), await opened.text());
  await page.waitForFunction(() => (window as any).studioDiagnostics()?.busy === false);
  assert.equal((await diagnostics()).project, f.name, await page.locator('#project-status').innerText());
  assert.equal(await chooser.isVisible(), false);
  assert.ok(await placeholder.isVisible());

  await page.reload();
  await page.waitForFunction(name => {
    const studio = (window as any).studioDiagnostics?.();
    return studio?.project === name && !studio.busy;
  }, f.name);
  assert.equal(await page.getByRole('tab').count(), 5);
  assert.equal(await physics.getAttribute('aria-controls'), 'physics-workspace');
  assert.equal(await physics.getAttribute('aria-selected'), 'true');
  assert.ok(await placeholder.isVisible());
  assert.equal(await placeholder.locator('button:visible, input:visible, select:visible').count(), 0);
  assert.equal(await page.locator('[data-tool="disturb"], [data-tool="move"], #actual, #physics-overlay').count(), 0);
  assert.equal(await page.locator('[data-tool="light"]').isVisible(), false);
  assert.equal(await page.locator('#interaction-divider').isVisible(), false);
  assert.equal(await page.locator('.preview-effects input').count(), 4);
  assert.equal(await page.locator('#effect-shadows').isChecked(), false);
  assert.ok(await page.locator('#effect-shadows').isDisabled());
  assert.equal(await page.locator('#effect-physics').isChecked(), false);
  assert.ok(await page.locator('#effect-physics').isDisabled());
  assert.equal(await page.locator('#effect-nine-axis').isChecked(), false);
  assert.ok(await page.locator('#effect-nine-axis').isDisabled());
  assert.ok(await page.locator('#effect-lighting').isEnabled());

  const original = page.locator('[data-view="color"]'), lit = page.locator('[data-view="lit"]');
  await original.click();
  assert.equal((await diagnostics()).view, 'color');
  await lit.click();
  assert.equal((await diagnostics()).view, 'lit');
  const canvas = await page.locator('#stage').boundingBox();
  assert.ok(canvas);
  const x = canvas.x + canvas.width / 2, y = canvas.y + canvas.height / 2;
  const before = await diagnostics();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 32, y + 12);
  await page.mouse.up();
  assert.equal((await diagnostics()).tool, 'move');
  assert.notDeepEqual((await diagnostics()).projectedLight, before.projectedLight);
  const zoom = await page.locator('#zoom').innerText();
  await page.mouse.wheel(0, -240);
  await page.waitForFunction(value => document.querySelector('#zoom')?.textContent !== value, zoom);

  for (const [tab, panel] of [['mask', 'projection'], ['lighting', 'lighting'], ['nine-axis', 'nine-axis'], ['physics', 'physics']]) {
    const button = page.locator(`[data-workspace="${tab}"]`);
    await button.click();
    assert.equal(await button.getAttribute('aria-selected'), 'true');
    assert.ok(await page.locator(`#${panel}-workspace`).isVisible());
    assert.equal(new URL(page.url()).searchParams.get('workspace'), tab);
    const lightToggle = page.locator('[data-tool="light"]');
    assert.equal(await lightToggle.isVisible(), tab === 'lighting');
    if (tab === 'lighting') {
      await lightToggle.click();
      assert.equal((await diagnostics()).tool, 'light');
      assert.equal(await lightToggle.getAttribute('aria-pressed'), 'true');
      await lightToggle.click();
      assert.equal((await diagnostics()).tool, 'move');
      assert.equal(await lightToggle.getAttribute('aria-pressed'), 'false');
    }
  }
  const current = await diagnostics();
  assert.equal(current.physics.available, false);
  assert.deepEqual(['physicsCase', 'caseMarker'].filter(key => Object.hasOwn(current, key)), []);
  assert.deepEqual(errors, []);
});

test('head-only Studio follows around persistent XYZ offsets, resets the pose and ignores roll keys', { timeout: 40_000 }, async t => {
  const page = await openPage(t, { viewport: { width: 1280, height: 850 } });
  if (!page) return;
  const f = await fixture(t);
  const image = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#daa573' } }).png().toBuffer();
  const rest = [[0, 0], [64, 0], [0, 64], [64, 64]];
  const legacy: HeadNineAxis = {
    version: 2, kind: 'head-nine-axis', canvas: [64, 64], view: { x: 0, y: 0, width: 64, height: 64 },
    levels: [{ id: 'face', includes: ['face'] }], deformers: [],
    parts: [{ id: 'face', level: 'face', texture: 'layers/face.png', textureBounds: [0, 0, 64, 64],
      bbox: [0, 0, 64, 64], cols: 1, rows: 1, keyforms: { 0: rest, '-30': rest, 30: rest },
      keyformsY: { '-25': rest, 25: rest } }],
    headRoll: { pivot: [32, 40], parts: ['face'] },
    parameters: [{ id: 'ParamAngleX', min: -30, max: 30, keys: [-30, 0, 30] },
      { id: 'ParamAngleY', min: -25, max: 25, keys: [-25, 0, 25] },
      { id: 'ParamAngleZ', min: -HEAD_ROLL_LIMIT, max: HEAD_ROLL_LIMIT }],
  };
  await f.put('run.json', JSON.stringify({ version: 1, sections: {}, status: 'ready' }));
  await f.put(studioArtifacts.document, zipSync({
    'maindoc.xml': strToU8('<DOC><IMAGE width="64" height="64"><layers><layer name="Paint" nodetype="paintlayer" visible="1"/></layers></IMAGE></DOC>'),
    'mergedimage.png': image,
  }));
  const modelPath = nineAxisArtifacts.headRollDeformers;
  await f.put(modelPath, JSON.stringify(legacy));
  await f.put('nine-axis/step12_head-roll/.completed', '');
  let model = legacy;
  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => route.fulfill({
    json: { doc: model, paintStack: flatPaintStack(model.parts.map(part => part.id)),
      studioLayers: [], textures: ['data:image/png;base64,' + image.toString('base64')] },
  }));
  await page.route(f.base + '/api/studio/layers', route => route.fulfill({ json: { available: false } }));

  const waitLoaded = () => page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.nineAxis.loaded && !d.busy && d.motionPreview === 'head';
  });
  const neutral = { x: 0, y: 0, z: 0 };
  const waitPose = (pose: HeadPose, base: HeadPose = neutral) => page.waitForFunction(({ pose, base }) => {
    const head = (window as any).studioDiagnostics().nineAxis;
    return head.value === pose.x && head.valueY === pose.y && head.valueZ === pose.z &&
      head.basePose.x === base.x && head.basePose.y === base.y && head.basePose.z === base.z;
  }, { pose, base });
  const move = (right = true, midpoint = false) => page.evaluate(({ right, midpoint }) => {
    document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse',
      clientX: midpoint ? innerWidth * .75 - 16 : right ? innerWidth - 1 : 1,
      clientY: midpoint ? innerHeight * .25 + 16 : 1 }));
  }, { right, midpoint });
  const frames = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  const assertKeysIgnored = async (pose: HeadPose) => {
    for (const key of ['a', 'd']) await page.keyboard.press(key);
    await frames();
    const { value, valueY, valueZ } = await page.evaluate(() => (window as any).studioDiagnostics().nineAxis);
    assert.deepEqual({ x: value, y: valueY, z: valueZ }, { x: pose.x, y: pose.y, z: pose.z });
  };
  const secondary = page.locator('#nine-axis-secondary-coupling');
  const follow = page.locator('#effect-nine-axis');
  const secondaryState = () => page.evaluate(() => {
    const { secondaryCoupling, secondaryCouplingAvailable } = (window as any).studioDiagnostics().nineAxis;
    return { secondaryCoupling, secondaryCouplingAvailable };
  });
  await page.goto(f.base + '/studio?' + new URLSearchParams({ folder: f.project, workspace: 'nine-axis' }));
  await waitLoaded();
  assert.ok(await secondary.isDisabled());
  assert.equal((await secondaryState()).secondaryCouplingAvailable, false);
  const corner = { x: 30, y: 25, z: 0 };
  await follow.check();
  await move();
  await waitPose(corner);
  await assertKeysIgnored(corner);

  model = { ...legacy, secondaryCoupling: { headXYToZ: DEFAULT_HEAD_XY_TO_Z } };
  await f.put(modelPath, JSON.stringify(model));
  await page.reload();
  await waitLoaded();
  assert.ok(await secondary.isEnabled());
  assert.ok(await secondary.isChecked());
  assert.deepEqual(await secondaryState(), { secondaryCoupling: true, secondaryCouplingAvailable: true });
  const reset = page.locator('#nine-axis-pose-reset');
  assert.ok(await reset.isEnabled());
  assert.equal(await page.locator('#nine-axis-reset').count(), 1);
  await follow.check();
  await move(true, true);
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().nineAxis.valueZ + 5.482704) < .03);
  const offsets = { x: -5, y: -5, z: 4 };
  for (const [selector, value] of [['#nine-axis-angle-number', offsets.x], ['#nine-axis-angle-y-number', offsets.y]] as const) {
    const input = page.locator(selector);
    await input.fill(String(value));
    await input.press('Tab');
  }
  await page.locator('#nine-axis-angle-z').fill(String(offsets.z));
  await waitPose(offsets, offsets);
  await follow.focus();
  // At Y=20/25 the curved side boundary is 68% of the X range.
  const edge = 30 * (1 - 2 * .8 * (1 - .8));
  const followed = { x: edge, y: corner.y + offsets.y, z: offsets.z };
  const induced = evaluateHeadCoupledPose(model, followed);
  await move();
  await waitPose(induced, offsets);
  await assertKeysIgnored(induced);
  await move(false);
  await waitPose(evaluateHeadCoupledPose(model, { ...followed, x: -edge }), offsets);
  await move();
  await waitPose(induced, offsets);
  assert.equal(await page.locator('#nine-axis-angle-number').inputValue(), String(offsets.x));
  assert.equal(await page.locator('#nine-axis-angle-y-number').inputValue(), String(offsets.y));
  assert.equal(await page.locator('#nine-axis-angle-z').inputValue(), String(offsets.z));
  const canvas = async () => {
    await frames();
    return page.locator('#stage').screenshot();
  };
  const coupled = await canvas();
  await secondary.evaluate((box: HTMLInputElement) => box.click());
  await waitPose(followed, offsets);
  assert.equal((await secondaryState()).secondaryCoupling, false);
  assert.notDeepEqual(await canvas(), coupled);
  await secondary.evaluate((box: HTMLInputElement) => box.click());
  await waitPose(induced, offsets);
  await reset.evaluate((button: HTMLButtonElement) => button.click());
  await waitPose(neutral);
  await secondary.evaluate((box: HTMLInputElement) => box.click());
  await waitPose(neutral);
  assert.ok(await follow.isChecked());
});

test('head physics previews roll, a rigid pivot and temporary tuning without writing the project', { timeout: 40_000 }, async t => {
  const page = await openPage(t, { viewport: { width: 1400, height: 950 } });
  if (!page) return;
  const f = await fixture(t), physicsPath = nineAxisArtifacts.headPhysics;
  const image = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#daa573' } }).png().toBuffer();
  const vertices = [[0, 0], [64, 0], [0, 64], [64, 64]];
  const part = { id: 'face', level: 'face', texture: 'layers/face.png', textureBounds: [0, 0, 64, 64], bbox: [0, 0, 64, 64], cols: 1, rows: 1,
    keyforms: { 0: vertices, '-30': vertices.map(([x, y]) => [x - 6, y]), 30: vertices.map(([x, y]) => [x + 6, y]) } };
  const geometry = { version: 2, kind: 'head-nine-axis', canvas: [64, 64], axis: 32, view: { x: 0, y: 0, width: 64, height: 64 },
    levels: [{ id: 'face', includes: ['face'] }], deformers: [], parts: [part],
    headRoll: { pivot: [32, 40], parts: ['face'] },
    parameters: [{ id: 'ParamAngleX', min: -30, max: 30, default: 0, keys: [-30, 0, 30] },
      { id: 'ParamAngleZ', min: -15, max: 15, default: 0 }] };
  const physics = JSON.stringify({ version: 1, kind: 'physics', groups: [{ id: 'test', name: 'Pendulum',
    inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
    pendulum: [{ length: 7, mobility: .9, delay: 1, acceleration: 1.5 }],
    outputs: [{ id: 'swing', vertex: 1, scale: 2, weight: 1 }],
    primitives: [{ type: 'rigid', partId: 'face', anchor: [32, 20],
      maxAngle: 28, outputX: 'swing', outputY: 'bounce/lift', verticalAmplitude: 5 }],
  }, {
    id: 'bounce', name: 'Bounce', gravity: [1, 0], inputs: [{ param: 'ParamAngleY', type: 'y', weight: 1, reflect: true }],
    pendulum: [{ length: 3, mobility: .9, delay: 1, acceleration: 1 }],
    outputs: [{ id: 'lift', vertex: 1, scale: 3, weight: 1 }], primitives: [],
  }] });
  await f.put('run.json', JSON.stringify({ version: 1, sections: {}, status: 'ready' }));
  await f.put(studioArtifacts.document, zipSync({
    'maindoc.xml': strToU8('<DOC><IMAGE width="64" height="64"><layers><layer name="Paint" nodetype="paintlayer" visible="1"/></layers></IMAGE></DOC>'),
    'mergedimage.png': image,
  }));
  await f.put(studioArtifacts.normal, await sharp({ create: { width: 64, height: 64, channels: 4, background: '#8080ff' } }).png().toBuffer());
  await f.put(studioArtifacts.depth, await sharp({ create: { width: 64, height: 64, channels: 4, background: '#808080' } }).png().toBuffer());
  const path = 'nine-axis/step12_head-roll/deformers.json';
  await f.put(path, JSON.stringify(geometry));
  await f.put('nine-axis/step12_head-roll/.completed', '');
  await f.put(physicsPath, physics);
  const project = await (await f.get()).json();
  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => route.fulfill({
    json: { doc: geometry, version: project.nineAxis.version, paintStack: flatPaintStack([part.id]),
      studioLayers: [], textures: ['data:image/png;base64,' + image.toString('base64')] },
  }));
  await page.route(f.base + '/api/studio/layers', route => route.fulfill({ json: { available: false } }));
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => { if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/api/studio')) writes.push(request.url()); });
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const [loaded] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/studio-artifact' && new URL(response.url()).searchParams.get('path') === physicsPath),
    page.goto(f.base + '/studio?' + new URLSearchParams({ project: f.name, workspace: 'physics' })),
  ]);
  assert.equal(loaded.status(), 200);
  assert.equal(new URL(loaded.url()).searchParams.get('version'), project.physics.version);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().physics.available, undefined, { timeout: 12_000 });
  assert.ok(await page.locator('#physics-controls').isVisible());
  assert.equal(await page.locator('#physics-workspace #nine-axis-pad, [data-physics-action]').count(), 0);
  assert.equal(await page.locator('#nine-axis-workspace #nine-axis-pad').count(), 1);
  assert.ok(await page.locator('#effect-physics').isChecked());
  assert.ok(await page.locator('#effect-physics').isEnabled());
  assert.equal((await diag()).physics.config.groups[0].primitives[0].type, 'rigid');
  assert.equal(await page.locator('#physics-pendulum circle').count(), 2);
  assert.equal(await page.locator('#nine-axis-save').isVisible(), false);
  await page.locator('#physics-anchors').check();
  const anchor = page.locator('.physics-anchor circle');
  await anchor.waitFor({ state: 'visible' });
  assert.equal(await anchor.count(), 1);
  assert.equal(await page.locator('.physics-anchor line').count(), 0);
  assert.equal(await page.locator('#physics-bindings li').count(), 1);
  const assertPivot = async (z: number) => {
    await page.waitForFunction(z => {
      const circle = document.querySelector('.physics-anchor circle[cx][cy]');
      const canvas = document.querySelector('#stage')?.getBoundingClientRect();
      const scale = (window as any).studioDiagnostics?.().viewScale;
      if (!circle || !canvas || !scale) return false;
      const cx = Number(circle.getAttribute('cx')), cy = Number(circle.getAttribute('cy'));
      const angle = z * Math.PI / 180;
      // In default centered fit view, [32, 32] is the canvas center and one model pixel is `scale` CSS pixels.
      // Roll uses the neck pivot [32, 40], 20 model pixels below the anchor [32, 20].
      return Math.abs(cx - (canvas.width / 2 + 20 * scale * Math.sin(angle))) < Math.max(1, scale * 0.25)
        && Math.abs(cy - (canvas.height / 2 + (8 - 20 * Math.cos(angle)) * scale)) < Math.max(1, scale * 0.25);
    }, z);
  };
  const referenceAngle = () => page.locator('#physics-pendulum .physics-head-axis').evaluate(line => {
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(name => Number(line.getAttribute(name)));
    return Math.atan2(x1 - x2, y2 - y1) * 180 / Math.PI;
  });
  await assertPivot(0);
  assert.ok(Math.abs(await referenceAngle()) < .01);
  await page.locator('#physics-group').selectOption('bounce');
  assert.equal(await page.locator('#physics-bindings li').count(), 1);
  assert.match(await page.locator('#physics-bindings li').innerText(), /face/);
  await assertPivot(0);
  const [horizontal, flat] = await page.locator('#physics-pendulum circle').evaluateAll(([root, tip]) => [
    Number(tip.getAttribute('cx')) - Number(root.getAttribute('cx')),
    Number(tip.getAttribute('cy')) - Number(root.getAttribute('cy')),
  ]);
  assert.ok(horizontal > 20);
  assert.equal(flat, 0);
  await page.locator('#physics-group').selectOption('test');
  const workspace = (name: string) => page.locator(`[data-workspace="${name}"]`);
  await workspace('nine-axis').click();
  const pad = page.locator('#nine-axis-pad');
  const padBox = await pad.boundingBox();
  assert.ok(padBox);
  assert.equal((await diag()).nineAxis.matrix.x.min, -30);
  await pad.click({ position: { x: padBox.width * .25, y: padBox.height / 2 } });
  await page.waitForFunction(() => {
    const { nineAxis, physics } = (window as any).studioDiagnostics();
    return nineAxis.value < 0 && physics.snapshot.groups[0].maxOutputPercent.swing > 0;
  }, undefined, { timeout: 8000 });
  await page.locator('#nine-axis-angle-number').fill('0');
  await page.locator('#nine-axis-angle-number').press('Tab');
  const roll = async (z: number) => {
    await workspace('nine-axis').click();
    await page.locator('#nine-axis-angle-z').fill(String(z));
    assert.equal((await diag()).physics.enabled, true);
  };
  await roll(-15);
  await page.waitForFunction(() => {
    const { nineAxis, physics } = (window as any).studioDiagnostics();
    return nineAxis.valueZ === -15 && Math.abs(physics.snapshot.groups[0].angles[0] - 15) < .05;
  });
  await workspace('physics').click();
  await assertPivot(-15);
  assert.ok(Math.abs(await referenceAngle() + 15) < .01);
  await page.waitForFunction(() => {
    const [root, tip] = document.querySelectorAll('#physics-pendulum circle');
    return Math.abs(Number(root.getAttribute('cx')) - Number(tip.getAttribute('cx'))) < .1;
  });
  await roll(15);
  await page.waitForFunction(() => {
    const { nineAxis, physics } = (window as any).studioDiagnostics();
    return nineAxis.valueZ === 15 && Math.abs(physics.snapshot.groups[0].angles[0] + 15) < .05;
  });
  assert.ok((await diag()).physics.snapshot.groups[0].outputs.swing < -.5);
  await workspace('physics').click();
  await page.locator('#physics-reset').click();
  assert.equal((await diag()).nineAxis.valueZ, 15);
  await page.locator('#effect-physics').uncheck();
  assert.equal((await diag()).physics.enabled, false);
  await page.locator('#effect-physics').check();
  await roll(0);
  await workspace('physics').click();
  await page.locator('#physics-tuning summary').click();
  await page.locator('#physics-tuning-fields input').first().fill('12');
  assert.equal((await diag()).physics.config.groups[0].pendulum[0].length, 12);
  await page.locator('#physics-restore').click();
  assert.equal((await diag()).physics.config.groups[0].pendulum[0].length, 7);
  for (const tab of ['mask', 'lighting', 'nine-axis', 'physics']) {
    await page.locator(`[data-workspace="${tab}"]`).click();
    assert.equal((await diag()).workspace, tab);
    assert.equal((await diag()).physics.enabled, true);
    assert.ok(await page.locator('#effect-physics').isChecked());
  }
  const follow = page.locator('#effect-nine-axis');
  assert.ok(await follow.isEnabled());
  assert.equal(await follow.isChecked(), false);
  assert.equal(await page.locator('#nine-axis-hud, #nine-axis-focus-layers').count(), 0);
  assert.equal(await page.locator('#actual').count(), 0);
  assert.deepEqual(await page.locator('#framing [data-framing]').allTextContents(), ['自由', '半身', '全身']);
  assert.equal(await page.locator('#nine-axis-follow').count(), 0);
  await follow.check();
  const move = (x: number) => page.evaluate(x =>
    document.body.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: innerHeight / 2 })), x);
  const switchTo = (key: string) => workspace(key).evaluate((tab: HTMLElement) => tab.click());
  await move(36);
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.value < -20);
  const pose = (await diag()).nineAxis.value;
  await page.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')));
  await switchTo('mask');
  assert.equal((await diag()).nineAxis.value, pose);
  assert.equal((await diag()).effects.posed, true);
  await move(1364);
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.value > 20);
  const beforeRoll = (await diag()).nineAxis.valueZ;
  await page.keyboard.press('a');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  assert.equal((await diag()).nineAxis.valueZ, beforeRoll);
  assert.equal((await diag()).physics.enabled, true);
  await switchTo('lighting');
  const beforeStatic = (await diag()).nineAxis;
  await follow.evaluate((toggle: HTMLInputElement) => toggle.click());
  assert.equal((await diag()).motionPreview, 'head');
  assert.equal((await diag()).nineAxis.value, beforeStatic.value);
  await switchTo('body-nine-axis');
  assert.equal((await diag()).motionPreview, 'head');
  assert.equal((await diag()).nineAxis.value, beforeStatic.value);
  await switchTo('lighting');
  await page.locator('[data-tool="light"]').click();
  await page.waitForFunction(() => !(window as any).studioDiagnostics().effects.posed);
  const staticPreview = await diag();
  assert.equal(staticPreview.effects.posed, false);
  assert.equal(staticPreview.maps.normal, true);
  assert.equal(staticPreview.lightingEnabled, true);
  assert.equal(staticPreview.view, 'lit');
  assert.equal(staticPreview.physics.enabled, false);
  assert.equal(await page.locator('#effect-physics').isChecked(), false);
  assert.ok(await page.locator('#effect-physics').isDisabled());
  await switchTo('physics');
  assert.equal((await diag()).physics.enabled, false, 'opening diagnostics preserves explicit lighting ownership');
  await page.locator('[data-view="color"]').click();
  assert.ok(await page.locator('#effect-physics').isChecked());
  assert.equal((await diag()).physics.enabled, true);
  const afterStatic = (await diag()).nineAxis;
  assert.deepEqual([afterStatic.value, afterStatic.valueY, afterStatic.valueZ], [beforeStatic.value, beforeStatic.valueY, beforeStatic.valueZ]);
  assert.equal(await readFile(join(f.project, physicsPath), 'utf8'), physics);
  assert.equal(await readFile(join(f.project, path), 'utf8'), JSON.stringify(geometry));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
});

test('static projection visibility previews preserve native layer state, undo and lighting maps', { timeout: 30_000 }, async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t), size = 32;
  const png = (background: string) => sharp({ create: { width: size, height: size, channels: 4, background } }).png().toBuffer();
  const normal = await png('#8080ff'), depth = await png('#808080'), original = await png('#bd946e'), unshadowed = await png('#dca77b');
  const document = zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE width="${size}" height="${size}"><layers/></IMAGE></DOC>`), 'mergedimage.png': original });
  const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  const provenance = { sourceKraHash: hash(document), sourceColorHash: hash(original), version: 1 };
  await f.put('run.json', JSON.stringify({ version: 1, sections: {}, status: 'ready' }));
  await f.put(studioArtifacts.document, document); await f.put(studioArtifacts.color, original);
  await f.put(studioArtifacts.normal, normal); await f.put(studioArtifacts.depth, depth);
  await f.put(shadowArtifacts.maskDocument, document);
  await f.put(shadowArtifacts.selection, JSON.stringify({ ...provenance, mode: 'mask' }));
  await f.put('shadow/step01_mask/source.json', JSON.stringify({ ...provenance, mode: 'mask' }));
  await f.put('normal-depth/step01_normal-depth/source.json', JSON.stringify({ ...provenance, mode: 'normal-depth' }));
  await f.put(shadowArtifacts.bindings, JSON.stringify({ version: 2, shadows: ['a', 'b'].map(id => ({
    id, shadowLayerUuid: id, casterPartId: 'hair', receiverPartIds: ['face'],
  })) }));
  let layers = ['a', 'b', 'body'].map(id => ({ id, uuid: id, name: id, visible: id !== 'b', opacity: 255,
    depth: 0, parentId: null, type: 'paintlayer', blend: 'normal', inheritAlpha: false, passThrough: null }));
  let revision = 0;
  const overrides: unknown[] = [], layerEdits: unknown[] = [], errors: string[] = [];
  await page.route(f.base + '/api/studio/layers', route => route.fulfill({ json: { available: true } }));
  await page.route(f.base + '/api/studio/layers/open?*', route => route.fulfill({ json: { session: 'test', revision, layers, baseline: true } }));
  await page.route(f.base + '/api/studio/layers/preview', async route => {
    overrides.push(route.request().postDataJSON());
    await route.fulfill({ contentType: 'image/png', body: unshadowed });
  });
  await page.route(f.base + '/api/studio/layers/edit', async route => {
    const { state } = route.request().postDataJSON();
    layerEdits.push(state);
    layers = layers.map(l => ({ ...l, ...state.find((row: { id: string }) => row.id === l.id) }));
    await route.fulfill({ json: { session: 'test', revision: ++revision, layers, baseline: true } });
  });
  page.on('pageerror', (error: Error) => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(f.base + '/studio?' + new URLSearchParams({ project: f.name, workspace: 'lighting' }));
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const pixels = () => page.locator('#stage').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().layerSession === 'test');
  assert.ok(await page.locator('#effect-lighting').isChecked());
  const before = await diag(), originalPixels = await pixels(), toggle = page.locator('#effect-shadows');
  await toggle.uncheck();
  await page.waitForFunction(() => (window as any).studioDiagnostics().effects.shadowOverlay);
  assert.notEqual(await pixels(), originalPixels);
  assert.deepEqual(overrides, [{ session: 'test', revision: 0, hidden: ['a'] }]);
  assert.deepEqual((await diag()).maps, { normal: true, depth: true });
  await page.locator('[data-workspace="mask"]').click();
  assert.equal(await page.locator('[data-shadow="a"] input').isChecked(), false);
  assert.ok(await page.locator('[data-shadow="a"] input').isDisabled());
  assert.equal(await page.locator('[data-shadow="b"] input').isChecked(), false);
  assert.ok(await page.locator('#layer-undo').isDisabled());
  await toggle.check();
  await page.locator('[data-view="color"]').click();
  const colorPixels = await pixels();
  await page.locator('[data-shadow="b"] input').check();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRenderedRevision === 1);
  assert.equal((await diag()).view, 'color');
  await toggle.uncheck();
  await page.waitForFunction(() => {
    const current = (window as any).studioDiagnostics();
    return current.layerRevision === 1 && current.effects.shadowOverlay;
  });
  assert.deepEqual(overrides.at(-1), { session: 'test', revision: 1, hidden: ['a', 'b'] });
  await toggle.check();
  await page.waitForFunction(() => !(window as any).studioDiagnostics().effects.shadowOverlay);
  assert.equal(await pixels(), colorPixels);
  assert.equal(layerEdits.length, 1);
  assert.ok(await page.locator('[data-shadow="b"] input').isChecked());
  assert.ok(await page.locator('#layer-undo').isEnabled());
  assert.deepEqual((await diag()).maps, before.maps);
  assert.deepEqual(errors, []);
});

test('the unfinished front round previews its own KRA and cumulative model while jaw remains selectable', async t => {
  const f = await fixture(t), paths = nineAxisArtifacts;
  await f.put(paths.neutralDeformers, '{}');
  await f.put(paths.jawLineDocument, 'upstream artwork');
  await f.put(paths.jawLineDeformers, JSON.stringify({ source: { document: paths.jawLineDocument } }));
  await f.put(paths.hairDocument, 'front artwork');
  await f.put(paths.hairDeformers, JSON.stringify({ source: { document: paths.hairDocument } }));
  await f.put('nine-axis/step08_hair/.running', '');
  await f.put('nine-axis/step08_hair/hair-progress.json', JSON.stringify({ version: 2, completed: ['front'], next: 'side' }));
  const front = await (await f.get()).json() as any;
  assert.equal(front.nineAxis.stage, 'hair');
  assert.equal(front.nineAxis.path, paths.hairDeformers);
  assert.equal(front.files.document.path, paths.hairDocument);
  assert.equal(front.nineAxisDocument, true);
  assert.equal(front.files.color.available, false, 'the KRA remains usable without a composite PNG');
  const jaw = await (await f.get({ nineStage: 'jaw' })).json() as any;
  assert.equal(jaw.files.document.path, paths.jawLineDocument);
  await f.put(paths.hairDocument, 'saved front artwork');
  assert.notEqual((await (await f.get()).json() as any).nineAxis.version, front.nineAxis.version);
});
test('complete head pitch selects the merged model while keeping the latest upstream KRA as artwork',async t=>{
  const f=await fixture(t),p=nineAxisArtifacts;
  await f.put(p.neutralDeformers,'{}');await f.put(p.accessoriesDocument,'accepted artwork');
  await f.put(p.accessoriesDeformers,JSON.stringify({source:{document:p.accessoriesDocument}}));
  await f.put(p.headPitchDeformers,JSON.stringify({source:{document:p.accessoriesDocument}}));
  await f.put('nine-axis/step10_head-pitch/.running','');
  let value=await (await f.get()).json() as any;assert.equal(value.nineAxis.stage,'accessories');
  await rm(join(f.project,'nine-axis/step10_head-pitch/.running'));await f.put('nine-axis/step10_head-pitch/.completed','');
  value=await (await f.get()).json() as any;
  assert.equal(value.nineAxis.stage,'headPitch');assert.equal(value.nineAxis.path,p.headPitchDeformers);assert.equal(value.files.document.path,p.accessoriesDocument);
});

test('whole-head corner drafts become the latest model using the declared KRA and leave pitch selectable', async t => {
  const f = await fixture(t), p = nineAxisArtifacts;
  await f.put(p.neutralDeformers, '{}'); await f.put(p.accessoriesDocument, 'latest saved artwork');
  const model = JSON.stringify({ source: { document: p.accessoriesDocument } });
  await f.put(p.headPitchDeformers, model); await f.put('nine-axis/step10_head-pitch/.completed', '');
  await f.put(p.headCornersDeformers, model); await f.put('nine-axis/step11_head-angle-xy/.running', '');
  const latest = await (await f.get()).json() as any;
  assert.equal(latest.nineAxis.stage, 'headCorners'); assert.equal(latest.nineAxis.path, p.headCornersDeformers);
  assert.equal(latest.files.document.path, p.accessoriesDocument); assert.equal(latest.files.color.available, false);
  const pitch = await (await f.get({ nineStage: 'headPitch' })).json() as any;
  assert.equal(pitch.nineAxis.path, p.headPitchDeformers); assert.equal(pitch.files.document.path, p.accessoriesDocument);
  await f.put(p.accessoriesDocument, 'new saved KRA revision');
  assert.notEqual((await (await f.get()).json() as any).nineAxis.version, latest.nineAxis.version);
  await f.put(p.headRollDeformers, model);
  await f.put('nine-axis/step12_head-roll/.running', '');
  assert.equal((await (await f.get()).json() as any).nineAxis.stage, 'headCorners');
  await rm(join(f.project, 'nine-axis/step12_head-roll/.running'));
  await f.put('nine-axis/step12_head-roll/.completed', '');
  const rolled = await (await f.get()).json() as any;
  assert.equal(rolled.nineAxis.path, p.headRollDeformers);
  assert.equal(rolled.files.document.path, p.accessoriesDocument);
  assert.equal((await (await f.get({ nineStage: 'headCorners' })).json() as any).nineAxis.path, p.headCornersDeformers);
});

test('accessories preview selects the newest owned KRA and keeps hair available',async t=>{
  const f=await fixture(t),p=nineAxisArtifacts;
  await f.put(p.neutralDeformers,'{}');await f.put(p.hairDocument,'hair artwork');
  await f.put(p.hairDeformers,JSON.stringify({source:{document:p.hairDocument}}));
  await f.put(p.accessoriesDocument,'accessory artwork');
  await f.put(p.accessoriesDeformers,JSON.stringify({source:{document:p.accessoriesDocument}}));
  await f.put('nine-axis/step09_head-accessories/.running','');
  const a=await(await f.get()).json() as any;
  assert.equal(a.nineAxis.stage,'accessories');assert.equal(a.files.document.path,p.accessoriesDocument);
  assert.equal(a.files.color.available,false,'KRA selection does not require a PNG');
  const hair=await(await f.get({nineStage:'hair'})).json() as any;assert.equal(hair.files.document.path,p.hairDocument);
  await f.put(p.accessoriesDocument,'saved revised accessory artwork');
  assert.notEqual((await(await f.get()).json() as any).nineAxis.version,a.nineAxis.version);
});
test("Project preview reads only the fixed assembly and lighting outputs; absent maps are pending", async (t) => {
  const f = await fixture(t);
  await f.put("backups/character-assembled.kra");
  await f.put("normal.png");
  await f.put("raster-layering/step01/depth.png");
  let data = (await (await f.get()).json()) as any;
  assert.equal(data.files.document.available, false);
  assert.equal(data.files.normal.available, false);
  assert.equal(data.files.depth.available, false);
  await f.put(studioArtifacts.document);
  await f.put(studioArtifacts.color);
  data = (await (await f.get()).json()) as any;
  assert.equal(data.files.document.path, studioArtifacts.document);
  assert.equal(data.files.document.available, true);
  assert.equal(data.files.normal.available, false);
  await f.put(studioArtifacts.normal, "normal");
  await f.put(studioArtifacts.depth, "depth");
  data = (await (await f.get()).json()) as any;
  assert.equal(data.files.normal.available, true);
  assert.equal(data.files.depth.available, true);
  const version = data.files.normal.version;
  await f.put(studioArtifacts.normal, "updated normal");
  assert.notEqual(
    ((await (await f.get()).json()) as any).files.normal.version,
    version,
  );
  await f.put(studioArtifacts.normal, "");
  assert.equal(
    ((await (await f.get()).json()) as any).files.normal.available,
    false,
  );
  assert.ok(
    steps[0].requiredFiles.includes(basename(studioArtifacts.document) as any),
  );
  assert.ok(
    steps[0].requiredFiles.includes(basename(studioArtifacts.color) as any),
  );
  assert.ok(
    studioArtifacts.document.startsWith(
      "character-assembly/" + steps[0].id + "/",
    ),
  );
});
test("Project preview rejects relative and symlinked folders, non-tasks outside the run directory and symlinked outputs", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.get({ folder: "runs/角色" })).status, 400);
  await symlink(f.project, join(f.root, "alias"), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await f.get({ folder: join(f.root, "alias") })).status, 400);
  const plain = join(f.root, "elsewhere", "plain");
  await mkdir(plain, { recursive: true });
  assert.match(((await (await f.get({ folder: plain })).json()) as any).error, /run\.json/);
  await mkdir(join(f.project, "lighting"));
  const outside = join(f.root, "private.png");
  await linkOutput(outside, join(f.project, studioArtifacts.normal));
  const data = await (await f.get()).json();
  assert.equal(data.files.normal.available, false);
  assert.equal(data.files.normal.status, 'error');
  assert.equal((await fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path: studioArtifacts.normal }))).status, 400);
});
test('Two shadow routes coexist: overview follows step order and the selected base retains its matching maps', async t => {
  const f = await fixture(t), hash = (value: string) => createHash('sha256').update(value).digest('hex');
  await f.put(studioArtifacts.document, 'source'); await f.put(studioArtifacts.color, 'color');
  await f.put(studioArtifacts.normal); await f.put(studioArtifacts.depth);
  await f.put(shadowArtifacts.maskDocument); await f.put(shadowArtifacts.maskColor);
  await f.put(shadowArtifacts.bindings);
  const selection = { version: 1, mode: 'mask', sourceKraHash: hash('source'), sourceColorHash: hash('color') };
  await f.put(shadowArtifacts.selection, JSON.stringify(selection));
  let data = await (await f.get()).json() as any;
  assert.equal(data.shadowMode, 'mask'); assert.equal(data.files.document.path, shadowArtifacts.maskDocument);
  assert.equal(data.files.normal.available, false); assert.equal(data.files.depth.available, false);
  await f.put(shadowArtifacts.selection, JSON.stringify({ ...selection, mode: 'normal-depth' }));
  data = await (await f.get()).json() as any;
  assert.equal(data.files.document.path, shadowArtifacts.maskDocument); assert.equal(data.files.normal.available, false);
  assert.equal(data.baseFiles.document.path, studioArtifacts.document); assert.equal(data.baseFiles.normal.available, true);
  const maps = await (await f.get({ preview: 'normal-depth' })).json() as any;
  assert.equal(maps.files.document.path, studioArtifacts.document); assert.equal(maps.files.normal.available, true);
  await f.put(studioArtifacts.document, 'changed');
  data = await (await f.get()).json() as any;
  assert.equal(data.shadowStale, true); assert.equal(data.files.normal.available, false);
});
test('Explicit mixed preview requires matching mode provenance and preserves production selection', async t => {
  const f = await fixture(t), hash = (value: string) => createHash('sha256').update(value).digest('hex');
  await f.put(studioArtifacts.document, 'source'); await f.put(studioArtifacts.color, 'color');
  for (const path of [studioArtifacts.normal, studioArtifacts.depth, shadowArtifacts.maskDocument, shadowArtifacts.maskColor, shadowArtifacts.bindings]) await f.put(path);
  const record = { version: 1, mode: 'mask', sourceKraHash: hash('source'), sourceColorHash: hash('color') };
  await f.put('shadow/step01_mask/source.json', JSON.stringify(record));
  await f.put(shadowArtifacts.selection, JSON.stringify(record));
  // Loose maps from an old run are never silently mixed into the current mask.
  assert.equal((await f.get({ preview: 'mixed' })).status, 400);
  await f.put('normal-depth/step01_normal-depth/source.json', JSON.stringify({ ...record, mode: 'normal-depth' }));
  let data = await (await f.get({ preview: 'mixed' })).json() as any;
  assert.equal(data.shadowMode, 'mask'); assert.equal(data.previewMode, 'mixed');
  const unified = await (await f.get()).json() as any;
  assert.equal(unified.previewMode, 'mixed');
  assert.deepEqual(unified.files, data.files);
  const maskEntry = await (await f.get({ preview: 'mask' })).json() as any;
  assert.equal(maskEntry.files.document.path, shadowArtifacts.maskDocument);
  assert.equal(maskEntry.files.normal.available, true);
  assert.equal(maskEntry.files.depth.available, true);
  assert.equal(data.files.document.path, shadowArtifacts.maskDocument);
  assert.equal(data.files.bindings.available, true); assert.equal(data.files.normal.available, true);
  data = await (await f.get({ preview: 'normal-depth' })).json() as any;
  assert.equal(data.files.document.path, studioArtifacts.document); assert.equal(data.files.bindings.available, false);
  assert.equal((await f.get({ preview: '../private' })).status, 400);
  // Only the new maps match the updated source. The mask remains stale.
  await f.put(studioArtifacts.color, 'new color');
  await f.put('normal-depth/step01_normal-depth/source.json', JSON.stringify({ ...record, mode: 'normal-depth', sourceColorHash: hash('new color') }));
  await f.put(shadowArtifacts.selection, JSON.stringify({ ...record, mode: 'normal-depth', sourceColorHash: hash('new color') }));
  data = await (await f.get()).json() as any;
  assert.equal(data.maskStale, true); assert.equal(data.mapsStale, false);
  assert.equal(data.previewModes.mixed, false); assert.equal(data.baseFiles.normal.available, true);
  assert.equal(data.files.document.path, shadowArtifacts.maskDocument); assert.equal(data.files.normal.available, false);
  assert.equal((await f.get({ preview: 'mixed' })).status, 400);
});
for (const folder of ['normal-depth/step01_normal-depth', 'shadow/step01_normal-depth']) test(`Unified studio discovers pending maps in ${folder} and prefers formal delivery`, async t => {
  const draftNormal = folder + '/normal.png', draftDepth = folder + '/depth.png';
  const f = await fixture(t), hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
  const color = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#cbaa99' } }).png().toBuffer();
  const normal = await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 128, g: 128, b: 255 } } }).png().toBuffer();
  const depth = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#999999' } }).png().toBuffer();
  await f.put(studioArtifacts.document, 'source'); await f.put(studioArtifacts.color, color);
  await f.put('part-layering/references/simplified-subject.png', color);
  for (const path of [shadowArtifacts.maskDocument, shadowArtifacts.maskColor, shadowArtifacts.bindings]) await f.put(path);
  const record = { version: 1, mode: 'mask', sourceKraHash: hash('source'), sourceColorHash: hash(color) };
  await f.put(shadowArtifacts.selection, JSON.stringify(record));
  await f.put(draftNormal, normal); await f.put(draftDepth, depth);
  for (const section of ['part-layering', 'clothing-part-layering']) {
    await f.put(section + '/groups.json', '{"groups":[]}'); await f.put(section + '/occlusion.json', '{"layers":[]}');
  }
  const maps = '';
  await f.put('character-assembly/step01/.completed', '');
  await f.put('shadow/run.json', '{}'); await f.put(folder + '/.running', maps);
  let data = await (await f.get()).json() as any;
  assert.equal(data.previewMode, 'mixed'); assert.equal(data.previewDraft, true); assert.equal(data.files.normal.available, true);
  data = await (await f.get({ preview: 'mixed' })).json() as any;
  assert.equal(data.previewDraft, true); assert.equal(data.shadowMode, 'mask');
  assert.equal(data.previewReview, 'draft-awaiting-visual-review'); assert.equal(data.files.normal.path, draftNormal);
  assert.equal(Object.hasOwn(data, 'lightSettings'), false);
  assert.equal(Object.hasOwn(data, 'lightStale'), false);
  assert.equal(data.files.document.path, shadowArtifacts.maskDocument);
  await rm(join(f.project, shadowArtifacts.selection));
  data = await (await f.get()).json() as any;
  assert.equal(data.previewDraft, true); assert.equal(data.files.normal.available, true);
  await rm(join(f.project, folder + '/.running')); await f.put(folder + '/.completed', maps);
  assert.equal((await (await f.get()).json() as any).previewReview, 'awaiting-publication');
  await f.put(shadowArtifacts.selection, JSON.stringify(record));
  await f.put(draftNormal, 'changed');
  assert.equal((await f.get({ preview: 'mixed' })).status, 400);
  await f.put(draftNormal, normal);
  for (const path of [studioArtifacts.normal, studioArtifacts.depth]) await f.put(path);
  await f.put(folder + '/source.json', JSON.stringify({ ...record, mode: 'normal-depth' }));
  data = await (await f.get({ preview: 'mixed' })).json() as any;
  assert.equal(data.previewDraft, false); assert.equal(data.files.normal.path, studioArtifacts.normal);
});
test('Project reports the head nine-axis document and prefers its KRA while the source is unchanged', async (t) => {
  const f = await fixture(t), a = nineAxisArtifacts;
  let data = (await (await f.get()).json()) as any;
  assert.deepEqual([data.nineAxis.path, data.nineAxis.available], [a.neutralDeformers, false]);
  await f.put(a.headDeformers, JSON.stringify({ source: { document: a.headDocument } }));
  await f.put(a.headDocument, 'nine kra');
  data = (await (await f.get()).json()) as any;
  assert.equal(data.nineAxis.available, true);
  // The deformers and their numbered layer textures read through the studio route.
  await f.put('nine-axis/step04_angles/model/layers/005.png', 'layer');
  const read = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  assert.equal(await (await read('nine-axis/step04_angles/model/layers/005.png')).text(), 'layer');
  assert.equal((await read('nine-axis/step04_angles/model/layers/../source.json')).status, 400);
  await f.put(studioArtifacts.document, 'kra'); await f.put(studioArtifacts.color, 'png');
  await f.put(a.headDocument, 'nine kra'); await f.put(a.headColor, 'nine png');
  data = (await (await f.get()).json()) as any;
  assert.deepEqual([data.files.document.path, data.files.color.path, data.nineAxisDocument], [a.headDocument, a.headColor, true]);
});
test('An imported task folder outside the run directory opens; only studio outputs are readable', async t => {
  const f = await fixture(t), folder = join(f.root, 'elsewhere', 'imported');
  await mkdir(join(folder, 'character-assembly/step01'), { recursive: true });
  await writeFile(join(folder, 'run.json'), JSON.stringify({ version: 1, sections: {}, jobs: 1, status: 'completed', from: 'part-layering', to: 'shadow' }));
  await writeFile(join(folder, studioArtifacts.document), 'document');
  await writeFile(join(folder, studioArtifacts.color), 'color');
  await writeFile(join(folder, 'run.md'), 'private');
  const response = await f.get({ folder });
  assert.equal(response.status, 200);
  const data = await response.json() as any;
  assert.equal(data.folder, folder); assert.equal(data.name, 'imported'); assert.equal(data.inDirectory, false);
  assert.equal(data.files.document.available, true);
  const read = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder, path }));
  assert.equal(await (await read(studioArtifacts.document)).text(), 'document');
  for (const path of ['run.json', 'run.md', '../imported/run.json']) assert.equal((await read(path)).status, 400);
  const listed = await (await f.get()).json() as any;
  assert.equal(listed.inDirectory, true);
});
test('The project list reads task folders under a chosen base folder, the run directory by default', async t => {
  const f = await fixture(t), base = join(f.root, 'elsewhere');
  await mkdir(join(base, 'task'), { recursive: true }); await mkdir(join(base, 'notes'));
  await mkdir(join(base, '.hidden')); await writeFile(join(base, '.hidden', 'run.json'), '{}');
  await writeFile(join(base, 'task', 'run.json'), '{}');
  await writeFile(join(f.project, 'run.json'), '{}');
  const list = (dir?: string) => fetch(f.base + '/api/studio/projects?' + new URLSearchParams(dir ? { dir } : {}));
  const fallback = await (await list()).json() as any;
  assert.equal(fallback.directory, f.dir); assert.equal(fallback.default, f.dir);
  assert.deepEqual(fallback.projects.map((project: any) => project.folder), [f.project]);
  const chosen = await (await list(base)).json() as any;
  assert.equal(chosen.directory, base);
  assert.deepEqual(chosen.projects, [{ name: 'task', folder: join(base, 'task'), displayName: 'task' }]);
  const missing = await list(join(f.root, 'gone'));
  assert.equal(missing.status, 404); assert.equal((await missing.json() as any).missing, true);
  assert.equal((await list('relative')).status, 400);
});

test('jaw preview opens its delivered KRA and PNG; switching to XY uses the inherited document', async t => {
  const f = await fixture(t), a = nineAxisArtifacts;
  for (const path of [a.headDocument, a.headColor, a.jawLineDocument, a.jawLineColor]) await f.put(path);
  await f.put(a.angleXYDeformers, JSON.stringify({ source: { document: a.headDocument } }));
  await f.put(a.jawLineDeformers, JSON.stringify({ source: { document: a.jawLineDocument } }));
  let data = await (await f.get()).json() as any;
  assert.deepEqual([data.files.document.path, data.files.color.path], [a.jawLineDocument, a.jawLineColor]);
  const response = await fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path: a.jawLineDocument }));
  assert.equal(response.status, 200);
  data = await (await f.get({ nineStage: 'xy' })).json() as any;
  assert.deepEqual([data.files.document.path, data.files.color.path], [a.headDocument, a.headColor]);
});

test('Nine-axis preview prefers the merge over independent siblings, then corners and jaw', async t => {
  const f = await fixture(t), a = nineAxisArtifacts;
  const order = [a.angleXDeformers, a.headDeformers, a.angleXYDeformers, a.jawLineDeformers];
  for (const path of order) {
    await f.put(path, '{}');
    const data = await (await f.get()).json() as any;
    assert.deepEqual([data.nineAxis.path, data.nineAxis.available], [path, true]);
  }
  // Re-saving an earlier step must not make it win over a completed later one.
  await f.put(a.angleXDeformers, '{}');
  assert.equal((await (await f.get()).json() as any).nineAxis.path, a.jawLineDeformers);
  await f.put(a.jawLineDeformers, '');
  assert.equal((await (await f.get()).json() as any).nineAxis.path, a.angleXYDeformers);
  await rm(join(f.project, a.angleXYDeformers));
  assert.equal((await (await f.get()).json() as any).nineAxis.path, a.headDeformers);
  await rm(join(f.project, a.headDeformers));
  assert.equal((await (await f.get()).json() as any).nineAxis.path, a.angleXDeformers);
});

test('Nine-axis links select independent children; Y selects the parent merge', async t => {
  const f = await fixture(t), a = nineAxisArtifacts;
  const stages = { x: a.angleXDeformers, up: a.angleUpDeformers, down: a.angleDownDeformers,
    y: a.headDeformers, xy: a.angleXYDeformers, jaw: a.jawLineDeformers };
  const author = (path: string) => JSON.stringify({ source: { document: studioArtifacts.document }, notes: path });
  await f.put(studioArtifacts.document);
  for (const path of new Set(Object.values(stages))) await f.put(path, author(path));
  for (const [nineStage, path] of Object.entries(stages)) {
    const response = await f.get({ nineStage });
    assert.equal(response.status, 200);
    const data = await response.json() as any;
    assert.deepEqual([data.nineAxis.path, data.nineAxis.available], [path, true]);
    assert.equal(await readFile(join(f.project, path), 'utf8'), author(path), 'Selecting a stage leaves its author document intact');
  }
  await rm(join(f.project, a.angleDownDeformers));
  for (const nineStage of ['down']) {
    const data = await (await f.get({ nineStage })).json() as any;
    assert.deepEqual([data.nineAxis.path, data.nineAxis.available], [a.angleDownDeformers, false], 'Explicit stages never silently fall back to up or jaw');
  }
  assert.equal((await (await f.get({ nineStage: 'up' })).json() as any).nineAxis.available, true);
  await rm(join(f.project, a.headDeformers));
  const missingMerge = await (await f.get({ nineStage: 'y' })).json() as any;
  assert.deepEqual([missingMerge.nineAxis.path, missingMerge.nineAxis.available], [a.headDeformers, false]);
  for (const nineStage of ['invalid', 'toString', '__proto__', 'nine-axis/step04_angle-up/deformers.json']) {
    const response = await f.get({ nineStage });
    assert.equal(response.status, 400);
    const error=(await response.json() as any).error;
    assert.equal(typeof error,'string');assert.ok(error.trim().length>0);
  }
});

test('retired nine-axis models are ignored and their files are preserved', async t => {
  const f = await fixture(t);
  const paths = ['nine-axis/step02_angles/deformers.json', 'nine-axis/step02_angle-x/deformers.json'];
  for (const path of paths) await f.put(path, 'old model');
  const project = await (await f.get()).json() as any;
  assert.deepEqual([project.nineAxis.path, project.nineAxis.available], [nineAxisArtifacts.neutralDeformers, false]);
  for (const path of paths) {
    const response = await fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
    assert.equal(response.status, 400);
    assert.equal(await readFile(join(f.project, path), 'utf8'), 'old model');
  }
});

test('Current nine-axis artifact whitelist rejects extra nesting, foreign groups and symlinks', async t => {
  const f = await fixture(t);
  const read = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  for (const model of ['step01_preparation', ...['left', 'up', 'down', 'merged'].map(group => 'step04_angles/model/' + group)]) {
    for (const suffix of ['deformers.json', 'layers/part-01.png']) {
      const path = `nine-axis/${model}/${suffix}`;
      await f.put(path, path);
      assert.equal(await (await read(path)).text(), path);
    }
  }
  for (const path of ['nine-axis/step04_angles/model/unknown/deformers.json', 'nine-axis/step04_angles/model/up/source.json',
    'nine-axis/step04_angles/model/up/layers/sub/a.png', 'nine-axis/step04_angles/model/up/layers/a.jpg',
    'nine-axis/step04_angles/model/up/layers/../deformers.json', 'nine-axis/step04_angles/model/left/../up/deformers.json']) {
    assert.equal((await read(path)).status, 400, path);
  }
  await linkOutput(join(f.project, 'private.png'), join(f.project, 'nine-axis/step04_angles/model/up/layers/link.png'));
  assert.equal((await read('nine-axis/step04_angles/model/up/layers/link.png')).status, 400);
  for (const path of [nineAxisArtifacts.turnLeftVideo, nineAxisArtifacts.turnUpVideo, nineAxisArtifacts.turnDownVideo,
    nineAxisArtifacts.turnLeft, nineAxisArtifacts.turnUp, nineAxisArtifacts.turnDown, nineAxisArtifacts.turnRecord]) {
    await f.put(path, path);
    assert.equal(await (await read(path)).text(), path);
  }
});

test('Studio reads textures only from the explicit X, up, down, corners and jaw layer directories', async t => {
  const f = await fixture(t), a = nineAxisArtifacts;
  const read = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  for (const path of [a.headDeformers, a.angleXDeformers, a.angleUpDeformers, a.angleDownDeformers, a.angleXYDeformers, a.jawLineDeformers]) {
    await f.put(path, 'deformers');
    assert.equal(await (await read(path)).text(), 'deformers');
    for (const name of ['005', 'jaw_line', 'eye-left']) {
      const texture = path.replace('deformers.json', `layers/${name}.png`);
      await f.put(texture, texture);
      assert.equal(await (await read(texture)).text(), texture);
    }
  }
  for (const path of ['nine-axis/step05_angle-y/layers/005.png', 'nine-axis/step03_angle-x/layers/005.png',
    'nine-axis/step08_jaw-line/layers/jaw_line.png', 'nine-axis/step03_video-y/layers/005.png',
    'nine-axis/step09_private/layers/005.png', 'nine-axis/step04_angle-up/private.png',
    'nine-axis/step05_angle-down/layers/nested/005.png', 'nine-axis/step04_angle-up/layers/005.jpg',
    'nine-axis/step04_angle-up/source.json', 'nine-axis/step05_angle-down/notes.md', 'private.png']) {
    await f.put(path, 'private');
    assert.equal((await read(path)).status, 400, path);
  }
  assert.equal((await read('nine-axis/step04_angle-up/layers/../source.json')).status, 400);
});

test('Studio rejects mesh writes and preserves the project file', async t => {
  const f = await fixture(t), path = nineAxisArtifacts.headDeformers;
  const original = JSON.stringify({ version: 2 });
  await f.put(path, original);
  const response = await fetch(f.base + '/api/studio/nine-axis/save', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: f.project, path, document: {} }),
  });
  assert.equal(response.status, 404);
  assert.equal(await readFile(join(f.project, path), 'utf8'), original);
});

test('revision-checked Studio reads reject replaced and removed bytes and honor video ranges', async t => {
  const f = await fixture(t);
  const file = studioArtifacts.normal;
  await f.put(file, 'old');
  const version = async () => (await (await f.get()).json()).files.normal.version;
  const read = (v: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path: file, version: v }));
  const first = await version();
  assert.equal(await (await read(first)).text(), 'old');
  await f.put(file, 'new bytes');
  assert.equal((await read(first)).status, 409);
  const second = await version();
  assert.equal(await (await read(second)).text(), 'new bytes');
  await rm(join(f.project, file));
  assert.equal((await read(second)).status, 409);
  const path = nineAxisArtifacts.turnLeftVideo;
  await f.put(path, '0123456789');
  const { mtimeMs, size } = await stat(join(f.project, path));
  const ranged = await fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path, version: mtimeMs + ':' + size }),
    { headers: { Range: 'bytes=2-4' } });
  assert.deepEqual([ranged.status, await ranged.text()], [206, '234']);
});

test('optional head KRA failures leave the base available and maps follow the presented artwork', async t => {
  const f = await fixture(t);
  const { headDeformers, headDocument } = nineAxisArtifacts;
  await f.put(studioArtifacts.document, 'assembly');
  await f.put(studioArtifacts.normal, 'normal');
  await f.put(studioArtifacts.depth, 'depth');
  await f.put(headDeformers, JSON.stringify({ source: { document: headDocument } }));
  const project = async () => (await (await f.get()).json());
  let data = await project();
  assert.deepEqual([data.files.document.path, data.files.normal.available, data.nineAxis.status], [studioArtifacts.document, true, 'error']);
  await f.put(headDocument, 'different artwork');
  data = await project();
  assert.deepEqual([data.files.document.path, data.files.normal.status, data.files.depth.available], [headDocument, 'stale', false]);
  await f.put(headDocument, 'assembly');
  data = await project();
  assert.deepEqual([data.files.document.path, data.files.normal.available, data.files.depth.available], [headDocument, true, true]);
});
