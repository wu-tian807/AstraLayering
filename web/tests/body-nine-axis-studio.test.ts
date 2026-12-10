import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { BodyKraMaterials } from '../../.agents/skills/live2d-maker/body-nine-axis/kra-materials.ts';
import { bodyNineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { evaluateBodyCoupledPose, validateBodyNineAxis } from '../../.agents/skills/live2d-maker/shared/body-nine-axis-model.js';
import { solveBodyLean, solveBodyX, solveBodyY, solveBodyZ, type BodyRig } from '../../.agents/skills/live2d-maker/body-nine-axis/solver/index.js';
import { nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { settleHeadZ, validateHeadNineAxis } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';
import { studioArtifacts } from '../../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { flatPaintStack } from '../../.agents/skills/live2d-maker/shared/tests/paint-stack-fixture.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

const { preparationDeformers, bodyYDeformers, bodyYRig, bodyYState, bodyXDeformers, bodyXState, bodyZDeformers, bodyZState, bodyLeanDeformers, bodyLeanState, bodyPlan } = bodyNineAxisArtifacts;
const plan = { version: 1, deformationStyle: 'c_sway', binding: { x: 'forward', z: 'reverse' }, reason: '示例方案' } as const;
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
    secondaryCoupling: { headXYToZ: .9 },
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
  const addY = async (extra: Parameters<typeof solveBodyY>[2] = {}) => {
    const solved = solveBodyY(doc, rig, { down: { pelvisDrop: 5 }, up: { pelvisDrop: -2 }, ...extra });
    await put(bodyYDeformers, solved.doc);
    await put(bodyYRig, { ...rig, version: 1 });
    await put(bodyYState, {
      version: 1, assignments: solved.rig.assignments ?? {}, solveY: solved.poses,
      ...(solved.kneeInward ? { kneeInward: solved.kneeInward } : {}),
      yDynamics: solved.yDynamics, diagnostics: solved.diagnostics,
    });
    await materials.materialize({ doc: solved.doc, textures: new Map() }, undefined, { includeHidden: true });
    return solved;
  };
  const addX = async (y: Awaited<ReturnType<typeof addY>>) => {
    const solved = solveBodyX(y.doc, { ...rig, solveY: y.poses }, plan, {}, { headCoupling: { gain: { x: .8 }, lagMs: 65 } });
    await put(bodyXDeformers, solved.doc);
    await put(bodyPlan, plan);
    await put(bodyXState, { version: 1, plan, assignments: solved.rig.assignments, headCoupling: solved.doc.headCoupling,
      solveX: solved.poses, diagnostics: solved.diagnostics });
    await materials.materialize({ doc: solved.doc, textures: new Map() }, undefined, { includeHidden: true });
    return solved;
  };
  const addZ = async (x: Awaited<ReturnType<typeof addX>>) => {
    const solved = solveBodyZ(x.doc, rig, plan, {}, { headCoupling: { gain: { z: .6 } } });
    await put(bodyZDeformers, solved.doc);
    await put(bodyZState, { version: 1, plan, assignments: solved.rig.assignments, headCoupling: solved.doc.headCoupling,
      solveZ: solved.poses, diagnostics: solved.diagnostics });
    await materials.materialize({ doc: solved.doc, textures: new Map() }, undefined, { includeHidden: true });
    return solved;
  };
  const addLean = async (z: Awaited<ReturnType<typeof addZ>>) => {
    const solved = solveBodyLean(z.doc, rig, { footLock: 'both' });
    await put(bodyLeanDeformers, solved.doc);
    await put(bodyLeanState, { version: 1, assignments: solved.rig.assignments,
      solveLean: solved.poses, diagnostics: solved.diagnostics });
    await materials.materialize({ doc: solved.doc, textures: new Map() }, undefined, { includeHidden: true });
    return solved;
  };
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const materialsURL = (path: string) => '/api/studio/body-nine-axis/materials?' + new URLSearchParams({ folder: directory, path });
  return { directory, url, materialsURL, addY, addX, addZ, addLean, put, head: linkedHead, headImage, merged, kra };
}

test('body materials API serves prepared and baked KRA snapshots, rig, attached head and categorized textures', async t => {
  const f = await fixture(t);
  const project = async () => {
    const response = await fetch(f.url + '/api/studio/project?' + new URLSearchParams({ folder: f.directory }));
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).bodyNineAxis;
  };
  assert.equal((await project()).stage, 'preparation');
  const y = await f.addY();
  assert.equal((await project()).stage, 'bodyY');
  const { diagnostics } = y;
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
  assert.deepEqual(body.yState.diagnostics, diagnostics);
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
  const x = await f.addX(y);
  assert.equal((await project()).stage, 'bodyX');
  const xMaterials = await (await get(bodyXDeformers)).json();
  assert.deepEqual(xMaterials.xState?.solveX, x.poses);
  assert.equal(xMaterials.zState, undefined);
  assert.deepEqual(xMaterials.plan, plan);
  const z = await f.addZ(x);
  const newest = await project();
  assert.equal(newest.stage, 'bodyZ');
  const zMaterials = await (await get(bodyZDeformers)).json();
  assert.deepEqual(zMaterials.xState?.solveX, x.poses);
  assert.deepEqual(zMaterials.zState?.solveZ, z.poses);
  assert.deepEqual(zMaterials.yState.diagnostics, y.diagnostics);
  assert.equal(newest.version, zMaterials.version);
  await f.put(bodyXState, { ...xMaterials.xState, solveX: { ...x.poses, neg: { ...x.poses.neg, chestTurnDeg: 10 } } });
  assert.notEqual((await project()).version, newest.version);
  assert.equal((await (await get(bodyZDeformers)).json()).xState.solveX.neg.chestTurnDeg, 10);
  const lean = await f.addLean(z);
  const leanProject = await project();
  assert.equal(leanProject.stage, 'bodyLean');
  const leanMaterials = await (await get(bodyLeanDeformers)).json();
  assert.deepEqual(leanMaterials.leanState?.solveLean, lean.poses);
  assert.deepEqual(leanMaterials.zState?.solveZ, z.poses);
  assert.equal(leanProject.version, leanMaterials.version);
  assert.deepEqual(await readFile(join(f.directory, documentPath)), Buffer.from(f.kra));
});

