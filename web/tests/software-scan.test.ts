import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createSoftwareScan, defaultPlan, scan, softwareName, type ScanPlan, type Software } from '../software-scan.ts';

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) { assert.ok(Date.now() < deadline, 'scan did not finish within five seconds'); await delay(20); }
}
const filename = (software: Software) => software + (process.platform === 'win32' ? '.exe' : '');
async function binary(directory: string, name: string) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, name); await writeFile(path, ''); await chmod(path, 0o755); return path;
}

test('Krita names and default locations cover Windows, macOS and Linux', () => {
  assert.equal(softwareName('krita', 'KRITA.EXE', 'win32'), true);
  assert.equal(softwareName('krita', 'krita', 'win32'), false);
  assert.equal(softwareName('krita', 'krita', 'linux'), true);
  assert.equal(softwareName('krita', 'krita.exe', 'darwin'), false);
  assert.equal(softwareName('krita', 'krita-helper'), false);
  assert.equal(softwareName('krita', 'krita-5.2.AppImage', 'linux'), true);
  const windows = defaultPlan('krita', { platform: 'win32', home: 'C:\\Users\\Artist', env: { Path: 'D:\\Tools;C:\\bin', SystemDrive: 'C:' } });
  assert.deepEqual(windows.known.slice(0, 2), ['D:\\Tools', 'C:\\bin']);
  assert.ok(windows.known.includes('C:\\Program Files\\Krita (x64)\\bin'));
  assert.ok(windows.roots.includes('D:\\'));
  const mac = defaultPlan('krita', { platform: 'darwin', home: '/Users/artist', env: {} });
  assert.ok(mac.known.includes('/opt/homebrew/bin')); assert.ok(mac.known.includes('/usr/local/bin'));
  assert.ok(mac.known.includes('/Applications/krita.app/Contents/MacOS'));
  const linux = defaultPlan('krita', { platform: 'linux', home: '/home/artist', env: { PATH: '/custom/bin:/usr/bin' } });
  assert.equal(linux.known[0], '/custom/bin'); assert.equal(linux.known.filter(path => path === '/usr/bin').length, 1);
  assert.ok(linux.known.includes('/home/artist/.local/bin')); assert.deepEqual(linux.roots, ['/']);
});

test('the Krita walker keeps known-first results, permissions, symlink deduplication and AppImages', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-')));
  const outside = await mkdtemp(join(tmpdir(), 'software-scan-outside-'));
  try {
    const known = join(base, 'bin'), deep = join(base, 'a', 'b'), hidden = join(base, '.cache'), excluded = join(base, 'node_modules');
    const expected = [await binary(known, filename('krita')), await binary(deep, filename('krita'))];
    await binary(hidden, filename('krita')); await binary(excluded, filename('krita'));
    if (process.platform !== 'win32') {
      const blocked = await binary(join(base, 'a'), filename('krita')); await chmod(blocked, 0o644);
      expected.push(await binary(deep, 'krita-5.2.appimage'));
      await mkdir(join(base, 'alias')); await symlink(expected[0]!, join(base, 'alias', 'krita'));
      await symlink(base, join(deep, 'loop'), 'dir');
      await binary(outside, 'krita'); await symlink(outside, join(base, 'external'), 'dir');
    }
    const found: string[] = [];
    const final = await scan('krita', { known: [known, known], roots: [base], depth: 5 }, message => { if ('found' in message) found.push(message.found); });
    assert.equal(found[0], expected[0]); assert.deepEqual(new Set(found), new Set(expected)); assert.equal(found.length, expected.length);
    assert.ok('scanned' in final && final.scanned > 0 && final.current === '');
  } finally { await rm(base, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('real Krita scan children support repeated start, stop and restart', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'software-scan-child-')));
  const plan: ScanPlan = { known: [base], roots: [base], depth: 3 };
  const krita = createSoftwareScan('krita', () => plan);
  try {
    const kritaPath = await binary(base, filename('krita'));
    const first = krita.start(); assert.equal(krita.start(), first);
    krita.stop(); await waitFor(() => !krita.state().running);
    assert.equal(krita.state().error, undefined); assert.ok(krita.state().finishedAt); assert.equal(krita.state().stopped, true);
    krita.start(); await waitFor(() => !krita.state().running);
    assert.deepEqual(krita.state().found, [kritaPath]);
    assert.equal(krita.state().stopped, undefined);
    assert.ok(krita.state().scanned > 0); assert.equal(krita.state().current, '');
    await rm(kritaPath); krita.start(); await waitFor(() => !krita.state().running);
    assert.deepEqual(krita.state().found, []);
    assert.equal(krita.state().error, undefined);
  } finally {
    krita.stop(); await waitFor(() => !krita.state().running);
    await rm(base, { recursive: true, force: true });
  }
});
