import { managedTask } from '../../.agents/skills/live2d-maker/shared/tests/managed-task.ts';
import { workspaceKey } from '../../.agents/skills/live2d-maker/shared/run-layout.ts';
import { partFiles } from '../../.agents/skills/live2d-maker/shared/step-paths.js';
import { recordStep, putFile } from './execution-fixture.ts';
import { stubHistoryReader } from '../../.agents/skills/live2d-maker/shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdir, mkdtemp, realpath, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import sharp from 'sharp';
import { createWorkbench } from '../server.ts';
import { startWorkbench, postTask, imageUpload } from './workbench-server.ts';
import { openPage } from './browser-page.ts';
import { preflightKrita } from '../../.agents/skills/live2d-maker/workflow/krita.ts';
import { snapshot } from '../snapshot.ts';
import { launch, runWebTask } from '../worker.ts';
import { atomicJSON, jsonFile } from '../files.ts';
import { acquireTaskLock, configureRun, saveRun, readRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';
import { runTask } from '../../.agents/skills/live2d-maker/workflow/runner.ts';
import { stopRequestPath } from '../../.agents/skills/live2d-maker/workflow/control.ts';
import { fixtureEnvironment, layerInputs, mockAgents, seedGeometry, seedInitialGroups, workingTurn } from '../../.agents/skills/live2d-maker/part-layering/tests/layering-fixture.ts';
import { profile } from '../../.agents/skills/live2d-maker/part-layering/profile.ts';
import { runSvgLayering } from '../../.agents/skills/live2d-maker/shared/part/layer-scheduler.ts';
import { seedReusablePart } from '../../.agents/skills/live2d-maker/shared/tests/upstream-fixture.ts';
import { saveSvgChildren } from '../../.agents/skills/live2d-maker/shared/part/svg-layer-agents.ts';

type WorkbenchOptions = NonNullable<Parameters<typeof createWorkbench>[0]>;
async function fixture(t: any, start?: WorkbenchOptions['start'], preflight: WorkbenchOptions['preflight'] = async () => {}, initialKrita?: string,
  upscale: WorkbenchOptions['upscale'] = async () => ({ supported: true })) {
  stubHistoryReader(t);
  const base = await realpath(await mkdtemp(join(tmpdir(), 'layering-web-')));
  const dir = join(base, 'runs'), settingsPath = join(base, 'settings.json');
  if (initialKrita) await writeFile(settingsPath, JSON.stringify({ directory: dir, krita: initialKrita }));
  const { server, url } = await startWorkbench(t, { defaultDir: dir, settingsPath, start, preflight, upscale });
  t.after(() => rm(base, { recursive: true, force: true }));
  return { base, dir, server, url, post: postTask(url, dir), settingsPath };
}
async function put(root: string, path: string, value = 'content') { const file = join(root, path); await mkdir(join(file, '..'), { recursive: true }); await writeFile(file, value); }

test('已有任务保存参数不启动也不改产物，继续恢复重试读取保存值', async t => {
  const starts: any[] = [];
  let preflights = 0;
  const f = await fixture(t, async options => {
    starts.push(await readRun(join(f.dir, options.name)));
    return 4242;
  }, async () => { preflights++; });
  assert.equal((await f.post('tasks', { standard: true, name: 'test', upload: await imageUpload(), jobs: 2, size: '2K' })).status, 201);
  const task = join(f.dir, 'test');
  assert.equal((await readRun(task))!.size, '2K');
  await put(task, 'nine-axis/step01_video/author-note.txt', '保留已有作者内容');
  const saved = await f.post('task-options', { name: 'test', jobs: 4, to: 'nine-axis' });
  assert.equal(saved.status, 200); assert.equal(saved.value.to, 'nine-axis'); assert.equal(saved.value.size, '2K');
  for (const change of [{size:'3K'}, {size:'follow'}, {standard:true}]) {
    assert.equal((await f.post('task-options', { name: 'test', ...change })).status, 409);
  }
  assert.equal((await f.post('start', { name: 'test', size: '3K' })).status, 409);
  assert.equal((await f.post('task-action', { name: 'test', action: 'retry', standard: true })).status, 409);
  assert.equal((await f.post('task-options', { name: 'test', size: 4096 })).status, 400);
  assert.equal(preflights, 1); assert.equal(starts.length, 0);
  assert.equal(await readFile(join(task, 'nine-axis/step01_video/author-note.txt'), 'utf8'), '保留已有作者内容');
  for (const action of ['continue', 'resume', 'retry']) {
    await recordStep(task, 'character-assembly/step01','running');
    assert.equal((await f.post('task-action', { name: 'test', action })).status, 202);
    const run = starts.at(-1);
    assert.equal(run.jobs, 4); assert.equal(run.live, false); assert.equal(run.to, 'nine-axis'); assert.equal(run.size, '2K');
  }
});

test('跟随输入图换算长边档位，保存具体档位并限制为最高 4K', async t => {
  const f = await fixture(t, async options => {
    assert.equal((await readRun(join(f.dir, options.name)))!.size, '1K');
    return 4242;
  });
  const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#cbbbaa' } }).png().toBuffer();
  const portrait = (await png(64, 1025)).toString('base64');
  assert.equal((await f.post('tasks', { standard: false, name: 'portrait', upload: portrait, size: 'follow' })).status, 201);
  const task = join(f.dir, 'portrait');
  assert.equal((await readRun(task))!.size, '1K');
  assert.equal((await f.post('start', { name: 'portrait' })).status, 202);
  const atTwoK = (await png(64, 2048)).toString('base64');
  assert.equal((await f.post('tasks', { standard: false, name: 'at-two-k', upload: atTwoK, size: 'follow' })).status, 201);
  assert.equal((await readRun(join(f.dir, 'at-two-k')))!.size, '2K');
  const image = join(f.base, 'wide.png');
  await writeFile(image, await png(8192, 64));
  assert.equal((await f.post('tasks', { standard: false, name: 'wide', image, size: 'follow' })).status, 201);
  assert.equal((await readRun(join(f.dir, 'wide')))!.size, '4K');
});

test('超分环境检查不通过时拒绝高分辨率和跟随输入图，仍可创建 1K 任务', async t => {
  const unavailable = { supported: false, reason: '测试环境不支持超分。' } as const;
  const f = await fixture(t, undefined, undefined, undefined, async () => unavailable);
  const response = await fetch(f.url + '/api/upscale-environment');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), unavailable);

  const original = await imageUpload();
  for (const size of ['2K', '3K', '4K', 'follow']) {
    assert.equal((await f.post('tasks', { standard: false, name: 'blocked', upload: original, size })).status, 409);
  }
  await assert.rejects(readFile(join(f.dir, 'blocked', 'run.json')), { code: 'ENOENT' });
  assert.equal((await f.post('tasks', { standard: false, name: 'allowed', upload: original, size: '1K' })).status, 201);
  const directory = join(f.dir, 'allowed');
  const run = (await readRun(directory))!;
  assert.equal(run.size, '1K');
  await saveRun(directory, { ...run, size: '2K' });
  assert.equal((await f.post('start', { name: 'allowed' })).status, 409);
  assert.equal((await f.post('task-action', { name: 'allowed', action: 'retry' })).status, 409);
  assert.equal((await readRun(directory))!.size, '2K');
});

