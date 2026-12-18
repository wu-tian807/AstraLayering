import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { changedFilesFromMergeHead, evaluateCrossPlatform, matchesCrossPlatform } from '../../.github/ci-scope.mjs';

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

test('matchesCrossPlatform distinguishes platform-sensitive files from Linux-only workflow/prompt edits', () => {
  for (const file of [
    '.github/workflows/pr.yml',
    'scripts/start-workbench.mjs',
    'start-workbench.cmd',
    'web/server.ts',
    'package.json',
    '.agents/skills/live2d-maker/workflow/task-history.ts',
    '.agents/skills/live2d-maker/shared/task-paths.ts',
    '.agents/skills/live2d-maker/shared/agents/cli.ts',
    '.agents/skills/live2d-maker/shared/krita/section-krita.ts',
  ]) {
    assert.equal(matchesCrossPlatform(file), true, file);
  }

  for (const file of [
    '.agents/skills/live2d-maker/knowledge/part-layering/step14_occlusion/prompts/11-遮挡层级规划.md',
    '.agents/skills/live2d-maker/shared/part/svg-layer-agents.ts',
    '.agents/skills/live2d-maker/shadow/delivery.ts',
    '.agents/skills/live2d-maker/nine-axis/physics-step.ts',
    '.agents/skills/live2d-maker/body-nine-axis/body-poses.ts',
    '.agents/skills/live2d-maker/facial-rig/run.ts',
    '.agents/skills/live2d-maker/default-motion/preparation.ts',
    'docs/releasing.md',
  ]) {
    assert.equal(matchesCrossPlatform(file), false, file);
  }
});

test('evaluateCrossPlatform enforces cross-platform on release, labels, workflow_call, and fallback', () => {
  assert.equal(evaluateCrossPlatform({ eventName: 'workflow_call', changedFiles: [] }).crossPlatform, true);
  assert.equal(evaluateCrossPlatform({
    eventName: 'pull_request',
    headRef: 'release/v1.0.0',
    changedFiles: ['docs/releasing.md'],
  }).crossPlatform, true);
  assert.equal(evaluateCrossPlatform({
    eventName: 'pull_request',
    headRef: 'feat/prompt',
    labels: ['cross-platform'],
    changedFiles: ['docs/releasing.md'],
  }).crossPlatform, true);
  assert.equal(evaluateCrossPlatform({
    eventName: 'pull_request',
    headRef: 'feat/prompt',
    changedFiles: null,
  }).crossPlatform, true);
  assert.equal(evaluateCrossPlatform({
    eventName: 'pull_request',
    headRef: 'fix/restore-part-and-shadow-design',
    changedFiles: [
      '.agents/skills/live2d-maker/shared/part/svg-layer-agents.ts',
      '.agents/skills/live2d-maker/shadow/delivery.ts',
    ],
  }).crossPlatform, false);
});

test('changedFilesFromMergeHead reads Unicode paths from a PR merge commit even under sparse-checkout', async t => {
  const origin = await mkdtemp(join(tmpdir(), 'ci-scope-origin-'));
  const clone = await mkdtemp(join(tmpdir(), 'ci-scope-clone-'));
  t.after(() => Promise.all([
    rm(origin, { recursive: true, force: true }),
    rm(clone, { recursive: true, force: true }),
  ]));

  git(origin, ['init', '-b', 'main']);
  await mkdir(join(origin, '.github'), { recursive: true });
  await writeFile(join(origin, '.github/keep.txt'), 'base\n');
  git(origin, ['add', '.']);
  git(origin, ['commit', '-m', 'base']);

  git(origin, ['checkout', '-b', 'pr']);
  await mkdir(join(origin, 'knowledge'), { recursive: true });
  await writeFile(join(origin, 'knowledge/11-遮挡层级规划.md'), 'updated\n');
  git(origin, ['add', '.']);
  git(origin, ['commit', '-m', 'pr change']);

  git(origin, ['checkout', 'main']);
  git(origin, ['merge', '--no-ff', 'pr', '-m', 'merge pr']);

  git(clone, ['clone', '--depth=2', '--no-checkout', '--filter=blob:none', `file://${origin}`, '.']);
  git(clone, ['sparse-checkout', 'set', '.github']);
  git(clone, ['checkout', 'HEAD']);

  assert.deepEqual(changedFilesFromMergeHead(clone), ['knowledge/11-遮挡层级规划.md']);
});
