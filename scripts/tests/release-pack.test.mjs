import { chromiumBinary, playwrightVersion } from '../../.agents/skills/live2d-maker/shared/chromium.ts';
import { tag as gitTag, gitReleases } from '../../.agents/skills/live2d-maker/shared/git-release.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';
import { extractRelease, packRelease, readZipEntries } from '../release-pack.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const attributes = readFileSync(join(project, '.gitattributes'), 'utf8');
const promptPath = '.agents/skills/live2d-maker/knowledge/body-nine-axis/step01_body-x/prompts/左右转体.md';
const portablePrefix = 'AstraLayering-v0.1.0-portable/';

function looseObjectSet(root) {
  const objectsDir = join(root, '.git', 'objects');
  const objects = new Set();
  for (const fanout of readdirSync(objectsDir)) {
    if (!/^[0-9a-f]{2}$/.test(fanout)) continue;
    for (const entry of readdirSync(join(objectsDir, fanout))) {
      objects.add(`${fanout}${entry}`);
    }
  }
  return objects;
}

function readCentralDirectoryModes(zipPath) {
  const zip = readFileSync(zipPath);
  const central = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  const modes = new Map();
  let offset = zip.indexOf(central);
  while (offset >= 0 && zip.subarray(offset, offset + 4).equals(central)) {
    const length = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 46, offset + 46 + length).toString('utf8');
    modes.set(name, zip.readUInt32LE(offset + 38) >>> 16);
    offset += 46 + length + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }
  return modes;
}

function writeFileWithMode(filePath, content, mode) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  if (mode !== undefined && process.platform !== 'win32') chmodSync(filePath, mode);
}

function fixture(t, { excludePreviewer = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'astra-release-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = {
    'package.json': '{"name":"astra-layering-web","version":"0.1.0"}\n',
    'CHANGELOG.md': '## v0.1.0\n',
    '.gitattributes': excludePreviewer ? attributes : attributes.replace('/svg-previewer export-ignore', ''),
    [promptPath]: '左右转体',
    'start-workbench.sh': '#!/bin/sh\n',
    'web/server.ts': '// tagged entry point\n',
    '.agents/skills/live2d-maker/SKILL.md': '# Skill\n',
    'demos/black-pink-doll/run.json': '{"version":2,"archive":true}\n',
    'demos/pink-doll/run.json': 'static demo',
    'readme.md': 'online gallery',
    'showcase/requiem/package-readme.md': 'offline guide',
    'showcase/requiem/mocap/take-1.csv': 'repository only',
    'demos/black-pink-doll/parameters.json': '{}',
    'demos/black-pink-doll/deformers.json': '{}',
    'demos/black-pink-doll/physics.json': '{}',
    'demos/black-pink-doll/vtube.json': '{}',
    'demos/black-pink-doll/expressions.json': '{}',
    'demos/black-pink-doll/motions.json': '{}',
    'demos/black-pink-doll/animations/breath.motion3.json': 'idle',
    'demos/other/run.json': '{}\n',
    'demos/black-pink-doll/character.kra': 'artwork',
    'demos/black-pink-doll/manifest.json': '{}',
    'demos/black-pink-doll/character.png': 'tagged preview bytes\n',
    'svg-previewer/part-preview.html': '<!doctype html>\n',
    'web/tests/sample.test.ts': 'web test\n',
    '.agents/skills/live2d-maker/shared/tests/sample.test.ts': 'workflow test\n',
    'scripts/start-workbench.test.mjs': 'launcher test\n',
    'scripts/tests/sample.test.mjs': 'release test\n',
    'scripts/experiments/demo.mjs': 'experiment\n',
    'scripts/start-workbench.mjs': 'launcher\n',
    '.agents/skills/live2d-maker/workflow/run.ts': 'workflow entry\n',
    'archive/old.md': 'history\n',
    'rigging/old.md': 'research\n',
    'tutorial/old.md': 'tutorial\n',
    'sam_veirfy/old.md': 'experiment\n',
    'showcase/demo.png': 'readme plate\n',
    'LICENSE': 'license\n',
    'COPYING': 'copying\n',
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Release Test',
    '-c', 'user.email=release@example.invalid',
    '-c', 'commit.gpgsign=false',
    '-c', `core.hooksPath=${join(root, 'no-hooks')}`,
    ...args,
  ], { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'core.eol', 'lf');
  git('add', '.');
  git('update-index', '--chmod=+x', 'start-workbench.sh');
  git('commit', '-qm', 'release');
  git('tag', 'v0.1.0');
  return root;
}