test('studio keeps legacy follow and uses declarative coupling in cumulative body previews', { timeout: 180_000 }, async t => {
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

  const bakedY = await f.addY();
  await page.reload();
  await waitLoaded();
  await tab('body-nine-axis');
  assert.equal((await diag()).motionPreview, 'body');
  await page.waitForFunction(() => (window as any).studioDiagnostics().effects.posed);
  assert.ok(await page.getByText('身体 Y 轴 · 已制作 Y · 6 个部件').isVisible());
  assert.ok(await page.locator('#body-nine-axis-x').isDisabled());
  assert.ok(await page.locator('#body-nine-axis-z').isDisabled());
  assert.ok(await page.locator('#body-nine-axis-secondary-coupling').isDisabled());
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
  assert.deepEqual((await diag()).bodyNineAxis.pose, { x: 0, y: 0, kneeInward: 0, z: 0, lean: 0 });
  // Body Y dynamics sliders are live preview-only and reset cleanly to defaults.
  assert.equal(await page.locator('#body-nine-axis-y-limits').isVisible(), true);
  await page.locator('#body-nine-axis-y-damping').fill('0.6');
  await page.locator('#body-nine-axis-y-down-max').fill('-4.5');
  assert.equal((await diag()).bodyNineAxis.yDynamics.yDamping, 0.6);
  assert.equal((await diag()).bodyNineAxis.yDynamics.downMax, -4.5);
  await page.locator('#body-nine-axis-y-limits-reset').click();
  assert.equal((await diag()).bodyNineAxis.yDynamics.yDamping, 0.85);
  assert.equal((await diag()).bodyNineAxis.yDynamics.downMax, -6.8);
  const fit = page.locator('#fit');
  const framing = (mode: string) => page.locator(`#framing [data-framing="${mode}"]`);
  const camera = async () => (await diag()).camera;
  const waitCamera = () => page.waitForFunction(() => !(window as any).studioDiagnostics().camera.moving);
  assert.equal(await page.locator('#actual').count(), 0);
  assert.deepEqual(await page.locator('#framing [data-framing]').allTextContents(), ['自由', '半身', '全身']);
  for (const workspace of ['body-nine-axis', 'nine-axis', 'physics']) {
    await tab(workspace);
    const home = await camera();
    assert.equal(home.mode, 'free');
    assert.equal(await fit.isVisible(), true);
    assert.equal(await page.locator('#nine-axis-hud, #nine-axis-focus-layers').count(), 0);
    assert.equal(await framing('half').evaluate((button: HTMLButtonElement) => {
      button.click();
      return (window as any).studioDiagnostics().camera.moving;
    }), true);
    assert.equal(await framing('half').getAttribute('aria-pressed'), 'true');
    assert.equal(await fit.isVisible(), false);
    await waitCamera();
    const halfCam = await camera();
    assert.ok(halfCam.zoom > home.zoom * 1.4, `expected half zoom ${halfCam.zoom} > ${home.zoom * 1.4}`);
    await framing('full').click();
    await waitCamera();
    const fullCam = await camera();
    assert.ok(fullCam.zoom > home.zoom && fullCam.zoom < halfCam.zoom, `expected full zoom ${fullCam.zoom} between ${home.zoom} and ${halfCam.zoom}`);
    await framing('free').click();
    assert.equal(await fit.isVisible(), true);
    await waitCamera();
    assert.deepEqual(await camera(), home);
  }
  await tab('body-nine-axis');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const home = await camera();
  await framing('half').click();
  assert.equal((await camera()).moving, false);
  const wideHalf = await camera();
  assert.notEqual(wideHalf.zoom, home.zoom);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 820, height: 1100 });
  await page.waitForFunction(wide => {
    const camera = (window as any).studioDiagnostics().camera;
    return camera.mode === 'half' && camera.zoom !== wide;
  }, wideHalf.zoom);
  await page.setViewportSize(viewport);
  await page.waitForFunction(wide => (window as any).studioDiagnostics().camera.zoom === wide, wideHalf.zoom);
  await framing('free').click();
  assert.equal((await camera()).moving, false);
  assert.deepEqual(await camera(), home);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  // A wheel event interrupts the framing animation and returns to free mode.
  await framing('half').evaluate((button: HTMLButtonElement) => {
    button.click();
    document.querySelector('#stage')!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }));
  });
  assert.equal((await camera()).moving, false);
  assert.equal((await camera()).mode, 'free');
  assert.equal(await fit.isVisible(), true);
  assert.notEqual((await camera()).zoom, home.zoom);
  await fit.click();
  await waitCamera();
  assert.deepEqual(await camera(), home);

  const canvas = await page.locator('#stage').boundingBox();
  assert.ok(canvas);
  const center = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
  await page.mouse.move(center.x, center.y);
  await framing('half').evaluate((button: HTMLButtonElement) => button.click());
  await page.mouse.down();
  const dragStart = await camera();
  assert.equal(dragStart.moving, false);
  assert.equal(dragStart.mode, 'free');
  await page.mouse.move(center.x + 20, center.y);
  await page.mouse.up();
  assert.notDeepEqual((await camera()).pan, dragStart.pan);
  await fit.click();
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
  await page.waitForFunction((id: string) => {
    const row = (window as any).studioDiagnostics().layerStates.find((layer: any) => layer.id === id);
    return row?.visible === false;
  }, uuid('torso'));
  assert.equal((await diag()).layerRevision, 0, 'live WebGL visibility toggle must not trigger Krita edit');
  assert.notDeepEqual(await pixels(), full);
  await page.locator(`[data-layer="${uuid('torso')}"] [data-eye]`).click();
  await page.waitForFunction((id: string) => {
    const row = (window as any).studioDiagnostics().layerStates.find((layer: any) => layer.id === id);
    return row?.visible === true;
  }, uuid('torso'));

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
    return d.following && d.pose.y > 2.5 && d.pose.y < 7.5 && d.headPose.x > 5 && d.headPose.y > 12;
  });
  assert.equal(await density(), 2);
  assert.deepEqual([(await diag()).bodyNineAxis.pose.x, (await diag()).bodyNineAxis.pose.z], [0, 0]);
  await tab('lighting');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await page.locator('.body-rig-overlay').count(), 0);
  await move(.30, .92);
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.pose.y < -2.5);
  const headZBeforeKey = (await diag()).bodyNineAxis.headPose.z;
  await page.keyboard.press('d');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  assert.equal((await diag()).bodyNineAxis.headPose.z, headZBeforeKey);
  assert.equal((await diag()).bodyNineAxis.pose.z, 0);
  await tab('mask');
  assert.equal((await diag()).motionPreview, 'body');
  await tab('nine-axis');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await page.locator('.body-rig-overlay').count(), 0);
  await move(.50, .01);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().bodyNineAxis;
    return Math.abs(d.pose.y - 6.8) < 1e-9 && d.headPose.y === 30;
  });
  const beforeManual = (await diag()).bodyNineAxis.pose.y;
  const headY = page.locator('#nine-axis-angle-y-number');
  await headY.fill('-15');
  await headY.press('Tab');
  assert.equal((await diag()).bodyNineAxis.headPose.y, -15);
  assert.equal((await diag()).bodyNineAxis.pose.y, beforeManual);
  await tab('physics');
  assert.equal((await diag()).motionPreview, 'body');
  assert.equal(await framing('free').isVisible(), true);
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
  assert.equal((await diag()).motionPreview, 'body');
  assert.deepEqual((await diag()).bodyNineAxis.pose, frozen.pose);
  assert.deepEqual((await diag()).bodyNineAxis.headPose, frozen.headPose);
  assert.deepEqual((await diag()).maps, { normal: true, depth: true });
  const bakedX = await f.addX(bakedY);
  const bakedZ = await f.addZ(bakedX);
  await page.reload();
  await waitLoaded();
  await tab('body-nine-axis');
  assert.equal((await diag()).bodyNineAxis.stage, 'bodyZ');
  const toggle = page.locator('#body-nine-axis-secondary-coupling');
  assert.ok(await toggle.isEnabled());
  assert.ok(await toggle.isChecked());

  await page.locator('#body-nine-axis-show-rig').check();
  const spine = page.locator('.body-rig-overlay polyline').first();
  await spine.waitFor({ state: 'attached' });
  const neutralSpine = await spine.getAttribute('points');
  await page.locator('#body-nine-axis-x').fill('3');
  await page.waitForFunction(neutral => document.querySelector('.body-rig-overlay polyline')?.getAttribute('points') !== neutral, neutralSpine);
  const manualX = (await diag()).bodyNineAxis;
  assert.deepEqual(manualX.pose, { x: 3, y: 0, kneeInward: 0, z: 0, lean: 0 });
  assert.deepEqual(manualX.headPose, { x: 0, y: 0, z: 0 });
  await page.locator('#body-nine-axis-y').fill('-2');
  const turnedSpine = await spine.getAttribute('points');
  await page.locator('#body-nine-axis-z').fill('-5');
  await page.waitForFunction(turned => document.querySelector('.body-rig-overlay polyline')?.getAttribute('points') !== turned, turnedSpine);
  const offsets = { x: 3, y: -2, kneeInward: 0, z: -5, lean: 0 };
  assert.deepEqual((await diag()).bodyNineAxis.pose, offsets);
  assert.deepEqual((await diag()).bodyNineAxis.basePose, offsets);

  const follow = page.locator('#effect-nine-axis');
  await follow.check();
  await tab('nine-axis');
  const headOffsets = { x: -5, y: -3, z: 1 };
  for (const [selector, value] of [['#nine-axis-angle-number', headOffsets.x], ['#nine-axis-angle-y-number', headOffsets.y]] as const) {
    const input = page.locator(selector);
    await input.fill(String(value));
    await input.press('Tab');
  }
  await page.locator('#nine-axis-angle-z').fill(String(headOffsets.z));
  assert.deepEqual((await diag()).nineAxis.basePose, headOffsets);
  assert.deepEqual((await diag()).bodyNineAxis.basePose, offsets);
  await tab('body-nine-axis');
  await follow.focus();

  const headToggle = page.locator('#nine-axis-secondary-coupling');
  const compare = async (secondaryCoupling: boolean, headSecondaryCoupling = true) => {
    const coupled = evaluateBodyCoupledPose(bakedZ.doc, validateHeadNineAxis(f.head), {
      head: { x: 30 * (1 - 2 * .9 * (1 - .9)), y: 30 + headOffsets.y, z: headOffsets.z },
    }, { coupleHead: true, secondaryCoupling, headSecondaryCoupling });
    const clamp = (value: number) => Math.max(-10, Math.min(10, value));
    const channels = { ...coupled.channels, bodyZPrimary: offsets.z + coupled.channels.bodyZPrimary };
    const target = { x: clamp(coupled.x + offsets.x), y: clamp(coupled.y + offsets.y),
      z: clamp(channels.bodyZPrimary + channels.bodyZSecondary) };
    await page.waitForFunction(pose => {
      const d = (window as any).studioDiagnostics().bodyNineAxis;
      return d.following && d.pose.x === pose.x && d.pose.y === pose.y && d.pose.z === pose.z;
    }, target);
    const sample = (await diag()).bodyNineAxis;
    assert.deepEqual(sample.headPose, coupled.head);
    assert.deepEqual(sample.channels, channels);
    assert.deepEqual(sample.basePose, offsets);
    assert.equal(sample.secondaryCoupling, secondaryCoupling);
    const headDiag = (await diag()).nineAxis;
    assert.equal(headDiag.secondaryCoupling, headSecondaryCoupling);
    assert.equal(headDiag.valueZ, coupled.head.z);
    assert.deepEqual(headDiag.basePose, headOffsets);
  };
  await move(.99, .01);
  await compare(true, true);
  const liveBody = (await diag()).bodyNineAxis;
  assert.ok(Math.abs(Number(await page.locator('#body-nine-axis-x').inputValue()) - liveBody.basePose.x) < 0.15);
  assert.ok(Math.abs(Number(await page.locator('#body-nine-axis-z').inputValue()) - liveBody.basePose.z) < 0.15);
  await toggle.evaluate((box: HTMLInputElement) => box.click());
  await compare(false, true);
  await tab('nine-axis');
  assert.ok(await headToggle.isEnabled());
  assert.ok(await headToggle.isChecked());
  await headToggle.evaluate((box: HTMLInputElement) => box.click());
  await compare(false, false);
  await tab('body-nine-axis');
  await toggle.evaluate((box: HTMLInputElement) => box.click());
  await compare(true, false);
  await tab('nine-axis');
  await headToggle.evaluate((box: HTMLInputElement) => box.click());
  await compare(true, true);
  await tab('body-nine-axis');
  for (const key of ['a', 'd']) await page.keyboard.press(key);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(null))));
  await compare(true, true);

  const neutral = { x: 0, y: 0, z: 0 };
  const neutralBody = { x: 0, y: 0, kneeInward: 0, z: 0, lean: 0 };
  await tab('nine-axis');
  const beforeHeadReset = (await diag()).bodyNineAxis.pose;
  await page.locator('#nine-axis-pose-reset').evaluate((button: HTMLButtonElement) => button.click());
  const centeredHead = await diag();
  assert.deepEqual(centeredHead.nineAxis.basePose, neutral);
  assert.deepEqual(centeredHead.bodyNineAxis.headPose, neutral);
  assert.deepEqual(centeredHead.bodyNineAxis.pose, beforeHeadReset);
  await page.locator('#nine-axis-angle-z').fill('3');
  await tab('body-nine-axis');
  await page.locator('#body-nine-axis-reset').evaluate((button: HTMLButtonElement) => button.click());
  const centeredBody = await diag();
  assert.deepEqual(centeredBody.bodyNineAxis.basePose, neutralBody);
  assert.deepEqual(centeredBody.bodyNineAxis.pose, neutralBody);
  assert.deepEqual(centeredBody.bodyNineAxis.headPose, { ...neutral, z: 3 });
  assert.deepEqual(centeredBody.nineAxis.basePose, { ...neutral, z: 3 });
  assert.equal(centeredBody.nineAxis.valueZ, 3);
  await tab('nine-axis');
  await page.locator('#nine-axis-pose-reset').evaluate((button: HTMLButtonElement) => button.click());
  await tab('body-nine-axis');

  await follow.focus();
  for (const [pointerY, headZ, bodyZ] of [[.01, -13.5, -5.4], [.99, 13.5, 5.4]]) {
    await move(.99, pointerY);
    await page.waitForFunction(({ headZ, bodyZ }) => {
      const { pose, headPose, channels } = (window as any).studioDiagnostics().bodyNineAxis;
      return headPose.z === headZ && Math.abs(pose.z - bodyZ) < 1e-8 && channels.bodyZSecondary === 0;
    }, { headZ, bodyZ });
  }

  // Live-tuning head coupling sliders updates full-body follow immediately and resets cleanly to defaults.
  await tab('nine-axis');
  assert.equal(await page.locator('#nine-axis-coupling-tuning').isVisible(), true);
  assert.equal(await page.locator('#nine-axis-coupling-save').count(), 0);
  await page.locator('#nine-axis-coupling-xy').fill('0.5');
  await page.locator('#nine-axis-coupling-curve').fill('1.3');
  await page.locator('#nine-axis-coupling-x').fill('0.1');
  await page.locator('#nine-axis-coupling-lag').fill('40');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().nineAxis;
    return d.coupling.headXYToZ === 0.5 && d.coupling.curve === 1.3 && d.coupling.headXToZ === 0.1 && d.coupling.lagMs === 40;
  });
  // At bottom-right (x=+30, y=-30): xy=+0.5, x=+0.1 => contribution=+0.6 => headZ=+9.0°
  assert.ok(Math.abs((await diag()).nineAxis.valueZ - 9) < 1e-6);
  await page.locator('#nine-axis-coupling-reset').click();
  assert.equal((await diag()).nineAxis.coupling.headXYToZ, .9);
  assert.equal((await diag()).nineAxis.coupling.headXToZ, 0);
  await tab('body-nine-axis');

  // Add step06_body-lean, reload project, and verify slider + W/S keyboard control with return.
  await f.addLean(bakedZ);
  await page.goto(f.url + '/studio?project=case&workspace=body-nine-axis');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics().bodyNineAxis;
    return d.loaded && d.stage === 'bodyLean';
  });
  assert.equal(await page.locator('#body-nine-axis-lean').isDisabled(), false);
  await page.locator('#body-nine-axis-lean-keys button', { hasText: '+10' }).click();
  assert.equal((await diag()).bodyNineAxis.pose.lean, 10);
  assert.equal((await diag()).bodyNineAxis.pose.y, -5.5);
  assert.equal(await page.locator('#body-nine-axis-y').inputValue(), '0');
  await page.locator('#body-nine-axis-forward-y-max').fill('0');
  await page.locator('#body-nine-axis-forward-y-max').dispatchEvent('input');
  assert.equal((await diag()).bodyNineAxis.pose.y, 0);
  await page.locator('#body-nine-axis-lean-limits-reset').click();
  assert.equal((await diag()).bodyNineAxis.pose.y, -5.5);
  // The Y slider edits the base while the readout includes lean.
  await page.locator('#body-nine-axis-y').fill('-3');
  await page.locator('#body-nine-axis-y').dispatchEvent('input');
  assert.equal((await diag()).bodyNineAxis.pose.y, -8.5);
  assert.equal((await diag()).bodyNineAxis.basePose.y, -3);
  await page.locator('#body-nine-axis-reset').click();
  await page.locator('#body-nine-axis-lean-keys button', { hasText: '-10' }).click();
  assert.equal((await diag()).bodyNineAxis.pose.lean, -10);
  assert.equal((await diag()).bodyNineAxis.pose.y, 0);
  await page.locator('#body-nine-axis-reset').click();
  assert.equal((await diag()).bodyNineAxis.pose.lean, 0);
  await page.keyboard.down('KeyW');
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.pose.lean > 4);
  await page.keyboard.up('KeyW');
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().bodyNineAxis.pose.lean) < 0.05);
  await page.keyboard.down('KeyS');
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.pose.lean < -4);
  await page.keyboard.up('KeyS');
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().bodyNineAxis.pose.lean) < 0.05);

  // W/S works across workspaces and preserves the manual body Y.
  await page.locator('#body-nine-axis-y-keys button', { hasText: '-10' }).click();
  assert.equal((await diag()).bodyNineAxis.pose.y, -10);
  for (const ws of ['lighting', 'nine-axis'] as const) {
    await tab(ws);
    assert.equal((await diag()).effects.follow, false);
    await page.keyboard.down('KeyS');
    await page.waitForFunction(() => {
      const d = (window as any).studioDiagnostics();
      return d.motionPreview === 'body' && d.bodyNineAxis.active && d.bodyNineAxis.pose.lean < -4;
    });
    assert.equal((await diag()).bodyNineAxis.pose.y, -10);
    await page.keyboard.up('KeyS');
    await page.waitForFunction((expected: string | null) => {
      const d = (window as any).studioDiagnostics();
      return Math.abs(d.bodyNineAxis.pose.lean) < 0.05 && d.bodyNineAxis.active && d.motionPreview === expected;
    }, 'body');
    await page.keyboard.down('KeyW');
    await page.waitForFunction(() => {
      const d = (window as any).studioDiagnostics();
      return d.motionPreview === 'body' && d.bodyNineAxis.active && d.bodyNineAxis.pose.lean > 4;
    });
    await page.keyboard.up('KeyW');
    await page.waitForFunction((expected: string | null) => {
      const d = (window as any).studioDiagnostics();
      return Math.abs(d.bodyNineAxis.pose.lean) < 0.05 && d.bodyNineAxis.active && d.motionPreview === expected;
    }, 'body');
  }
  assert.deepEqual(errors, []);
});

