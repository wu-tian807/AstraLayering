import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdir, mkdtemp, realpath, writeFile, symlink, rm } from "node:fs/promises";
import { join, basename } from "node:path";
import { tmpdir } from "node:os";
import { syncBuiltinESMExports } from 'node:module';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { openPage } from './browser-page.ts';
import { startWorkbench } from "./workbench-server.ts";
import { studioArtifacts } from "../../.agents/skills/live2d-maker/shared/studio-artifacts.ts";
import { steps } from "../../.agents/skills/live2d-maker/character-assembly/steps.ts";
import { kraTaskPaths } from '../../.agents/skills/live2d-maker/shared/kra-paths.ts';
import { deformerBrowserModules, threeBrowserModules } from '../../.agents/skills/live2d-maker/shared/deformer/browser-modules.ts';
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

async function lightingRun(f: Awaited<ReturnType<typeof fixture>>, source = 'assembly', mapsState = 'completed') {
  const assembly = 'character-assembly/step01', mask = 'shadow/step01_mask', maps = 'normal-depth/step01_normal-depth';
  const executions = { [assembly]: source, [mask]: 'mask', [maps]: 'maps' };
  for (const [step, executionId] of Object.entries(executions)) {
    await f.put('agents/progress/' + executionId + '.json', JSON.stringify({
      executionId, step, dir: step, units: [], baseCommit: 'b'.repeat(40),
      sources: { [assembly]: 'assembly' }, state: step === maps ? mapsState : 'completed',
    }));
  }
  await f.put('run.json', JSON.stringify({ version: 2, executions, sections: {}, status: 'ready' }));
}

test('project polling checks the assembly execution without rereading either artwork file', async t => {
  const f = await fixture(t);
  await f.put(studioArtifacts.document, 'AAAA');
  await f.put(studioArtifacts.color, 'BBBB');
  await lightingRun(f);
  const paths = [studioArtifacts.document, studioArtifacts.color].map(path => join(f.project, path));
  const reads = t.mock.method(fs, 'readFile');
  syncBuiltinESMExports();
  t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
  const discover = async () => {
    const r = await f.get();
    assert.equal(r.status, 200);
    return r.json();
  };
  const polls = await Promise.all([discover(), discover(), discover()]);
  assert.ok(polls.every(p => p.maskStale === false && p.mapsStale === false));
  await lightingRun(f, 'new-assembly');
  assert.equal((await discover()).maskStale, true);
  assert.ok(!reads.mock.calls.some(call => paths.includes(String(call.arguments[0]))));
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
  await f.put('run.json', '{"version":2,"status":"ready","sections":{}}');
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
  for (const path of [...deformerBrowserModules.map(name => '/studio/deformer/' + name),
    ...threeBrowserModules.map(name => '/vendor/' + name)]) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') ?? '', /javascript/, path);
  }
  for (const legacy of [
    '/studio/deformer/snapshot.js',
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

  const step = '.';
  await f.put(`deformers.json`, JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await f.put(`parameters.json`, JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }));
  await f.put(`physics.json`, JSON.stringify({ version: 2, kind: 'physics3', groups: [] }));
  await f.put(`vtube.json`, JSON.stringify({ Version: '1.0', ParameterSettings: [] }));

  data = await (await f.get()).json() as any;
  assert.equal(data.rig.available, true);
  assert.equal(data.rig.stepDir, step);
  assert.equal(data.physics.available, true);
  assert.equal(data.physics.path, `physics.json`);
  assert.equal(data.vtube.available, true);
  assert.equal(data.vtube.path, `vtube.json`);
});

test('Studio pairs the model with root artwork', async t => {
  const f = await fixture(t);
  const step = '.';
  const document = 'character.kra';
  await Promise.all([
    f.put(document, 'facial source artwork'),
    f.put(`deformers.json`, JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] })),
    f.put(`parameters.json`, JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] })),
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

test('mask and maps coexist only for the same assembled version', async t => {
  const f = await fixture(t);
  for (const path of [studioArtifacts.normal, studioArtifacts.depth, shadowArtifacts.maskDocument, shadowArtifacts.maskColor, shadowArtifacts.bindings]) await f.put(path);
  await lightingRun(f);
  const data = await (await f.get({ preview: 'mixed' })).json() as any;
  assert.equal(data.previewMode, 'mixed');
  assert.equal(data.files.document.path, 'character.kra');
  assert.equal(data.files.normal.available, true);
  assert.equal(data.files.bindings.path, 'shadows.json');
  await lightingRun(f, 'next');
  assert.equal((await f.get({ preview: 'mixed' })).status, 400);
  const stale = await (await f.get()).json() as any;
  assert.equal(stale.mapsStale, true);
  assert.equal(stale.files.normal.available, false);
});

test('current work in lighting is not an accepted pair before the publishing step finishes', async t => {
  const f = await fixture(t);
  for (const path of [studioArtifacts.normal, studioArtifacts.depth, shadowArtifacts.maskDocument, shadowArtifacts.maskColor, shadowArtifacts.bindings]) await f.put(path);
  await lightingRun(f, 'assembly', 'running');
  const first = await (await f.get()).json() as any;
  assert.equal(first.files.normal.available, false);
  assert.equal(first.previewMode, 'mask');
  await lightingRun(f);
  assert.equal((await f.get({ preview: 'mixed' })).status, 200);
});

test('An imported task folder outside the run directory opens; only studio outputs are readable', async t => {
  const f = await fixture(t), folder = join(f.root, 'elsewhere', 'imported');
  await mkdir(join(folder, 'character-assembly/step01'), { recursive: true });
  await writeFile(join(folder, 'run.json'), JSON.stringify({ version: 2, sections: {}, jobs: 1, status: 'completed', from: 'part-layering', to: 'shadow' }));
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
  const step = '.';
  const source = 'animations/eye-sparkle.motion3.json';
  const manifest = { version: 1, kind: 'motions', motions: [{ id: 'sparkle', source, role: 'idle' }] };
  await f.put(kraTaskPaths.characterNineAxis);
  await f.put('deformers.json', JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await f.put('parameters.json', JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }));
  const get = async () => (await f.get({ rigStep: step })).json();
  assert.equal((await get()).motions.available, false);
  await f.put('motions.json', JSON.stringify(manifest));
  await f.put(source, '{}');
  const project = await get();
  assert.equal(project.motions.available, true);
  assert.equal(project.motions.path, 'motions.json');
  assert.ok(project.rig.version.includes(source));
  const artifact = (path: string) => fetch(f.base + '/studio-artifact?' + new URLSearchParams({ folder: f.project, path }));
  assert.deepEqual(await (await artifact(project.motions.path)).json(), manifest);
  assert.deepEqual(await (await artifact(source)).json(), {});
  await f.put(source, '{"Version":3}');
  assert.notEqual((await get()).rig.version, project.rig.version);
  for (const path of ['animations/other.json', 'animations/nested/other.motion3.json',
    'private/../animations/other.motion3.json']) {
    await f.put(path, '{}');
    assert.equal((await artifact(path)).ok, false, path);
  }
});