test('参数保存沿用现有范围，字段未提交时保留原值，明确范围仍优先', async t => {
  const f = await fixture(t, async () => assert.fail('保存参数不能启动制作'));
  const task = join(f.dir, 'test'); await mkdir(task, { recursive: true });
  const priorRun = await configureRun({ name: 'test', dir: f.dir, standard: true, jobs: 2 }, task);
  await saveRun(task, { ...priorRun, from: 'shadow', to: 'nine-axis' });
  const saved = await f.post('task-options', { name: 'test', jobs: 3 });
  assert.equal(saved.status, 200); assert.equal(saved.value.from, 'shadow'); assert.equal(saved.value.to, 'nine-axis');
  assert.equal(saved.value.live, false);
  const independent = await f.post('task-options', { name: 'test', from: 'nine-axis', to: 'nine-axis' });
  assert.equal(independent.status, 200);
  const enabled = await f.post('task-options', { name: 'test', live: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.value.live, true);
  assert.equal(enabled.value.from, 'nine-axis'); assert.equal(enabled.value.to, 'nine-axis');
  const narrow = await f.post('task-options', { name: 'test', from: 'part-layering', to: 'shadow', live: false });
  assert.equal(narrow.status, 200); assert.equal(narrow.value.to, 'shadow'); assert.equal(narrow.value.live, false);
});

test('保存参数不要求当前 Krita 在线，仅在运行期间拒绝修改', async t => {
  const f = await fixture(t, async () => assert.fail('不能启动制作'), async () => assert.fail('保存参数不执行启动检查'), '/global/krita');
  const task = join(f.dir, 'test'); await mkdir(task, { recursive: true });
  const krita = join(f.dir, 'task-krita'), knowledge = join(f.dir, 'task-knowledge');
  await saveRun(task, await configureRun({ name: 'test', dir: f.dir, standard: false, krita, knowledge }, task));
  assert.equal((await f.post('task-options', { name: 'test', jobs: 4 })).status, 200);
  assert.equal((await readRun(task))!.krita, krita, '仅改并发不把任务 Krita 替换为全局设置');
  assert.equal((await readRun(task))!.knowledge, knowledge);
  const nextKrita = join(f.dir, 'new-krita'), nextKnowledge = join(f.dir, 'new-knowledge');
  const modified=await f.post('task-options',{name:'test',krita:nextKrita,knowledge:nextKnowledge});
  assert.equal(modified.status,200);
  assert.equal((await readRun(task))!.krita,nextKrita);
  assert.equal((await readRun(task))!.knowledge,nextKnowledge);
  assert.equal((await f.post('task-options',{name:'test',jobs:3})).status,200);
  assert.equal((await readRun(task))!.krita,nextKrita);
  assert.equal((await readRun(task))!.knowledge,nextKnowledge);
  const before = await readFile(join(task, 'run.json'));
  const release = await acquireTaskLock(task);
  try { assert.equal((await f.post('task-options', { name: 'test', jobs: 5 })).status, 409); }
  finally { await release(); }
  assert.deepEqual(await readFile(join(task, 'run.json')), before);
  await writeFile(join(task, 'run.json'), JSON.stringify({ ...JSON.parse(before.toString()), archive: true }));
  assert.equal((await f.post('task-options', { name: 'test', jobs: 5 })).status, 400);
  assert.equal((await readRun(task))!.jobs, 3);
});

test('调整完成路线后只登记待启动步骤，不删除或倒退已完成 section', async t => {
  const f = await fixture(t), task = join(f.dir, 'test'); await mkdir(task, { recursive: true });
  const run = await configureRun({ name: 'test', dir: f.dir, standard: true }, task);
  run.status = 'completed'; for (const section of Object.values(run.sections)) section!.status = 'completed';
  await saveRun(task, run); await put(task, 'shadow/step01_mask/.completed', '已确认');
  const saved = await f.post('task-options', { name: 'test', to: 'nine-axis' });
  assert.equal(saved.status, 200); assert.equal(saved.value.status, 'ready');
  assert.equal((await readRun(task))!.sections.shadow!.status, 'completed');
  assert.equal(await readFile(join(task, 'shadow/step01_mask/.completed'), 'utf8'), '已确认');
});

test('workspace text artifacts can be viewed and shared path/report modules load in the browser', async t => {
  const f = await fixture(t), path = 'character-assembly/step01/workspace/scripts/check.py';
  await put(join(f.dir, 'test'), path, 'print("draft")');
  const response = await fetch(f.url + '/artifact?' + new URLSearchParams({ name: 'test', dir: f.dir, path }));
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type')!, /text\/plain/);
  assert.equal(await response.text(), 'print("draft")');
  for (const module of ['step-paths.js', 'report-links.js']) assert.equal((await fetch(f.url + '/' + module)).status, 200);
});

test('页面与状态查询读取同一份最新日志，不被旧 run.json 摘要遮盖', async t => {
  const f = await fixture(t), task = join(f.dir, 'test');
  await mkdir(task);
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false }, task);
  await saveRun(task, run);
  await put(task, 'workflow.log', '[2026-10-20T14:40:00.000Z] [review-hair] 旧消息\n');
  // A stray service.log from an old background worker is not read.
  await put(task, 'service.log', '[返修-hair] 工具调用：write_outline_svg\n');
  let value = await snapshot(task, 'test', f.dir);
  assert.equal(value.lastLogMessage, '[review-hair] 旧消息');
  assert.equal(value.logPath, join(task, 'workflow.log'));
  await appendFile(join(task, 'workflow.log'), '[2026-10-20T16:00:00.000Z] [返修-hair] 自检完成\n'
    + '[2026-10-20T16:00:01.000Z] [返修-hair] 收到 skills/changed：{}\n'
    + '[2026-10-20T16:00:02.000Z] [返修-hair] 思考摘要：\n'
    + '[2026-10-20T16:00:03.000Z] [返修-hair] 完成：{\n}\n');
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.logPath, join(task, 'workflow.log'));
  assert.equal(value.lastLogMessage, '[返修-hair] 自检完成');
  assert.ok(value.logUpdatedAt);
  const cli = await import('../../.agents/skills/live2d-maker/workflow/state.ts');
  const status = await cli.taskStatus({ name: 'test', dir: f.dir });
  assert.equal(status.lastMessage, value.lastLogMessage);
  assert.equal(status.log, value.logPath);
});