function populateGit(dataRoot, platform) {
  const root = join(dataRoot, 'git', platform, gitTag);
  writeFileWithMode(join(root, platform === 'win32-x64' ? 'cmd/git.exe' : 'bin/git'), 'git', 0o755);
  writeFileWithMode(join(root, 'distribution.json'), JSON.stringify({ digest: gitReleases[platform][1] }), 0o644);
  writeFileWithMode(join(root, 'LICENSE.txt'), 'license', 0o644);
  writeFileWithMode(join(root, '..', 'obsolete', 'distribution.json'), 'excluded', 0o644);
}

function populatePreview(dataRoot, platform) {
  const root = join(dataRoot, 'chromium', platform, playwrightVersion);
  writeFileWithMode(join(root, chromiumBinary(platform)), 'shell', 0o755);
  writeFileWithMode(join(root, 'icudtl.dat'), 'resources', 0o644);
  writeFileWithMode(join(root, '..', 'obsolete', 'chrome-headless-shell'), 'excluded', 0o755);
  const models = join(dataRoot, 'upscayl', 'models');
  for (const name of ['digital-art-4x.param', 'digital-art-4x.bin', 'unrelated.bin']) {
    writeFileWithMode(join(models, name), name, 0o644);
  }
}

function populatePosixRuntime(dataRoot, platform, { includeUpscayl = true, nestedCodex = true } = {}) {
  populateGit(dataRoot, platform);
  populatePreview(dataRoot, platform);
  const codexRel = nestedCodex ? join('codex', platform, '0123456789abcdef0123', 'bin', 'codex') : join('codex', platform, 'codex');
  writeFileWithMode(join(dataRoot, codexRel), '#!/bin/sh\necho codex\n', 0o755);
  if (nestedCodex) {
    writeFileWithMode(join(dataRoot, 'codex', platform, '0123456789abcdef0123', 'bin', 'codex-code-mode-host'), '#!/bin/sh\necho host\n', 0o755);
    writeFileWithMode(join(dataRoot, 'codex', platform, '0123456789abcdef0123', 'ready.json'), '{"version":"0.170.0"}\n', 0o644);
  }
  writeFileWithMode(join(dataRoot, 'python', platform, 'bin', 'python3'), '#!/bin/sh\necho python3\n', 0o755);
  symlinkSync('python3', join(dataRoot, 'python', platform, 'bin', 'python'));
  writeFileWithMode(join(dataRoot, 'python', platform, 'lib', 'site.py'), '# stdlib\n', 0o644);
  writeFileWithMode(join(dataRoot, 'ffmpeg', platform, 'ffmpeg'), '#!/bin/sh\necho ffmpeg\n', 0o755);
  writeFileWithMode(join(dataRoot, 'ffmpeg', platform, 'LICENSES.txt'), 'FFmpeg license\n', 0o644);
  if (includeUpscayl) {
    writeFileWithMode(join(dataRoot, 'upscayl', platform, 'upscayl-bin'), '#!/bin/sh\necho upscayl\n', 0o755);
    writeFileWithMode(join(dataRoot, 'upscayl', platform, 'LICENSE'), 'AGPL-3.0\n', 0o644);
    writeFileWithMode(join(dataRoot, 'upscayl', platform, 'ready.json'), '{"version":"20251207-174704"}\n', 0o644);
  }
}

