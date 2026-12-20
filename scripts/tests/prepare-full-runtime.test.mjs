import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareFullRuntime, runtimeStepsForPlatform } from '../prepare-full-runtime.mjs';

function makeSkillFixture(t, scripts) {
  const root = mkdtempSync(join(tmpdir(), 'astra-prep-full-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skillDir = join(root, '.agents', 'skills', 'live2d-maker');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'package.json'), JSON.stringify({ name: 'test-skill', scripts }, null, 2));
  return { root, skillDir };
}

test('runtimeStepsForPlatform includes upscayl on macOS and win32-x64 and omits it on Linux', () => {
  assert.deepEqual(
    runtimeStepsForPlatform('darwin-arm64').map(step => step.script),
    ['build:python', 'build:ffmpeg', 'build:git', 'build:chromium', 'build:upscayl'],
  );
  assert.deepEqual(
    runtimeStepsForPlatform('win32-x64').map(step => step.script),
    ['build:python', 'build:ffmpeg', 'build:git', 'build:chromium', 'build:upscayl'],
  );
  assert.deepEqual(
    runtimeStepsForPlatform('linux-x64').map(step => step.script),
    ['build:python', 'build:ffmpeg', 'build:git', 'build:chromium'],
  );
});

test('prepareFullRuntime runs scripts sequentially', t => {
  const { root, skillDir } = makeSkillFixture(t, {
    'build:python': 'node scripts/prepare-python.ts',
    'build:ffmpeg': 'node scripts/prepare-ffmpeg.ts',
    'build:git': 'node scripts/prepare-git.ts',
    'build:chromium': 'node scripts/prepare-chromium.ts',
    'build:upscayl': 'node scripts/prepare-upscayl.ts',
  });
  const calls = [];
  const result = prepareFullRuntime({
    root,
    platform: 'darwin-arm64',
    log: () => {},
    runner(command, args, options) {
      calls.push({ command, args, cwd: options.cwd });
    },
  });
  assert.deepEqual(result.completed, ['build:python', 'build:ffmpeg', 'build:git', 'build:chromium', 'build:upscayl']);
  assert.deepEqual(calls, [
    { command: process.execPath, args: ['scripts/prepare-python.ts'], cwd: skillDir },
    { command: process.execPath, args: ['scripts/prepare-ffmpeg.ts'], cwd: skillDir },
    { command: process.execPath, args: ['scripts/prepare-git.ts'], cwd: skillDir },
    { command: process.execPath, args: ['scripts/prepare-chromium.ts'], cwd: skillDir },
    { command: process.execPath, args: ['scripts/prepare-upscayl.ts'], cwd: skillDir },
  ]);
});

test('prepareFullRuntime skips build:upscayl on linux-x64 and errors clearly when a required script is missing', t => {
  const { root } = makeSkillFixture(t, {
    'build:python': 'node scripts/prepare-python.ts',
    'build:ffmpeg': 'node scripts/prepare-ffmpeg.ts',
    'build:git': 'node scripts/prepare-git.ts',
    'build:chromium': 'node scripts/prepare-chromium.ts',
  });
  const logs = [];
  const calls = [];
  const result = prepareFullRuntime({
    root,
    platform: 'linux-x64',
    log: message => logs.push(message),
    runner(_command, args) { calls.push(args[0]); },
  });
  assert.deepEqual(result.completed, ['build:python', 'build:ffmpeg', 'build:git', 'build:chromium']);
  assert.deepEqual(calls, ['scripts/prepare-python.ts', 'scripts/prepare-ffmpeg.ts', 'scripts/prepare-git.ts', 'scripts/prepare-chromium.ts']);
  assert.ok(logs.some(line => line.includes('跳过 build:upscayl')));

  const missing = makeSkillFixture(t, {});
  assert.throws(() => prepareFullRuntime({ root: missing.root, platform: 'linux-x64', log: () => {}, runner: () => {} }), /build:python/);
});