test('网页后台独立于工作台的 Node 启动参数，失败记录写入 workflow.log', async t => {
  const f = await fixture(t);
  t.mock.property(process, 'execArgv', ['--input-type=module']);
  // A missing executable fails the Krita check whatever the host's display setup.
  const missingKrita = join(f.dir, 'missing-krita');
  await assert.rejects(launch({ name: 'test', dir: f.dir, krita: missingKrita,
    from: 'raster-layering', to: 'raster-layering' }), Error);
  assert.ok((await readFile(join(f.dir, 'test/workflow.log'), 'utf8')).includes(missingKrita));
  assert.equal(await readFile(join(f.dir, 'test/service.log')).then(() => true, () => false), false);
});

test('upload retains original/config; same name never overwrites; selection persists; stale tabs cannot start in another root', async t => {
  const f = await fixture(t);
  const bytes = await imageUpload();
  assert.equal((await f.post('tasks', { name: '角色-01', upload: bytes, from: 'part-layering', to: 'part-layering', standard: true })).status, 201);
  const task = join(f.dir, '角色-01');
  assert.equal((await readFile(join(task, 'input/original.png'))).toString('base64'), bytes);
  assert.equal((await readRun(task))?.standard, true);
  assert.equal((await f.post('tasks', { standard: false, name: '角色-01', upload: bytes })).status, 400);
  assert.equal((await f.post('tasks', { standard: false, name: 'bad', upload: Buffer.from('not an image').toString('base64') })).status, 400);
  assert.equal((await f.post('tasks', { standard: false, name: '../escape', upload: bytes })).status, 400);
  assert.equal((await f.post('start', { name: '角色-01' }, { Origin: 'https://unrelated.example' })).status, 403);
  const next = join(f.base, 'next');
  const saved = await f.post('settings', { directory: next });
  assert.equal(saved.status, 200); assert.match(saved.value.defaults.knowledge, /knowledge[\\/]?$/);
  assert.equal((await f.post('settings', { dir: next, directory: next, knowledge: 'relative' })).status, 400);
  assert.equal((await f.post('settings', { dir: next, directory: next, knowledge: join(f.base, 'missing') })).status, 400);
  assert.equal((await f.post('settings', { dir: next, directory: next, krita: 'relative/krita' })).status, 400);
  assert.equal((await f.post('start', { name: '角色-01' })).status, 409);
  const restart = await createWorkbench({ defaultDir: f.dir, settingsPath: f.settingsPath });
  await new Promise<void>(resolve => restart.listen(0, '127.0.0.1', resolve));
  assert.equal((await (await fetch('http://127.0.0.1:' + (restart.address() as any).port + '/api/settings')).json() as any).directory, next);
  await new Promise<void>(resolve => restart.close(() => resolve()));
});
test('workbench saves the optional maps switch and observes mask and map sections independently', async t => {
  let received: any;
  const f = await fixture(t, async options => { received = await configureRun(options, join(f.dir, options.name)); return 123; });
  const name = 'shadow-case', root = join(f.dir, name);
  assert.equal((await f.post('tasks', { name, upload: await imageUpload(), from: 'shadow', to: 'shadow' })).status, 201);
  assert.equal((await readRun(root))?.normalDepth, false);
  assert.equal((await f.post('task-options', { name, normalDepth: 'true' })).status, 400);
  assert.equal((await f.post('task-options', { name, normalDepth: true })).value.normalDepth, true);
  assert.equal((await f.post('start', { name })).status, 202);
  assert.equal(received.normalDepth, true);
  assert.equal(received.from, 'shadow');
  await recordStep(root, 'shadow/step01_mask','interrupted');
  const outputs = ['lighting/normal.png','lighting/depth.png'];
  for (const path of outputs) await put(root, path);
  await recordStep(root, 'normal-depth/step01_normal-depth','completed',{outputs});
  const value = await snapshot(root, name, f.dir);
  const stage = (id: string) => value.sections.find(section => section.id === id)!;
  assert.equal(stage('shadow').states.step01, 'interrupted');
  assert.equal(stage('normal-depth').states.step01, 'done');
  assert.equal((await f.post('task-options', { name, normalDepth: false })).value.normalDepth, false);
  assert.equal((await snapshot(root, name, f.dir)).run?.normalDepth, false);
  assert.equal(await readFile(join(root, 'lighting/depth.png'), 'utf8'), 'content');
});

