import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { coreCandidates, steamLibraries } from '../cubism-core.ts';
import { createCoreLocator } from '../moc3.ts';
import { defaultPlan, knownCores, scan } from '../software-scan.ts';
import { postTask, startWorkbench } from './workbench-server.ts';

async function collect(paths: AsyncIterable<string>) {
  const result = [];
  for await (const path of paths) result.push(path);
  return result;
}

async function temp(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-core-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function put(path: string, content = 'fixture') {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

test('Steam lookup handles escaped Windows drives, secondary libraries, app IDs and macOS Library exclusions', async t => {
  assert.deepEqual(steamLibraries(String.raw`"path" "D:\\SteamLibrary"
    "2" "Z:\\my games"
    "1325860" "1234"`, 'win32'), ['D:\\SteamLibrary', 'Z:\\my games']);
  const home = await temp(t);
  const steam = join(home, 'Library/Application Support/Steam/steamapps');
  const extra = join(home, 'Library/Other Steam');
  const options = { platform: 'darwin' as const, home, env: {}, probes: { spotlight: async () => {
    assert.fail('Steam hit must short-circuit native search');
  } } };
  const plan = defaultPlan('cubism-core', options);
  // macOS paths in this fixture use the host filesystem for I/O.
  if (process.platform === 'win32') return;
  assert.ok(plan.known.includes(join(steam, 'common/VTube Studio')));
  await put(join(steam, 'libraryfolders.vdf'), '"path" "' + extra + '"');
  await put(join(extra, 'steamapps/appmanifest_1325860.acf'), '"installdir" "VTS Beta"');
  const app = join(extra, 'steamapps/common/VTS Beta/VTubeStudio.app');
  const file = await put(join(app, 'Contents/PlugIns/Live2DCubismCore.bundle'));
  const result = await knownCores(plan, options).next();
  assert.equal(result.value, file);
  assert.deepEqual(await collect(coreCandidates(app, 'darwin')), [file]);
  const found: string[] = [];
  await scan('cubism-core', { roots: [home], known: [app], depth: 9 }, m => {
    if ('found' in m) found.push(m.found);
  }, options);
  assert.deepEqual(found, [file]);
});

test('explicit scan enters only matching macOS apps and can resolve packaged editor, VTS and SDK libraries', async t => {
  const root = await temp(t);
  const core = 'Contents/Frameworks/Live2DCubismCore.bundle/Contents/MacOS/Live2DCubismCore';
  const editor = await put(join(root, 'Live2D Cubism 5.3.app', core));
  await put(join(root, 'Unrelated.app', core));
  const vts = await put(join(root, 'VTubeStudio.app/Contents/PlugIns/Live2DCubismCore.bundle'));
  const found: string[] = [];
  await scan('cubism-core', { known: [], roots: [root], depth: 1 }, m => {
    if ('found' in m) found.push(m.found);
  }, { platform: 'darwin' });
  assert.deepEqual(found.sort(), [editor, vts].sort());
  const sdk = join(root, 'NativeSDK');
  const dll = await put(join(sdk, 'Core/dll/windows/x86_64/Live2DCubismCore.dll'));
  const plugin = await put(join(root, 'VTube Studio_Data/Plugins/x86_64/Live2DCubismCore.dll'));
  assert.deepEqual(await collect(coreCandidates(sdk, 'win32')), [dll]);
  assert.deepEqual(await collect(coreCandidates(root, 'win32')), [plugin]);
  const plan = { known: [], roots: [], depth: 0, native: true };
  if (process.platform !== 'win32') {
    const options = { platform: 'darwin' as const, home: root, probes: { spotlight: async () => [join(root, 'Live2D Cubism 5.3.app')] } };
    assert.deepEqual(await collect(knownCores(plan, options)), [editor]);
  }
});

test('Core lookup caches verified files, recovers stale paths, and applies a manual selection without restart', async t => {
  const root = await temp(t), dir = join(root, 'runs'), settingsPath = join(root, 'settings.json');
  const name = process.platform === 'win32' ? 'Live2DCubismCore.dll' :
    process.platform === 'darwin' ? 'Live2DCubismCore.bundle' : 'libLive2DCubismCore.so';
  const old = await put(join(root, 'old', name));
  const fresh = await put(join(root, 'fresh', name));
  const manual = await put(join(root, 'manual', 'Core/dll', name));
  const invalid = await put(join(root, 'invalid', name));
  let searches = 0, checks = 0;
  const coreLocator = createCoreLocator(async path => { checks++; return path !== invalid; }, async function* () {
    searches++;
    yield invalid;
    yield old;
    yield fresh;
  });
  await writeFile(settingsPath, JSON.stringify({ directory: dir, krita: 'existing' }));
  const { url } = await startWorkbench(t, { defaultDir: dir, settingsPath, coreLocator });
  const post = postTask(url, dir);
  const locate = () => post('studio/moc3/locate', {});
  const settings = async () => JSON.parse(await readFile(settingsPath, 'utf8'));
  assert.equal((await locate()).value.available, true);
  assert.equal((await settings()).cubismCore, old);
  assert.equal((await locate()).value.available, true);
  assert.equal(searches, 1);
  assert.equal(checks, 2);
  await rm(old);
  await locate();
  assert.equal((await settings()).cubismCore, fresh);
  assert.equal((await post('settings', { directory: dir, cubismCore: invalid })).status, 400);
  assert.equal((await settings()).cubismCore, fresh);
  assert.equal((await post('settings', { directory: dir, cubismCore: join(root, 'manual') })).status, 200);
  assert.equal((await settings()).cubismCore, manual);
  assert.equal((await settings()).krita, 'existing');
  assert.equal((await locate()).value.available, true);
  assert.equal(searches, 2);
  assert.equal((await post('settings', { directory: dir, cubismCore: '' })).status, 200);
  assert.equal((await settings()).cubismCore, undefined);
});
