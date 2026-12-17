import test from 'node:test';
import type { StepSnapshot } from '../../.agents/skills/live2d-maker/shared/deformer/types.js';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import {
  analyzeHeadVisibility,
  classifyHeadComponent,
  HeadVisibility,
} from '../studio/head-visibility.js';
import { startWorkbench } from './workbench-server.ts';
import { openPage } from './browser-page.ts';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

test('head visibility matches top-level components and excludes the neck from every preset', () => {
  const layers = [
    { id: 'g-face', uuid: '{g-face}', name: '投影裁切 / 脸底', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'sh-hair', uuid: '{sh-hair}', name: '投影 / 银色贴脸发 → 左颊', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'face-base', uuid: '{face-base}', name: '28 face/face_base', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'g-eye', uuid: '{g-eye}', name: 'face/eyes/eye_right | 开合组', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'eye-mask', uuid: '{eye-mask}', name: '眼部开口蒙版', parentId: 'g-eye', group: false, mask: true, visible: true, type: 'transparencymask' },
    { id: 'eye-iris', uuid: '{eye-iris}', name: 'face/eyes/eye_right/iris', parentId: 'g-eye', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'g-neck', uuid: '{g-neck}', name: '投影裁切 / 颈部', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'neck', uuid: '{neck}', name: '24 neck', parentId: 'g-neck', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'neck-band', uuid: '{neck-band}', name: '098  neck_band', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'hair', uuid: '{hair}', name: '00 hair/bangs/lock_left', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'body', uuid: '{body}', name: 'body/torso', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'clip', uuid: '{clip}', name: 'head_accessories/hair_clip', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
  ];

  const byId = new Map(layers.map(l => [l.id, l]));
  assert.equal(classifyHeadComponent(layers[1], byId), null);
  assert.equal(classifyHeadComponent(layers[2], byId), 'face');
  assert.equal(classifyHeadComponent(layers[5], byId), 'face');
  assert.equal(classifyHeadComponent(layers[7], byId), null);
  assert.equal(classifyHeadComponent(layers[8], byId), null);
  assert.equal(classifyHeadComponent(layers[9], byId), 'hair');
  assert.equal(classifyHeadComponent(layers[10], byId), null);

  const visibility = new HeadVisibility();
  visibility.update(layers);
  for (const preset of visibility.presets) {
    assert.equal(preset.available, true);
    assert.equal(visibility.select(preset.id), true);
    assert.equal(visibility.visibilityMap()?.get('neck'), false, preset.id);
  }

  assert.equal(visibility.select('face'), true);
  const map = visibility.visibilityMap()!;
  assert.equal(map.get('g-face'), true, 'ancestor group of face stays visible');
  assert.equal(map.get('face-base'), true);
  assert.equal(map.get('sh-hair'), false, 'hair shadow on face is hidden in face isolation');
  assert.equal(map.get('g-eye'), true);
  assert.equal(map.get('eye-mask'), true, 'transparencymask stays intact');
  assert.equal(map.get('eye-iris'), true);
  assert.equal(map.get('g-neck'), false);
  assert.equal(map.get('neck-band'), false);
  assert.equal(map.get('hair'), false);
  assert.equal(map.get('body'), false);

  assert.equal(visibility.select('face-hair-accessories'), true);
  assert.equal(visibility.visibilityMap()?.get('clip'), true);
  visibility.reset();
  visibility.update(layers, 'nine-axis/step05_head-accessories');
  assert.equal(visibility.visibilityMap()?.get('neck'), false);
  visibility.update(layers, 'nine-axis/step07_jaw-line');
  assert.equal(visibility.visibilityMap(), null);
  visibility.update(layers, 'nine-axis/step06_head-roll');
  assert.equal(visibility.visibilityMap(), null);
});

test('hair preview unlocks Y only when the four corners and both pitch poses are available', () => {
  const layers = ['face', 'hair'].map(id => ({ id, name: id + '/part', uuid: id, visible: true }));
  const controller = new HeadVisibility();
  const poses = Object.fromEntries(['left', 'right', 'up', 'down', 'left-up', 'right-up', 'left-down']
    .map(id => [id, { hair: {} }]));
  const snapshot: StepSnapshot = {
    canvas: [32, 32],
    layers: layers.map((layer, order) => ({ ...layer, order, parentUuid: null, nodeType: 'paintlayer',
      effectiveVisible: true, opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [] })),
    parameters: { version: 1, kind: 'parameters',
      bindings: [{ id: 'hairXY', source: 'hair-xy', mode: 'primary', keyforms: {},
        axes: ['ParamAngleX', 'ParamAngleY'].map(parameterId => ({ parameterId, keys: [-30, 0, 30] })) }],
      parameters: ['ParamAngleX', 'ParamAngleY'].map(id => ({ id, min: -30, default: 0, max: 30 })) },
    forms: new Map([['hair-xy', { version: 1, kind: 'form-group', id: 'hair-xy', poses }]]),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
  };
  controller.update(layers, 'nine-axis/step04_hair', snapshot);
  assert.equal(controller.locksParameter('ParamAngleY'), true);
  controller.select('face');
  assert.equal(controller.locksParameter('ParamAngleY'), false);
  controller.select('face-hair');
  poses['right-down'] = { hair: {} };
  controller.update(layers, 'nine-axis/step04_hair', { ...snapshot });
  assert.equal(controller.locksParameter('ParamAngleY'), false);
  assert.equal(controller.constrainPose({ ParamAngleY: 20 }).ParamAngleY, 20);
});

test('head visibility supports nested groups and enables presets without a neck layer', () => {
  const layers = [
    { id: 'grp-face', uuid: '{grp-face}', name: 'face', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'leaf-skin', uuid: '{leaf-skin}', name: 'face_base', parentId: 'grp-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'hair', uuid: '{hair}', name: 'hair/ahoge', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
  ];
  const analysis = analyzeHeadVisibility(layers);
  assert.equal(analysis.byComponent.get('face')?.has('leaf-skin'), true);
  const byPreset = Object.fromEntries(analysis.presets.map(p => [p.id, p]));
  assert.equal(byPreset.face.available, true);
  assert.equal(byPreset['face-hair'].available, true);
  assert.equal(byPreset['face-hair-accessories'].available, false);
  assert.deepEqual(byPreset['face-hair-accessories'].missing, ['head_accessories']);
  const visibility = new HeadVisibility();
  visibility.update(layers);
  assert.equal(visibility.select('face-hair-accessories'), false);
  assert.equal(visibility.visibilityMap(), null);
});

async function makeStudioHeadFixture(t: test.TestContext, { includeAccessories }: { includeAccessories: boolean }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-studio-head-tab-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'head-demo');
  const assembly = join(project, 'character-assembly', 'step01');
  const rigStep = join(project, 'nine-axis', 'step03_angles', 'model');
  await mkdir(join(rigStep, 'forms'), { recursive: true });
  await mkdir(join(rigStep, 'layers'), { recursive: true });
  await mkdir(assembly, { recursive: true });
  await writeFile(join(project, 'run.json'), JSON.stringify({ version: 1, status: 'ready', sections: {} }));

  const extraLayer = includeAccessories
    ? '<layer name="head_accessories/hair_clip" uuid="{acc-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>'
    : '';
  const canvasSize = includeAccessories ? 96 : 32;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE width="${canvasSize}" height="${canvasSize}"><layers>
  ${extraLayer}
  <layer name="hair/bangs" uuid="{hair-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/face_base" uuid="{face-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="neck" uuid="{neck-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="body/torso" uuid="{body-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
</layers></IMAGE></DOC>`;
  const merged = await pngBytes('#ffddcc', canvasSize, canvasSize);
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': merged });
  await writeFile(join(assembly, 'character-assembled.kra'), kra);
  await writeFile(join(assembly, 'character-assembled.png'), merged);
  await writeFile(join(assembly, '.completed'), '');
  await writeFile(join(rigStep, 'character.kra'), kra);
  await writeFile(join(rigStep, 'layers', 'body-1.png'), await pngBytes('#cc3344', 32, 32));
  await writeFile(join(rigStep, 'layers', 'neck-1.png'), await pngBytes('#f2cbb6', 32, 32));
  await writeFile(join(rigStep, 'layers', 'face-1.png'), await pngBytes('#ffe0cc', 32, 32));
  await writeFile(join(rigStep, 'layers', 'hair-1.png'), await pngBytes('#334466', 32, 32));
  if (includeAccessories) {
    await writeFile(join(rigStep, 'layers', 'acc-1.png'), await pngBytes('#ffee44', 32, 32));
  }

  await writeFile(join(rigStep, 'deformers.json'), JSON.stringify({
    version: 3,
    kind: 'deformer-tree',
    axis: 16,
    deformers: [],
    parents: {},
    layerOverrides: {},
  }, null, 2));
  const restForm = { cols: 1, rows: 1, points: [[0, 0], [32, 0], [0, 32], [32, 32]] };
  await writeFile(join(rigStep, 'forms', 'head-xy.json'), JSON.stringify({
    version: 1,
    kind: 'form-group',
    id: 'head-xy',
    poses: {
      'left-down': { 'face-1': restForm },
      down: { 'face-1': restForm },
      'right-down': { 'face-1': restForm },
      left: { 'face-1': restForm },
      right: { 'face-1': restForm },
      'left-up': { 'face-1': restForm },
      up: { 'face-1': restForm },
      'right-up': { 'face-1': restForm },
    },
  }, null, 2));
  await writeFile(join(rigStep, 'parameters.json'), JSON.stringify({
    version: 1,
    kind: 'parameters',
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 },
      { id: 'ParamAngleY', name: '角度 Y', min: -25, max: 25, default: 0 },
      { id: 'ParamExtra', name: '自定义参数', min: 0, max: 1, default: 0 },
    ],
    bindings: [{
      id: 'headXY',
      source: 'head-xy',
      mode: 'primary',
      axes: [
        { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' },
        { parameterId: 'ParamAngleY', keys: [-25, 0, 25], interpolation: 'linear', outOfRange: 'clamp' },
      ],
      keyforms: {
        '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down',
        '0,1': 'left', '1,1': 'rest', '2,1': 'right',
        '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
      },
    }],
  }, null, 2));
  await writeFile(join(rigStep, '.completed'), '');

  return { root, dir, project, rigStep };
}

test('Studio shares layer visibility across workspaces and hosts the adjacent-parameter XY pad in Model Parameters', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeStudioHeadFixture(t, { includeAccessories: false });
  const { url } = await startWorkbench(t, {
    defaultDir: f.dir,
    settingsPath: join(f.root, 'settings.json'),
  });

  // Model Parameters lists sliders by default; linking two adjacent parameters turns them into an inline 2D matrix and persists in localStorage
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  assert.equal(await page.locator('#rig-workspace .rig-pad').count(), 0);
  assert.equal(await page.locator('#rig-params-list .rig-param-row').count(), 3);
  assert.equal(await page.locator('[data-workspace="head-nine-axis"]').count(), 0);
  assert.equal(await page.locator('[data-workspace="body-nine-axis"]').count(), 0);

  await page.locator('.rig-link-btn[data-pair="ParamAngleX|ParamAngleY"]').click();
  assert.equal(await page.locator('.rig-linked-pair[data-linked-pair="ParamAngleX|ParamAngleY"] .rig-pad').isVisible(), true);
  assert.equal(await page.locator('#rig-params-list .rig-param-row').count(), 1);
  // Reload restores the cached linked matrix automatically
  await page.reload();
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  assert.equal(await page.locator('.rig-linked-pair[data-linked-pair="ParamAngleX|ParamAngleY"] .rig-pad').isVisible(), true);
  // Unlink restores the two independent sliders
  await page.locator('.rig-link-btn[data-pair="ParamAngleX|ParamAngleY"]').click();
  assert.equal(await page.locator('#rig-workspace .rig-pad').count(), 0);
  assert.equal(await page.locator('#rig-params-list .rig-param-row').count(), 3);

  await page.locator('#head-visibility-controls [data-head-visibility="face"][aria-pressed="true"]').waitFor();

  // Verify disabled rule: head_accessories missing -> preset 3 disabled, presets 1 & 2 enabled
  const btn1 = page.locator('[data-head-visibility="face"]');
  const btn2 = page.locator('[data-head-visibility="face-hair"]');
  const btn3 = page.locator('[data-head-visibility="face-hair-accessories"]');
  await page.locator('[data-head-visibility="face"][aria-pressed="true"]').waitFor();
  assert.equal(await btn1.isDisabled(), false);
  assert.equal(await btn2.isDisabled(), false);
  assert.equal(await btn3.isDisabled(), true);

  // Cancel the automatic preset, then hide hair manually to set a custom baseline.
  await btn1.click();
  const hairEye = page.locator('[data-layer="{hair-1}"], [data-layer="hair-1"]').first().locator('[data-eye]');
  await hairEye.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerStates.find((l: any) => l.name === 'hair/bangs')?.visible === false);

  // Activate preset 1 (face)
  await btn1.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'true');
  assert.equal(await btn2.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === false && byName['hair/bangs'] === false && byName['body/torso'] === false;
  });

  // Switch mutually exclusively to preset 2 (face + hair)
  await btn2.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'false');
  assert.equal(await btn2.getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === false && byName['hair/bangs'] === true && byName['body/torso'] === false;
  });

  await page.locator('[data-workspace="lighting"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().workspace === 'lighting');
  assert.equal(await btn2.getAttribute('aria-pressed'), 'true');
  assert.equal(await btn2.isVisible(), true);
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === false && byName['hair/bangs'] === true && byName['body/torso'] === false;
  });

  // Cancel the shared preset and restore the layer visibility.
  await page.locator('[data-workspace="rig"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().workspace === 'rig');
  await btn2.click();
  assert.equal(await btn2.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === true && byName['hair/bangs'] === false && byName['body/torso'] === true;
  });

  // Manual layer toggle cancels an active preset cleanly
  await btn1.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'true');
  const bodyEye = page.locator('[data-layer="{body-1}"], [data-layer="body-1"]').first().locator('[data-eye]');
  await bodyEye.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'false');
});

test('workflow and Studio use the same automatic head visibility as new rig steps become available', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeStudioHeadFixture(t, { includeAccessories: true });
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  const studioPage = await openPage(t);
  if (!studioPage) return;
  studioPage.setDefaultTimeout(20_000);
  await Promise.all([
    page.goto(`${url}/?name=head-demo&page=preview&stage=6`),
    studioPage.goto(`${url}/studio?project=head-demo&workspace=head-nine-axis`),
  ]);
  const flow = page.locator('[data-head-preview]');
  const studio = studioPage.locator('#head-visibility-controls');
  const active = '[data-head-visibility][aria-pressed="true"]';
  const autoFace = '[data-head-visibility="face"][aria-pressed="true"]';
  await Promise.all([flow.locator(autoFace).waitFor(), studio.locator(autoFace).waitFor()]);

  const headCanvas = flow.locator('canvas');
  const pixel = async () => {
    const image = sharp(await headCanvas.screenshot());
    const { width, height } = await image.metadata();
    return [...await image.extract({ left: Math.floor(width / 2), top: Math.floor(height / 2), width: 1, height: 1 }).raw().toBuffer()].slice(0, 3);
  };
  assert.deepEqual(await pixel(), [255, 224, 204], 'workflow renders the isolated face');
  await flow.locator('[data-head-visibility="face-hair"]').click();
  assert.deepEqual(await pixel(), [51, 68, 102], 'workflow renders hair when selected');
  await page.waitForResponse(response => response.url().includes('/api/studio/project?') && response.ok());
  assert.equal(await flow.locator(active).getAttribute('data-head-visibility'), 'face-hair');

  // Preserve the manual selection on the same revision in Studio too.
  await studio.locator('[data-head-visibility="face-hair-accessories"]').click();
  await studioPage.locator('#refresh-project').click();
  assert.equal(await studio.locator(active).getAttribute('data-head-visibility'), 'face-hair-accessories');

  const hairStep = join(f.project, 'nine-axis', 'step04_hair');
  const pendingStep = join(f.root, 'pending-hair');
  await cp(f.rigStep, pendingStep, { recursive: true, preserveTimestamps: true });
  await rename(join(pendingStep, 'character.kra'), join(pendingStep, 'character-nine-axis.kra'));
  const parametersPath = join(pendingStep, 'parameters.json');
  const parameters = JSON.parse(await readFile(parametersPath, 'utf8'));
  parameters.bindings[0].source = 'nine-axis/step03_angles/model/forms/head-xy.json';
  await rm(join(pendingStep, 'forms/head-xy.json'));
  parameters.bindings.push({ id: 'hairX', source: 'hair-x', mode: 'primary',
    axes: [parameters.bindings[0].axes[0]], keyforms: { '0': 'left', '1': 'rest', '2': 'right' } });
  await writeFile(parametersPath, JSON.stringify(parameters));
  const hairForm = { cols: 1, rows: 1, points: [[1, 0], [33, 0], [1, 32], [33, 32]] };
  await writeFile(join(pendingStep, 'forms', 'hair-x.json'), JSON.stringify({ version: 1, kind: 'form-group', id: 'hair-x',
    poses: { left: { 'hair-1': hairForm }, right: { 'hair-1': hairForm } } }));
  const hairSnapshot = page.waitForResponse(response => response.url().includes('/api/studio/rig/snapshot?') &&
    new URL(response.url()).searchParams.get('step') === 'nine-axis/step04_hair');
  await rename(pendingStep, hairStep);
  const response = await hairSnapshot;
  assert.ok(response.ok(), await response.text());
  await Promise.all([flow.locator('[data-head-status]').filter({ hasText: 'step04_hair' }).waitFor(),
    studio.locator('[data-head-visibility="face-hair"][aria-pressed="true"]').waitFor()]);
  assert.equal(await flow.locator(active).getAttribute('data-head-visibility'), 'face-hair');
  const status = await (await studioPage.request.get(`${url}/api/studio/project?folder=${encodeURIComponent(f.project)}`)).json();
  assert.equal(status.rigStepVTube['nine-axis/step04_hair'].available, false);
  assert.equal(status.rigStepVTube['nine-axis/step03_angles/model'].available, false);
  assert.equal(status.vtube.available, false);
  await studioPage.locator('[data-workspace="rig"]').click();
  await studioPage.locator('[data-param-filter="all"]').click();
  const pitch = studioPage.locator('[data-param-id="ParamAngleY"] input[type="range"]');
  const pitchAxes = studioPage.locator('[data-mouse-param="ParamAngleY"]');
  assert.equal(await pitchAxes.count(), 0);
  assert.equal(await pitch.isDisabled(), true, 'a hair combination supports the authored horizontal axis');
  await studio.locator('[data-head-visibility="face"]').click();
  assert.equal(await pitchAxes.count(), 2);
  assert.equal(await pitch.isEnabled(), true, 'the inherited face still exposes the full angle table');
  await studioPage.waitForFunction(() => (window as any).studioDiagnostics().layerStates.some((layer: any) =>
    layer.name === 'neck' && !layer.visible));

  await flow.locator('[data-head-visibility="face"]').click();
  const href = await flow.locator('[data-head-studio]').getAttribute('href');
  assert.equal(new URL(href!, url).searchParams.get('headVisibility'), 'face');
  assert.equal(new URL(href!, url).searchParams.get('rigStep'), 'nine-axis/step04_hair');
  await flow.locator('[data-head-studio]').click();
  await page.locator('#head-visibility-controls [data-head-visibility="face"][aria-pressed="true"]').waitFor();
});

test('flow follows the mouse without vtube and opens the displayed head snapshot ahead of a later body rig', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeStudioHeadFixture(t, { includeAccessories: false });
  const formPath = join(f.rigStep, 'forms/head-xy.json');
  const form = JSON.parse(await readFile(formPath, 'utf8'));
  for (const pose of Object.keys(form.poses)) {
    const dx = pose.includes('left') ? -10 : pose.includes('right') ? 10 : 0;
    const dy = pose.includes('up') ? -10 : pose.includes('down') ? 10 : 0;
    form.poses[pose]['face-1'].points = [[dx, dy], [32 + dx, dy], [dx, 32 + dy], [32 + dx, 32 + dy]];
  }
  await writeFile(formPath, JSON.stringify(form));
  const head = 'nine-axis/step08_head-physics';
  const body = 'body-nine-axis/step01_body-x';
  await mkdir(join(f.project, 'nine-axis/step07_jaw-line'), { recursive: true });
  await cp(join(f.rigStep, 'character.kra'), join(f.project, 'nine-axis/step07_jaw-line/character-nine-axis.kra'));
  for (const step of [head, body]) await cp(f.rigStep, join(f.project, step), { recursive: true });

  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });
  await page.goto(url + '/?name=head-demo&page=preview&stage=6');
  const flow = page.locator('[data-head-preview][data-model="available"]');
  await flow.locator('[data-head-visibility="face"]').click();
  const canvas = flow.locator('canvas');
  // Check the rendered face in opposite quadrants, even when the flow diagram is zoomed.
  const expectFace = async (x: number, y: number) => {
    const deadline = Date.now() + 5000;
    do {
      const image = sharp(await canvas.screenshot());
      const { width, height } = await image.metadata();
      const color = await image.extract({ left: Math.floor(width * x), top: Math.floor(height * y),
        width: 1, height: 1 }).removeAlpha().raw().toBuffer();
      if (color.equals(Buffer.from([255, 224, 204]))) return;
    } while (Date.now() < deadline);
    assert.fail('face did not reach the expected quadrant');
  };
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width - 28, 28);
  await expectFace(0.72, 0.28);
  await page.mouse.move(28, height - 28);
  await expectFace(0.28, 0.72);

  const status = await (await page.request.get(url + '/api/studio/project?folder=' + encodeURIComponent(f.project))).json();
  assert.equal(status.rig.stepDir, body);
  await flow.locator('[data-head-studio]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().rig.loaded);
  const state = await page.evaluate(() => (window as any).studioDiagnostics());
  assert.equal(state.rig.stepDir, head);
  assert.equal(state.vtube.loaded, false);
  assert.equal(state.effects.follow, false, 'opening Studio does not enable its mouse bindings');
  assert.equal(await page.locator('[data-head-visibility="face"]').getAttribute('aria-pressed'), 'true');
});
