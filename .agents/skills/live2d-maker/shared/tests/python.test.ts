import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { gzipSync } from 'node:zlib';
import { runCliTask } from '../agents/cli.ts';
import { parseAgentModel } from '../agents/models.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { createFunctionToolSession } from '../codex/tool-agent.ts';
import { SectionKrita } from '../krita/section-krita.ts';
import type { PreparationProgress } from '../preparation-progress.ts';
import {
  ensurePython,
  extractTarGz,
  installedManagedPython,
  managedPythonEnvironment,
  managedPythonExecutable,
  pythonPackages,
  pythonRelease,
  pythonReleases,
  pythonVersion,
} from '../python.ts';
import { fakeModelCatalog } from './fake-codex.ts';

type TarEntry = {
  name: string;
  type?: '0' | '1' | '2' | '5';
  content?: string | Uint8Array;
  linkname?: string;
  mode?: number;
  pax?: Record<string, string>;
  gnuLongName?: string;
};

function tarHeader(fields: {
  name: string;
  mode: number;
  size: number;
  type: string;
  linkname?: string;
}): Buffer {
  const block = Buffer.alloc(512, 0);
  block.write(fields.name.slice(0, 100), 0, 100, 'utf8');
  block.write(fields.mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  block.write('0000000\0', 108, 8, 'ascii');
  block.write('0000000\0', 116, 8, 'ascii');
  block.write(fields.size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  block.write('00000000000\0', 136, 12, 'ascii');
  block.fill(0x20, 148, 156);
  block.write(fields.type, 156, 1, 'ascii');
  if (fields.linkname) block.write(fields.linkname.slice(0, 100), 157, 100, 'utf8');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i++) checksum += block[i]!;
  block.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return block;
}

function padTarPayload(payload: Buffer): Buffer {
  const remainder = payload.length % 512;
  return remainder === 0 ? payload : Buffer.concat([payload, Buffer.alloc(512 - remainder, 0)]);
}

function buildPaxPayload(records: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(records)) {
    const body = Buffer.from(` ${key}=${value}\n`, 'utf8');
    let length = body.length + 1;
    while (String(length).length + body.length !== length) {
      length = String(length).length + body.length;
    }
    parts.push(Buffer.from(`${length}`, 'ascii'), body);
  }
  return Buffer.concat(parts);
}

function buildTarGz(entries: readonly TarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    if (entry.pax) {
      const paxPayload = buildPaxPayload(entry.pax);
      chunks.push(tarHeader({ name: 'PaxHeader', mode: 0o644, size: paxPayload.length, type: 'x' }));
      chunks.push(padTarPayload(paxPayload));
    }
    if (entry.gnuLongName) {
      const longPayload = Buffer.from(entry.gnuLongName + '\0', 'utf8');
      chunks.push(tarHeader({ name: '././@LongLink', mode: 0o644, size: longPayload.length, type: 'L' }));
      chunks.push(padTarPayload(longPayload));
    }
    const payload = entry.content === undefined
      ? Buffer.alloc(0)
      : typeof entry.content === 'string'
        ? Buffer.from(entry.content, 'utf8')
        : Buffer.from(entry.content);
    chunks.push(tarHeader({
      name: entry.name,
      mode: entry.mode ?? (entry.type === '5' ? 0o755 : 0o644),
      size: payload.length,
      type: entry.type ?? '0',
      linkname: entry.linkname,
    }));
    if (payload.length) chunks.push(padTarPayload(payload));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

async function tempRoot(t: TestContext, prefix = 'managed-python-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('python release catalog covers all 5 platforms with verified SHA-256 metadata and pinned packages', () => {
  assert.deepEqual(Object.keys(pythonReleases).sort(), [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
    'win32-x64',
  ]);
  for (const [platform, asset] of Object.entries(pythonReleases)) {
    assert.match(asset.digest, /^[a-f0-9]{64}$/, platform);
    assert.ok(asset.bytes > 10_000_000, platform);
    assert.ok(asset.url.includes(`/releases/download/${pythonRelease}/`), platform);
    assert.ok(asset.url.includes(encodeURIComponent(`cpython-${pythonVersion}+${pythonRelease}-${asset.target}-install_only_stripped.tar.gz`)), platform);
  }
  assert.ok(pythonPackages.some(pkg => /^pillow==\d+\.\d+\.\d+$/.test(pkg)));
  assert.ok(pythonPackages.some(pkg => /^numpy==\d+\.\d+\.\d+$/.test(pkg)));
  assert.match(managedPythonExecutable({ root: '/tmp/py', platform: 'win32-x64' }), /win32-x64[\\/]python\.exe$/);
  assert.match(managedPythonExecutable({ root: '/tmp/py', platform: 'darwin-arm64' }), /darwin-arm64[\\/]bin[\\/]python3$/);
});