test('task assets reject traversal and symlinks; SVG is served sandboxed; version browsing remains read only', async t => {
  const f = await fixture(t);
  await f.post('tasks', { standard: false, name: 'test', upload: await imageUpload() });
  await put(f.dir, 'test/out.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await put(f.base, 'private/private.json', '{"private":true}');
  await symlink(join(f.base, 'private'), join(f.dir, 'test/leak'), process.platform === 'win32' ? 'junction' : 'dir');
  const artifact = (path: string) => f.url + '/artifact?' + new URLSearchParams({ name: 'test', dir: f.dir, path });
  assert.equal((await fetch(artifact('../private.json'))).status, 400);
  assert.equal((await fetch(artifact('leak/private.json'))).status, 400);
  const draft = 'workspace/part-layering/step09_outline/001/draft.png';
  const note = 'workspace/part-layering/step09_outline/001/agents/note.txt';
  const privateFiles = ['agents/s1/requests/r1/request.json', 'agents/s1/workspace/draft.png',
    'agents/progress/e1.json', 'agents/s1/cli-data/auth-settings.json', '.git/config.json'];
  for (const path of privateFiles) await put(f.dir, 'test/' + path, '{}');
  for (const path of [...privateFiles, 'run.json']) assert.equal((await fetch(artifact(path))).status, 400);
  for (const path of [draft, note]) {
    await put(f.dir, 'test/' + path);
    assert.equal((await fetch(artifact(path))).status, 200);
  }
  const listed = (await snapshot(join(f.dir, 'test'), 'test', f.dir)).files;
  assert.ok(!listed.some(path => privateFiles.includes(path) || path === 'run.json'));
  assert.ok(listed.includes(draft) && listed.includes(note));
  const svg = await fetch(artifact('out.svg'));
  assert.equal(svg.status, 200); assert.match(svg.headers.get('content-security-policy')!, /sandbox/);
  // The config page lists the knowledge directory, relative to it, in the worktree and at a commit.
  const prompt = 'part-layering/step14_occlusion/prompts/11-遮挡层级规划.md';
  const files = await (await fetch(f.url + '/api/config/files?ref=HEAD')).json() as any;
  assert.ok(files.paths.includes(prompt));
  const localFiles = await (await fetch(f.url + '/api/config/files?ref=worktree')).json() as any;
  assert.ok(localFiles.paths.includes(prompt)); assert.match(localFiles.directory, /knowledge[\\/]?$/);
  const content = await fetch(f.url + '/api/config/content?' + new URLSearchParams({ ref: 'worktree', path: prompt }));
  assert.equal(content.status, 200); assert.ok((await content.json() as any).text.length > 0);
  assert.equal((await fetch(f.url + '/api/config/content?ref=HEAD&path=../../.env')).status, 400);
  // Tool schemas are code: a description in knowledge finds its schema beside the code.
  const description = localFiles.paths.find((path: string) => /^shared\/tools\/[^/]+\/description\.md$/.test(path));
  const schema = await (await fetch(f.url + '/api/config/schema?path=' + encodeURIComponent(description))).json() as any;
  assert.doesNotThrow(() => JSON.parse(schema.text));
});

test('任务快照分开显示中断、返修、缺件和死亡进程', async t => {
  const f = await fixture(t), task = join(f.dir, 'test');
  await recordStep(task, 'part-layering/step08_initial', 'completed', {outputs:['groups.json']});
  const { run } = await recordStep(task,'clothing-raster-layering/step01','interrupted',{units:[
    {id:'draw', state:'completed'}, {id:'review-01',role:'review',state:'completed'}, {id:'repair-01',state:'interrupted'},
  ]});
  run.status = 'running'; run.runner = { id: 'dead', pid: 2147483647, startedAt: new Date().toISOString() };
  await saveRun(task, run);
  const state = await snapshot(task,'test',f.dir);
  assert.equal(state.status,'interrupted');
  assert.deepEqual(state.sections[0].steps[0].missing,['groups.json']);
  const raster = state.sections[3];
  assert.equal(raster.states['review-01'],'done');
  assert.equal(raster.states['repair-01'],'interrupted');
  assert.equal(raster.states['review-02'],'pending');
  await put(task, 'groups.json', '{broken');
  assert.match((await snapshot(task,'test',f.dir)).errors.join(), /groups.json/);
});

test('real coordinator owns web execution: locking, failure diagnostics, resume, cancellation, thread preservation', async t => {
  const f = await fixture(t), task = join(f.dir, 'test');
  await f.post('tasks', { standard: false, name: 'test', upload: await imageUpload(), from: 'part-layering', to: 'part-layering' });
  await put(task, 'raster-layering/agents/steps/step01/session.json', JSON.stringify({ threadId: 'keep-me' }));
  const options = { name: 'test', dir: f.dir, from: 'part-layering', to: 'part-layering' } as const;
  await assert.rejects(runWebTask(options, { execute: async (_id, _run, context) => {
    context.progress('模型最后消息：没有 image_generation 工具'); throw new Error('未交付结果');
  } }), Error);
  let run = await readRun(task); assert.equal(run?.status, 'failed');
  assert.match(await readFile(join(task, 'workflow.log'), 'utf8'), /image_generation/);
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const executing = runWebTask(options, { ready: started, execute: async (_id, _run, context) => {
    await new Promise<void>((_resolve, reject) => context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }));
    throw new Error('unreachable');
  } });
  // Attach rejection handler before signalling cancellation.
  const cancelled = assert.rejects(executing, Error);
  await ready;
  await assert.rejects(acquireTaskLock(task), Error);
  assert.equal((await snapshot(task, 'test', f.dir)).canStop, true);
  assert.equal((await f.post('stop', { name: 'test' })).status, 200);
  await cancelled;
  assert.equal((await readRun(task))?.status, 'interrupted');
  await runWebTask(options, { execute: async () => ({ output: join(task, 'parts'), summary: '完成' }) });
  run = await readRun(task); assert.equal(run?.status, 'completed');
  assert.equal((await jsonFile(task, 'raster-layering/agents/steps/step01/session.json'))?.threadId, 'keep-me');
});