test('workflow Body preview renders head and body together and switches clothing levels', { timeout: 60_000 }, async t => {
  const page = await openPage(t, { viewport: { width: 1300, height: 950 } });
  if (!page) return;
  const f = await fixture(t);
  const head = validateHeadNineAxis({ ...f.head, secondaryCoupling: { headXYToZ: .9, lagMs: 80 } });
  await f.put(headPath, head);
  const bakedZ = await f.addZ(await f.addX(await f.addY()));
  await f.put(nineAxisArtifacts.headPhysics, { version: 1, kind: 'physics', groups: [{
    id: 'roll', name: 'Roll', inputs: [{ param: 'ParamAngleZ', type: 'angle', weight: 1 }],
    pendulum: [{ length: 7, mobility: .8, delay: 1, acceleration: 1 }],
    outputs: [{ id: 'swing', vertex: 1, scale: 2, weight: 1 }],
    primitives: [{ type: 'rigid', partId: 'face', anchor: [64, 20], maxAngle: 12, outputX: 'swing' }],
  }] });
  const headImage = 'data:image/png;base64,' + f.headImage.toString('base64');
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => {
    assert.equal(new URL(route.request().url()).searchParams.has('scene'), false);
    return route.fulfill({ json: { doc: head, version: 'head', paintStack: flatPaintStack(head.parts.map(part => part.id)),
      studioLayers: [], textures: head.parts.map(() => headImage) } });
  });
  const errors: string[] = [];
  const physicsRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/studio-artifact' && url.searchParams.get('path') === nineAxisArtifacts.headPhysics) physicsRequests.push(request.url());
  });
  await page.goto(f.url + '/?name=case&page=preview&stage=7');
  const body = page.locator('[data-body-preview]');
  const bodyCanvas = body.locator('canvas');
  await bodyCanvas.waitFor({ state: 'visible' });
  await bodyCanvas.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('[data-body-preview]')?.hasAttribute('data-head-z'));
  assert.equal(await body.locator('[data-step="7:step05_body-z"]').count(), 1);
  assert.match(await body.locator('[data-body-status]').innerText(), /身体 Z 轴 · BX/);
  assert.match((await body.locator('a').getAttribute('href')) ?? '', /workspace=body-nine-axis/);

  const colors = async (canvas: typeof bodyCanvas) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
    const { data, info } = await sharp(await canvas.screenshot()).raw().toBuffer({ resolveWithObject: true });
    const counts = { head: 0, torso: 0, clothing: 0 };
    for (let i = 0; i < data.length; i += info.channels) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      if (r > 160 && g > 85 && r > g + 30 && g > b + 8) counts.head++;
      if (b > 145 && b > g + 60 && r > g + 18) counts.torso++;
      if (r < 30 && g > 100 && b > 70 && g > b + 25) counts.clothing++;
    }
    return counts;
  };
  const full = await colors(bodyCanvas);
  assert.ok(full.head > 50 && full.torso > 50 && full.clothing > 50, JSON.stringify(full));
  await body.locator('[data-body-level="body"]').evaluate((button: HTMLButtonElement) => button.click());
  assert.equal(await body.locator('[data-body-level="body"]').getAttribute('aria-pressed'), 'true');
  const base = await colors(bodyCanvas);
  assert.ok(base.head > 50 && base.torso > 50);
  assert.equal(base.clothing, 0);
  await body.locator('[data-body-level="full"]').evaluate((button: HTMLButtonElement) => button.click());
  assert.ok((await colors(bodyCanvas)).clothing > 50);

  const corner = evaluateBodyCoupledPose(bakedZ.doc, head, { head: { x: 30, y: 30 } }, { coupleHead: true });
  const waitPose = async () => {
    await page.waitForFunction(({ x, y, z, head }) => {
      const data = (document.querySelector('[data-body-preview]') as HTMLElement | null)?.dataset;
      return !!data && Number(data.angleX) === x && Number(data.angleY) === y && Number(data.angleZ) === z && Number(data.headZ) === head.z;
    }, corner);
  };
  const firstZ = await page.evaluate(async () => {
    document.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: innerWidth - 1, clientY: 1 }));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return Number(document.querySelector<HTMLElement>('[data-body-preview]')!.dataset.headZ);
  });
  assert.ok(Math.abs(firstZ - settleHeadZ(0, corner.head.z, 1000 / 60, 80)) < 1e-8, String(firstZ));
  await waitPose();
  for (const key of ['a', 'd']) await page.keyboard.press(key);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))));
  assert.equal(Number(await body.getAttribute('data-head-z')), -13.5);
  await waitPose();

  const headCanvas = page.locator('[data-head-preview] canvas');
  await headCanvas.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('[data-head-preview]')?.hasAttribute('data-angle-z'));
  const headOnly = await colors(headCanvas);
  assert.ok(headOnly.head > 50);
  assert.equal(headOnly.torso + headOnly.clothing, 0);
  assert.ok(physicsRequests.length >= 2, 'both cards load declared head physics');
  assert.deepEqual(errors, []);
});

