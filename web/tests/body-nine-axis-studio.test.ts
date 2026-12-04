import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { BodyKraMaterials } from '../../.agents/skills/live2d-maker/body-nine-axis/kra-materials.ts';
import { bodyNineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { validateBodyNineAxis } from '../../.agents/skills/live2d-maker/shared/body-nine-axis-model.js';
import { solveBodyY, type BodyRig } from '../../.agents/skills/live2d-maker/shared/body-nine-axis-rig.js';
import { nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { validateHeadNineAxis } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';
import { studioArtifacts } from '../../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { flatPaintStack } from '../../.agents/skills/live2d-maker/shared/tests/paint-stack-fixture.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

const { preparationDeformers, bodyYDeformers, bodyYRig } = bodyNineAxisArtifacts;
const headPath = nineAxisArtifacts.headRollDeformers;
const documentPath = studioArtifacts.document;
const ids = ['face', 'jaw_line', 'jaw_mask', 'head-highlight', 'neck', 'torso', 'skirt', 'leg_left', 'leg_right', 'face-group', 'shadow', 'head-mask'];
const uuid = (id: string) => '12340000-1234-4234-8234-' + String(ids.indexOf(id) + 1).padStart(12, '0');
const paint = (id: string, bbox: [number, number, number, number], level = 'body') => {
  const [x, y, right, bottom] = bbox;
  return { id, uuid: uuid(id), level, bbox, textureBounds: [x, y, right - x, bottom - y], cols: 1, rows: 1,
    keyforms: { '0': [[x, y], [right, y], [x, bottom], [right, bottom]] } };
};
const shifted = (points: number[][], x: number, y: number) => points.map(([px, py]) => [px + x, py + y]);
const rig: BodyRig = {
  framing: 'full-body', pelvis: [64, 77], chest: [64, 50], neckBase: [64, 38], headPivot: [64, 29],
  legs: {
    left: { hip: [51, 77], knee: [42, 110], ankle: [47, 146], contact: [47, 151] },
    right: { hip: [77, 77], knee: [87, 110], ankle: [81, 146], contact: [81, 151] },
  },
  assignments: { skirt: { region: 'skirt' } },
};

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'body-nine-studio-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'case');
  await mkdir(directory);
  const put = async (path: string, value: unknown) => {
    const dst = join(directory, path);
    await mkdir(dirname(dst), { recursive: true });
    await writeFile(dst, value instanceof Uint8Array ? value : JSON.stringify(value));
  };
  const png = (color: string, width = 128, height = 160) =>
    sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
  const merged = await png('#596a82');
  const headImage = await png('#dd987a', 48, 26);
  const layer = (id: string, visible = '1') => `<layer name="${id === 'skirt' ? '衣服 | skirt' : id}" uuid="{${uuid(id)}}" nodetype="paintlayer" visible="${visible}"/>`;
  const kra = zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="128" height="160"><layers>
      <layer name="face" uuid="{${uuid('face-group')}}" nodetype="grouplayer" visible="1"><layers>
        <layer name="head-mask" uuid="{${uuid('head-mask')}}" nodetype="transparencymask" visible="0"/>
        ${layer('head-highlight')}${layer('jaw_mask', '0')}${layer('jaw_line')}${layer('face')}</layers></layer>
      ${['neck', 'skirt', 'shadow', 'torso', 'leg_left', 'leg_right'].map(id => layer(id)).join('')}</layers></IMAGE></DOC>`),
    'mergedimage.png': merged,
  });
  await put(documentPath, kra);
  await put(studioArtifacts.normal, await png('#8080ff'));
  await put(studioArtifacts.depth, await png('#808080'));
  await put('run.json', { version: 1, sections: {}, status: 'ready' });
  const face = paint('face', [40, 7, 88, 33], 'face');
  const neutral = face.keyforms['0'];
  const head = { version: 2, kind: 'head-nine-axis', canvas: [128, 160], view: { x: 32, y: 0, width: 64, height: 38 },
    source: { document: documentPath }, axis: 64, deformers: [], levels: [{ id: 'face', includes: ['face'] }],
    headRoll: { pivot: [64, 29], parts: ['face'] },
    parameters: [
      { id: 'ParamAngleX', keys: [-30, 0, 30], min: -30, max: 30, default: 0 },
      { id: 'ParamAngleY', keys: [-30, 0, 30], min: -30, max: 30, default: 0 },
      { id: 'ParamAngleZ', min: -15, max: 15, default: 0 },
    ],
    parts: [
      { ...face, texture: 'layers/face.png', keyforms: { 0: neutral, '-30': shifted(neutral, -7, 0), 30: shifted(neutral, 7, 0) },
        keyformsY: { '-30': shifted(neutral, 0, 4), 30: shifted(neutral, 0, -4) } },
      { ...paint('jaw_line', [52, 24, 76, 30], 'face'), clip: { by: ['jaw_mask'], invert: true } },
      { ...paint('jaw_mask', [52, 24, 76, 30], 'face'), role: 'mask' as const },
      paint('neck', [52, 24, 76, 40], 'face'),
    ],
  };
  const linkedHead = { ...head, axisSources: ['x', 'up', 'down'].map(axis => ({ axis, doc: structuredClone(head) })) };
  await put(headPath, linkedHead);
  await put(nineAxisArtifacts.headRollDeformers.replace('deformers.json', '.completed'), new Uint8Array());
  const doc = validateBodyNineAxis({
    version: 2, kind: 'body-nine-axis', canvas: [128, 160], axis: 64, source: { document: documentPath, upstreamHeadModel: headPath },
    headMount: { nodeId: 'head_mount', pivot: rig.headPivot }, deformers: [],
    levels: [{ id: 'body', includes: ['body'] }, { id: 'full', includes: ['body', 'clothing'] }],
    notes: '身体九轴 neutral；已绑定 KRA 图层 UUID、投影与 head_mount 承载锚点，X/Y/Z 尚未制作。\n校准记录',
    parts: [
      paint('leg_left', [31, 77, 59, 151]), paint('leg_right', [68, 77, 96, 151]),
      paint('torso', [31, 31, 97, 87]), paint('skirt', [26, 64, 102, 103], 'clothing'), paint('neck', [54, 25, 74, 40]),
      { ...paint('shadow', [46, 43, 61, 53]), shadow: { casters: ['neck'], receivers: ['torso'] }, clip: { by: ['torso'] } },
      { ...paint('head_mount', [53, 23, 75, 41]), uuid: undefined, role: 'head_mount', material: 'transparent' },
    ],
  });
  await put(preparationDeformers, doc);
  const colors = new Map([['torso', '#744ce5'], ['skirt', '#00a57c'], ['shadow', '#301b2c'], ['__head__/face', '#dd987a'],
    ['__head__/jaw_line', '#14ff20'], ['__head__/jaw_mask', '#ffffff']]);
  const materials = new BodyKraMaterials(directory, async (_document, output, rows) => {
    return Promise.all(rows.map(async row => {
      const bounds = row.bounds ?? (row.groupMask ? [0, 0, 128, 160] : [45, 12, 7, 8]);
      const bytes = await png(colors.get(row.id) ?? '#c2b8a0', bounds[2], bounds[3]);
      await writeFile(join(output, row.texture), bytes);
      return { ...row, bounds };
    }));
  });
  await materials.materialize({ doc, textures: new Map() }, undefined, { includeHidden: true });
  const addY = async () => {
    const solved = solveBodyY(doc, rig, { down: { pelvisDrop: 5 }, up: { pelvisDrop: -2 } });
    await put(bodyYDeformers, solved.doc);
    await put(bodyYRig, { ...rig, version: 1, solveY: solved.poses, diagnostics: solved.diagnostics });
    await materials.materialize({ doc: solved.doc, textures: new Map() }, undefined, { includeHidden: true });
    return solved;
  };
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const materialsURL = (path: string) => '/api/studio/body-nine-axis/materials?' + new URLSearchParams({ folder: directory, path });
  return { directory, url, materialsURL, addY, head: linkedHead, headImage, merged, kra };
}

test('body materials API serves prepared and baked KRA snapshots, rig, attached head and categorized textures', async t => {
  const f = await fixture(t);
  const { diagnostics } = await f.addY();
  const get = (path: string) => fetch(f.url + f.materialsURL(path));
  const response = await get(bodyYDeformers);
  assert.equal(response.status, 200, await response.clone().text());
  const body = await response.json();
  assert.equal(body.doc.kind, 'body-nine-axis');
  assert.equal(body.headDoc.kind, 'head-nine-axis');
  validateHeadNineAxis(body.headDoc);
  const neckIndex = body.headDoc.parts.findIndex((part: { id: string }) => part.id === 'neck');
  const maskIndex = body.headDoc.parts.findIndex((part: { id: string }) => part.id === 'jaw_mask');
  assert.deepEqual(body.headDoc.parts[neckIndex].textureBounds, f.head.parts[neckIndex].textureBounds);
  assert.equal(body.headTextures[neckIndex], null);
  assert.ok(body.headTextures[maskIndex], 'attached head mask part must export its texture for inverted clipping');
  assert.equal(body.rig.framing, 'full-body');
  assert.deepEqual(body.rig.diagnostics, diagnostics);
  assert.ok(body.paintStack.length);
  assert.equal(body.paintStack.find((entry: { name: string }) => entry.name === 'face').maskAnchor, '__head__/face');
  assert.ok(body.studioLayers.some((layer: { uuid: string; headMounted?: boolean }) => layer.uuid === uuid('head-highlight') && layer.headMounted));
  assert.ok(body.studioLayers.some((layer: { uuid: string; groupMask?: boolean; visible?: boolean }) =>
    layer.uuid === uuid('head-mask') && layer.groupMask && !layer.visible));
  assert.equal(body.textures[body.doc.parts.findIndex((part: { role?: string }) => part.role === 'head_mount')], null);
  for (const urls of [body.textures, body.headTextures, body.studioTextures]) {
    const path = urls.find(Boolean);
    assert.ok(path);
    const texture = await fetch(new URL(path, f.url));
    assert.equal(texture.status, 200);
    assert.equal(texture.headers.get('content-type'), 'image/png');
    assert.equal((await sharp(Buffer.from(await texture.arrayBuffer())).metadata()).format, 'png');
  }
  assert.equal((await (await get(bodyYDeformers)).json()).key, body.key);
  const prep = await (await get(preparationDeformers)).json();
  assert.equal(prep.rig, undefined);
  assert.notEqual(prep.key, body.key);
  assert.equal((await get(headPath)).status, 400);
  const wrongTexture = new URL(body.headTextures[0], f.url);
  wrongTexture.searchParams.set('index', '-1');
  assert.equal((await fetch(wrongTexture)).status, 400);
  assert.deepEqual(await readFile(join(f.directory, documentPath)), Buffer.from(f.kra));
});

test('studio keeps legacy head follow and switches to one combined preview when Body Y is available', { timeout: 90_000 }, async t => {
  const page = await openPage(t, { viewport: { width: 1320, height: 920 }, deviceScaleFactor: 2 });
  if (!page) return;
  const f = await fixture(t);
  const headImage = 'data:image/png;base64,' + f.headImage.toString('base64');
  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => route.fulfill({
    json: { doc: f.head, paintStack: flatPaintStack(f.head.parts.map(part => part.id)),
      studioLayers: [], textures: [headImage, headImage, headImage, headImage] },
  }));
  let revision = 0;
  let layers = ids.filter(id => id !== 'face-group').map(id => ({
    id: uuid(id), uuid: uuid(id), name: id, visible: id !== 'head-mask' && id !== 'jaw_mask', opacity: 255,
    type: id === 'head-mask' ? 'transparencymask' : 'paintlayer',
    depth: 0, parentId: null, blend: 'normal', inheritAlpha: false, passThrough: null,
  }));
  await page.route(f.url + '/api/studio/layers', route => route.fulfill({ json: { available: true } }));
  await page.route(f.url + '/api/studio/layers/open?*', route => route.fulfill({ json: { session: 'body', revision, layers, baseline: true } }));
  await page.route(f.url + '/api/studio/layers/edit', route => {
    const { state } = route.request().postDataJSON();
    layers = layers.map(layer => ({ ...layer, ...state.find((row: { id: string }) => row.id === layer.id) }));
    return route.fulfill({ json: { session: 'body', revision: ++revision, layers, baseline: true } });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const tab = (key: string) => page.locator(`[data-workspace="${key}"]`).evaluate((button: HTMLButtonElement) => button.click());
  const waitLoaded = () => page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.nineAxis.loaded && d.bodyNineAxis.loaded && d.layerSession && !d.busy;
  });
  const move = (x: number, y: number, options = {}) => page.evaluate(({ x, y, options }) => {
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse',
      clientX: window.innerWidth * x, clientY: window.innerHeight * y, ...options }));
  }, { x, y, options });
  const setFollow = () => page.locator('#effect-nine-axis').evaluate((toggle: HTMLInputElement) => toggle.click());
  const pixels = async () => {
    // Studio updates the WebGL canvas on animation frames. Capture after the queued render.
    await page.evaluate(() => new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    }));
    return page.locator('#stage').screenshot();
  };
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'lighting' }));
  await waitLoaded();
  assert.equal((await diag()).bodyNineAxis.stage, 'preparation');
  await setFollow();
  await move(.01, .5);
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.value < -12);
  assert.equal((await diag()).motionPreview, 'head');
  assert.equal((await diag()).bodyNineAxis.active, false);

  await f.addY();
  await page.reload();
  await waitLoaded();
  await tab('body-nine-axis');
  assert.equal((await diag()).motionPreview, 'body');
  await page.waitForFunction(() => (window as any).studioDiagnostics().effects.posed);
  assert.ok(await page.getByText('身体 Y 轴 · 已制作 Y · 6 个部件').isVisible());
  assert.ok(await page.locator('#body-nine-axis-x').isDisabled());
  assert.ok(await page.locator('#body-nine-axis-z').isDisabled());
  const ySlider = page.locator('#body-nine-axis-y');
  assert.ok(await ySlider.isEnabled());
  assert.equal(await page.locator('#body-nine-axis-notes').innerText(), '校准记录');
  await ySlider.fill('5');
  assert.equal((await diag()).bodyNineAxis.pose.y, 5);
  assert.equal(await ySlider.evaluate(input => input.style.getPropertyValue('--fill')), '75%');
  assert.deepEqual(await page.locator('#body-nine-axis-y-keys button').allTextContents(), ['-10', '-5', '0', '+5', '+10']);
  await page.locator('#body-nine-axis-y-keys [data-key="-10"]').click();
  assert.equal((await diag()).bodyNineAxis.pose.y, -10);
  await page.locator('#body-nine-axis-show-rig').check();
  const headPoint = page.locator('.body-rig-overlay circle[r="6"]');
  await headPoint.waitFor({ state: 'visible' });
  assert.equal(await page.locator('.body-rig-overlay .ground').count(), 2);
  const low = Number(await headPoint.getAttribute('cy'));
  await page.locator('#body-nine-axis-y-keys [data-key="10"]').click();
  await page.waitForFunction(low => Number(document.querySelector('.body-rig-overlay circle[r="6"]')?.getAttribute('cy')) < low, low);
  await page.locator('#body-nine-axis-reset').click();
  assert.deepEqual((await diag()).bodyNineAxis.pose, { x: 0, y: 0, z: 0 });
  const focus = page.locator('#fit');
  const camera = async () => (await diag()).camera;
  const waitCamera = () => page.waitForFunction(() => !(window as any).studioDiagnostics().camera.moving);
  for (const workspace of ['body-nine-axis', 'nine-axis', 'physics']) {
    await tab(workspace);
    const home = await camera();
    assert.equal(await focus.innerText(), '聚焦头部');
    assert.equal(await page.locator('#nine-axis-hud, #nine-axis-focus-layers').count(), 0);
    assert.equal(await focus.evaluate((button: HTMLButtonElement) => {
      button.click();
      return (window as any).studioDiagnostics().camera.moving;
    }), true);
    assert.equal(await focus.innerText(), '退出聚焦');
    assert.equal(await focus.getAttribute('aria-pressed'), 'true');
    await waitCamera();
    assert.notDeepEqual(await camera(), { ...home, focused: true });
    await focus.click();
    assert.equal(await focus.getAttribute('aria-pressed'), 'false');
    await waitCamera();
    assert.deepEqual(await camera(), home);
  }
  await tab('body-nine-axis');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const home = await camera();
  await focus.click();
  assert.equal((await camera()).moving, false);
  assert.notEqual((await camera()).zoom, home.zoom);
  await focus.click();
  assert.deepEqual(await camera(), home);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // A wheel event interrupts the same animation on every workspace.
  await focus.evaluate((button: HTMLButtonElement) => {
    button.click();
    document.querySelector('#stage')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }));
  });
  assert.equal((await camera()).moving, false);
  assert.notEqual((await camera()).zoom, home.zoom);
  await focus.click();
  await waitCamera();
  assert.deepEqual(await camera(), home);

  const canvas = await page.locator('#stage').boundingBox();
  assert.ok(canvas);
  const center = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
  await page.mouse.move(center.x, center.y);
  await focus.evaluate((button: HTMLButtonElement) => button.click());
  await page.mouse.down();
  const dragStart = await camera();
  assert.equal(dragStart.moving, false);
  await page.mouse.move(center.x + 20, center.y);
  await page.mouse.up();
  assert.notDeepEqual((await camera()).pan, dragStart.pan);
  await focus.click();
  await waitCamera();
  assert.deepEqual(await camera(), home);

  await page.locator('#body-nine-axis-show-rig').uncheck();
  const full = await pixels();
  // Attached head inverted mask (jaw_mask, hidden in KRA) must erase bright-green jaw_line (#14ff20).
  const fullMeta = await sharp(full).raw().toBuffer({ resolveWithObject: true });
  let greenPixels = 0;
  for (let i = 0; i < fullMeta.data.length; i += fullMeta.info.channels) {
    if (fullMeta.data[i + 1] > 210 && fullMeta.data[i] < 60 && fullMeta.data[i + 2] < 80) greenPixels++;
  }
  assert.equal(greenPixels, 0, 'head role=mask layer must erase inverted-clip jaw_line in body renderer');
  await page.locator('#body-nine-axis-show-head').uncheck();
  assert.notDeepEqual(await pixels(), full);
  await page.locator('#body-nine-axis-show-head').check();
  await page.locator('[data-body-level="body"]').click();
  assert.notDeepEqual(await pixels(), full);
  await page.locator('[data-body-level="full"]').click();
  const shadow = page.locator('#effect-shadows');
  assert.ok(await shadow.isEnabled());
  await shadow.uncheck();
  assert.notDeepEqual(await pixels(), full);
  await shadow.check();
  await page.locator(`[data-layer="${uuid('torso')}"] [data-eye]`).click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerRevision === 1);
  assert.notDeepEqual(await pixels(), full);

  await page.locator('#body-nine-axis-show-rig').check();
  await setFollow();
  const density = () => page.locator('#stage').evaluate(el => {
    const canvas = el as HTMLCanvasElement;
    return canvas.width / canvas.getBoundingClientRect().width;
  });
  assert.equal(await density(), 2);
  await move(.81, .1);
  await page.waitForFunction(() => {
    const { bodyNineAxis: d } = (window as any).studioDiagnostics();
    return d.following && d.pose.y > 2.5 && d.pose.y < 5 && d.headPose.x > 5 && d.headPose.y > 12;
  });
  assert.equal(await density(), 2);
  assert.deepEqual([(await diag()).bodyNineAxis.pose.x, (await diag()).bodyNineAxis.pose.z], [0, 0]);
  await tab('lighting');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await page.locator('.body-rig-overlay').count(), 0);
  await move(.30, .92);
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.pose.y < -2.5);
  await page.keyboard.down('d');
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.headPose.z > 1);
  await page.keyboard.up('d');
  assert.equal((await diag()).bodyNineAxis.pose.z, 0);
  await tab('mask');
  assert.equal((await diag()).motionPreview, 'body');
  await tab('nine-axis');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await page.locator('.body-rig-overlay').count(), 0);
  await move(.50, .01);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().bodyNineAxis;
    return d.pose.y === 4.5 && d.headPose.y === 30;
  });
  const beforeManual = (await diag()).bodyNineAxis.pose.y;
  const headY = page.locator('#nine-axis-angle-y-number');
  await headY.fill('-15');
  await headY.press('Tab');
  assert.equal((await diag()).bodyNineAxis.headPose.y, -15);
  assert.equal((await diag()).bodyNineAxis.pose.y, beforeManual);
  await tab('physics');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await focus.innerText(), '聚焦头部');
  await move(.50, .99);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().bodyNineAxis;
    return d.pose.y < -3.5 && d.headPose.y < -24;
  });
  // Exercise the listeners through their browser events, with a pending sample
  // in the same frame. Leaving the window must freeze both consumers immediately,
  // even while the damped body follow is still settling.
  const frozen = await page.evaluate(() => {
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse',
      clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 }));
    document.documentElement.dispatchEvent(new MouseEvent('mouseleave'));
    return (window as any).studioDiagnostics().bodyNineAxis;
  });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  assert.deepEqual((await diag()).bodyNineAxis.pose, frozen.pose);
  assert.deepEqual((await diag()).bodyNineAxis.headPose, frozen.headPose);
  await tab('lighting');
  await setFollow();
  assert.equal((await diag()).motionPreview, null);
  await page.waitForFunction(() => !(window as any).studioDiagnostics().effects.posed);
  assert.deepEqual((await diag()).maps, { normal: true, depth: true });
  assert.deepEqual(errors, []);
});
