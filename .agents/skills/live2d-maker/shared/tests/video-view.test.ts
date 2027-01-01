import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { ensureFFmpeg } from '../ffmpeg.ts';
import { createVideoViewTool } from '../tools/video_view/index.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { createFunctionToolSession } from '../codex/tool-agent.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { textResult } from '../harness/function-tools.ts';

test('video_view pages actual frames at user cadence, preserving source times and leaving no files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'video-view-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { root, workspace: join(root, 'workspace'), directory: root, outputDirectory: root };
  const path = 'local clip.mp4';
  await promisify(execFile)(await ensureFFmpeg({ signal: t.signal }), [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=24:duration=2',
    '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', join(root, path),
  ], { signal: t.signal });
  const tool = createVideoViewTool();
  async function page(options: { start?: number; end?: number; fps?: number }) {
    const { contentItems } = await tool.execute({ path, ...options }, t.signal, context);
    const [text, image] = contentItems;
    assert.ok(text.type === 'inputText' && image.type === 'inputImage');
    const { timestamps, nextStart } = JSON.parse(text.text);
    const columns = Math.ceil(Math.sqrt(timestamps.length));
    const { width, height } = await sharp(Buffer.from(image.imageUrl.split(',')[1], 'base64')).metadata();
    assert.equal(width, 160 * columns);
    assert.equal(height, (96 + 24) * Math.ceil(timestamps.length / columns));
    return { timestamps, nextStart };
  }
  assert.deepEqual((await page({})).timestamps, Array.from({ length: 8 }, (_, i) => i / 4));
  // Oversampling a slower original should return each frame exactly once.
  const first = await page({ start: 1, fps: 60 });
  const last = await page({ start: first.nextStart, fps: 60 });
  assert.deepEqual([...first.timestamps, ...last.timestamps], Array.from({ length: 24 }, (_, i) => (24 + i) / 24));
  assert.equal(last.nextStart, undefined);
  const uneven = await page({ fps: 13, end: 1.5 });
  const next = await page({ fps: 13, start: uneven.nextStart, end: 1.5 });
  assert.deepEqual([...uneven.timestamps, ...next.timestamps], Array.from({ length: 19 }, (_, i) => Math.ceil(i * 24 / 13) / 24));
  assert.deepEqual((await page({ start: 1.01, end: 1.125, fps: 24 })).timestamps, [25 / 24, 26 / 24]);
  assert.deepEqual((await page({ start: 1, end: 1.001, fps: 60 })).timestamps, [1]);
  await assert.rejects(page({ start: 2.1 }), /没有视频帧/);
  await assert.rejects(page({ start: 1, end: 1 }), /时间范围/);
  await assert.rejects(page({ fps: 0 }), /fps/);
  await assert.rejects(tool.execute({ path }, AbortSignal.abort(), context), { name: 'AbortError' });
  assert.deepEqual(await readdir(root), [path]);
});

test('parallel Codex agents share discovery only within their section and never log the app list', async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'video-view-section-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = 'connector_openai_video_tool';
  for (const [status, app] of [
    ['local', { id, enabled: true, callable: false }],
    ['unknown', { id, enabled: true }],
    ['native', { id, enabled: true, callable: true }],
  ] as const) {
    const section = join(root, status);
    await mkdir(section);
    const environment = loadWorkflowEnvironment({ CODEX_HOME: join(root, 'profile') }, section);
    const server = await fakeAppServer(section, [], 'completed', [], { installedApps: [app, { id: 'private-app-id' }] });
    const run = async (name: string) => {
      const cwd = join(section, name);
      await mkdir(cwd);
      const agent = new AgentDispatcher({ environment, cwd, codexPathOverride: server.executable });
      const result = await agent.run({ name, prompt: 'view', cwd }, t.signal);
      return readFile(join(result.logDirectory!, 'events.jsonl'), 'utf8');
    };
    const logs = await Promise.all([run('first'), run('second')]);
    logs.push(await run('later'));
    assert.equal(logs.filter(log => log.includes('"videoViewer":"' + status + '"')).length, 1);
    assert.ok(logs.every(log => !log.includes('private-app-id')));
    const events = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(events.filter(e => e.method === 'app/installed').map(e => e.params), [{ forceRefresh: true }]);
    const threads = events.filter(e => e.method === 'thread/start');
    assert.equal(threads.length, 3);
    for (const { params } of threads) {
      assert.equal(params.dynamicTools.some((tool: { name: string }) => tool.name === 'video_view'), status === 'local');
    }
  }
});