test('body-nine-axis workspace keeps head physics always active and drives hair/jelly from Body Y world motion', { timeout: 90_000 }, async t => {
  const page = await openPage(t, { viewport: { width: 1300, height: 900 } });
  if (!page) return;
  const f = await fixture(t);
  await f.put(headPath, f.head);
  await f.addZ(await f.addX(await f.addY()));
  await f.put(nineAxisArtifacts.headPhysics, {
    version: 1, kind: 'physics', groups: [{
      id: 'bow-jelly', name: 'Bow Jelly',
      inputs: [
        { param: 'ParamAngleX', type: 'x', weight: 1, scale: 3 },
        { param: 'ParamAngleY', type: 'y', weight: .7 },
        { param: 'ParamAngleZ', type: 'angle', weight: .2 },
      ],
      pendulum: [{ length: 6, mobility: .86, delay: .7, acceleration: 1.35 }],
      outputs: [],
      primitives: [{ type: 'jelly', partId: 'face', anchor: [64, 24], fixedRatio: .2, maxAngle: 12, squash: .12, verticalAmplitude: 6 }],
    }],
  });
  const headImage = 'data:image/png;base64,' + f.headImage.toString('base64');
  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => route.fulfill({
    json: { doc: f.head, paintStack: flatPaintStack(f.head.parts.map(part => part.id)),
      studioLayers: [], textures: f.head.parts.map(() => headImage) },
  }));
  await page.route(f.url + '/api/studio/layers', route => route.fulfill({ json: { available: false } }));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'body-nine-axis' }));
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.bodyNineAxis?.loaded && d?.physics?.available;
  }, undefined, { timeout: 45_000 }).catch(async error => {
    const state = await page.evaluate(() => (window as any).studioDiagnostics());
    throw new Error('Studio did not load body physics: ' +
      JSON.stringify({ body: state?.bodyNineAxis?.loaded, physics: state?.physics?.available,
        bodyStatus: await page.locator('#body-nine-axis-status').textContent(), errors }),
    { cause: error });
  });
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  // Follow is OFF by default, yet physics must remain enabled in body-nine-axis.
  assert.equal(await page.locator('#effect-nine-axis').isChecked(), false);
  assert.equal((await diag()).physics.enabled, true);
  // Click Body Y -10 and confirm world head_mount Y motion drives the vertical spring and jelly squash.
  await page.locator('#body-nine-axis-y-keys button[data-key="-10"]').click();
  await page.waitForFunction(() => {
    const g = (window as any).studioDiagnostics?.().physics?.snapshot?.groups?.[0];
    return g && Math.abs(g.vertical ?? 0) > 0.05 && Math.abs(g.squash ?? 0) > 0.02;
  }, undefined, { timeout: 5_000 });
  // Settles back to rest automatically without drift.
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().physics?.snapshot?.settled === true, undefined, { timeout: 10_000 });
  assert.deepEqual(errors, []);
});