test('终端总调度没有 web worker 记录仍可在网页停止；旧请求不停止新会话，产物保留且可续跑', async t => {
  const f = await fixture(t), task = join(f.dir, 'test');
  await f.post('tasks', { standard: false, name: 'test', upload: await imageUpload(), from: 'part-layering', to: 'part-layering' });
  await put(task, 'raster-layering/agents/steps/step01/session.json', JSON.stringify({ threadId: 'keep-cli-thread' }));
  await atomicJSON(stopRequestPath(task), { runnerId: 'previous-runner' });
  const ready = Promise.withResolvers<void>(), entered = Promise.withResolvers<AbortSignal>();
  const options = { name: 'test', dir: f.dir, from: 'part-layering', to: 'part-layering' } as const;
  const executing = runTask(options, { ready: () => ready.resolve(), execute: async (_id, _run, context) => {
    await put(task, 'part-layering/parts/face.draft.svg', 'saved draft');
    entered.resolve(context.signal);
    await new Promise<void>((_resolve, reject) => context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }));
    throw new Error('unreachable');
  } });
  const cancelled = assert.rejects(executing, Error);
  await ready.promise;
  const signal = await entered.promise;
  await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(signal.aborted, false, 'a stop request must match this runner, not its predecessor');
  assert.equal((await snapshot(task, 'test', f.dir)).canStop, true);
  assert.equal((await f.post('stop', { name: 'test' })).status, 200);
  await cancelled;
  assert.equal((await readRun(task))?.status, 'interrupted');
  assert.equal((await snapshot(task, 'test', f.dir)).canStop, false);
  assert.equal(await jsonFile(task, '.stop-request.json'), undefined);
  assert.equal(await readFile(join(task, 'part-layering/parts/face.draft.svg'), 'utf8'), 'saved draft');
  assert.equal((await jsonFile(task, 'raster-layering/agents/steps/step01/session.json'))?.threadId, 'keep-cli-thread');
  assert.equal((await f.post('stop', { name: 'test' })).status, 400);
  await runTask(options, { execute: async () => ({ summary: '续跑完成' }) });
  assert.equal((await readRun(task))?.status, 'completed');
});

test('shadow reference routes serve only bundled guides, and mask previews use the delivered images', async t => {
  const f=await fixture(t);
  for(const name of ['skirt','hair']) {
    const response=await fetch(f.url+'/shadow-reference/'+name+'.png');assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');
    const meta=await sharp(Buffer.from(await response.arrayBuffer())).metadata();assert.equal(meta.width,2048);assert.equal(meta.height,1280);
  }
  assert.equal((await fetch(f.url+'/shadow-reference/native_worker.py')).status,404);
  const {stepArtifacts}=await import('../progress.js');
  const paths=stepArtifacts[5].step01.map(item=>item.path);
  assert.ok(paths.includes('face-review.png'));
  assert.ok(paths.every(path=>!path.includes('/inspection')));
});

for (const [section, step] of [['character-assembly','step01'],['shadow','step01_mask'],['clothing-raster-layering','step01']] as const) {
  test(section+' 只展示生效请求的限流、结束校验和最终提交状态', async t => {
    const f = await fixture(t), task = join(f.dir,'case');
    await mkdir(task);
    const run = await configureRun({name:'case',dir:f.dir,from:section,to:section},task);
    run.status='running'; run.activeSections=[section];
    run.runner={id:'live',pid:process.pid,startedAt:new Date(Date.now()-1000).toISOString()};
    await saveRun(task,run);
    const release = await acquireTaskLock(task);
    t.after(async () => { await release(); });
    const review=section==='clothing-raster-layering';
    const current=await recordStep(task,section+'/'+step,'running',{units:review?[{id:'draw',state:'completed'}]:[]});
    const get=async()=> (await snapshot(task,'case',f.dir)).sections.find(item=>item.id===section)!;
    await putFile(task,current.workspace+'/draft.kra');
    assert.equal((await get()).states.step01,'available');
    const {request,member}=await current.agent('production',review?'review-01':'draw');
    if(review){ member.role='review'; await current.save(); }
    assert.equal((await get()).states.step01,'running');
    await putFile(task,request+'/retry-wait.json',{error:'rate limit',until:new Date(Date.now()+60000).toISOString()});
    const waiting=await get();
    assert.equal(waiting.states.step01,'throttled');
    if(review) {
      assert.equal(waiting.states['review-01'],'throttled');
      assert.equal(waiting.states['review-02'],'pending');
    }
    await rm(join(task,request,'retry-wait.json'));
    await putFile(task,request+'/result.json',{status:'completed',finalResponse:'done'});
    const settling=await get();
    assert.equal(settling.states.step01,'running'); assert.ok(settling.messages.step01);
    member.state='completed';current.execution.state='completed';await current.save();
    assert.equal((await get()).states.step01,'done');
  });
}

test('开始、继续、恢复、重试先检查 Krita：不可用则 409 且不改动步骤，填写新路径后按同一操作运行', async t => {
  const started: any[] = [];
  const check = async (path: string) => { if (!path.endsWith('good-krita')) throw new Error('不存在或不可执行'); return { executable: path, version: 'test' }; };
  const f = await fixture(t, async options => { started.push(options); return 456; }, options => preflightKrita(options, check)), task = join(f.dir, 'case');
  const oldKrita = join(f.base, 'old-krita'), newKrita = join(f.base, 'good-krita');
  await mkdir(task);
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false, krita: oldKrita }, task));
  const interrupted = await recordStep(task, 'part-layering/step09_outline/depth01','running',{name:'drawing',thread:'thread-1',targets:['head']});
  for (const [path, value] of [['start', {}], ['task-action', { action: 'retry' }], ['task-action', { action: 'resume' }]] as const) {
    const refused = await f.post(path, { name: 'case', ...value });
    assert.equal(refused.status, 409, path); assert.deepEqual(refused.value.krita, { path: oldKrita });
    assert.ok(refused.value.error.includes(oldKrita));
  }
  assert.equal(started.length, 0);
  assert.equal((await snapshot(task,'case', f.dir)).sections[0].threadId, 'thread-1');
  const resumed = await f.post('task-action', { name: 'case', action: 'resume', krita: newKrita });
  assert.equal(resumed.status, 202); assert.match(resumed.value.message, /新会话/);
  assert.equal(started.length, 1); assert.equal(started[0].krita, newKrita);
});

