import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import {
  analyzeHeadVisibility,
  buildPresetVisibilityMap,
  classifyHeadComponent,
} from '../studio/head-visibility.js';
import { startWorkbench } from './workbench-server.ts';
import { openPage } from './browser-page.ts';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

test('head visibility naming convention matches top-level components and disables incomplete presets', () => {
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
  ];

  const byId = new Map(layers.map(l => [l.id, l]));
  assert.equal(classifyHeadComponent(layers[1], byId), null);
  assert.equal(classifyHeadComponent(layers[2], byId), 'face');
  assert.equal(classifyHeadComponent(layers[5], byId), 'face');
  assert.equal(classifyHeadComponent(layers[7], byId), 'neck');
  assert.equal(classifyHeadComponent(layers[8], byId), null);
  assert.equal(classifyHeadComponent(layers[9], byId), 'hair');
  assert.equal(classifyHeadComponent(layers[10], byId), null);

  const analysis = analyzeHeadVisibility(layers);
  const byPreset = Object.fromEntries(analysis.presets.map(p => [p.id, p]));
  assert.equal(byPreset['face-neck'].available, true);
  assert.equal(byPreset['face-neck-hair'].available, true);
  assert.equal(byPreset['face-neck-hair-accessories'].available, false);
  assert.deepEqual(byPreset['face-neck-hair-accessories'].missing, ['head_accessories']);

  const map = buildPresetVisibilityMap(layers, 'face-neck')!;
  assert.equal(map.get('g-face'), true, 'ancestor group of face stays visible');
  assert.equal(map.get('face-base'), true);
  assert.equal(map.get('sh-hair'), false, 'hair shadow on face is hidden in face+neck isolation');
  assert.equal(map.get('g-eye'), true);
  assert.equal(map.get('eye-mask'), true, 'transparencymask stays intact');
  assert.equal(map.get('eye-iris'), true);
  assert.equal(map.get('g-neck'), true);
  assert.equal(map.get('neck'), true);
  assert.equal(map.get('neck-band'), false, 'neck_band does not false-match neck');
  assert.equal(map.get('hair'), false);
  assert.equal(map.get('body'), false);

  assert.equal(buildPresetVisibilityMap(layers, 'face-neck-hair-accessories'), null);
});

test('head visibility disables all presets when neck is absent and supports nested group components', () => {
  const layers = [
    { id: 'grp-face', uuid: '{grp-face}', name: 'face', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'leaf-skin', uuid: '{leaf-skin}', name: 'face_base', parentId: 'grp-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'hair', uuid: '{hair}', name: 'hair/ahoge', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
  ];
  const analysis = analyzeHeadVisibility(layers);
  assert.equal(analysis.byComponent.get('face')?.has('leaf-skin'), true);
  assert.equal(analysis.presets.every(p => !p.available), true);
  assert.deepEqual(analysis.presets[0].missing, ['neck']);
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
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE width="32" height="32"><layers>
  ${extraLayer}
  <layer name="hair/bangs" uuid="{hair-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/face_base" uuid="{face-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="neck" uuid="{neck-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="body/torso" uuid="{body-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
</layers></IMAGE></DOC>`;
  const merged = await pngBytes('#ffddcc', 32, 32);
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

  return { root, dir, project };
}

test('Studio Head Nine-Axis tab owns the XY pad and mutually exclusive visibility presets while Model Parameters stays slider-only', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeStudioHeadFixture(t, { includeAccessories: false });
  const { url } = await startWorkbench(t, {
    defaultDir: f.dir,
    settingsPath: join(f.root, 'settings.json'),
  });

  // Model Parameters workspace has no XY pad preset; only one slider per parameter
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  assert.equal(await page.locator('#rig-workspace #rig-pad').count(), 0);
  assert.equal(await page.locator('#rig-params-list .rig-param-row').count(), 3);

  // Switch to Head Nine-Axis tab
  await page.locator('[data-workspace="head-nine-axis"]').click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().workspace === 'head-nine-axis');
  assert.equal(await page.locator('#head-nine-axis-workspace #rig-pad').isVisible(), true);

  // Verify disabled rule: head_accessories missing -> preset 3 disabled, presets 1 & 2 enabled
  const btn1 = page.locator('[data-head-visibility="face-neck"]');
  const btn2 = page.locator('[data-head-visibility="face-neck-hair"]');
  const btn3 = page.locator('[data-head-visibility="face-neck-hair-accessories"]');
  assert.equal(await btn1.isDisabled(), false);
  assert.equal(await btn2.isDisabled(), false);
  assert.equal(await btn3.isDisabled(), true);

  // Hide hair manually first so we can verify cancel restores exact prior visibility
  const hairEye = page.locator('[data-layer="{hair-1}"], [data-layer="hair-1"]').first().locator('[data-eye]');
  await hairEye.click();
  await page.waitForFunction(() => (window as any).studioDiagnostics().layerStates.find((l: any) => l.name === 'hair/bangs')?.visible === false);

  // Activate preset 1 (face + neck)
  await btn1.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'true');
  assert.equal(await btn2.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === true && byName['hair/bangs'] === false && byName['body/torso'] === false;
  });

  // Switch mutually exclusively to preset 2 (face + neck + hair)
  await btn2.click();
  assert.equal(await btn1.getAttribute('aria-pressed'), 'false');
  assert.equal(await btn2.getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(() => {
    const d = (window as any).studioDiagnostics();
    const byName = Object.fromEntries(d.layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/face_base'] === true && byName['neck'] === true && byName['hair/bangs'] === true && byName['body/torso'] === false;
  });

  // Click active preset 2 again to cancel -> restores exact pre-preset visibility (body=true, hair=false)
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
