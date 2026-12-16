import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { startWorkbench } from './workbench-server.ts';
import { headPointerPosition } from '../head-motion.js';
import { FACE_PARAM_GROUPS, FACE_PARAM_IDS } from '../../.agents/skills/live2d-maker/shared/deformer/parameter-catalog.js';
import { openPage } from './browser-page.ts';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

test('facial parameter groups cover the 14 standard parameters exactly once', () => {
  assert.deepEqual([...FACE_PARAM_IDS].sort(), [
    'ParamBrowLAngle', 'ParamBrowLForm', 'ParamBrowLY', 'ParamBrowRAngle', 'ParamBrowRForm', 'ParamBrowRY',
    'ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLSmile', 'ParamEyeLOpen',
    'ParamEyeRSmile', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY',
  ].sort());
  const grouped = FACE_PARAM_GROUPS.flatMap(group => group.ids);
  assert.equal(new Set(grouped).size, grouped.length, '参数不能重复出现在多个分组');
  assert.equal(grouped.length, FACE_PARAM_IDS.size);
});

async function makeFacialStudioFixture(t: test.TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-studio-face-params-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'facial-demo');
  const rigStep = join(project, 'facial-rig', 'step08_facial-vtube');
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

test('Studio model parameters combine editable face controls with the tracked head pose', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const f = await makeFacialStudioFixture(t);
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.root, 'settings.json') });

  await page.goto(`${url}/studio?folder=${encodeURIComponent(f.project)}&workspace=rig`);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  assert.equal(await page.locator('[data-workspace="facial"], #facial-workspace').count(), 0);
  const face = page.locator('#rig-params-list [data-category="face"]');
  assert.equal(await face.isVisible(), true);
  assert.equal(await face.locator('[data-param-id]').count(), FACE_PARAM_IDS.size);
  for (const axis of ['x', 'y']) {
    assert.equal(await face.locator(`[data-mouse-axis="${axis}"]`).count(), FACE_PARAM_IDS.size);
  }

  // Include gaze on both axes even though the fixture only maps EyeLeftX.
  const stageBox = (await page.locator('#stage').boundingBox())!;
  assert.equal(await page.isChecked('#effect-nine-axis'), false);
  await page.click('#effect-nine-axis');
  for (const axis of ['x', 'y']) {
    const gaze = face.locator('[data-mouse-param="ParamEyeBall' + axis.toUpperCase() + '"][data-mouse-axis="' + axis + '"]');
    assert.equal(await gaze.getAttribute('aria-pressed'), 'true');
  }
  const x = Math.round(stageBox.x + stageBox.width * .15), y = Math.round(stageBox.y + stageBox.height * .35);
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  // Wait for the last of the three pointer events, not an intermediate nonzero angle.
  const trackedAngleX = headPointerPosition(x, y, width, height).x * 30;
  assert.ok(Math.abs(trackedAngleX) > 1);
  await page.mouse.move(x, y, { steps: 3 });
  await page.waitForFunction((expected: number) =>
    Math.abs((window as any).studioDiagnostics().rig.params.ParamAngleX - expected) < 1e-3, trackedAngleX);

  await face.locator('#rig-param-ParamMouthOpenY').press('End');
  await face.locator('#rig-param-ParamMouthForm').press('End');
  await face.locator('#rig-param-ParamEyeBallX').press('Home');
  await page.waitForFunction((expectedX: number) => {
    const params = (window as any).studioDiagnostics().rig.params;
    return params.ParamMouthOpenY === 1 && params.ParamMouthForm === 1 && params.ParamEyeBallX === -1
      && Math.abs(params.ParamAngleX - expectedX) < 1e-3;
  }, trackedAngleX);
  await page.locator('#rig-pose-reset').click();
  assert.equal(await page.isChecked('#effect-nine-axis'), false);
  assert.ok(await page.isEnabled('#effect-nine-axis'));
  await page.mouse.move(width - x, height - y, { steps: 3 });
  await page.waitForFunction(() => {
    const params = (window as any).studioDiagnostics().rig.params;
    return params.ParamMouthOpenY === 0 && params.ParamMouthForm === 0 && params.ParamEyeBallX === 0
      && params.ParamEyeLOpen === 1 && params.ParamAngleX === 0;
  });
});
