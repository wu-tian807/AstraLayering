import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { checkFFmpeg, ensureFFmpeg, ffmpegCandidates, ffmpegEnvironment, ffmpegReleases, type FFmpegAsset } from '../ffmpeg.ts';
import { agentShellEnvironment } from '../agents/shell-environment.ts';
import type { PreparationProgress } from '../preparation-progress.ts';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('Windows FFmpeg lookup preserves custom paths and finds .exe with case-insensitive Path', () => {
  assert.deepEqual(ffmpegCandidates({ ASTRA_STUDIO_FFMPEG: 'C:\\Tools With Spaces\\ffmpeg.exe', Path: 'D:\\bin' }, 'win32'), ['C:\\Tools With Spaces\\ffmpeg.exe']);
  assert.deepEqual(ffmpegCandidates({ ASTRA_STUDIO_FFMPEG: 'C:/Tools With Spaces/ffmpeg.exe' }, 'win32'), ['C:/Tools With Spaces/ffmpeg.exe']);
  assert.deepEqual(ffmpegCandidates({ Path: 'C:\\bin;D:\\media' }, 'win32'), ['C:\\bin\\ffmpeg.exe', 'D:\\media\\ffmpeg.exe']);
});

test('selected FFmpeg executes with spaces in its path; child tools inherit the path without changing the host', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra ffmpeg '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'ffmpeg');
  await writeFile(executable, '#!/usr/bin/env node\nconsole.log(process.argv.includes("-version") ? "ffmpeg version fixture-1" : process.env.ASTRA_STUDIO_FFMPEG);\n');
  await chmod(executable, 0o755);
  const checked = await checkFFmpeg(executable);
  assert.deepEqual(checked, { executable, version: 'ffmpeg version fixture-1' });
  const originalPath = process.env.PATH;
  const env = ffmpegEnvironment(executable);
  assert.equal(env.PATH.split(delimiter)[0], root);
  assert.equal(env.ASTRA_STUDIO_FFMPEG, executable);
  const result = await promisify(execFile)('ffmpeg', ['--probe'], { env });
  assert.equal(result.stdout.trim(), executable);
  assert.equal(process.env.PATH, originalPath);
  await assert.rejects(checkFFmpeg(root), Error);
  await assert.rejects(checkFFmpeg(process.execPath), Error);
});

test('agentShellEnvironment injects managed Python, FFmpeg and Git uniformly without mutating base env', async () => {
  const base = { PATH: '/usr/bin', FOO: 'bar' };
  const env = await agentShellEnvironment(base, {
    python: async () => '/managed/python/bin/python3',
    ffmpeg: async () => '/managed/ffmpeg/ffmpeg',
    git: async () => ({ executable: '/managed/git/bin/git', env: { GIT_EXEC_PATH: '/managed/git/libexec' } }),
  });
  assert.equal(base.PATH, '/usr/bin');
  assert.equal(env.ASTRA_STUDIO_FFMPEG, '/managed/ffmpeg/ffmpeg');
  assert.equal(env.GIT_EXEC_PATH, '/managed/git/libexec');
  assert.deepEqual(env.PATH.split(delimiter), ['/managed/python/bin', '/managed/ffmpeg', '/managed/git/bin', '/usr/bin']);
});

test('pinned LGPL FFmpeg release manifest covers all five platforms with valid digests', () => {
  for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64'] as const) {
    const asset = ffmpegReleases[platform];
    assert.ok(asset, `missing release for ${platform}`);
    assert.equal(asset.binary, platform === 'win32-x64' ? 'ffmpeg.exe' : 'ffmpeg');
    assert.match(asset.url, /^https:\/\/github\.com\/gunnaringe\/ffmpeg-lgpl\/releases\/download\/9\.0\.2-3\//);
    assert.ok(!asset.url.includes('/latest/'), 'release URL must be pinned, never /latest/');
    assert.match(asset.digest, /^[a-f0-9]{64}$/);
    assert.ok(asset.bytes > 10_000_000);
    assert.ok(asset.license);
    assert.match(asset.license.digest, /^[a-f0-9]{64}$/);
  }
});

test('managed FFmpeg accepts the pinned binary without ready.json and re-probes changed files', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ffmpeg-probe-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const platform = 'darwin-arm64';
  const directory = join(root, platform);
  const binary = join(directory, 'ffmpeg');
  let downloads = 0, probes = 0;
  const probe = async (path: string) => { probes++; return checkFFmpeg(path); };
  const script = Buffer.from('#!/usr/bin/env node\nconsole.log("ffmpeg version 9.0.2-preinstalled");\n');
  const asset = { ...ffmpegReleases[platform], bytes: script.length, digest: sha256(script) };
  const services = {
    root, platform, probe, asset,
    download: async () => { downloads++; throw new Error('must not download when already installed'); },
  };

  // Missing binary is rejected in installedOnly mode.
  await assert.rejects(ensureFFmpeg({ installedOnly: true }, services), Error);
  assert.equal(downloads, 0);

  // Pre-installed working binary with NO ready.json is accepted immediately.
  await mkdir(directory, { recursive: true });
  await writeFile(binary, script, { mode: 0o755 });
  assert.equal(await ensureFFmpeg({ installedOnly: true }, services), binary);
  assert.equal(await ensureFFmpeg({}, services), binary);
  assert.equal(probes, 1, 'second check on unchanged file reuses memoized probe');
  assert.equal(downloads, 0);
  assert.deepEqual(await readdir(directory), ['ffmpeg']);

  // Updating mtime invalidates the memo cache and re-probes.
  const future = new Date(Date.now() + 5000);
  await utimes(binary, future, future);
  assert.equal(await ensureFFmpeg({ installedOnly: true }, services), binary);
  assert.equal(probes, 2);

  // Even matching bytes must execute successfully.
  await chmod(binary, 0o644);
  const later = new Date(Date.now() + 10000);
  await utimes(binary, later, later);
  await assert.rejects(ensureFFmpeg({ installedOnly: true }, services), Error);
  assert.equal(probes, 3);
});

