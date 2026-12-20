import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { chromium, type LaunchOptions } from 'playwright';
import { chromiumBinary, ensureChromium, launchPreviewBrowser, playwrightVersion } from '../chromium.ts';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra chromium '));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function install(staging: string) {
  const payload = join(staging, 'chromium_headless_shell-123', 'chrome-headless-shell-platform');
  await mkdir(payload, { recursive: true });
  await writeFile(join(payload, chromiumBinary()), 'shell');
  await writeFile(join(payload, 'icudtl.dat'), 'data');
  await writeFile(join(staging, '.links'), 'builder');
}

test('Full keeps only shell resources and refuses to substitute a cache hit for a missing bundle', async t => {
  const root = await fixture(t);
  const executable = await ensureChromium({ root, install });
  const platform = process.platform + '-' + process.arch;
  assert.equal(executable, join(root, platform, playwrightVersion, chromiumBinary()));
  assert.deepEqual(await readdir(join(root, platform)), [playwrightVersion]);
  const launch = t.mock.method(chromium, 'launch', async (options: LaunchOptions) => options.executablePath);
  const services = { root, install: async () => assert.fail('unexpected download') };
  assert.equal(await launchPreviewBrowser({}, services), executable);
  await rm(executable);
  await assert.rejects(launchPreviewBrowser({ bundledOnly: true }, services), /Chromium/);
  assert.equal(launch.mock.callCount(), 1);
});

test('reuse a matching Playwright cache and propagate unrelated startup errors', async t => {
  const root = await fixture(t);
  const services = { root, install: async () => assert.fail('unexpected download') };
  const launch = t.mock.method(chromium, 'launch', async ({ executablePath }: LaunchOptions) => {
    assert.equal(executablePath, undefined);
  });
  await launchPreviewBrowser({}, services);
  launch.mock.mockImplementation(() => { throw new Error('missing host library'); });
  await assert.rejects(launchPreviewBrowser({}, services), /host library/);
  assert.deepEqual(await readdir(root), []);
});

test('concurrent cache misses install once in project data and reuse the result on the next launch', async t => {
  const root = await fixture(t);
  const services = { root, install: t.mock.fn(install) };
  let misses = 0;
  t.mock.method(chromium, 'launch', async ({ args, executablePath }: LaunchOptions) => {
    assert.deepEqual(args, ['--preview']);
    if (!executablePath) {
      misses++;
      throw new Error("Executable doesn't exist at missing");
    }
    assert.ok(executablePath.startsWith(root));
  });
  const launch = () => launchPreviewBrowser({ args: ['--preview'] }, services);
  await Promise.all([launch(), launch()]);
  const before = misses;
  await launch();
  assert.equal(misses, before);
  assert.equal(services.install.mock.callCount(), 1);
});

test('an incomplete download is removed and can be retried', async t => {
  const root = await fixture(t);
  await assert.rejects(ensureChromium({ root, install: async () => {} }), /Chromium/);
  assert.deepEqual(await readdir(join(root, process.platform + '-' + process.arch)), []);
  await ensureChromium({ root, install });
});