function populateWindowsRuntime(dataRoot) {
  populateGit(dataRoot, 'win32-x64');
  populatePreview(dataRoot, 'win32-x64');
  // Use 0o644 on disk to simulate Windows lstatSync lacking POSIX execute bits on .exe files.
  writeFileWithMode(join(dataRoot, 'codex', 'win32-x64', '0123456789abcdef0123', 'bin', 'codex.exe'), 'MZ-codex', 0o644);
  writeFileWithMode(join(dataRoot, 'codex', 'win32-x64', '0123456789abcdef0123', 'bin', 'codex-code-mode-host.exe'), 'MZ-host', 0o644);
  writeFileWithMode(join(dataRoot, 'codex', 'win32-x64', '0123456789abcdef0123', 'ready.json'), '{"version":"0.170.0"}\n', 0o644);
  writeFileWithMode(join(dataRoot, 'codex', 'win32-x64', '0123456789abcdef0123', 'build.log'), 'cargo build log\n', 0o644);
  writeFileWithMode(join(dataRoot, 'python', 'win32-x64', 'python.exe'), 'MZ-python', 0o644);
  writeFileWithMode(join(dataRoot, 'python', 'win32-x64', 'python3.exe'), 'MZ-python3', 0o644);
  writeFileWithMode(join(dataRoot, 'ffmpeg', 'win32-x64', 'ffmpeg.exe'), 'MZ-ffmpeg', 0o644);
  writeFileWithMode(join(dataRoot, 'ffmpeg', 'win32-x64', 'LICENSES.txt'), 'FFmpeg license\n', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'win32-x64', 'upscayl-bin.exe'), 'MZ-upscayl', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'win32-x64', 'vcomp140.dll'), 'MZ-vcomp140', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'win32-x64', 'LICENSE'), 'AGPL-3.0\n', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'win32-x64', 'ready.json'), '{"version":"20251207-174704"}\n', 0o644);
}

test('platform extraction preserves Chinese prompt paths and launcher permissions', t => {
  const root = fixture(t);
  const zip = join(root, 'release fixture.zip'), directory = join(root, 'extracted');
  execFileSync('git', ['archive', '--format=zip', '-o', zip, 'v0.1.0', promptPath, 'start-workbench.sh'], { cwd: root });
  mkdirSync(directory);
  extractRelease(zip, directory);
  assert.equal(readFileSync(join(directory, promptPath), 'utf8'), '左右转体');
  if (process.platform !== 'win32') assert.ok(statSync(join(directory, 'start-workbench.sh')).mode & 0o100);
});