test('a stale FFmpeg of the same size is replaced even when its version probe would succeed', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ffmpeg-stale-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const platform = 'test', binary = join(root, platform, 'ffmpeg');
  const stale = Buffer.from('4.4.0'), pinned = Buffer.from('9.0.2');
  const asset = { file: 'ffmpeg', binary: 'ffmpeg', url: 'https://example.invalid/ffmpeg', bytes: pinned.length, digest: sha256(pinned) };
  let downloads = 0;
  const services = {
    root, platform, asset,
    download: async () => { downloads++; return pinned; },
    probe: async (executable: string) => ({ executable, version: 'ffmpeg version ' + await readFile(executable, 'utf8') }),
  };
  await mkdir(dirname(binary));
  await writeFile(binary, stale);
  await assert.rejects(ensureFFmpeg({ installedOnly: true }, services));
  assert.equal(downloads, 0);
  assert.deepEqual(await readFile(binary), stale);
  assert.equal(await ensureFFmpeg({}, services), binary);
  assert.deepEqual(await readFile(binary), pinned);
  assert.equal(downloads, 1);
});

test('atomic install verifies SHA-256, cleans up on failure, probes staged binary, and serializes concurrent callers', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ffmpeg-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const goodScript = Buffer.from('#!/usr/bin/env node\nconsole.log("ffmpeg version 9.0.2-managed");\n');
  const badScript = Buffer.from('#!/usr/bin/env node\nconsole.log("not-ffmpeg");\n');
  const licenseBytes = Buffer.from('GNU Lesser General Public License v2.1');
  const goodAsset: FFmpegAsset = {
    file: 'ffmpeg-test', binary: 'ffmpeg',
    url: 'https://example.invalid/ffmpeg-test', bytes: goodScript.length, digest: sha256(goodScript),
    license: { file: 'LICENSES.txt', url: 'https://example.invalid/LICENSES.txt', bytes: licenseBytes.length, digest: sha256(licenseBytes) },
  };
  const badProbeAsset: FFmpegAsset = {
    file: 'ffmpeg-bad', binary: 'ffmpeg',
    url: 'https://example.invalid/ffmpeg-bad', bytes: badScript.length, digest: sha256(badScript),
  };

  // 1. Corrupted download (SHA-256 mismatch) fails cleanly with zero leftover files.
  const events: PreparationProgress[] = [];
  const report = (event: PreparationProgress) => events.push(event);
  await assert.rejects(ensureFFmpeg({ report }, {
    root, platform: 'darwin-arm64', asset: goodAsset,
    download: async () => goodScript.subarray(1),
  }), /SHA-256/);
  assert.equal(events.at(-1)?.tool, 'ffmpeg');
  assert.equal(events.at(-1)?.state, 'failed');
  assert.deepEqual(await readdir(root), []);

  // 2. Binary matching SHA-256 that fails `ffmpeg -version` probe is never swapped into place.
  events.length = 0;
  await assert.rejects(ensureFFmpeg({ report }, {
    root, platform: 'darwin-arm64', asset: badProbeAsset,
    download: async () => badScript,
  }), Error);
  assert.equal(events.at(-1)?.state, 'failed');
  assert.deepEqual(await readdir(root), []);

  // 3. Concurrent installs wait on proper-lockfile, download once, and atomically publish binary + license.
  events.length = 0;
  let binaryDownloads = 0, licenseDownloads = 0;
  const download = async (url: string) => {
    await delay(80);
    if (url.endsWith('LICENSES.txt')) { licenseDownloads++; return licenseBytes; }
    binaryDownloads++;
    return goodScript;
  };
  const [first, second] = await Promise.all([
    ensureFFmpeg({ report }, { root, platform: 'darwin-arm64', asset: goodAsset, download }),
    ensureFFmpeg({ report }, { root, platform: 'darwin-arm64', asset: goodAsset, download }),
  ]);
  assert.equal(first, second);
  assert.equal(binaryDownloads, 1);
  assert.equal(licenseDownloads, 1);
  assert.equal(await readFile(first, 'utf8'), goodScript.toString('utf8'));
  assert.deepEqual((await readdir(dirname(first))).sort(), ['LICENSES.txt', 'ffmpeg']);
  assert.deepEqual(await readdir(root), ['darwin-arm64']);
  assert.ok(events.some(event => event.tool === 'ffmpeg' && event.state === 'completed'));
  assert.equal(await ensureFFmpeg({ installedOnly: true }, { root, platform: 'darwin-arm64', asset: goodAsset }), first);
});

test('atomic install retries transient EPERM/EBUSY rename failures (Windows AV locks)', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'ffmpeg-rename-retry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = Buffer.from('#!/usr/bin/env node\nconsole.log("ffmpeg version 9.0.2-retry");\n');
  const asset: FFmpegAsset = {
    file: 'ffmpeg-test', binary: 'ffmpeg',
    url: 'https://example.invalid/ffmpeg-test', bytes: script.length, digest: sha256(script),
  };
  let attempts = 0;
  const executable = await ensureFFmpeg({}, {
    root, platform: 'darwin-arm64', asset,
    download: async () => script,
    replace: async (from, to) => {
      if (++attempts < 3) throw Object.assign(new Error('busy'), { code: attempts === 1 ? 'EBUSY' : 'EPERM' });
      await rename(from, to);
    },
  });
  assert.equal(attempts, 3);
  assert.equal(await readFile(executable, 'utf8'), script.toString('utf8'));
});