test('任务操作接口按保存的路线重启两条分件线，恢复保留临时文件，重试只撤回交付', async t => {
  const started: any[]=[];
  const f=await fixture(t,async options=>{started.push(options); return 456;});
  const task=join(f.dir,'case');
  await mkdir(task);
  const manager=await managedTask(task);
  for (const section of ['part-layering','clothing-part-layering']) {
    const file=partFiles(section).groups;
    await manager.agent(section+'/step08_initial',section,[file],false);
    await putFile(task,file,{groups:[]});
  }
  const resumed=await f.post('task-action',{name:'case',action:'resume'});
  assert.equal(resumed.status,202);assert.equal(resumed.value.pid,456);
  for (const name of ['groups.json','clothing-groups.json']) await readFile(join(task,name));
  const retried=await f.post('task-action',{name:'case',action:'retry'});
  assert.equal(retried.status,202);
  for (const name of ['groups.json','clothing-groups.json']) await assert.rejects(readFile(join(task,name)),{code:'ENOENT'});
  assert.equal(started.length,2);
  assert.equal((await f.post('task-action',{name:'case',action:'retry'})).status,400);
});

for (const action of ['continue', 'resume', 'retry'] as const) {
  test(`workbench ${action} restarts both interrupted root sessions and keeps the delivered sibling`, async t => {
    const f = await fixture(t, async () => { await draw(); return 123; });
    const task = join(f.dir, 'case'), directory = join(task, 'part-layering');
    const roots = ['face', 'hair', 'body'];
    await seedInitialGroups(directory, roots.map(id => ({ id })));
    for (const root of roots) {
      await seedGeometry(directory, root);
      await saveSvgChildren(directory, root, [{ id: root + '/piece', kind: 'part' }], 'split');
    }
    const refs = task, baseSubject = join(refs, 'base-subject.png');
    await sharp({ create: { width: 100, height: 100, channels: 4, background: '#fff' } }).png().toFile(baseSubject);
    const run = await configureRun({ name: 'case', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering', jobs: 3 }, task);
    await saveRun(task, run);
    const delivered = workingTurn(directory), restarted: string[] = [];
    const manager = await managedTask(task);
    const sessions = new Map<string,string>(), workspaces = new Map<string,string>();
    let initial = true;
    const agents = mockAgents(async (turn, signal) => {
      const [id] = layerInputs(turn).todo, root = id.split('/')[0];
      const workspace = join(task,workspaceKey(turn.assignment!),'parts',id);
      sessions.set(root,turn.assignment!.sessionId);
      if (initial && root !== 'body') {
        workspaces.set(root,workspace);
        await put(workspace, 'note.txt', id);
        throw new Error('interrupted root');
      }
      if (!initial) {
        restarted.push(root);
        assert.equal(await readFile(join(workspaces.get(root)!, 'note.txt'),'utf8'),id);
        assert.equal(workspace===workspaces.get(root), action==='continue');
      }
      return delivered(turn, signal);
    });
    const draw = () => manager.run(() => runSvgLayering({ profile, directory, groups: null, range: { from: 9, to: 9 },
      references: { directory: refs, baseSubject, simplifiedSubject: baseSubject }, agentConcurrency: run.jobs },
      agents, fixtureEnvironment(directory)));
    await assert.rejects(draw(), /interrupted root/);
    const owners = () => roots.slice(0,2).map(id=>sessions.get(id));
    const previous = owners();
    assert.ok(previous.every(Boolean) && previous[0] !== previous[1]);
    const sibling = join(task, 'parts/character/body/piece.svg'), saved = await readFile(sibling);
    initial = false;
    const result = await f.post('task-action', { name: 'case', action });
    assert.equal(result.status, 202, JSON.stringify(result.value));
    assert.deepEqual(restarted.sort(), ['face', 'hair']);
    const current = owners();
    assert.ok(current.every(Boolean) && current[0] !== current[1]);
    for (const [index, id] of current.entries()) assert.equal(id === previous[index], action === 'continue');
    assert.deepEqual(await readFile(sibling), saved);
    assert.equal((await snapshot(task, 'case', f.dir)).sections[0].states.outline, 'done');
  });
}

test('单步重试保留其他分件，持锁时不改写', async t => {
  const f=await fixture(t,async()=>assert.fail('不能自动启动'));
  const task=join(f.dir,'case'), section='part-layering';
  await mkdir(task);
  const manager=await managedTask(task);
  const groups=['face','hair'].map(id=>({id,kind:'part'}));
  await putFile(task,'groups.json',{groups});
  await manager.seed(section,['groups.json'],'step08_initial');
  const files=groups.map(({id})=>'parts/character/'+id+'.svg');
  for(const file of files)await putFile(task,file);
  await manager.agent(section+'/step09_outline/depth01','draw',files,true,'outline',['face','hair']);
  const retry=(step:string)=>f.post('step-action',{name:'case',section,step,action:'retry'});
  assert.equal((await retry('../outside')).status,400);
  const release=await acquireTaskLock(task);
  try { assert.ok((await retry('step09_outline/face')).status>=400); await readFile(join(task,files[0])); }
  finally {await release();}
  assert.equal((await retry('step09_outline/face')).status,200);
  await assert.rejects(readFile(join(task,files[0])),{code:'ENOENT'});
  assert.equal(await readFile(join(task,files[1]),'utf8'),'fixture');
  const lane=(await snapshot(task,'case',f.dir)).sections[0];
  assert.deepEqual(lane.groups.map(group=>group.webPhases.outline),['pending','done']);
});

test('a completed outline requires its formal SVG and shows the published PNG when present', { timeout: 45_000 }, async t => {
  const starts: string[] = [], f = await fixture(t, async options => { starts.push(options.name); return 321; });
  const task = join(f.dir, 'case'), root = join(task, 'part-layering');
  await seedInitialGroups(root, [{ id: 'hair', kind: 'part' }]);
  const hair = await seedReusablePart(root, 'hair');
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering' }, task));
  const manager = await managedTask(task);
  await manager.agent('part-layering/step09_outline/depth01','draw',['parts/character/hair.svg'],true,'draw',['hair']);
  const page = await openPage(t, { locale: 'zh-CN' });
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(f.url + '/?name=case&page=preview&stage=0');
  const phase = page.locator('[data-phase="0:outline"]'), retry = page.locator('[data-step-toolbar="retry"]');
  await phase.getByAltText('已发布部件 PNG').waitFor();
  assert.equal(await retry.isEnabled(), false);

  await rm(hair.published);
  await phase.getByAltText('已发布部件 PNG').waitFor({ state: 'hidden' });
  assert.equal(await retry.isEnabled(), false);

  await rm(join(task, 'parts/character/hair.svg'));
  const missing = phase.getByText('缺少交付产物：parts/character/hair.svg', { exact: true });
  await missing.waitFor();
  assert.equal(await retry.isEnabled(), true);
  assert.equal(await page.locator('[data-step-toolbar="resume"]').isEnabled(), false);
  let confirmation = '';
  page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept(); });
  const response = page.waitForResponse(value => value.url().endsWith('/api/task-action'));
  await retry.click();
  assert.equal((await response).status(), 202);
  assert.match(confirmation, /人物分块 step09_outline\/depth01/);
  await phase.getByText('待执行', { exact: true }).waitFor();
  await missing.waitFor({state:'detached'});
  const retained = (await snapshot(task, 'case', f.dir)).sections[0].steps;
  assert.deepEqual(retained.map(step => [step.id, step.status]), [['step08_initial', 'completed']]);
  assert.deepEqual(starts, ['case']);
});