test('live GPU layer visibility works without Krita and Head preview levels sync LayerPanel eyes whether follow is ON or OFF', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t);
  await f.addY();
  const bangsUuid = uuid('bangs');
  const faceUuid = uuid('face');
  const bangsImg = 'data:image/png;base64,' + (await sharp({ create: { width: 48, height: 26, channels: 4, background: '#ff3366' } }).png().toBuffer()).toString('base64');
  const faceImg = 'data:image/png;base64,' + f.headImage.toString('base64');
  const headWithHair = {
    ...structuredClone(f.head),
    levels: [
      { id: 'face', includes: ['face'] },
      { id: 'hair', includes: ['face', 'hair'] },
    ],
    parts: [
      ...structuredClone(f.head.parts),
      {
        ...structuredClone(f.head.parts[0]),
        id: 'bangs',
        level: 'hair',
        uuid: bangsUuid,
        texture: 'layers/bangs.png',
      },
    ],
  };
  const headPaintStack = [
    ...flatPaintStack(f.head.parts.map(part => part.id)),
    { id: bangsUuid, name: 'bangs', parent: '', visible: true, opacity: 1, blend: 'normal', inheritAlpha: false, parts: ['bangs'] },
  ];
  const bodyHeadPaintStack = [
    ...flatPaintStack(['leg_left', 'leg_right', 'torso', 'skirt', 'neck']),
    { id: faceUuid, name: 'face', parent: '', visible: true, opacity: 1, blend: 'normal', inheritAlpha: false, parts: ['__head__/face'] },
    { id: bangsUuid, name: 'bangs', parent: '', visible: true, opacity: 1, blend: 'normal', inheritAlpha: false, parts: ['__head__/bangs'] },
  ];
  // Intercept the KRA file served to Studio's browser document-loader to include the bangs layer without breaking server cache.
  const kraWithBangs = Buffer.from(zipSync({
    'maindoc.xml': strToU8(`<DOC><IMAGE width="128" height="160"><layers>` +
      `<layer uuid="${bangsUuid}" name="bangs" nodetype="paintlayer" compositeop="normal" visible="1" opacity="255"/>` +
      `<layer uuid="${faceUuid}" name="face" nodetype="paintlayer" compositeop="normal" visible="1" opacity="255"/>` +
      `<layer uuid="${uuid('torso')}" name="torso" nodetype="paintlayer" compositeop="normal" visible="1" opacity="255"/>` +
      `</layers></IMAGE></DOC>`),
    'mergedimage.png': await sharp({ create: { width: 128, height: 160, channels: 4, background: '#9988aa' } }).png().toBuffer(),
  }));
  await page.route(url => Boolean(url.searchParams.get('path')?.endsWith('.kra')), route =>
    route.fulfill({ contentType: 'application/octet-stream', body: kraWithBangs }));

  await page.route(url => url.pathname === '/api/studio/nine-axis/materials', route => route.fulfill({
    json: {
      doc: headWithHair,
      paintStack: headPaintStack,
      studioLayers: [],
      textures: [faceImg, faceImg, faceImg, faceImg, bangsImg],
    },
  }));
  const materials = await fetch(f.url + f.materialsURL(bodyYDeformers) + '&scene=studio');
  assert.equal(materials.status, 200, await materials.clone().text());
  const body = await materials.json();
  await page.route(url => url.pathname === '/api/studio/body-nine-axis/materials', route => route.fulfill({
    json: { ...body, headDoc: headWithHair, paintStack: bodyHeadPaintStack,
      headTextures: [faceImg, faceImg, faceImg, faceImg, bangsImg] },
  }));
  let kritaEditCalls = 0;
  await page.route(f.url + '/api/studio/layers', route => route.fulfill({ json: { available: false } }));
  await page.route(f.url + '/api/studio/layers/edit', route => { kritaEditCalls++; return route.abort(); });

  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  const pixels = async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    return page.locator('#stage').screenshot();
  };

  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'nine-axis' }));
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics?.();
    return d?.nineAxis?.loaded && d?.bodyNineAxis?.loaded && d?.layers >= 3;
  }, undefined, { timeout: 45_000 }).catch(async error => {
    const state = await diag();
    throw new Error('Studio did not load the head, body and layers: ' +
      JSON.stringify({ head: state?.nineAxis?.loaded, body: state?.bodyNineAxis?.loaded, layers: state?.layers,
        bodyStatus: await page.locator('#body-nine-axis-status').textContent(), errors }),
    { cause: error });
  });

  // Even without Krita, LayerPanel eye buttons must be enabled in live GPU preview!
  const bangsEye = page.locator(`[data-layer="${bangsUuid}"] [data-eye]`);
  assert.ok(await bangsEye.isEnabled(), 'layer eye must work without Krita in live GPU preview');
  assert.equal((await diag()).nineAxis.level, 'hair');

  // Turn ON Follow (bodyOwns becomes true) while staying in Head Nine-Axis workspace.
  await page.locator('#effect-nine-axis').click();
  await page.mouse.move(22, 22);
  await page.waitForFunction(() => (window as any).studioDiagnostics().motionPreview === 'body');
  const fullWithFollow = await pixels();

  // Clicking Head level "face" while Follow is ON must keep level='face', hide bangs in LayerPanel, and change pixels!
  await page.locator('[data-nine-level="face"]').click();
  assert.equal((await diag()).nineAxis.level, 'face');
  const bangsAfterFace = (await diag()).layerStates.find((layer: any) => layer.id === bangsUuid);
  assert.equal(bangsAfterFace?.visible, false, 'face level must turn off bangs eye in LayerPanel');
  assert.notDeepEqual(await pixels(), fullWithFollow);

  // Toggling Follow OFF must keep level='face' and keep bangs hidden!
  await page.locator('#effect-nine-axis').click();
  assert.equal((await diag()).effects.posed, true);
  assert.equal((await diag()).nineAxis.level, 'face');
  assert.equal((await diag()).layerStates.find((layer: any) => layer.id === bangsUuid)?.visible, false);
  const faceWithoutFollow = await pixels();

  // Manually clicking bangs eye back ON in LayerPanel must immediately show bangs on HeadNineAxisRenderer!
  await bangsEye.click();
  assert.equal((await diag()).layerStates.find((layer: any) => layer.id === bangsUuid)?.visible, true);
  assert.notDeepEqual(await pixels(), faceWithoutFollow);

  // Clicking Head level "hair" with Follow back ON restores full head, with zero Krita edit calls!
  await page.locator('#effect-nine-axis').click();
  await page.mouse.move(22, 22);
  await page.waitForFunction(() => (window as any).studioDiagnostics().motionPreview === 'body');
  await page.locator('[data-nine-level="face"]').click();
  await page.locator('[data-nine-level="hair"]').click();
  assert.equal((await diag()).nineAxis.level, 'hair');
  assert.equal((await diag()).layerStates.find((layer: any) => layer.id === bangsUuid)?.visible, true);
  // An unsaved head keyform takes precedence over the body's saved attachment.
  await page.locator('#effect-nine-axis').uncheck();
  await page.locator('#nine-axis-pose-reset').click();
  await page.locator('[data-part="face"]').click();
  await page.locator('#nine-axis-keys [data-key="30"]').click();
  const handle = page.locator('#nine-axis-overlay circle[data-index="0"]');
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx + 8, cy + 2); await page.mouse.up();
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.edited.length > 0);
  await page.locator('[data-workspace="body-nine-axis"]').click();
  await page.locator('#effect-nine-axis').check();
  assert.equal((await diag()).motionPreview, 'head');
  assert.ok(await page.locator('#mount-status').isVisible());
  assert.equal(kritaEditCalls, 0);
  assert.deepEqual(errors, []);
});