test('portable release uses -portable naming, places Requiem in .run, excludes data binaries, and leaves .git/objects clean', t => {
  const root = fixture(t);
  const objectsBefore = looseObjectSet(root);
  writeFileSync(join(root, 'web/server.ts'), '// uncommitted change\n');
  mkdirSync(join(root, '.run/private'), { recursive: true });
  writeFileSync(join(root, '.run/private/run.json'), 'local task\n');
  writeFileSync(join(root, 'demos/black-pink-doll/run.json'), 'uncommitted example\n');
  // Even if local data binaries exist on disk, portable release must exclude all data/ files.
  writeFileWithMode(join(root, '.agents/skills/live2d-maker/data/ffmpeg/darwin-arm64/ffmpeg'), 'local-bin', 0o755);

  const result = packRelease({ root, tag: 'v0.1.0' });
  assert.equal(result.variant, 'portable');
  assert.equal(result.platform, undefined);
  assert.equal(result.output, join(root, '.release', 'AstraLayering-v0.1.0-portable.zip'));

  const files = unzipSync(readFileSync(result.output));
  assert.equal(new TextDecoder().decode(files[portablePrefix + 'web/server.ts']), '// tagged entry point\n');
  assert.equal(new TextDecoder().decode(files[portablePrefix + '.run/black-pink-doll/run.json']), '{"version":2,"archive":true}\n');
  assert.equal(new TextDecoder().decode(files[portablePrefix + '.run/black-pink-doll/character.png']), 'tagged preview bytes\n');
  assert.ok(files[portablePrefix + '.run/black-pink-doll/animations/breath.motion3.json']);
  assert.ok(!files[portablePrefix + '.run/pink-doll/run.json']);
  assert.equal(new TextDecoder().decode(files[portablePrefix + 'readme.md']), 'offline guide');
  assert.ok(!files[portablePrefix + 'showcase/requiem/mocap/take-1.csv']);
  assert.equal(readFileSync(join(root, '.run/private/run.json'), 'utf8'), 'local task\n');
  assert.equal(readFileSync(join(root, 'demos/black-pink-doll/run.json'), 'utf8'), 'uncommitted example\n');
  assert.equal(Object.keys(files).some(name => name.startsWith(portablePrefix + '.run/private/')), false);
  assert.equal(Object.keys(files).some(name => name.startsWith(portablePrefix + '.agents/skills/live2d-maker/data/')), false);
  assert.ok(files[portablePrefix + '.agents/skills/live2d-maker/SKILL.md']);
  assert.ok(files[portablePrefix + '.agents/skills/live2d-maker/workflow/run.ts']);
  assert.ok(files[portablePrefix + 'scripts/start-workbench.mjs']);
  assert.equal(Object.keys(files).some(name => /(?:\/tests\/|\.test\.mjs$|\/scripts\/experiments\/)/.test(name)), false);
  assert.equal(Object.keys(files).some(name => /^AstraLayering-v0\.1\.0-portable\/(svg-previewer|archive|rigging|tutorial|sam_veirfy|showcase)\//.test(name)), false);
  assert.equal(Object.keys(files).some(name => name.startsWith(portablePrefix + 'demos/')), false);

  const modes = readCentralDirectoryModes(result.output);
  assert.equal(modes.get(portablePrefix + 'start-workbench.sh') & 0o111, 0o111);
  assert.deepEqual(looseObjectSet(root), objectsBefore);
});

test('full release for darwin-arm64 bundles runtimes, preserves 0o755 & POSIX symlinks, filters junk, and does not pollute .git/objects', { skip: process.platform === 'win32' }, t => {
  const root = fixture(t);
  const objectsBefore = looseObjectSet(root);
  const dataRoot = join(root, '.agents/skills/live2d-maker/data');
  populatePosixRuntime(dataRoot, 'darwin-arm64', { includeUpscayl: true, nestedCodex: true });

  // Add other platforms, .tmp, .lock, __pycache__, .pyc, .DS_Store, and build.log that MUST be excluded.
  writeFileWithMode(join(dataRoot, 'ffmpeg', 'win32-x64', 'ffmpeg.exe'), 'other-platform', 0o755);
  writeFileWithMode(join(dataRoot, 'upscayl', 'darwin-x64', 'upscayl-bin'), 'other-arch', 0o755);
  writeFileWithMode(join(dataRoot, 'upscayl', 'darwin-arm64.tmp', 'partial'), 'tmp-sibling', 0o644);
  writeFileWithMode(join(dataRoot, 'codex', 'darwin-arm64.lock', 'pid'), 'lock-sibling', 0o644);
  writeFileWithMode(join(dataRoot, 'codex', 'darwin-arm64', '0123456789abcdef0123', 'build.log'), 'cargo build log\n', 0o644);
  writeFileWithMode(join(dataRoot, 'python', 'darwin-arm64', 'lib', '__pycache__', 'site.cpython-312.pyc'), 'pyc', 0o644);
  writeFileWithMode(join(dataRoot, 'python', 'darwin-arm64', 'lib', 'orphan.pyc'), 'pyc', 0o644);
  writeFileWithMode(join(dataRoot, 'python', 'darwin-arm64', '.tmp', 'scratch.txt'), 'tmp-inner', 0o644);
  writeFileWithMode(join(dataRoot, 'ffmpeg', 'darwin-arm64', 'staging.tmp'), 'tmp-file', 0o644);
  writeFileWithMode(join(dataRoot, 'ffmpeg', 'darwin-arm64', 'write.lock'), 'lock-file', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'darwin-arm64', '.DS_Store'), 'ds-store', 0o644);

  const result = packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'darwin-arm64', dataRoot });
  const prefix = 'AstraLayering-v0.1.0-full-darwin-arm64/';
  const dataPrefix = prefix + '.agents/skills/live2d-maker/data/';
  assert.equal(result.variant, 'full');
  assert.equal(result.platform, 'darwin-arm64');
  assert.equal(result.output, join(root, '.release', 'AstraLayering-v0.1.0-full-darwin-arm64.zip'));

  const files = unzipSync(readFileSync(result.output));
  assert.ok(files[prefix + '.run/black-pink-doll/run.json']);
  assert.ok(files[dataPrefix + 'git/darwin-arm64/' + gitTag + '/bin/git']);
  assert.ok(!Object.keys(files).some(file => file.includes('/obsolete/')));
  assert.equal(files[dataPrefix + 'codex/darwin-arm64/0123456789abcdef0123/bin/codex'], undefined);
  assert.equal(files[dataPrefix + 'codex/darwin-arm64/0123456789abcdef0123/bin/codex-code-mode-host'], undefined);
  assert.ok(files[dataPrefix + 'python/darwin-arm64/bin/python3']);
  assert.equal(new TextDecoder().decode(files[dataPrefix + 'python/darwin-arm64/bin/python']), 'python3');
  assert.ok(files[dataPrefix + 'ffmpeg/darwin-arm64/ffmpeg']);
  assert.ok(files[dataPrefix + 'ffmpeg/darwin-arm64/LICENSES.txt']);
  assert.ok(files[dataPrefix + 'upscayl/darwin-arm64/upscayl-bin']);
  assert.ok(files[dataPrefix + 'upscayl/models/digital-art-4x.param']);
  assert.ok(files[dataPrefix + 'upscayl/models/digital-art-4x.bin']);
  assert.equal(files[dataPrefix + 'upscayl/models/unrelated.bin'], undefined);
  assert.ok(files[dataPrefix + `chromium/darwin-arm64/${playwrightVersion}/icudtl.dat`]);

  // Verify excluded entries are absent.
  const allNames = Object.keys(files);
  assert.equal(allNames.some(name => name.includes('win32-x64') || name.includes('darwin-x64')), false);
  assert.equal(allNames.some(name => /(?:^|\/)(?:\.tmp|\.lock|__pycache__|\.DS_Store|build\.log)(?:\/|$)|\.(?:tmp|lock|pyc)$/.test(name)), false);

  // Verify ZIP central directory modes for executables (0o755) and symlink (0o120000).
  const modes = readCentralDirectoryModes(result.output);
  for (const execRel of [
    'python/darwin-arm64/bin/python3',
    'ffmpeg/darwin-arm64/ffmpeg',
    'upscayl/darwin-arm64/upscayl-bin',
    `chromium/darwin-arm64/${playwrightVersion}/chrome-headless-shell`,
  ]) {
    assert.equal(modes.get(dataPrefix + execRel) & 0o777, 0o755, `expected 0o755 for ${execRel}`);
  }
  const pythonLinkMode = modes.get(dataPrefix + 'python/darwin-arm64/bin/python');
  assert.equal(pythonLinkMode & 0o170000, 0o120000, 'expected POSIX symlink mode 0o120000 for bin/python');

  // Verify readZipEntries matches Central Directory modes and zero objects were written to .git/objects.
  const parsed = new Map(readZipEntries(result.output).map(entry => [entry.name, entry.mode]));
  assert.equal(parsed.get(dataPrefix + 'python/darwin-arm64/bin/python') & 0o170000, 0o120000);
  assert.deepEqual(looseObjectSet(root), objectsBefore);
});

