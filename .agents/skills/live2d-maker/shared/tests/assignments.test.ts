import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentIndex, type Allocation } from '../agents/assignments.ts';
import { runLayout } from '../run-layout.ts';
import { readNativeSession } from '../agents/session-data.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';

const first: Allocation = { id: 'm1', step: 'sample_section/xxx', dir: 'sample_section/step01_xxx',
  executionId: 'e1', work: 'draw', reason: 'start' };
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-工作区 ')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, index: await AgentIndex.open(root, 'write'), layout: runLayout(root) };
}

test('numbers follow reservation order and survive resume, reuse, replay and retry', async t => {
  const { root, index, layout } = await fixture(t);
  const members = [first, { ...first, id: 'm2', work: 'review' }, { ...first, id: 'm3', work: 'svg-b' }];
  const [draw, review, other] = await Promise.all(members.map(member => index.allocate(member)));
  assert.deepEqual([draw.agentNo, review.agentNo, other.agentNo], [1, 2, 3]);
  assert.equal(new Set([draw, review, other].map(row => row.sessionId)).size, 3);
  const resumed = await AgentIndex.open(root, 'write');
  assert.deepEqual(await resumed.allocate(first), draw);
  await assert.rejects(resumed.allocate({ ...first, work: 'other' }));
  const repair = await resumed.allocate({ ...first, id: 'm4', reason: 'reuse', reuse: draw.id, work: 'repair-01' });
  assert.equal(repair.sessionId, draw.sessionId);
  assert.equal(await layout.workspace(repair), join(root, 'workspace/sample_section/step01_xxx/001'));
  const fresh = await resumed.allocate({ ...first, id: 'm5', reason: 'resume', replaces: draw.id });
  assert.equal(fresh.agentNo, 4);
  await assert.rejects(resumed.allocate({ ...first, id: 'm6', reason: 'replace', replaces: draw.id }));
  const retry = await resumed.allocate({ ...first, id: 'm7', reason: 'retry', executionId: 'e2', dir: 'sample_section/step02_xxx' });
  assert.equal(retry.agentNo, 5);
  const history = await AgentIndex.open(root);
  assert.deepEqual(history.current(first), fresh);
  assert.deepEqual(history.current(retry), retry);
  assert.equal([...history.entries()].length, 6);
  await assert.rejects(history.allocate(first));
});

test('partial tail is repaired by writer only, malformed history and reused numbers stop allocation', async t => {
  const { root, layout, index } = await fixture(t);
  const file = await layout.assignments();
  const row = await index.allocate(first);
  const original = await readFile(file, 'utf8');
  await appendFile(file, '{"id":');
  assert.deepEqual((await AgentIndex.open(root)).current(first), row);
  assert.equal(await readFile(file, 'utf8'), original + '{"id":');
  await AgentIndex.open(root, 'write');
  assert.equal(await readFile(file, 'utf8'), original);
  await appendFile(file, JSON.stringify({ ...row, id: 'next', agentNo: 2, sessionId: 's2', work: 'other' }));
  const next = await AgentIndex.open(root, 'write');
  assert.equal(next.assignment('next')?.agentNo, 2);
  await appendFile(file, JSON.stringify({ ...row, id: 'bad', sessionId: 's3', work: 'bad' }) + '\n');
  await assert.rejects(AgentIndex.open(root, 'write'), /编号冲突/);
});

test('assigned Codex resumes native context and uses a separate request per turn inside the same session', async t => {
  nodeExecutables(t);
  const { root, layout, index } = await fixture(t);
  const assignment = await index.allocate(first);
  const directory = await layout.session(assignment.sessionId);
  const server = await fakeAppServer(root, []);
  const agents = new AgentDispatcher({ environment: loadWorkflowEnvironment({}, root), cwd: root, codexPathOverride: server.executable });
  const requests: string[] = [];
  const task = { name: 'test', prompt: 'work', assignment, async onRequest(id: string) { requests.push(id); } };
  const result = await agents.run(task);
  const saved = await readNativeSession(directory);
  assert.equal(saved?.data, 'agents/' + assignment.sessionId + '/cli-data');
  assert.equal(saved?.workspace, 'workspace/sample_section/step01_xxx/001');
  assert.equal(saved?.threadId, result.threadId);
  const reconnection = agents.createSession(saved?.threadId);
  const next = await reconnection.run(task).finally(() => reconnection.close());
  assert.equal(result.threadId, next.threadId);
  assert.equal(new Set(requests).size, 2);
  assert.equal(result.logDirectory, await layout.request(assignment.sessionId, requests[0]));
  assert.equal(next.logDirectory, await layout.request(assignment.sessionId, requests[1]));
  assert.match(await readFile(join(root, 'workflow.log'), 'utf8'), /请求记录/);
});