test('studio exposes explicit kneeInward axis and live squatKneeInward yDynamics coupling', async t => {
  const f = await fixture(t);
  await f.addY({
    kneeInward: { kneeInwardPx: 6 },
    yDynamics: { downMax: -10, upMax: 10, squatKneeInward: 6, squatShadow: 0.55, yDamping: 0.65 },
  });
  const page = await openPage(t);
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'body-nine-axis' }));
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().bodyNineAxis?.loaded);
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics().bodyNineAxis);
  assert.equal(await page.locator('#body-nine-axis-kneeInward-row').isVisible(), true);
  assert.equal(await page.locator('#body-nine-axis-y-squat-knee-row').isVisible(), true);
  assert.equal(await page.locator('#body-nine-axis-y-squat-shadow-row').isVisible(), true);
  assert.equal((await diag()).yDynamics.squatKneeInward, 6);
  assert.equal((await diag()).yDynamics.squatShadow, 0.55);
  assert.equal((await diag()).pose.kneeInward, 0);

  // Squatting Body Y=-10 automatically drives kneeInward to squatKneeInward (6).
  await page.locator('#body-nine-axis-y-keys [data-key="-10"]').click();
  assert.equal((await diag()).pose.y, -10);
  assert.equal((await diag()).pose.kneeInward, 6);

  // Manual knee offset (8 = 6 coupled + 2 manual) survives switching workspaces away and back without double-adding.
  await page.locator('#body-nine-axis-kneeInward').fill('2');
  assert.equal((await diag()).pose.kneeInward, 8);
  await page.locator('[data-workspace="lighting"]').click();
  await page.locator('[data-workspace="body-nine-axis"]').click();
  assert.equal((await diag()).pose.kneeInward, 8);
  await page.locator('#body-nine-axis-kneeInward').fill('0');

  // Live preview tuning: setting squatKneeInward=0 switches smoothly to straight-leg squat, and squatShadow updates live.
  await page.locator('#body-nine-axis-y-squat-knee').fill('0');
  assert.equal((await diag()).pose.kneeInward, 0);
  await page.locator('#body-nine-axis-y-squat-shadow').fill('0.85');
  assert.equal((await diag()).yDynamics.squatShadow, 0.85);

  // Direct kneeInward axis slider stays independently controllable even when squatKneeInward=0.
  await page.locator('#body-nine-axis-kneeInward-keys [data-key="10"]').click();
  assert.equal((await diag()).pose.kneeInward, 10);

  // Resetting yDynamics restores the character's authored squatKneeInward default.
  await page.locator('#body-nine-axis-reset').click();
  await page.locator('#body-nine-axis-y-limits-reset').click();
  assert.equal((await diag()).yDynamics.squatKneeInward, 6);
  assert.equal((await diag()).yDynamics.squatShadow, 0.55);
  await page.locator('#body-nine-axis-y-keys [data-key="-10"]').click();
  assert.equal((await diag()).pose.kneeInward, 6);

  // Turning secondary coupling OFF decouples squatKneeInward immediately.
  await page.locator('#body-nine-axis-secondary-coupling').uncheck();
  assert.equal((await diag()).pose.kneeInward, 0);
  assert.deepEqual(errors, []);
});