for (const [section, index] of [['part-layering', 0], ['clothing-part-layering', 2]] as const) {
  test(`${section}: the workbench displays the SVG, published PNG and extraction as separate artifacts`, { timeout: 45_000 }, async t => {
    const f = await fixture(t), task = join(f.dir, 'case');
    const paths = partFiles(section);
    await putFile(task,paths.groups,{groups:[{id:'body',kind:'part'}]});
    await putFile(task,'dressup.json',{version:1,dressed:true,reason:'衣服需要拆分',source:'agent'});
    await recordStep(task,'part-layering/step06_base','completed',{outputs:['dressup.json']});
    const work=await recordStep(task,section+'/step09_outline/depth01','running',{name:'draw',thread:'thread-'+section,targets:['body']});
    const folder=work.workspace+'/parts/body';
    const draft=folder+'/outline.draft.svg', extracted=folder+'/extracted.png', incoming=folder+'/extracted.incoming.png';
    const final=paths.parts+'/body.svg',published=paths.parts+'/body.png';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect x="10" y="10" width="80" height="80" fill="blue"/></svg>';
    await put(task, draft, svg);
    await writeFile(join(task, incoming), Buffer.from(await imageUpload(), 'base64'));

    const page = await openPage(t, { viewport: { width: 1500, height: 1000 } });
    if (!page) return;
    page.setDefaultTimeout(12_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
    await page.goto(`${f.url}/?name=case&page=preview&stage=${index}`);
    const cycle = page.locator(`[data-cycle="${index}"]`);
    await page.locator(`[data-section="${index}"] .thread-id`).getByText(`thread · thread-${section}`, { exact: true }).waitFor();
    assert.deepEqual(await cycle.locator('[data-phase]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-phase'))),
      [`${index}:outline`, `${index}:children`]);
    const panel = cycle.locator(`[data-svg-preview="${index}:outline"]`);
    assert.equal(await panel.locator('h3').textContent(), '三态 SVG');
    assert.match((await panel.textContent()) ?? '', /蓝色保留原图 · 橙色待重绘 · 透明留空/);
    const buttonFor = (path: string) => `button[data-asset="${path}"]`;
    assert.equal(await panel.locator(buttonFor(incoming)).count(), 0);
    const outlinePhase = cycle.locator(`[data-phase="${index}:outline"]`);
    await outlinePhase.locator(buttonFor(incoming)).getByAltText('提取草稿 PNG').waitFor();
    assert.equal(await outlinePhase.locator(buttonFor(published)).count(), 0);
    assert.equal(await outlinePhase.locator(buttonFor(draft)).count(), 0);
    await panel.locator(buttonFor(draft)).evaluate(button => (button as HTMLButtonElement).click());
    const inspector = page.locator('.output-inspector');
    await inspector.locator('img[data-svg-artifact]').waitFor({ state: 'attached' });

    await mkdir(join(task, paths.parts), { recursive: true });
    await rename(join(task, draft), join(task, final));
    await writeFile(join(task, published), Buffer.from(await imageUpload(), 'base64'));
    await writeFile(join(task, extracted), Buffer.from(await imageUpload(), 'base64'));
    work.execution.state=work.execution.units[0].state='completed'; await work.save();
    await panel.locator(buttonFor(final)).waitFor({ state: 'attached' });
    await inspector.locator('.artifact-source').filter({ hasText: final }).waitFor();
    await outlinePhase.locator('.phase-state.done').waitFor({ state: 'attached' });
    await outlinePhase.locator(buttonFor(published)).getByAltText('已发布部件 PNG').waitFor();
    assert.equal(await outlinePhase.locator(buttonFor(extracted)).getByAltText('提取草稿 PNG').count(), 1);
    assert.equal(await outlinePhase.locator(buttonFor(incoming)).count(), 0);
    assert.equal(await panel.locator(buttonFor(published)).count(), 0);
    assert.deepEqual(errors, []);
  });
}

test('existing task-action accepts the nine-axis section ID and keeps another lane untouched', async t => {
  const started: any[] = [];
  const f = await fixture(t, async options => { started.push(options); return 456; }), task = join(f.dir, 'case');
  await mkdir(task);
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false }, task));
  await put(task, 'deformers.json','up author');
  await recordStep(task,'nine-axis/step02_angles','interrupted',{name:'head',thread:'up-thread'});
  await recordStep(task,'part-layering/step09_outline/depth01','interrupted',{name:'part',thread:'part-thread',targets:['head']});
  const response = await f.post('task-action', { name: 'case', action: 'resume', section: 'nine-axis' });
  assert.equal(response.status, 202);
  assert.equal(started[0].from, 'nine-axis'); assert.equal(started[0].to, 'nine-axis');
  assert.equal(await readFile(join(task,'deformers.json'),'utf8'),'up author');
  const state = await snapshot(task,'case',f.dir);
  assert.equal(state.sections[0].threadId,'part-thread');
  assert.equal(state.sections.find(section=>section.id==='nine-axis')?.threadId,null);
  const wrongSection = await f.post('task-action', { name: 'case', action: 'retry', section: '6' });
  assert.equal(wrongSection.status, 400);
  const wrongScope = await f.post('task-action', { name: 'case', action: 'retry', section: 'nine-axis', step: 'step02_angles/model/up' });
  assert.equal(wrongScope.status, 400);
  assert.equal(started.length, 1);
});

