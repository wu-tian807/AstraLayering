import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import {
  FACE_PARAM_GROUPS, FACE_PARAM_IDS,
  buildFacialVisibilityMap, facialVisibilityState,
} from '../studio/facial-panel.js';
import { startWorkbench } from './workbench-server.ts';
import { headPointerPosition } from '../head-motion.js';
import { openPage } from './browser-page.ts';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

test('facial panel groups cover the 14 standard parameters exactly once', () => {
  assert.deepEqual([...FACE_PARAM_IDS].sort(), [
    'ParamBrowLAngle', 'ParamBrowLForm', 'ParamBrowLY', 'ParamBrowRAngle', 'ParamBrowRForm', 'ParamBrowRY',
    'ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLSmile', 'ParamEyeLOpen',
    'ParamEyeRSmile', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY',
  ].sort());
  const grouped = FACE_PARAM_GROUPS.flatMap(group => group.ids);
  assert.equal(new Set(grouped).size, grouped.length, '参数不能重复出现在多个分组');
  assert.equal(grouped.length, FACE_PARAM_IDS.size);
});

test('facial visibility presets isolate eyes or mouth and hide bangs without touching masks', () => {
  const layers = [
    { id: 'g-face', uuid: '{g-face}', name: 'face', parentId: null, group: true, mask: false, visible: true, type: 'grouplayer' },
    { id: 'face', uuid: '{face}', name: 'face_base', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'mask', uuid: '{mask}', name: '眼部开口蒙版', parentId: 'g-face', group: false, mask: true, visible: true, type: 'transparencymask' },
    { id: 'iris', uuid: '{iris}', name: 'face/eyes/eye_left/iris', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'lip', uuid: '{lip}', name: 'face/mouth/upper_lip', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'teeth', uuid: '{teeth}', name: 'face/mouth/upper_teeth', parentId: 'g-face', group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'bangs', uuid: '{bangs}', name: 'hair/bangs/lock_center', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
    { id: 'body', uuid: '{body}', name: 'body/torso', parentId: null, group: false, mask: false, visible: true, type: 'paintlayer' },
  ];
  const state = facialVisibilityState(layers);
  const byId = Object.fromEntries(state.map(preset => [preset.id, preset]));
  assert.equal(byId['bangs-hidden'].available, true);
  assert.equal(byId['eyes-only'].available, true);
  assert.equal(byId['mouth-only'].available, true);
  assert.equal(byId['hide-upper-teeth'].available, true);

  const eyes = buildFacialVisibilityMap(layers, 'eyes-only')!;
  assert.equal(eyes.get('iris'), true);
  assert.equal(eyes.get('g-face'), true, '祖先分组保持可见');
  assert.equal(eyes.get('lip'), false);
  assert.equal(eyes.get('bangs'), false);
  assert.equal(eyes.get('mask'), true, '蒙版保持基线显隐');

  const mouth = buildFacialVisibilityMap(layers, 'mouth-only')!;
  assert.equal(mouth.get('lip'), true);
  assert.equal(mouth.get('teeth'), true);
  assert.equal(mouth.get('iris'), false);

  const bangs = buildFacialVisibilityMap(layers, 'bangs-hidden')!;
  assert.equal(bangs.get('bangs'), false);
  assert.equal(bangs.get('iris'), true);
  assert.equal(bangs.get('body'), true);
  const hidden = buildFacialVisibilityMap(layers.map(layer => layer.id === 'lip' ? { ...layer, visible: false } : layer),
    'bangs-hidden', new Map([['body', false]]))!;
  assert.equal(hidden.get('lip'), false);
  assert.equal(hidden.get('body'), false);

  const teeth = buildFacialVisibilityMap(layers, 'hide-upper-teeth')!;
  assert.equal(teeth.get('teeth'), false);
  assert.equal(teeth.get('lip'), true);
});

async function makeFacialStudioFixture(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-studio-facial-tab-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'facial-demo');
  const rigStep = join(project, 'facial-rig', 'step06_verify');
  await mkdir(join(rigStep, 'forms'), { recursive: true });
  await mkdir(join(rigStep, 'layers'), { recursive: true });
  await writeFile(join(project, 'run.json'), JSON.stringify({ version: 1, status: 'ready', sections: {} }));

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE width="32" height="32"><layers>
  <layer name="face/face_base" uuid="{face-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/eyes/eye_left/iris" uuid="{iris-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/eyebrows/eyebrow_left" uuid="{brow-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/mouth/upper_lip" uuid="{lip-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/mouth/upper_teeth" uuid="{teeth-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="hair/bangs/lock_center" uuid="{bangs-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="body/torso" uuid="{body-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
</layers></IMAGE></DOC>`;
  const merged = await pngBytes('#ffddcc', 32, 32);
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': merged });
  await writeFile(join(rigStep, 'character.kra'), kra);
  for (const [id, color] of [
    ['face-1', '#ffe0cc'], ['iris-1', '#8866cc'], ['brow-1', '#664422'],
    ['lip-1', '#cc5566'], ['teeth-1', '#ffffff'], ['bangs-1', '#334466'], ['body-1', '#cc3344'],
  ] as const) {
    await writeFile(join(rigStep, 'layers', id + '.png'), await pngBytes(color, 32, 32));
  }

  await writeFile(join(rigStep, 'deformers.json'), JSON.stringify({
    version: 3, kind: 'deformer-tree', axis: 16, deformers: [], parents: {}, layerOverrides: {},
  }, null, 2));
  await writeFile(join(rigStep, 'forms', 'head-xy.json'), JSON.stringify({
    version: 1, kind: 'form-group', id: 'head-xy', poses: {},
  }, null, 2));
  const facial: [string, string, number, number, number][] = [
    ['ParamEyeLOpen', '左眼开合', 0, 1, 1], ['ParamEyeROpen', '右眼开合', 0, 1, 1],
    ['ParamEyeBallX', '视线 X', -1, 1, 0], ['ParamEyeBallY', '视线 Y', -1, 1, 0],
    ['ParamBrowLY', '左眉高度', -1, 1, 0], ['ParamBrowRY', '右眉高度', -1, 1, 0],
    ['ParamBrowLAngle', '左眉角度', -1, 1, 0], ['ParamBrowRAngle', '右眉角度', -1, 1, 0],
    ['ParamBrowLForm', '左眉形状', -1, 1, 0], ['ParamBrowRForm', '右眉形状', -1, 1, 0],
    ['ParamMouthOpenY', '嘴部开合', 0, 1, 0], ['ParamMouthForm', '嘴部形状', -1, 1, 0],
    ['ParamEyeLSmile', '左眼微笑', 0, 1, 0], ['ParamEyeRSmile', '右眼微笑', 0, 1, 0],
  ];
  await writeFile(join(rigStep, 'parameters.json'), JSON.stringify({
    version: 1, kind: 'parameters',
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 },
      { id: 'ParamAngleY', name: '角度 Y', min: -25, max: 25, default: 0 },
      ...facial.map(([id, name, min, max, def]) => ({ id, name, min, max, default: def })),
    ],
    bindings: [{
      id: 'headXY', source: 'head-xy', mode: 'primary',
      axes: [
        { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' },
        { parameterId: 'ParamAngleY', keys: [-25, 0, 25], interpolation: 'linear', outOfRange: 'clamp' },
      ],
      keyforms: {
        '0,0': 'rest', '1,0': 'rest', '2,0': 'rest',
        '0,1': 'rest', '1,1': 'rest', '2,1': 'rest',
        '0,2': 'rest', '1,2': 'rest', '2,2': 'rest',
      },
    }],
  }, null, 2));
  await writeFile(join(rigStep, 'vtube.json'), JSON.stringify({
    ParameterSettings: [
      { Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX', InputRangeLower: -30, InputRangeUpper: 30, OutputRangeLower: -30, OutputRangeUpper: 30, ClampOutput: true, Smoothing: 0 },
      { Input: 'EyeLeftX', OutputLive2D: 'ParamEyeBallX', InputRangeLower: -1, InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1, ClampOutput: true, Smoothing: 0 },
    ],
  }, null, 2));
  await writeFile(join(rigStep, '.completed'), '');
  return { root, dir, project };
}

test('Studio Facial tab focuses on parameter controls and toggles inspection visibility', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeFacialStudioFixture(t);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });

  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=facial`);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  assert.equal(await page.locator('#facial-workspace').isVisible(), true);
  assert.equal(await page.locator('#facial-actions').count(), 0);
  assert.equal(await page.locator('#facial-head-poses').count(), 0);
  assert.equal(await page.locator('#facial-params .facial-group').count(), 4);
  assert.equal(await page.locator('#facial-params .facial-param-row').count(), 14);

  // Move mouse over the stage to turn head via follow tracking, then verify facial edits keep head pose intact.
  const stageBox = (await page.locator('#stage').boundingBox())!;
  if (!(await page.isChecked('#effect-nine-axis'))) await page.click('#effect-nine-axis');
  const x = Math.round(stageBox.x + stageBox.width * .15), y = Math.round(stageBox.y + stageBox.height * .35);
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  // Wait for the last of the three pointer events, not an intermediate nonzero angle.
  const trackedAngleX = headPointerPosition(x, y, width, height).x * 30;
  assert.ok(Math.abs(trackedAngleX) > 1);
  await page.mouse.move(x, y, { steps: 3 });
  await page.waitForFunction((expected: number) =>
    Math.abs((window as any).studioDiagnostics().rig.params.ParamAngleX - expected) < 1e-3, trackedAngleX);

  const openMouth = page.locator('[data-param-id="ParamMouthOpenY"] [data-key="1"]');
  await openMouth.hover();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const afterHover = await page.evaluate(() => (window as any).studioDiagnostics().rig.params.ParamAngleX);
  assert.ok(Math.abs(afterHover - trackedAngleX) < 1e-3, `Facial control hover changed head X from ${trackedAngleX} to ${afterHover}`);
  await openMouth.click();
  await page.locator('[data-param-id="ParamMouthForm"] [data-key="1"]').click();
  await page.locator('[data-param-id="ParamEyeBallX"] [data-key="-1"]').click();
  await page.waitForFunction((expectedX: number) => {
    const params = (window as any).studioDiagnostics().rig.params;
    return params.ParamMouthOpenY === 1 && params.ParamMouthForm === 1 && params.ParamEyeBallX === -1
      && Math.abs(params.ParamAngleX - expectedX) < 1e-3;
  }, trackedAngleX);

  await page.locator('#facial-reset').click();
  await page.waitForFunction((expectedX: number) => {
    const params = (window as any).studioDiagnostics().rig.params;
    return params.ParamMouthOpenY === 0 && params.ParamMouthForm === 0 && params.ParamEyeBallX === 0
      && Math.abs(params.ParamAngleX - expectedX) < 1e-3;
  }, trackedAngleX);

  await page.locator('[data-facial-visibility="eyes-only"]').click();
  await page.waitForFunction(() => {
    const byName = Object.fromEntries((window as any).studioDiagnostics().layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/eyes/eye_left/iris'] === true && byName['face/mouth/upper_lip'] === false;
  });
  await page.locator('[data-facial-visibility="eyes-only"]').click();
  await page.waitForFunction(() => {
    const byName = Object.fromEntries((window as any).studioDiagnostics().layerStates.map((l: any) => [l.name, l.visible]));
    return byName['face/mouth/upper_lip'] === true;
  });

  const eyes = join(f.project, 'facial-rig/step02_eyes');
  await cp(join(f.project, 'facial-rig/step06_verify'), eyes, { recursive: true, preserveTimestamps: true });
  await rename(join(eyes, '.completed'), join(eyes, '.running'));
  await writeFile(join(eyes, 'rounds.json'), '["initial"]');
  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=facial&rigStep=facial-rig%2Fstep02_eyes`);
  await page.waitForFunction(() => document.querySelector('#facial-status')?.textContent?.includes('1/3'));
  await writeFile(join(eyes, 'rounds.json'), '["initial","right","gaze"]');
  await rename(join(eyes, '.running'), join(eyes, '.completed'));
  await page.waitForFunction(() => document.querySelector('#facial-status')?.textContent?.includes('步骤已通过程序验收'));
});
