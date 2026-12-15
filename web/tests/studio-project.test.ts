import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, realpath, readFile, writeFile, stat, symlink, rm, utimes } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { openPage } from './browser-page.ts';
import { startWorkbench } from "./workbench-server.ts";
import { studioArtifacts } from "../../.agents/skills/live2d-maker/shared/studio-artifacts.ts";
import { steps } from "../../.agents/skills/live2d-maker/character-assembly/steps.ts";
import { kraTaskPaths } from '../../.agents/skills/live2d-maker/shared/kra-paths.ts';
import { shadowArtifacts } from '../../.agents/skills/live2d-maker/shared/shadow.ts';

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
    return d?.artifacts?.rig && !d.layerBusy;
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

test('studio serves unified deformer browser ESM modules and returns 404 for removed legacy modules', async t => {
  const { base } = await fixture(t);
  for (const name of ['index.js', 'uv-grid.js', 'glue.js', 'validate.js', 'physics.js', 'evaluate.js', 'vtube.js', 'mutate.js', 'paint.js', 'render.js']) {
    const res = await fetch(`${base}/studio/deformer/${name}`);
    assert.equal(res.status, 200, name);
  }
  for (const legacy of [
    '/studio/physics.js',
    '/studio/nine-axis-model.js',
    '/studio/nine-axis-render.js',
    '/studio/nine-axis-panel.js',
    '/studio/body-nine-axis-model.js',
    '/studio/body-nine-axis-render.js',
    '/studio/body-nine-axis-panel.js',
    '/studio/body-pose/index.js',
    '/head-preview.js',
    '/body-preview.js',
  ]) {
    assert.equal((await fetch(base + legacy)).status, 404, legacy);
  }
});

test('studio discovers Cubism v3 rig, physics3 and vtube.json from the active step without legacy source.json', async t => {
  const f = await fixture(t);
  await f.put(studioArtifacts.document, 'assembly');
  let data = await (await f.get()).json() as any;
  assert.equal(data.rig.available, false);
  assert.equal(data.physics.available, false);
  assert.equal(data.vtube.available, false);

  const step = 'nine-axis/step01_rig';
  await f.put(`${step}/deformers.json`, JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await f.put(`${step}/parameters.json`, JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }));
  await f.put(`${step}/physics.json`, JSON.stringify({ version: 2, kind: 'physics3', groups: [] }));
  await f.put(`${step}/vtube.json`, JSON.stringify({ Version: '1.0', ParameterSettings: [] }));

  data = await (await f.get()).json() as any;
  assert.equal(data.rig.available, true);
  assert.equal(data.rig.stepDir, step);
  assert.equal(data.physics.available, true);
  assert.equal(data.physics.path, `${step}/physics.json`);
  assert.equal(data.vtube.available, true);
  assert.equal(data.vtube.path, `${step}/vtube.json`);
});

test('Studio pairs a facial snapshot with its recorded source artwork', async t => {
  const f = await fixture(t);
  const step = 'facial-rig/step02_eyes';
  const sourceStep = 'nine-axis/step14_head-cubism-v3';
  const document = `${sourceStep}/character.kra`;
  await Promise.all([
    f.put(shadowArtifacts.maskDocument, 'old artwork'),
    f.put(document, 'facial source artwork'),
    f.put('facial-rig/step01_preparation/source.json', JSON.stringify({ version: 1, step: sourceStep, document })),
    f.put(`${step}/deformers.json`, JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] })),
    f.put(`${step}/parameters.json`, JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] })),
  ]);

  const response = await f.get({ rigStep: step });
  assert.equal(response.status, 200);
  const project = await response.json() as any;
  assert.equal(project.rig.available, true);
  assert.equal(project.rig.stepDir, step);
  assert.equal(project.files.document.path, document);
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

test('Two shadow routes coexist: last complete selection chooses its document and pauses stale maps', async t => {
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
  assert.equal(data.files.document.path, studioArtifacts.document); assert.equal(data.files.normal.available, true);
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
  assert.equal((await f.get({ preview: 'mixed' })).status, 400);
  await f.put('normal-depth/step01_normal-depth/source.json', JSON.stringify({ ...record, mode: 'normal-depth' }));
  let data = await (await f.get({ preview: 'mixed' })).json() as any;
  assert.equal(data.shadowMode, 'mask'); assert.equal(data.previewMode, 'mixed');
  const unified = await (await f.get()).json() as any;
  assert.equal(unified.previewMode, 'mixed');
  assert.deepEqual(unified.files, data.files);
  data = await (await f.get({ preview: 'normal-depth' })).json() as any;
  assert.equal(data.files.document.path, studioArtifacts.document);
  assert.equal(data.files.bindings.available, true, 'projection relationships are project-level');
  assert.equal((await f.get({ preview: '../private' })).status, 400);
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

test('Studio rejects legacy mesh writes and honors revision-checked reads', async t => {
  const f = await fixture(t);
  const res = await fetch(f.base + '/api/studio/rig/save', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder: f.project }),
  });
  assert.equal(res.status, 404);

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
});

test('Studio discovers the motion table, serves inherited clips and tracks owner revisions', async t => {
  const f = await fixture(t);
  const step = 'nine-axis/step05_hair';
  const source = 'nine-axis/step03_angles/model/animations/eye-sparkle.motion3.json';
  const manifest = { version: 1, kind: 'motions', motions: [{ id: 'sparkle', source, role: 'idle' }] };
  await f.put(kraTaskPaths.nineAxisHair);
  await f.put(step + '/deformers.json', JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await f.put(step + '/parameters.json', JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }));
  const get = async () => (await f.get({ rigStep: step })).json();
  assert.equal((await get()).motions.available, false);
  await f.put(step + '/motions.json', JSON.stringify(manifest));
  await f.put(source, '{}');
  const project = await get();
  assert.equal(project.motions.available, true);
  assert.equal(project.motions.path, step + '/motions.json');
  assert.ok(project.rig.version.includes(source));
  const artifact = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  assert.deepEqual(await (await artifact(project.motions.path)).json(), manifest);
  assert.deepEqual(await (await artifact(source)).json(), {});
  await f.put(source, '{"Version":3}');
  assert.notEqual((await get()).rig.version, project.rig.version);
  for (const path of [step + '/animations/other.json', step + '/animations/nested/other.motion3.json',
    step + '/private/../animations/other.motion3.json']) {
    await f.put(path, '{}');
    assert.equal((await artifact(path)).ok, false, path);
  }
});
