import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { coreBridgeCommand } from '../../web/moc3.ts';

const repoRoot = resolve(import.meta.dirname, '../..');
const require = createRequire(new URL('../../.agents/skills/live2d-maker/package.json', import.meta.url));
const { strToU8, zipSync } = require('fflate');
const sharp = require('sharp');

test('coreBridgeCommand prefers installed managed Python and falls back to python on win32 or python3 elsewhere', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-audit-py-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const corePath = join(root, 'Live2DCubismCore.dll');
  const winManaged = join(root, 'win32-x64', 'python.exe');
  const macManaged = join(root, 'darwin-arm64', 'bin', 'python3');
  const linuxManaged = join(root, 'linux-x64', 'bin', 'python3');
  await mkdir(join(root, 'win32-x64'), { recursive: true });
  await mkdir(join(root, 'darwin-arm64', 'bin'), { recursive: true });
  await mkdir(join(root, 'linux-x64', 'bin'), { recursive: true });
  await writeFile(winManaged, 'stub');
  await writeFile(macManaged, 'stub');
  await writeFile(linuxManaged, 'stub');

  const winHit = coreBridgeCommand(corePath, {
    platform: 'win32',
    arch: 'x64',
    root,
    env: {
      Path: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\demo',
      PYTHONHOME: 'C:\\poison',
      PYTHONPATH: 'C:\\poison',
      EXTRA_SECRET: 'drop-me',
      WINDIR: undefined,
    },
  });
  assert.equal(winHit.python, winManaged);
  assert.deepEqual(winHit.args, ['-I', '-X', 'utf8', resolve(repoRoot, 'web/moc3-core.py'), '--core', corePath]);
  assert.deepEqual(winHit.env, {
    Path: 'C:\\Windows\\System32',
    SystemRoot: 'C:\\Windows',
    USERPROFILE: 'C:\\Users\\demo',
  });

  assert.equal(coreBridgeCommand(corePath, { platform: 'darwin', arch: 'arm64', root }).python, macManaged);
  assert.equal(coreBridgeCommand(corePath, { platform: 'linux', arch: 'x64', root }).python, linuxManaged);

  // When managed Python is missing (or platform has no managed asset), fall back per OS.
  const emptyRoot = join(root, 'empty');
  assert.equal(coreBridgeCommand(corePath, { platform: 'win32', arch: 'x64', root: emptyRoot }).python, 'python');
  assert.equal(coreBridgeCommand(corePath, { platform: 'win32', arch: 'arm64', root }).python, 'python');
  assert.equal(coreBridgeCommand(corePath, { platform: 'darwin', arch: 'arm64', root: emptyRoot }).python, 'python3');
  assert.equal(coreBridgeCommand(corePath, { platform: 'linux', arch: 'x64', root: emptyRoot }).python, 'python3');

  // A directory or unreadable path sitting at the managed binary location falls back without throwing.
  const dirRoot = join(root, 'dir-collision');
  await mkdir(join(dirRoot, 'win32-x64', 'python.exe'), { recursive: true });
  assert.equal(coreBridgeCommand(corePath, { platform: 'win32', arch: 'x64', root: dirRoot }).python, 'python');
  assert.equal(coreBridgeCommand(corePath, { platform: 'win32', arch: 'x64', root: `${root}\0invalid` }).python, 'python');
});

test('audit-moc3 spawns web/moc3-core.py via coreBridgeCommand with isolated UTF-8 flags and sanitized env', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-audit-cli-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const taskDir = join(root, 'task');
  const layerId = randomUUID();
  const xml = `<DOC><IMAGE width="16" height="16"><layers>
    <layer uuid="{${layerId}}" name="Base" nodetype="paintlayer" visible="1" opacity="255"/>
  </layers></IMAGE></DOC>`;
  const png = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();

  await mkdir(join(taskDir, 'layers'), { recursive: true });
  await writeFile(join(taskDir, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  await writeFile(join(taskDir, 'layers', `${layerId}.png`), png);
  await writeFile(join(taskDir, 'deformers.json'), JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  await writeFile(join(taskDir, 'parameters.json'), JSON.stringify({ version: 1, kind: 'parameters', parameters: [], bindings: [] }));

  const zipPath = join(root, 'model.zip');
  await writeFile(zipPath, zipSync({
    'demo.model3.json': strToU8(JSON.stringify({ FileReferences: { Moc: 'demo.moc3', Textures: ['tex.png'] } })),
    'demo.vtube.json': strToU8(JSON.stringify({ ParameterSettings: [], Hotkeys: [] })),
    'demo.moc3': new Uint8Array(64),
    'tex.png': png,
  }));

  const corePath = join(root, 'Live2DCubismCore.dll');
  const reportPath = join(root, 'report.json');
  const recordPath = join(root, 'spawn-record.json');
  const preloadPath = join(root, 'record-spawn.mjs');
  await writeFile(preloadPath, `
import childProcess from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

childProcess.spawnSync = function recordedSpawnSync(command, args, options) {
  writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
    command,
    args,
    env: options?.env ?? null,
    windowsHide: options?.windowsHide ?? null,
  }));
  return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from('RECORDED_BRIDGE_CALL') };
};
syncBuiltinESMExports();
`);

  const childEnv = {
    ...process.env,
    LD_LIBRARY_PATH: '/custom/cubism/lib',
    PYTHONHOME: 'C:\\poison-home',
    PYTHONPATH: 'C:\\poison-path',
    ASTRA_UNRELATED_VAR: 'drop-me',
  };
  const run = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(preloadPath).href, resolve(repoRoot, 'scripts/audit-moc3.mjs'), taskDir, zipPath, corePath, reportPath],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      windowsHide: true,
      env: childEnv,
    },
  );

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /RECORDED_BRIDGE_CALL/);
  const recorded = JSON.parse(await readFile(recordPath, 'utf8'));
  const expected = coreBridgeCommand(corePath, { env: childEnv });
  const expectedEnv = Object.fromEntries(
    Object.entries(childEnv).filter(([key, value]) =>
      value !== undefined && /^(PATH|HOME|USERPROFILE|SYSTEMROOT|WINDIR|LD_LIBRARY_PATH)$/i.test(key)),
  );
  assert.equal(recorded.command, expected.python);
  assert.deepEqual(recorded.args, ['-I', '-X', 'utf8', resolve(repoRoot, 'web/moc3-core.py'), '--core', corePath]);
  assert.equal(recorded.windowsHide, true);
  assert.deepEqual(recorded.env, expectedEnv);
  assert.equal('PYTHONHOME' in recorded.env, false);
  assert.equal('PYTHONPATH' in recorded.env, false);
  assert.equal('ASTRA_UNRELATED_VAR' in recorded.env, false);
  assert.ok(Object.keys(recorded.env).some(key => /^path$/i.test(key)), 'expected PATH forwarded to Python');
});