test('extractTarGz handles PAX headers, GNU long names, symlinks, hardlinks, modes, and rejects traversal', async t => {
  const root = await tempRoot(t, 'python-tar-');
  const dest = join(root, 'extracted');
  const longDir = 'lib/python3.12/' + 'nested-directory-segment/'.repeat(5);
  const archive = buildTarGz([
    { name: 'python/', type: '5' },
    { name: 'python/bin/', type: '5' },
    { name: 'python/bin/python3.12', content: '#!/bin/sh\necho ok\n', mode: 0o755 },
    { name: 'python/bin/python3', type: '2', linkname: 'python3.12' },
    { name: 'python/bin/hardlinked', type: '1', linkname: 'python/bin/python3.12' },
    { name: 'truncated', pax: { path: `python/${longDir}pax-中文.txt` }, content: 'pax-content' },
    { name: 'truncated-gnu', gnuLongName: `python/${longDir}gnu-long.txt`, content: 'gnu-content' },
    { name: 'truncated-pax-gnu', pax: { size: '600' }, gnuLongName: `python/${longDir}pax-size-then-gnu-long.txt`, content: 'z'.repeat(600) },
  ]);
  await extractTarGz(archive, dest, { stripTopDirectory: 'python', platform: process.platform });
  assert.equal(await readFile(join(dest, 'bin', 'python3.12'), 'utf8'), '#!/bin/sh\necho ok\n');
  assert.equal(await readFile(join(dest, 'bin', 'hardlinked'), 'utf8'), '#!/bin/sh\necho ok\n');
  assert.equal(await readFile(join(dest, ...longDir.split('/').filter(Boolean), 'pax-中文.txt'), 'utf8'), 'pax-content');
  assert.equal(await readFile(join(dest, ...longDir.split('/').filter(Boolean), 'gnu-long.txt'), 'utf8'), 'gnu-content');
  assert.equal(await readFile(join(dest, ...longDir.split('/').filter(Boolean), 'pax-size-then-gnu-long.txt'), 'utf8'), 'z'.repeat(600));
  if (process.platform !== 'win32') {
    assert.equal(await readlink(join(dest, 'bin', 'python3')), 'python3.12');
    assert.ok(((await stat(join(dest, 'bin', 'python3.12'))).mode & 0o111) !== 0);
  }

  for (const bad of [
    [{ name: 'python/../escape.txt', content: 'bad' }],
    [{ name: '/etc/passwd', content: 'bad' }],
    [{ name: 'python/bin/evil', type: '2' as const, linkname: '../../outside' }],
  ]) {
    await assert.rejects(extractTarGz(buildTarGz(bad), join(root, 'bad'), { stripTopDirectory: 'python' }), Error);
  }

  // Chained symlinks on Windows resolve cleanly regardless of archive entry order.
  const winChained = buildTarGz([
    { name: 'python/bin/python', type: '2', linkname: 'python3' },
    { name: 'python/bin/python3', type: '2', linkname: 'python3.12' },
    { name: 'python/bin/python3.12', content: 'real-python-payload' },
  ]);
  const winDest = join(root, 'win-chained');
  await extractTarGz(winChained, winDest, { stripTopDirectory: 'python', platform: 'win32' });
  assert.equal(await readFile(join(winDest, 'bin', 'python3.12'), 'utf8'), 'real-python-payload');
  assert.equal(await readFile(join(winDest, 'bin', 'python3'), 'utf8'), 'real-python-payload');
  assert.equal(await readFile(join(winDest, 'bin', 'python'), 'utf8'), 'real-python-payload');
});

