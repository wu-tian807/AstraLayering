import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ensureGit, gitInstallation, gitReleases } from '../../shared/git.ts';
import { managedGitEnvironment } from '../../shared/agents/shell-environment.ts';
import { extractModel } from '../model-files.ts';
import { taskHistory } from '../task-history.ts';

const exec = promisify(execFile);
test('Git rejects an unverified archive and leaves the runtime unavailable offline', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-git-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(Object.keys(gitReleases).length, 5);
  await assert.rejects(ensureGit({}, { root, download: async () => Buffer.from('corrupt') }), /SHA-256/);
  await assert.rejects(ensureGit({ installedOnly: true }, { root }), /Git/);
});

const files = process.env.ASTRA_TEST_GIT_ARCHIVES;
test('verified installation works after relocation and offline', { skip: !files }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-git-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let downloads = 0;
  const services = { root: join(root, 'cache'), download: async (url: string) => {
    downloads++;
    const platform = gitReleases[process.platform + '-' + process.arch][0];
    return readFile(join(files!, url.endsWith('COPYING') ? 'COPYING' : platform + '.tar.gz'));
  } };
  await Promise.all([ensureGit({}, services), ensureGit({}, services)]);
  assert.equal(downloads, process.platform === 'win32' ? 1 : 2);
  const moved = join(root, '移动 Git');
  await rename(services.root, moved);
  const git = await ensureGit({ installedOnly: true }, { root: moved });
  const reported = (await exec(git.executable, ['--exec-path'], { env: git.env })).stdout.trim();
  assert.equal(reported.replaceAll('\\', '/'), git.env.GIT_EXEC_PATH!.replaceAll('\\', '/'));
  const task = join(root, '任务 测试');
  await checkHistory(task, git);
  const workspace = join(task, 'workspace', 'agent one');
  await mkdir(workspace, { recursive: true });
  const base = { ...process.env, GIT_DIR: join(root, 'outer.git'), GIT_INDEX_FILE: 'wrong' };
  const env = managedGitEnvironment(git, base);
  assert.equal(env.GIT_DIR, undefined);
  assert.equal(env.GIT_INDEX_FILE, undefined);
  assert.equal(env.GIT_LITERAL_PATHSPECS, undefined);
  assert.equal(base.GIT_INDEX_FILE, 'wrong');
  assert.equal(env.GIT_EXEC_PATH, git.env.GIT_EXEC_PATH);
  if (process.platform !== 'win32') {
    const command = 'set -e; command -v git; git log -1 --format=%H; git show HEAD:character.kra > recovered.kra';
    const { stdout } = await exec('/bin/bash', ['-c', command], { cwd: workspace, env });
    const history = taskHistory(task, git);
    const head = await history.head();
    assert.deepEqual(stdout.trim().split('\n'), [git.executable, head]);
    assert.deepEqual(await readFile(join(workspace, 'recovered.kra')), await history.read(head, 'character.kra'));
    assert.equal(await history.head(), head);
    assert.equal(await readFile(join(task, 'character.kra'), 'utf8'), 'draft');
  }
});

test('independent task history only records selected artifacts and preserves drafts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Test machines already provide a Git CLI. Production always uses the managed package.
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  await checkHistory(root, { executable: 'git', env });
});

async function checkHistory(root: string, git: ReturnType<typeof gitInstallation>) {
  const history = taskHistory(root, git);
  await mkdir(join(root, 'input'), { recursive: true });
  await writeFile(join(root, 'input/original.png'), 'original');
  const base = await history.initialize();
  assert.equal(await history.initialize(), base);
  const run = async (...args: string[]) => (await exec(git.executable, args, { cwd: root, env: git.env })).stdout.trim();
  assert.equal(await run('config', '--local', 'gc.auto'), '0');
  const media = ['character.kra', 'character.png', 'videos/left.mp4', 'frames/crop.jpg', 'a.jpeg', 'b.webp'];
  const attributes = await run('check-attr', 'binary', '--', ...media);
  for (const path of media) assert.ok(attributes.includes(path + ': binary: set'), path);
  assert.equal(await run('remote'), '');
  const first = { dir: 'sample_section/step01_xxx', executionId: 'e1', summary: '绘制', files: ['base-character.kra'] };
  const clothes = { dir: 'clothing-raster-layering/step01', executionId: 'e2', summary: '衣服', files: ['clothing.kra'] };
  const bytes = Buffer.from([255, 0, 10, 13]);
  await writeFile(join(root, 'base-character.kra'), bytes);
  await writeFile(join(root, 'clothing.kra'), 'draft');
  const v1 = await history.commit(first);
  assert.notEqual(v1, base);
  assert.equal(await history.find('e1', first.dir), v1);
  assert.equal(await history.find('e1', clothes.dir), undefined);
  assert.equal(await history.commit(first), v1);
  assert.deepEqual(await history.read(v1, first.files[0]), bytes);
  await assert.rejects(history.read(v1, clothes.files[0]));
  await writeFile(join(root, 'base-character.kra'), 'changed');
  const v2 = await history.commit(clothes);
  assert.deepEqual(await history.read(v2, first.files[0]), bytes);
  assert.equal(await readFile(join(root, 'base-character.kra'), 'utf8'), 'changed');
  const empty = await history.commit({ ...clothes, executionId: 'e3', files: [] });
  assert.notEqual(empty, v2);
  await rm(join(root, 'clothing.kra'));
  const removed = await history.commit({ ...clothes, executionId: 'e4' });
  await assert.rejects(history.read(removed, clothes.files[0]));
  assert.equal(await history.commit(first), v1);
  assert.equal(await history.head(), removed);
  for (const path of ['.git/config', 'agents/s1', 'workspace/draft.png', '../another.kra', 'run.json']) {
    await assert.rejects(history.commit({ ...first, executionId: 'bad', files: [path] }));
  }
  assert.equal(await run('rev-list', '--count', 'HEAD'), '5');

  const save = async (version: string) => {
    await writeFile(join(root, 'deformers.json'), JSON.stringify({ version }));
    return history.commit({ ...first, executionId: version, files: ['character.kra', 'deformers.json'] });
  };
  await writeFile(join(root, 'character.kra'), bytes);
  const before = await save('v1'), after = await save('v2');
  await writeFile(join(root, 'character.kra'), 'draft');
  for (const [commit, version] of [[before, 'v1'], [after, 'v2']]) {
    const preview = await extractModel(root, history, commit);
    assert.deepEqual(await readFile(join(preview, 'character.kra')), bytes);
    assert.equal(JSON.parse(await readFile(join(preview, 'deformers.json'), 'utf8')).version, version);
  }
  assert.equal(await readFile(join(root, 'character.kra'), 'utf8'), 'draft');
  assert.equal(await history.head(), after);
}