test('project discovery installs the first body outside its workspace and replaces a failed rig without reloading geometry', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t);
  const prepared = await readFile(join(f.directory, preparationDeformers));
  await rm(join(f.directory, preparationDeformers));
  await f.put(nineAxisArtifacts.neutralDeformers, f.head);
  const image = 'data:image/png;base64,' + f.headImage.toString('base64');
  let headLoads = 0, bodyLoads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/studio/body-nine-axis/materials') bodyLoads++; });
  await page.route('**/api/studio/nine-axis/materials?*', r => {
    headLoads++;
    return r.fulfill({ json: { doc: f.head, paintStack: flatPaintStack(f.head.parts.map(p => p.id)),
      studioLayers: [], textures: f.head.parts.map(() => image) } });
  });
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'lighting', nineStage: 'neutral' }));
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().artifacts?.bodyNineAxis?.status === 'missing');
  await f.put(preparationDeformers, prepared);
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.loaded);
  await f.addY();
  await f.put(bodyYRig, Buffer.from('broken json'));
  await page.locator('#refresh-project').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().artifacts['body.rig']?.status === 'error');
  await page.locator('[data-workspace="body-nine-axis"]').click();
  assert.equal(await page.evaluate(() => (window as any).studioDiagnostics().motionPreview), 'head');
  assert.ok(await page.locator('#mount-status').isVisible());
  await f.put(bodyYRig, { version: 1, ...rig });
  await page.locator('#refresh-project').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().artifacts['body.rig'].status === 'ready');
  assert.deepEqual([headLoads, bodyLoads], [1, 2]);
});