test('full release for win32-x64 bundles Windows executables with 0o755 mode, vcomp140.dll, and excludes build.log', t => {
  const root = fixture(t);
  const objectsBefore = looseObjectSet(root);
  const dataRoot = mkdtempSync(join(tmpdir(), 'astra-win-data-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  populateWindowsRuntime(dataRoot);
  const numpyFile = 'python/win32-x64/Lib/site-packages/numpy/_core/tests/_locales.py';
  writeFileWithMode(join(dataRoot, numpyFile), '# numpy fixture', 0o644);

  const result = packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot });
  const prefix = 'AstraLayering-v0.1.0-full-win32-x64/';
  const dataPrefix = prefix + '.agents/skills/live2d-maker/data/';
  assert.equal(result.output, join(root, '.release', 'AstraLayering-v0.1.0-full-win32-x64.zip'));

  const files = unzipSync(readFileSync(result.output));
  assert.equal(files[dataPrefix + 'codex/win32-x64/0123456789abcdef0123/bin/codex.exe'], undefined);
  assert.equal(files[dataPrefix + 'codex/win32-x64/0123456789abcdef0123/bin/codex-code-mode-host.exe'], undefined);
  assert.equal(files[dataPrefix + 'codex/win32-x64/0123456789abcdef0123/build.log'], undefined);
  assert.equal(new TextDecoder().decode(files[dataPrefix + numpyFile]), '# numpy fixture');
  assert.equal(files[prefix + '.agents/skills/live2d-maker/shared/tests/sample.test.ts'], undefined);
  assert.ok(files[dataPrefix + 'python/win32-x64/python.exe']);
  assert.ok(files[dataPrefix + 'python/win32-x64/python3.exe']);
  assert.ok(files[dataPrefix + 'ffmpeg/win32-x64/ffmpeg.exe']);
  assert.ok(files[dataPrefix + 'upscayl/win32-x64/upscayl-bin.exe']);
  assert.ok(files[dataPrefix + 'upscayl/win32-x64/vcomp140.dll']);
  assert.ok(files[dataPrefix + 'upscayl/models/digital-art-4x.bin']);

  const modes = readCentralDirectoryModes(result.output);
  for (const exeRel of [
    'python/win32-x64/python.exe',
    'python/win32-x64/python3.exe',
    'ffmpeg/win32-x64/ffmpeg.exe',
    'upscayl/win32-x64/upscayl-bin.exe',
    `chromium/win32-x64/${playwrightVersion}/chrome-headless-shell.exe`,
  ]) {
    assert.equal(modes.get(dataPrefix + exeRel) & 0o777, 0o755, `expected 0o755 for ${exeRel}`);
  }
  assert.equal(modes.get(dataPrefix + 'upscayl/win32-x64/vcomp140.dll') & 0o111, 0);
  assert.deepEqual(looseObjectSet(root), objectsBefore);
});