test('新建人物任务必须选择姿态，保留原姿态也支持开启自动模型制作', async t => {
  const f = await fixture(t, async options => {
    await saveRun(join(f.dir, options.name), await configureRun(options, join(f.dir, options.name), { execution: true }));
    return 456;
  });
  const name = 'pose-choice', upload = await imageUpload();
  const missing = await f.post('tasks', { name, upload });
  assert.equal(missing.status, 400);
  assert.match(missing.value.error, /--standard.*--no-standard/);
  await assert.rejects(readFile(join(f.dir, name, 'run.json')), { code: 'ENOENT' });
  assert.equal((await f.post('tasks', { name, upload, standard: false, live: true })).status, 201);
  let recorded = await readRun(join(f.dir, name));
  assert.equal(recorded?.standard, false);
  assert.equal(recorded?.live, true);
  assert.equal(recorded?.to, 'default-motion');
  assert.equal((await f.post('task-options', { name, live: false })).status, 200);
  assert.equal((await f.post('start', { name, live: true })).status, 202);
  recorded = await readRun(join(f.dir, name));
  assert.equal(recorded?.standard, false);
  assert.equal(recorded?.live, true);
  assert.equal(recorded?.to, 'default-motion');
});

test('工作台新建任务两种姿态均可启用自动模型制作，用户指定的终点优先', async t => {
  const page = await openPage(t);
  if (!page) return;
  const f = await fixture(t, async () => assert.fail('编辑选项不启动制作'));
  await page.goto(f.url);
  await page.locator('[data-action="new"]').first().click();
  const pose = page.locator('#task-standard'), live = page.locator('#new-task-form [name=live]');
  const end = page.locator('#task-to');
  assert.equal(await live.isDisabled(), false);
  await pose.selectOption('false');
  await live.check();
  assert.equal(await end.inputValue(), 'default-motion');
  await pose.selectOption('true');
  assert.equal(await live.isChecked(), true);
  assert.equal(await end.inputValue(), 'default-motion');
  await live.uncheck();
  assert.equal(await end.inputValue(), 'shadow');
  await end.selectOption('part-layering');
  await live.check();
  assert.equal(await end.inputValue(), 'part-layering');
});

test('工作台新建和续跑支持沿用或直接切换自动模型制作设置', async t => {
  const starts: { live?: boolean; to: string }[] = [];
  const f = await fixture(t, async options => {
    const configured = await configureRun(options, join(f.dir, options.name), { execution: true });
    await saveRun(join(f.dir, options.name), configured);
    starts.push({ live: configured.live, to: configured.to });
    return 456;
  });
  for (const live of [false, true]) {
    const name = live ? 'live-on' : 'live-off', to = live ? 'default-motion' : 'shadow';
    assert.equal((await f.post('tasks', { standard: false, name, upload: await imageUpload(), live })).status, 201);
    const directory = join(f.dir, name);
    const run = await readRun(directory);
    assert.equal(run?.live, live); assert.equal(run?.to, to);
    assert.equal((await f.post('start', { name })).status, 202);
    assert.deepEqual(starts.at(-1), { live, to });
    for (const action of ['continue', 'resume', 'retry']) {
      await recordStep(directory, 'raster-layering/step02', 'running');
      const recovery = await f.post('task-action', { name, action });
      assert.equal(recovery.status, 202, recovery.value.error);
      assert.deepEqual(starts.at(-1), { live, to });
    }
    const flippedTo = !live ? 'default-motion' : 'shadow';
    assert.equal((await f.post('start', { name, live: !live })).status, 202);
    assert.deepEqual(starts.at(-1), { live: !live, to: flippedTo });
    assert.equal((await readRun(directory))?.live, !live);
    await recordStep(directory, 'raster-layering/step02', 'running');
    assert.equal((await f.post('task-action', { name, action: 'continue', live })).status, 202);
    assert.deepEqual(starts.at(-1), { live, to });
  }
  const name = 'live-on';
  assert.equal((await f.post('start', { name, live: 'true' })).status, 400);
  assert.equal((await f.post('start', { name, from: 'shadow', to: 'shadow' })).status, 202);
  assert.deepEqual(starts.at(-1), { live: true, to: 'shadow' });
  const saved = await f.post('task-options', { name, live: false });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.to, 'shadow');
  assert.equal((await f.post('start', { name })).status, 202);
  assert.deepEqual(starts.at(-1), { live: false, to: 'shadow' });
});

test('衣服拆分开关保存后生效，自动判断标记在素体参考完成后展示', async t => {
  const f = await fixture(t);
  const name = 'clothing-route', root = join(f.dir, name);
  assert.equal((await f.post('tasks', { name, standard: false, upload: await imageUpload() })).status, 201);
  assert.equal((await readRun(root))?.clothingMode, 'auto');
  const off = await f.post('task-options', { name, clothingMode: 'off' });
  assert.equal(off.status, 200);
  assert.equal(off.value.clothingMode, 'off');
  assert.equal((await snapshot(root, name, f.dir)).clothingSkipReason, '已关闭衣服拆分');
  assert.equal((await f.post('start', { name, clothingMode: 'auto' })).status, 409);
  assert.equal((await f.post('task-options', { name, clothingMode: 'auto' })).status, 200);
  await put(root, 'dressup.json', JSON.stringify({ version: 1, dressed: false, reason: '当前画幅只有脸部', source: 'agent' }));
  assert.equal((await snapshot(root, name, f.dir)).clothingSkipReason, undefined);
  await recordStep(root, 'part-layering/step06_base','completed',{outputs:['dressup.json']});
  const state = await snapshot(root, name, f.dir);
  assert.equal(state.clothingSkipReason, '当前画幅只有脸部');
  for (const lane of state.sections.filter(section => section.id.startsWith('clothing-'))) {
    assert.equal(lane.status, 'skipped');
    assert.equal(lane.summary, state.clothingSkipReason);
  }
  assert.equal((await f.post('task-options', { name, clothingMode: 'off' })).status, 400);
});