test('a Codex thread without the connector can still read local video after a process restart', async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'video-view-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = 'preview.mp4';
  await promisify(execFile)(await ensureFFmpeg({ signal: t.signal }), [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=4:duration=1',
    '-c:v', 'mpeg4', join(root, path),
  ], { signal: t.signal });
  let id: string | undefined;
  for (const installedApps of [[], undefined]) {
    const server = await fakeAppServer(root, [{ tool: 'video_view', arguments: { path, fps: 2 } }], 'completed', [], { installedApps });
    const environment = loadWorkflowEnvironment({ CODEX_HOME: join(root, 'profile') }, root);
    const session = createFunctionToolSession({ environment, cwd: root, codexPathOverride: server.executable }, id);
    try {
      const turn = await session.run({ name: 'video', prompt: 'view', cwd: root }, t.signal);
      assert.ok(turn.threadId);
      if (id) assert.equal(turn.threadId, id);
      id = turn.threadId;
    } finally { await session.close(); }
  }
  const events = (await readFile(join(root, 'protocol.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.filter(e => e.method === 'app/installed').length, 1);
  assert.equal(events.filter(e => e.method === 'thread/resume').length, 1);
  const declared = events.find(e => e.method === 'thread/start').params.dynamicTools;
  assert.equal(declared.filter((tool: { name: string }) => tool.name === 'video_view').length, 1);
  const replies = events.filter(e => e.id === 'call-1');
  assert.equal(replies.length, 2);
  for (const { result } of replies) {
    assert.equal(result.success, true);
    assert.deepEqual(JSON.parse(result.contentItems[0].text).timestamps, [0, .5]);
    assert.equal(result.contentItems[1].type, 'inputImage');
  }
});

test('Codex reports a removed tool and keeps the original thread and viewer declarations', async t => {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'video-view-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = { name: 'video', prompt: 'view', cwd: root };
  const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' },
    async execute() { return textResult(name); } });
  const agent = (codexPathOverride: string) => new AgentDispatcher({ cwd: root, codexPathOverride,
    environment: loadWorkflowEnvironment({ CODEX_HOME: join(root, 'profile') }, root) });
  const initial = await fakeAppServer(root, []);
  const first = await agent(initial.executable).run({ ...task, tools: [tool('old_tool'), tool('kept_tool')] }, t.signal);
  assert.ok(first.threadId);
  const resumed = await fakeAppServer(root, [{ tool: 'old_tool', arguments: {} }, { tool: 'kept_tool', arguments: {} }],
    'completed', [], { installedApps: [] });
  const session = agent(resumed.executable).createSession(first.threadId);
  try {
    const turn = await session.run({ ...task, tools: [tool('kept_tool')] }, t.signal);
    assert.equal(turn.threadId, first.threadId);
  } finally { await session.close(); }
  const events = (await readFile(resumed.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const threads = events.filter(e => e.method === 'thread/start' || e.method === 'thread/resume');
  assert.deepEqual(threads.map(e => e.method), ['thread/start', 'thread/resume']);
  assert.equal(events.filter(e => e.method === 'app/installed').length, 1);
  assert.ok(threads.every(e => !e.params.dynamicTools.some((t: { name: string }) => t.name === 'video_view')));
  const failure = events.find(e => e.id === 'call-1').result;
  assert.equal(failure.success, false);
  assert.match(failure.contentItems[0].text, /old_tool/);
  assert.equal(events.find(e => e.id === 'call-2').result.success, true);
});