test('full release for linux-x64 skips upscayl when absent and includes it when present', { skip: process.platform === 'win32' }, t => {
  const root = fixture(t);
  const dataRoot = mkdtempSync(join(tmpdir(), 'astra-linux-data-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  populatePosixRuntime(dataRoot, 'linux-x64', { includeUpscayl: false, nestedCodex: false });

  const withoutUpscayl = packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'linux-x64', dataRoot });
  const prefix = 'AstraLayering-v0.1.0-full-linux-x64/';
  const dataPrefix = prefix + '.agents/skills/live2d-maker/data/';
  const files1 = unzipSync(readFileSync(withoutUpscayl.output));
  assert.equal(files1[dataPrefix + 'codex/linux-x64/codex'], undefined);
  assert.ok(files1[dataPrefix + 'python/linux-x64/bin/python3']);
  assert.ok(files1[dataPrefix + 'ffmpeg/linux-x64/ffmpeg']);
  assert.ok(files1[dataPrefix + `chromium/linux-x64/${playwrightVersion}/chrome-headless-shell`]);
  assert.equal(Object.keys(files1).some(name => name.startsWith(dataPrefix + 'upscayl/')), false);

  // Adding upscayl/linux-x64 includes it automatically.
  writeFileWithMode(join(dataRoot, 'upscayl', 'linux-x64', 'upscayl-bin'), '#!/bin/sh\n', 0o755);
  writeFileWithMode(join(dataRoot, 'upscayl', 'linux-x64', 'LICENSE'), 'AGPL-3.0\n', 0o644);
  writeFileWithMode(join(dataRoot, 'upscayl', 'linux-x64', 'ready.json'), '{"version":"20251207-174704"}\n', 0o644);
  const withUpscayl = packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'linux-x64', dataRoot });
  const files2 = unzipSync(readFileSync(withUpscayl.output));
  assert.ok(files2[dataPrefix + 'upscayl/linux-x64/upscayl-bin']);
});