test('probe readiness works without ready.json, memoizes per (executable, mtime), and re-probes on change', { skip: process.platform === 'win32' }, async t => {
  const root = await tempRoot(t, 'python-probe-');
  const binDir = join(root, 'darwin-arm64', 'bin');
  await mkdir(binDir, { recursive: true });
  const executable = join(binDir, 'python3');
  const alias = join(binDir, 'python');
  const callsLog = join(root, 'probe-calls.jsonl');

  const writeFakePython = async (version: [number, number], hasDeps: boolean) => {
    const script = `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({
  argv: process.argv.slice(2),
  pythonHome: process.env.PYTHONHOME ?? null,
  pythonPath: process.env.PYTHONPATH ?? null,
  pythonNoUserSite: process.env.PYTHONNOUSERSITE ?? null,
}) + '\\n');
const version = ${JSON.stringify(version)};
const ok = ${JSON.stringify(hasDeps)} && (version[0] > 3 || (version[0] === 3 && version[1] >= 12));
process.exit(ok ? 0 : 1);
`;
    await writeFile(executable, script, { mode: 0o755 });
    await writeFile(alias, script, { mode: 0o755 });
  };

  // Pre-installed Python 3.13 with PIL + numpy and NO ready.json is accepted!
  await writeFakePython([3, 13], true);
  let downloads = 0;
  const services = {
    root,
    platform: 'darwin-arm64',
    download: async () => { downloads++; throw new Error('should not download'); },
  };
  assert.equal(await installedManagedPython(services), executable);
  assert.equal(await ensurePython({ installedOnly: true }, services), executable);
  assert.equal(await ensurePython({}, services), executable);
  assert.equal(downloads, 0);
  // No ready.json exists or was created.
  await assert.rejects(stat(join(root, 'darwin-arm64', 'ready.json')), { code: 'ENOENT' });

  // Probe ran only once thanks to memoization, and received no PYTHONHOME/PYTHONPATH.
  const firstCalls = (await readFile(callsLog, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(firstCalls.length, 1);
  assert.equal(firstCalls[0].argv[0], '-c');
  assert.match(firstCalls[0].argv[1], /import sys, PIL, numpy; assert sys\.version_info >= \(3, 12\)/);
  assert.equal(firstCalls[0].pythonHome, null);
  assert.equal(firstCalls[0].pythonPath, null);
  assert.equal(firstCalls[0].pythonNoUserSite, '1');

  // A broken alias symlink is healed without re-downloading.
  await rm(alias, { force: true });
  await symlink('nonexistent-python-target', alias);
  assert.equal(await ensurePython({}, services), executable);
  assert.equal(downloads, 0);
  assert.equal(await readlink(alias), 'python3');
  assert.equal((await stat(alias)).isFile(), true);

  // Replace with Python 3.11 (bump mtime so filesystem timestamp changes) -> rejected!
  await writeFakePython([3, 11], true);
  const bump1 = new Date(Date.now() + 5_000);
  await utimes(executable, bump1, bump1);
  assert.equal(await installedManagedPython(services), undefined);
  await assert.rejects(ensurePython({ installedOnly: true }, services), Error);

  // Replace with Python 3.12 missing PIL/numpy -> rejected!
  await writeFakePython([3, 12], false);
  const bump2 = new Date(Date.now() + 10_000);
  await utimes(executable, bump2, bump2);
  assert.equal(await installedManagedPython(services), undefined);
  await assert.rejects(ensurePython({ installedOnly: true }, services), Error);

  const allCalls = (await readFile(callsLog, 'utf8')).trim().split('\n');
  assert.ok(allCalls.length >= 3);
});

test('atomic staging install handles hash/pip failure cleanup, concurrent locking, and command aliases', async t => {
  const root = await tempRoot(t, 'python-install-');
  const platform = process.platform === 'win32' ? 'win32-x64' : 'darwin-arm64';
  const release = pythonReleases[platform]!;
  const archive = buildTarGz(platform === 'win32-x64'
    ? [{ name: 'python/python.exe', content: 'fake-python-binary' }]
    : [
      { name: 'python/bin/python3.12', content: 'fake-python-binary', mode: 0o755 },
      { name: 'python/bin/python3', type: '2', linkname: 'python3.12' },
    ]);
  const asset = {
    ...release,
    bytes: archive.length,
    digest: createHash('sha256').update(archive).digest('hex'),
    url: 'https://example.invalid/python.tar.gz',
  };

  let downloads = 0;
  let pipRuns = 0;
  let corruptDownload = true;
  let failPip = false;
  const events: PreparationProgress[] = [];
  const installedMarkers = new Set<string>();
  const services = {
    root,
    platform,
    asset,
    download: async () => {
      downloads++;
      return corruptDownload ? Buffer.from(archive.subarray(1)) : archive;
    },
    run: async (executable: string, args: readonly string[]) => {
      pipRuns++;
      assert.deepEqual(args.slice(0, 6), ['-m', 'pip', 'install', '--no-input', '--disable-pip-version-check', '--only-binary=:all:']);
      assert.ok(args.includes(pythonPackages[0]));
      assert.ok(args.includes(pythonPackages[1]));
      if (failPip) throw new Error('simulated wheel download failure');
      // Mark the staging dir as having packages installed.
      await writeFile(join(dirname(executable), 'packages.ok'), 'pillow+numpy');
    },
    probe: async (executable: string) => {
      const marker = join(dirname(executable), 'packages.ok');
      const ok = await stat(marker).then(() => true, () => false);
      if (ok) installedMarkers.add(executable);
      return ok;
    },
  };

  // 1. Corrupted SHA-256 fails cleanly with no residue.
  await assert.rejects(ensurePython({ report: event => events.push(event) }, services), /SHA-256/);
  assert.equal(events.at(-1)?.state, 'failed');
  assert.deepEqual(await readdir(root), []);

  // 2. Failing pip install fails cleanly and removes staging .tmp directory.
  corruptDownload = false;
  failPip = true;
  await assert.rejects(ensurePython({ report: event => events.push(event) }, services), /simulated wheel/);
  assert.equal(events.at(-1)?.state, 'failed');
  assert.deepEqual(await readdir(root), []);

  // 3. Concurrent installs serialize on proper-lockfile and download/install once.
  failPip = false;
  downloads = 0;
  pipRuns = 0;
  const [first, second] = await Promise.all([
    ensurePython({ report: event => events.push(event) }, services),
    ensurePython({ report: event => events.push(event) }, services),
  ]);
  assert.equal(first, second);
  assert.equal(downloads, 1);
  assert.equal(pipRuns, 1);
  assert.deepEqual(await readdir(root), [platform]);
  assert.equal(first, join(root, platform, asset.binary));
  assert.equal(await readFile(first, 'utf8'), 'fake-python-binary');
  assert.equal(await readFile(join(root, platform, asset.alias), 'utf8'), 'fake-python-binary');
  if (platform !== 'win32-x64') assert.ok((await lstat(first)).isSymbolicLink());
  await assert.rejects(stat(join(root, platform, 'ready.json')), { code: 'ENOENT' });
  assert.equal(await ensurePython({ installedOnly: true }, services), first);

  // 4. Post-rename probe failure rejects rather than silently succeeding.
  const brokenRoot = await tempRoot(t, 'python-post-rename-fail-');
  const postEvents: PreparationProgress[] = [];
  await assert.rejects(ensurePython({ report: event => postEvents.push(event) }, {
    root: brokenRoot,
    platform,
    asset,
    download: async () => archive,
    run: async () => {},
    probe: async (exe: string) => exe.includes('.tmp'),
  }), /切换目录后未通过/);
  assert.equal(postEvents.at(-1)?.state, 'failed');
});

test('Windows install creates python.exe + python3.exe and managedPythonEnvironment merges Path cleanly without PYTHONHOME/PYTHONPATH', async t => {
  const root = await tempRoot(t, 'python-win-');
  const archive = buildTarGz([
    { name: 'python/python.exe', content: 'MZ-fake-python-exe' },
    { name: 'python/python312.dll', content: 'dll-bytes' },
  ]);
  const asset = {
    target: 'x86_64-pc-windows-msvc',
    binary: 'python.exe',
    alias: 'python3.exe',
    bytes: archive.length,
    digest: createHash('sha256').update(archive).digest('hex'),
    url: 'https://example.invalid/python-win.tar.gz',
  };
  const executable = await ensurePython({}, {
    root,
    platform: 'win32-x64',
    asset,
    download: async () => archive,
    run: async (exe: string) => { await writeFile(join(dirname(exe), 'wheels.ok'), 'ok'); },
    probe: async (exe: string) => stat(join(dirname(exe), 'wheels.ok')).then(() => true, () => false),
  });
  assert.equal(executable, join(root, 'win32-x64', 'python.exe'));
  assert.equal(await readFile(join(root, 'win32-x64', 'python.exe'), 'utf8'), 'MZ-fake-python-exe');
  assert.equal(await readFile(join(root, 'win32-x64', 'python3.exe'), 'utf8'), 'MZ-fake-python-exe');

  const winEnv = managedPythonEnvironment(
    'C:\\Astra\\data\\python\\win32-x64\\python.exe',
    {
      Path: 'C:\\Windows\\System32;c:\\astra\\data\\python\\win32-x64',
      PATH: 'C:\\Program Files\\Git\\cmd',
      PYTHONHOME: 'C:\\BadPython',
      PYTHONPATH: 'C:\\BadSite',
      pythonhome: 'C:\\BadLower',
      CUSTOM: 'keep',
    },
    'win32',
  );
  const pathKeys = Object.keys(winEnv).filter(key => /^path$/i.test(key));
  assert.deepEqual(pathKeys, ['PATH']);
  assert.equal(winEnv.PATH, 'C:\\Astra\\data\\python\\win32-x64;C:\\Windows\\System32;C:\\Program Files\\Git\\cmd');
  assert.equal(winEnv.PYTHONUTF8, '1');
  assert.equal(winEnv.PYTHONIOENCODING, 'utf-8');
  assert.equal(winEnv.PYTHONNOUSERSITE, '1');
  assert.equal(winEnv.PYTHONHOME, undefined);
  assert.equal(winEnv.PYTHONPATH, undefined);
  assert.equal('PYTHONHOME' in winEnv, false);
  assert.equal('PYTHONPATH' in winEnv, false);
  assert.equal('pythonhome' in winEnv, false);
  assert.equal(winEnv.CUSTOM, 'keep');

  const posixEnv = managedPythonEnvironment(
    '/opt/astra/data/python/darwin-arm64/bin/python3',
    { PATH: '/usr/bin:/opt/astra/data/python/darwin-arm64/bin', PYTHONHOME: '/old', PYTHONPATH: '/old/lib' },
    'darwin',
  );
  assert.equal(posixEnv.PATH, '/opt/astra/data/python/darwin-arm64/bin:/usr/bin');
  assert.equal(posixEnv.PYTHONUTF8, '1');
  assert.equal(posixEnv.PYTHONIOENCODING, 'utf-8');
  assert.equal(posixEnv.PYTHONNOUSERSITE, '1');
  assert.equal('PYTHONHOME' in posixEnv, false);
  assert.equal('PYTHONPATH' in posixEnv, false);
});

test('Codex, Claude and AGY shells receive managed Git and Python while Krita does not', { skip: process.platform === 'win32' }, async t => {
  const root = await tempRoot(t, 'python-agents-');
  const pythonDir = join(root, 'managed-py', 'bin');
  await mkdir(pythonDir, { recursive: true });
  const fakePython = join(pythonDir, 'python3');
  await writeFile(fakePython, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const gitRoot = join(root, 'portable Git');
  const gitBin = join(gitRoot, 'bin');
  await mkdir(gitBin, { recursive: true });
  await writeFile(join(gitBin, 'git'), '#!/bin/sh\nprintenv GIT_EXEC_PATH\n', { mode: 0o755 });
  const previousGit = process.env.ASTRA_TEST_GIT;
  process.env.ASTRA_TEST_GIT = gitRoot;
  t.after(() => {
    if (previousGit === undefined) delete process.env.ASTRA_TEST_GIT;
    else process.env.ASTRA_TEST_GIT = previousGit;
  });
  const previous = process.env.ASTRA_TEST_MANAGED_PYTHON;
  process.env.ASTRA_TEST_MANAGED_PYTHON = fakePython;
  t.after(() => {
    if (previous === undefined) delete process.env.ASTRA_TEST_MANAGED_PYTHON;
    else process.env.ASTRA_TEST_MANAGED_PYTHON = previous;
  });

  // 1. Codex app-server
  const codexEnvFile = join(root, 'codex-env.json');
  const fakeCodex = join(root, 'fake-codex.mjs');
  await writeFile(fakeCodex, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
if (process.argv[2] === 'debug' && process.argv[3] === 'models') {
  console.log(${JSON.stringify(JSON.stringify(fakeModelCatalog))});
  process.exit(0);
}
writeFileSync(${JSON.stringify(codexEnvFile)}, JSON.stringify({
  PATH: process.env.PATH,
  git: execFileSync('/bin/bash', ['-c', 'git --exec-path'], { encoding: 'utf8' }).trim(),
  PYTHONUTF8: process.env.PYTHONUTF8,
  PYTHONIOENCODING: process.env.PYTHONIOENCODING,
  PYTHONNOUSERSITE: process.env.PYTHONNOUSERSITE,
  PYTHONHOME: process.env.PYTHONHOME,
  PYTHONPATH: process.env.PYTHONPATH,
}));
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') console.log(JSON.stringify({ id: msg.id, result: {} }));
  if (msg.method === 'mcpServerStatus/list') console.log(JSON.stringify({ id: msg.id, result: {} }));
  else if (msg.method === 'thread/start') console.log(JSON.stringify({ id: msg.id, result: { thread: { id: 'thread-py' } } }));
  else if (msg.method === 'turn/start') {
    console.log(JSON.stringify({ id: msg.id, result: { turn: { id: 'turn-py' } } }));
    console.log(JSON.stringify({ method: 'item/completed', params: { threadId: 'thread-py', turnId: 'turn-py', item: { type: 'agentMessage', id: 'm1', text: 'ok' } } }));
    console.log(JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread-py', turn: { id: 'turn-py', status: 'completed' } } }));
  }
}
`, { mode: 0o755 });

  const codexCwd = join(root, '.run', 'case', 'part-layering');
  await mkdir(codexCwd, { recursive: true });
  const settings = loadWorkflowEnvironment({ PATH: '/usr/bin:/bin' }, root);
  const codexSession = createFunctionToolSession({
    environment: settings,
    codexPathOverride: fakeCodex,
    cwd: codexCwd,
    logDirectory: join(codexCwd, 'agents'),
  });
  try {
    const result = await codexSession.run({ name: 'codex-py', cwd: codexCwd, prompt: 'check python' });
    assert.equal(result.text, 'ok');
  } finally {
    await codexSession.close();
  }
  const codexEnv = JSON.parse(await readFile(codexEnvFile, 'utf8'));
  assert.equal(codexEnv.PATH.split(delimiter)[0], pythonDir);
  assert.equal(codexEnv.git, join(gitRoot, 'libexec/git-core'));
  assert.equal(codexEnv.PYTHONUTF8, '1');
  assert.equal(codexEnv.PYTHONIOENCODING, 'utf-8');
  assert.equal(codexEnv.PYTHONNOUSERSITE, '1');
  assert.equal(codexEnv.PYTHONHOME, undefined);
  assert.equal(codexEnv.PYTHONPATH, undefined);

  // 2. Claude CLI and AGV CLI
  const cliScript = join(root, 'fake-cli.mjs');
  await writeFile(cliScript, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
writeFileSync(join(process.cwd(), 'cli-env.json'), JSON.stringify({
  PATH: process.env.PATH,
  git: execFileSync('/bin/bash', ['-c', 'git --exec-path'], { encoding: 'utf8' }).trim(),
  PYTHONUTF8: process.env.PYTHONUTF8,
  PYTHONIOENCODING: process.env.PYTHONIOENCODING,
  PYTHONNOUSERSITE: process.env.PYTHONNOUSERSITE,
  PYTHONHOME: process.env.PYTHONHOME,
  PYTHONPATH: process.env.PYTHONPATH,
}));
const isAgv = process.argv.includes('--print=');
if (isAgv) {
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agv-py', status: 'SUCCESS', response: 'ok' } }));
} else {
  console.log(JSON.stringify({ type: 'result', session_id: 'claude-py', result: 'ok' }));
}
`, { mode: 0o755 });

  const cliSettings = loadWorkflowEnvironment({ PATH: '/usr/bin:/bin', claude_path: cliScript, agv_path: cliScript }, root);
  for (const modelId of ['claude-sonnet-5-5-high', 'gemini-4-argon-high']) {
    const result = await runCliTask(
      { name: 'cli-py', cwd: codexCwd, prompt: 'check python' },
      parseAgentModel(modelId, 'fixture'),
      cliSettings,
      { cwd: codexCwd, logDirectory: join(codexCwd, 'agents') },
      new AbortController().signal,
    );
    assert.equal(result.text, 'ok');
    const captured = JSON.parse(await readFile(join(codexCwd, 'workspace', 'cli-env.json'), 'utf8'));
    assert.equal(captured.PATH.split(delimiter)[0], pythonDir);
    assert.equal(captured.git, join(gitRoot, 'libexec/git-core'));
    assert.equal(captured.PYTHONUTF8, '1');
    assert.equal(captured.PYTHONIOENCODING, 'utf-8');
    assert.equal(captured.PYTHONNOUSERSITE, '1');
    assert.equal(captured.PYTHONHOME, undefined);
    assert.equal(captured.PYTHONPATH, undefined);
  }

  // 3. Krita launched with environment.env does NOT receive managed Python overrides.
  const kritaEnvFile = join(root, 'krita-env.json');
  const fakeKrita = join(root, 'fake-krita.mjs');
  await writeFile(fakeKrita, `#!${process.execPath}
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const bridge = process.env.ASTRA_KRITA_BRIDGE;
mkdirSync(bridge, { recursive: true });
writeFileSync(${JSON.stringify(kritaEnvFile)}, JSON.stringify({
  PATH: process.env.PATH,
  PYTHONUTF8: process.env.PYTHONUTF8,
  PYTHONIOENCODING: process.env.PYTHONIOENCODING,
  PYTHONNOUSERSITE: process.env.PYTHONNOUSERSITE,
  PYTHONHOME: process.env.PYTHONHOME,
  PYTHONPATH: process.env.PYTHONPATH,
}));
writeFileSync(join(bridge, 'ready.json'), JSON.stringify({ pid: process.pid, version: '5.2.9' }));
setTimeout(() => {}, 30000);
`, { mode: 0o755 });

  const kritaSettings = loadWorkflowEnvironment({ PATH: '/usr/bin:/bin', DISPLAY: ':1' }, root);
  const krita = new SectionKrita({
    section: root,
    krita: fakeKrita,
    env: kritaSettings.env,
    slotsDirectory: join(root, 'slots'),
    readyTimeoutMs: 10_000,
  });
  try {
    await krita.reserve();
    await krita.start();
  } finally {
    await krita.release();
  }
  const kritaEnv = JSON.parse(await readFile(kritaEnvFile, 'utf8'));
  assert.ok(!kritaEnv.PATH.split(delimiter).includes(pythonDir));
  assert.ok(!kritaEnv.PATH.split(delimiter).includes(gitBin));
  assert.equal(kritaEnv.PYTHONHOME, undefined);
  assert.equal(kritaEnv.PYTHONPATH, undefined);
  assert.equal(kritaEnv.PYTHONUTF8, undefined);
  assert.equal(kritaEnv.PYTHONIOENCODING, undefined);
  assert.equal(kritaEnv.PYTHONNOUSERSITE, undefined);
});
