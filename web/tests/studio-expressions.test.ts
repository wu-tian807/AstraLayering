import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { startWorkbench } from './workbench-server.ts';
import { openPage } from './browser-page.ts';

async function pngBytes(color: string, width = 32, height = 32) {
  return sharp({ create: { width, height, channels: 4, background: color } }).png().toBuffer();
}

test('Studio expressions workspace triggers presets, combines overlays, resets and honors hotkeys', async t => {
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(20_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-studio-expressions-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs');
  const project = join(dir, 'expressions-demo');
  const assembly = join(project, 'character-assembly', 'step01');
  const rigStep = join(project, 'expressions', 'step04_verify');
  await mkdir(join(rigStep, 'forms'), { recursive: true });
  await mkdir(join(rigStep, 'layers'), { recursive: true });
  await mkdir(join(project, 'expressions', 'step02_artwork'), { recursive: true });
  await mkdir(assembly, { recursive: true });
  await writeFile(join(project, 'run.json'), JSON.stringify({ version: 1, status: 'ready', sections: {} }));

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE width="32" height="32"><layers>
  <layer name="hair/bangs" uuid="{hair-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer name="face/face_base" uuid="{face-1}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
</layers></IMAGE></DOC>`;
  const merged = await pngBytes('#ffddcc');
  const kra = zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': merged });
  await writeFile(join(assembly, 'character-assembled.kra'), kra);
  await writeFile(join(assembly, 'character-assembled.png'), merged);
  await writeFile(join(assembly, '.completed'), '');
  await writeFile(join(project, 'expressions', 'step02_artwork', 'character.kra'), kra);
  await writeFile(join(rigStep, 'layers', 'face-1.png'), await pngBytes('#ffe0cc'));
  await writeFile(join(rigStep, 'layers', 'hair-1.png'), await pngBytes('#334466'));
  await writeFile(join(rigStep, 'deformers.json'), JSON.stringify({
    version: 3, kind: 'deformer-tree', axis: 16, deformers: [], parents: {}, layerOverrides: {},
  }, null, 2));
  const restForm = { cols: 1, rows: 1, points: [[0, 0], [32, 0], [0, 32], [32, 32]] };
  await writeFile(join(rigStep, 'forms', 'head-xy.json'), JSON.stringify({
    version: 1, kind: 'form-group', id: 'head-xy',
    poses: { left: { 'face-1': restForm }, right: { 'face-1': restForm }, up: { 'face-1': restForm }, down: { 'face-1': restForm },
      'left-up': { 'face-1': restForm }, 'left-down': { 'face-1': restForm }, 'right-up': { 'face-1': restForm }, 'right-down': { 'face-1': restForm } },
  }, null, 2));
  await writeFile(join(rigStep, 'parameters.json'), JSON.stringify({
    version: 1, kind: 'parameters',
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 },
      { id: 'ParamAngleY', name: '角度 Y', min: -25, max: 25, default: 0 },
      { id: 'ParamCheek', name: '脸红', min: 0, max: 1, default: 0 },
      { id: 'ParamEyeStyle', name: '眼型', min: 0, max: 6, default: 0 },
    ],
    bindings: [{
      id: 'headXY', source: 'head-xy', mode: 'primary',
      axes: [
        { parameterId: 'ParamAngleX', keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' },
        { parameterId: 'ParamAngleY', keys: [-25, 0, 25], interpolation: 'linear', outOfRange: 'clamp' },
      ],
      keyforms: { '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down', '0,1': 'left', '1,1': 'rest',
        '2,1': 'right', '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up' },
    }],
  }, null, 2));
  await writeFile(join(rigStep, 'expressions.json'), JSON.stringify({
    version: 1, kind: 'expressions',
    presets: [{
      id: 'blush', label: '脸红', category: 'expression', params: { ParamCheek: 1 }, requires: ['cheek'],
      fadeIn: 0.2, fadeOut: 0.25, hotkey: 'Shift+Digit1', available: true,
    }, { id: 'heart', label: '爱心眼', available: true, params: { ParamEyeStyle: 3 } },
    { id: 'star-eyes', label: '星星眼', available: true, params: { ParamEyeStyle: 5 } },
    { id: 'tongue-out', label: '吐舌', available: false, missing: ['缺少原舌'], params: { ParamTongue: 1 } }],
    groups: [{ mode: 'exclusive', members: ['heart', 'star-eyes'] }], hotkeys: { 'Shift+Digit1': 'blush' },
  }, null, 2));
  await writeFile(join(rigStep, '.completed'), '');

  const { url } = await startWorkbench(t, { defaultDir: dir, settingsPath: join(root, 'settings.json') });
  await page.goto(`${url}/studio?folder=${encodeURIComponent(project)}&workspace=expressions`);
  await page.waitForFunction(() => (window as any).studioDiagnostics?.()?.rig?.loaded);
  await page.waitForFunction(() => document.querySelector('#expressions-status')?.textContent?.includes('表情 3/4'));
  const blush = page.locator('[data-expression="blush"]');
  await blush.waitFor();
  assert.equal(await blush.isEnabled(), true);
  assert.equal(await page.locator('[data-expression="tongue-out"]').isDisabled(), true);

  await blush.click();
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().rig.params.ParamCheek - 1) < 1e-6);

  await page.locator('[data-expression="heart"]').click();
  await page.locator('[data-expression="star-eyes"]').click();
  const params = () => page.evaluate(() => (window as any).studioDiagnostics().rig.params);
  assert.equal((await params()).ParamEyeStyle, 5);
  assert.equal((await params()).ParamCheek, 1);
  await page.locator('[data-expression="star-eyes"]').click();
  assert.equal((await params()).ParamEyeStyle, 0);
  assert.equal((await params()).ParamCheek, 1);
  await page.locator('#expressions-reset').click();
  await page.waitForFunction(() => Math.abs((window as any).studioDiagnostics().rig.params.ParamCheek) < 1e-6);
  await page.keyboard.press('Shift+Digit1');
  await page.waitForFunction(() => (window as any).studioDiagnostics().rig.params.ParamCheek === 1);
});