test('full release refuses when any required runtime binary is missing', t => {
  const root = fixture(t);

  const missingGit = mkdtempSync(join(tmpdir(), 'astra-miss-git-'));
  t.after(() => rmSync(missingGit, { recursive: true, force: true }));
  populateWindowsRuntime(missingGit);
  const pack = () => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot: missingGit });
  writeFileSync(join(missingGit, 'git', 'win32-x64', gitTag, 'distribution.json'), '{}');
  assert.throws(pack, /Git 运行包与目标平台不匹配/);
  rmSync(join(missingGit, 'git', 'win32-x64', gitTag, 'cmd/git.exe'));
  assert.throws(pack, /git\.exe/);

  const preview = mkdtempSync(join(tmpdir(), 'astra-miss-preview-'));
  t.after(() => rmSync(preview, { recursive: true, force: true }));
  const packPreview = () => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot: preview });
  for (const name of [
    `chromium/win32-x64/${playwrightVersion}/chrome-headless-shell.exe`,
    `chromium/win32-x64/${playwrightVersion}/icudtl.dat`,
    'upscayl/models/digital-art-4x.param', 'upscayl/models/digital-art-4x.bin',
  ]) {
    populateWindowsRuntime(preview);
    rmSync(join(preview, name));
    assert.throws(packPreview, error => error.message.includes(name.split('/').at(-1)));
  }

  // Missing ready.json in upscayl/<platform>/
  const missingUpscaylReady = mkdtempSync(join(tmpdir(), 'astra-miss-upscayl-ready-'));
  t.after(() => rmSync(missingUpscaylReady, { recursive: true, force: true }));
  populateWindowsRuntime(missingUpscaylReady);
  rmSync(join(missingUpscaylReady, 'upscayl', 'win32-x64', 'ready.json'));
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot: missingUpscaylReady }), /upscayl\/win32-x64.*ready\.json/);

  // Missing python3.exe on win32-x64
  const missingPy3 = mkdtempSync(join(tmpdir(), 'astra-miss-py3-'));
  t.after(() => rmSync(missingPy3, { recursive: true, force: true }));
  populateWindowsRuntime(missingPy3);
  rmSync(join(missingPy3, 'python', 'win32-x64', 'python3.exe'));
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot: missingPy3 }), /python3\.exe/);

  // Missing ffmpeg on linux-x64
  const missingFfmpeg = mkdtempSync(join(tmpdir(), 'astra-miss-ffmpeg-'));
  t.after(() => rmSync(missingFfmpeg, { recursive: true, force: true }));
  writeFileWithMode(join(missingFfmpeg, 'codex', 'linux-x64', 'codex'), 'c', 0o755);
  writeFileWithMode(join(missingFfmpeg, 'python', 'linux-x64', 'bin', 'python3'), 'p', 0o755);
  writeFileWithMode(join(missingFfmpeg, 'python', 'linux-x64', 'bin', 'python'), 'p', 0o755);
  mkdirSync(join(missingFfmpeg, 'ffmpeg', 'linux-x64'), { recursive: true });
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'linux-x64', dataRoot: missingFfmpeg }), /ffmpeg/);

  // Missing vcomp140.dll on win32-x64
  const missingDll = mkdtempSync(join(tmpdir(), 'astra-miss-dll-'));
  t.after(() => rmSync(missingDll, { recursive: true, force: true }));
  populateWindowsRuntime(missingDll);
  rmSync(join(missingDll, 'upscayl', 'win32-x64', 'vcomp140.dll'));
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'win32-x64', dataRoot: missingDll }), /vcomp140\.dll/);

  // Missing upscayl directory on darwin-arm64 (and missing FFmpeg LICENSES.txt rejected first)
  const missingUpscayl = mkdtempSync(join(tmpdir(), 'astra-miss-upscayl-'));
  t.after(() => rmSync(missingUpscayl, { recursive: true, force: true }));
  writeFileWithMode(join(missingUpscayl, 'codex', 'darwin-arm64', 'codex'), 'c', 0o755);
  writeFileWithMode(join(missingUpscayl, 'python', 'darwin-arm64', 'bin', 'python3'), 'p', 0o755);
  writeFileWithMode(join(missingUpscayl, 'python', 'darwin-arm64', 'bin', 'python'), 'p', 0o755);
  writeFileWithMode(join(missingUpscayl, 'ffmpeg', 'darwin-arm64', 'ffmpeg'), 'f', 0o755);
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'darwin-arm64', dataRoot: missingUpscayl }), /LICENSES\.txt/);
  writeFileWithMode(join(missingUpscayl, 'ffmpeg', 'darwin-arm64', 'LICENSES.txt'), 'FFmpeg license\n', 0o644);
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'darwin-arm64', dataRoot: missingUpscayl }), /upscayl/);

  // Invalid variant & platform
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'invalid' }), /变体/);
  assert.throws(() => packRelease({ root, tag: 'v0.1.0', variant: 'full', platform: 'freebsd-x64' }), /平台/);
});

test('packaging rejects svg-previewer when its archive exclusion is missing', t => {
  const root = fixture(t, { excludePreviewer: false });
  assert.throws(() => packRelease({ root, tag: 'v0.1.0' }), Error);
});

test('packaging succeeds with Node and Git when no unzip command is available', t => {
  const root = fixture(t), emptyPath = join(root, 'empty-bin');
  mkdirSync(emptyPath);
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitCommand = (process.env.PATH ?? '').split(delimiter).map(path => join(path, gitName)).find(path => existsSync(path));
  assert.ok(gitCommand, 'Git is required for release packaging');
  const module = new URL('../release-pack.mjs', import.meta.url).href;
  const code = `import { packRelease } from ${JSON.stringify(module)}; console.log(JSON.stringify(packRelease(${JSON.stringify({ root, tag: 'v0.1.0', gitCommand })})));`;
  const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: root, env: { ...process.env, PATH: emptyPath }, encoding: 'utf8',
  }));
  assert.ok(result.files > 0);
  assert.ok(unzipSync(readFileSync(result.output))[portablePrefix + '.run/black-pink-doll/run.json']);
});