test('a newly authored body inherits the held head pointer and disabling coupling removes only its Y dip', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t);
  const image = 'data:image/png;base64,' + f.headImage.toString('base64');
  await page.route('**/api/studio/nine-axis/materials?*', route => route.fulfill({ json: {
    doc: f.head, paintStack: flatPaintStack(f.head.parts.map(p => p.id)), studioLayers: [], textures: f.head.parts.map(() => image),
  } }));
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'nine-axis' }));
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().bodyNineAxis.loaded);
  await page.locator('#effect-nine-axis').check();
  await page.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointermove', {
    bubbles: true, pointerType: 'mouse', clientX: innerWidth - 1, clientY: innerHeight / 2,
  })));
  await page.waitForFunction(() => (window as any).studioDiagnostics().nineAxis.value === 30);
  const baked = await f.addX(await f.addY());
  await f.put(bodyXDeformers, { ...baked.doc, secondaryCoupling: { bodyXToY: .3 } });
  await page.locator('#refresh-project').evaluate((button: HTMLButtonElement) => button.click());
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    return d.motionPreview === 'body' && d.bodyNineAxis.bodyXToY < -1;
  });
  await page.locator('[data-workspace="body-nine-axis"]').evaluate((button: HTMLButtonElement) => button.click());
  const toggle = (id: string) => page.locator(id).evaluate((input: HTMLInputElement) => input.click());
  await toggle('#effect-nine-axis');
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics().bodyNineAxis);
  const held = await diag();
  assert.deepEqual(held.headPose, { x: 30, y: 0, z: 0 });
  assert.equal(held.pose.y, held.yBase + held.bodyXToY);
  await toggle('#body-nine-axis-secondary-coupling');
  const uncoupled = await diag();
  assert.equal(uncoupled.bodyXToY, 0);
  assert.equal(uncoupled.pose.y, held.yBase);
  assert.equal(uncoupled.pose.x, held.pose.x);
  assert.deepEqual(uncoupled.headPose, held.headPose);
});

test('lean release with modifiers settles at 20 FPS and the knee-deformed head mount is shared by physics, focus and the thumbnail', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t);
  const cooked = await f.addLean(await f.addZ(await f.addX(await f.addY({ kneeInward: { kneeInwardPx: 6 } }))));
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'body-nine-axis' }));
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().bodyNineAxis.loaded);
  const result = await page.evaluate(async model => {
    const panelModule = '/studio/body-nine-axis-panel.js', rendererModule = '/studio/body-nine-axis-render.js';
    const modelModule = '/studio/body-nine-axis-model.js', previewModule = '/body-preview.js';
    const { BodyNineAxisPanel } = await import(panelModule), { BodyNineAxisRenderer } = await import(rendererModule);
    const { bodyCapabilities, resolveBodyLeanDynamics, evaluateHeadMountPose } = await import(modelModule);
    const { BodyPreview } = await import(previewModule);
    const doc = structuredClone(model), mountNode = doc.parts.find(part => part.id === doc.headMount?.nodeId);
    if (!mountNode) throw Error('Missing fixture head mount');
    doc.yDynamics = { ...doc.yDynamics, squatKneeInward: 6, downMax: -10 };
    mountNode.keyformsKneeInward = { 10: mountNode.keyforms['0'].map(([x, y]: number[]) => [x + 10, y - 2]) };
    const headView = { x: 20, y: 4, width: 48, height: 24 };
    const view = Object.assign(Object.create(BodyNineAxisRenderer.prototype), { doc, headDoc: { view: headView } });
    const panel = Object.assign(Object.create(BodyNineAxisPanel.prototype), {
      doc, view, bodyAxes: bodyCapabilities(doc), active: true, leanKeys: new Set(),
      leanDynamics: { ...resolveBodyLeanDynamics(doc), nodDamping: 80 }, secondaryCoupling: true,
      headMotion: { pose: { x: 0, y: 0, z: 0 } }, requestDraw() {},
    });
    panel.resetPose();
    const key = { code: 'KeyW', target: document.body, preventDefault() {} };
    panel.onKeyDown(key);
    let peak = 0, maxVelocity = 0;
    for (let i = 0; i < 400; i++) {
      if (i === 14) panel.onKeyUp({ ...key, ctrlKey: true, altKey: true });
      panel.tick(i * 50);
      peak = Math.max(peak, panel.pose.lean);
      maxVelocity = Math.max(maxVelocity, Math.abs(panel.leanNodVelocity));
    }
    const rest = [panel.leanKeys.size, panel.pose.lean, panel.leanNod, panel.leanNodVelocity];
    panel.pose = { x: 0, y: -10, z: 0, lean: 0, kneeInward: 6 };
    const expected = evaluateHeadMountPose(doc, 0, -10, 0, 0, 6);
    const withoutKnee = evaluateHeadMountPose(doc, 0, -10, 0, 0, 0);
    const mount = panel.headMount;
    const preview = Object.assign(Object.create(BodyPreview.prototype), { doc, renderer: view, pose: panel.pose, headDoc: view.headDoc });
    const thumb = preview.physicsMotion();
    const focus = panel.focusRect(), physics = panel.headPhysicsInput().motion;
    const left = Math.min(...[[20, 4], [68, 4], [20, 28], [68, 28]].map(p => expected.transformPoint(...p)[0]));
    return { peak, maxVelocity, rest, mountShared: mount === view.bodyPose.mount, kneeShift: expected.offset[0] - withoutKnee.offset[0],
      physics, thumb, expectedX: expected.offset[0] / 60, focus: focus.x, left };
  }, cooked.doc);
  assert.ok(result.peak > 4);
  assert.ok(result.maxVelocity < 50);
  assert.deepEqual(result.rest, [0, 0, 0, 0]);
  assert.ok(result.kneeShift > 1);
  assert.equal(result.mountShared, true);
  assert.deepEqual(result.thumb, result.physics);
  assert.equal(result.physics.x, result.expectedX);
  assert.equal(result.focus, result.left);
});

test('a mounted head enables follow before any body axis, and a squat-only shadow enables the shadow control', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t);
  await page.route('**/api/studio/project?*', async route => {
    const response = await route.fetch(), project = await response.json();
    project.nineAxis = { available: false };
    await route.fulfill({ json: project });
  });
  await page.route('**/api/studio/body-nine-axis/materials?*', async route => {
    const response = await route.fetch(), material = await response.json();
    for (const part of material.doc.parts) delete part.shadow;
    for (const layer of material.studioLayers) delete layer.projection;
    material.doc.squatShadow = { parts: ['leg_left'], hipY: 77, kneeY: 110, ankleY: 146 };
    await route.fulfill({ json: material });
  });
  await page.goto(f.url + '/studio?' + new URLSearchParams({ folder: f.directory, workspace: 'body-nine-axis' }));
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().bodyNineAxis.loaded);
  const diag = () => page.evaluate(() => (window as any).studioDiagnostics());
  assert.equal((await diag()).nineAxis.loaded, false);
  assert.ok(await page.locator('#effect-shadows').isEnabled());
  await page.locator('#effect-nine-axis').check();
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => (window as any).studioDiagnostics().bodyNineAxis.headPose.x < -20);
  await page.locator('#effect-nine-axis').evaluate((box: HTMLInputElement) => box.click());
  const held = (await diag()).bodyNineAxis.headPose;
  await page.mouse.move(600, 450);
  assert.deepEqual((await diag()).bodyNineAxis.headPose, held);
});
