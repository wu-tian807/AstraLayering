import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { Page } from 'playwright';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

const png = (color: string, size = 64) => sharp({
  create: { width: size, height: size, channels: 4, background: color },
}).png().toBuffer();

function makeProject(name: string) {
  return {
    folder: '/' + name,
    name,
    previewMode: 'normal-depth',
    files: {
      document: { available: true, path: 'character.kra', version: '1' },
      color: { available: false, path: '', version: null },
      normal: { available: false, path: '', version: null },
      depth: { available: false, path: '', version: null },
      bindings: { available: false, path: '', version: null },
    },
    baseFiles: {
      document: { available: true, path: 'character.kra', version: '1' },
      color: { available: false, path: '', version: null },
      normal: { available: false, path: '', version: null },
      depth: { available: false, path: '', version: null },
      bindings: { available: false, path: '', version: null },
    },
    rig: { available: true, stepDir: 'nine-axis/step01', path: 'nine-axis/step01/deformers.json', version: name + '-1' },
    rigSteps: ['nine-axis/step01'],
    physics: { available: false, path: '', version: null as string | null },
    vtube: { available: false, path: '', version: null as string | null },
  };
}

async function fixture(t: TestContext, page: Page) {
  const { url } = await startWorkbench(t, {});
  const projects = [makeProject('A'), makeProject('B')];
  const image = await png('#dd795a');
  const doc = Buffer.from(zipSync({
    'maindoc.xml': strToU8('<DOC><IMAGE width="64" height="64"><layers><layer name="Face" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" uuid="face"/></layers></IMAGE></DOC>'),
    'mergedimage.png': image,
  }));
  await page.route('**/api/studio/projects?*', r => r.fulfill({ json: { directory: '/', default: '/', projects } }));
  await page.route('**/api/studio/project?*', r => {
    const folder = new URL(r.request().url()).searchParams.get('folder');
    return r.fulfill({ json: projects.find(p => p.folder === folder) });
  });
  await page.route('**/studio-artifact?*', r => {
    const path = new URL(r.request().url()).searchParams.get('path');
    if (path === 'character.kra') return r.fulfill({ body: doc });
    return r.fulfill({ status: 404, json: { error: 'missing' } });
  });
  await page.route('**/api/studio/layers', r => r.fulfill({ json: { available: false } }));

  const snapshotRequests: string[] = [];
  await page.route('**/api/studio/rig/snapshot?*', r => {
    const folder = new URL(r.request().url()).searchParams.get('folder')!;
    snapshotRequests.push(folder);
    return r.fulfill({
      json: {
        key: folder + '-key',
        version: projects.find(p => p.folder === folder)!.rig.version,
        stepDir: 'nine-axis/step01',
        document: 'character.kra',
        canvas: [64, 64],
        layers: [{
          uuid: 'face', name: 'Face', nodeType: 'paintlayer', parentUuid: null, order: 0,
          visible: true, effectiveVisible: true, opacity: 1, effectiveOpacity: 1,
          blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, 64, 64],
        }],
        deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
        parameters: {
          version: 1,
          kind: 'parameters',
          parameters: [{ id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 }],
          bindings: [],
        },
        forms: {},
        physics: null,
        vtube: null,
        textures: { face: 'data:image/png;base64,' + image.toString('base64') },
      },
    });
  });

  const open = async (workspace = 'rig') => {
    await page.goto(`${url}/studio?folder=/A&workspace=${workspace}`);
    await page.waitForFunction(() => (window as any).studioDiagnostics?.().rig?.loaded);
  };
  return { open, projects, snapshotRequests, url };
}

test('invalid candidate project preserves the installed Studio document and rig state', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects: [, candidate], snapshotRequests } = await fixture(t, page);
  await open();
  await page.locator('[data-param-id="ParamAngleX"] input[type="range"]').fill('15');
  await page.locator('[data-param-id="ParamAngleX"] input[type="range"]').dispatchEvent('input');

  const before = await page.evaluate(() => (window as any).studioDiagnostics());
  assert.equal(before.rig.params.ParamAngleX, 15);

  await page.locator('#open-task').click();
  candidate.files.document.available = false;
  await page.locator('[data-project="B"]').click();
  await page.locator('#project-status').filter({ hasText: '尚未生成' }).waitFor();
  await page.locator('#task-dialog .dialog-close').click();

  const after = await page.evaluate(() => (window as any).studioDiagnostics());
  assert.equal(after.project, 'A');
  assert.equal(after.rig.params.ParamAngleX, 15);
  assert.ok(!snapshotRequests.includes('/B'));
});

test('malformed optional physics or vtube stream stays isolated and leaves rig preview running', async t => {
  const page = await openPage(t);
  if (!page) return;
  const { open, projects: [project] } = await fixture(t, page);
  project.vtube = { available: true, path: 'nine-axis/step01/vtube.json', version: 'v1' };
  await page.route('**/studio-artifact?*vtube.json*', r => r.fulfill({ json: { ParameterSettings: 'invalid' } }));

  await open();
  await page.waitForFunction(() => (window as any).studioDiagnostics?.().artifacts?.vtube?.status === 'error');
  const diag = await page.evaluate(() => (window as any).studioDiagnostics());
  assert.equal(diag.rig.loaded, true);
  assert.equal(diag.presentation, 'rig');
  assert.equal(diag.artifacts.vtube.status, 'error');
  assert.equal(diag.vtube.loaded, false);
});
