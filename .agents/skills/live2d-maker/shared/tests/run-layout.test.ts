import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runLayout, visibleTaskFile, workspaceKey } from '../run-layout.ts';
import { safeTaskPath } from '../task-paths.ts';
import { linkDirectory } from './link-fixture.ts';

async function task(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), '角色 空间-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('a task owns independent requests, progress and numbered workspaces', async t => {
  const root = await task(t);
  const layout = runLayout(root);
  const dir = 'part-layering/step09_outline';
  assert.equal(await layout.assignments(), join(root, 'agents/agent.jsonl'));
  assert.equal(await layout.progress('e1'), join(root, 'agents/progress/e1.json'));
  assert.equal(await layout.session('s1'), join(root, 'agents/s1'));
  assert.equal(await layout.request('s1', 'r2'), join(root, 'agents/s1/requests/r2'));
  assert.equal(await layout.workspace({ dir, agentNo: 3 }), join(root, 'workspace', dir, '003'));
  assert.equal(workspaceKey({ dir, agentNo: 1001 }), 'workspace/' + dir + '/1001');
  assert.throws(() => workspaceKey({ dir, agentNo: 0 }));
  assert.throws(() => workspaceKey({ dir: '../step01', agentNo: 1 }));
  assert.throws(() => layout.request('s1', '../s2'));
  assert.throws(() => layout.session('PROGRESS'));
  await assert.rejects(safeTaskPath(root, 'agents/s1'));
});

test('a missing output may not traverse a link or a platform-specific root', async t => {
  const root = await task(t);
  const outside = await task(t);
  await linkDirectory(outside, join(root, 'agents'));
  await assert.rejects(runLayout(root).progress('e1'), /符号链接/);
  for (const path of ['../other', 'C:\\other', 'C:other', '\\\\host\\share', '/other']) {
    await assert.rejects(safeTaskPath(root, path, { allowMissing: true }));
  }
});

test('the browser can address drafts but cannot request raw task state', () => {
  assert.equal(visibleTaskFile('workspace/part-layering/step09_outline/001/views/发丝.png'), true);
  assert.equal(visibleTaskFile('groups.json'), true);
  for (const key of ['agents/s1/workspace/draft.png', 'AGENTS\\s1\\session.json', 'run.json', '.git/config',
    '.cache/preview.png', 'agents./s1/request.json', 'workspace/../agents/request.json']) {
    assert.equal(visibleTaskFile(key), false, key);
  }
});
