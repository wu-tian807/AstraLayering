import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdir, mkdtemp, realpath, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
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
import { readRoleSession } from '../../.agents/skills/live2d-maker/shared/part/role-session.ts';
import { seedReusablePart } from '../../.agents/skills/live2d-maker/shared/tests/upstream-fixture.ts';
import { saveSvgChildren } from '../../.agents/skills/live2d-maker/shared/part/svg-layer-agents.ts';

type WorkbenchOptions = NonNullable<Parameters<typeof createWorkbench>[0]>;
async function fixture(t: any, start?: WorkbenchOptions['start'], preflight: WorkbenchOptions['preflight'] = async () => {}, initialKrita?: string,
  upscale: WorkbenchOptions['upscale'] = async () => ({ supported: true })) {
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
    await put(task, 'character-assembly/step01/.running', '');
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
  assert.equal((await f.post('task-options', { name: 'test', live: true })).status, 400);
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
  assert.equal((await f.post('task-options', { name: 'test', jobs: 5 })).status, 200);
  assert.equal((await readRun(task))!.jobs, 5);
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
  await put(root, 'shadow/step01_mask/.running');
  for (const path of ['normal.png', 'depth.png', 'report.md', '.completed']) await put(root, 'normal-depth/step01_normal-depth/' + path);
  const value = await snapshot(root, name, f.dir);
  const stage = (id: string) => value.sections.find(section => section.id === id)!;
  assert.equal(stage('shadow').states.step01, 'interrupted');
  assert.equal(stage('normal-depth').states.step01, 'done');
  assert.equal((await f.post('task-options', { name, normalDepth: false })).value.normalDepth, false);
  assert.equal((await snapshot(root, name, f.dir)).run?.normalDepth, false);
  assert.equal(await readFile(join(root, 'normal-depth/step01_normal-depth/depth.png'), 'utf8'), 'content');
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
  // Agent records stay server-side; a legacy request workspace is process output.
  await put(f.dir, 'test/part-layering/agents/draw/auth-settings.json', '{"env":{"ANTHROPIC_API_KEY":"secret"}}');
  await put(f.dir, 'test/part-layering/agents/draw/request.json', '{}');
  await put(f.dir, 'test/part-layering/agents/draw/workspace/draft.png');
  await put(f.dir, 'test/part-layering/step09_outline/body/workspace/agents/note.txt');
  assert.equal((await fetch(artifact('part-layering/agents/draw/auth-settings.json'))).status, 400);
  assert.equal((await fetch(artifact('part-layering/agents/draw/request.json'))).status, 400);
  assert.equal((await fetch(artifact('part-layering/agents/draw/workspace/draft.png'))).status, 200);
  assert.equal((await fetch(artifact('part-layering/step09_outline/body/workspace/agents/note.txt'))).status, 200);
  const listed = (await snapshot(join(f.dir, 'test'), 'test', f.dir)).files;
  assert.ok(!listed.some(path => /agents\/draw\/(auth-settings|request)\.json$/.test(path)));
  assert.ok(listed.includes('part-layering/agents/draw/workspace/draft.png'));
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

test('snapshots distinguish part markers, raster review outcomes, missing outputs and dead runners', async t => {
  const f = await fixture(t), task = join(f.dir, 'test');
  await mkdir(task);
  await put(task, 'part-layering/groups.json', JSON.stringify({ groups: [{ id: 'body', groups: [] }] }));
  await put(task, 'part-layering/parts/body.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await put(task, 'part-layering/preview.svg');
  let value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[0].states.merge, 'pending', 'a merge output without its step marker is a leftover');
  await put(task, 'part-layering/step09_outline/body/.completed');
  await put(task, 'part-layering/step13_merge/.running');
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.status, 'untracked');
  assert.equal(value.sections[0].states.standard, 'pending');
  assert.equal(value.sections[0].states.merge, 'interrupted');
  assert.deepEqual(value.sections[0].groups[0].webPhases, { outline: 'done', children: 'pending' });
  const prefix = 'clothing-raster-layering/step01/';
  for (const path of ['.completed', 'clothing-depth.kra', 'report.md']) await put(task, prefix + path);
  await put(task, prefix + 'review-01.md', '结论：通过\n逐层核对完毕。');
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[3].states.step01, 'done');
  assert.equal(value.sections[3].states['review-02'], 'skipped');
  await rm(join(task, prefix, 'clothing-depth.kra'));
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[3].states.step01, 'done');
  assert.equal(value.sections[3].messages.step01, undefined);
  await put(task, prefix + 'clothing-depth.kra');
  await put(task, prefix + 'review-01.md', '结论：需要修复\n修复轮廓。');
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[3].states.step01, 'done');
  for (const phase of ['01', '02']) {
    await put(task, prefix + 'review-' + phase + '.md', '结论：需要修复\n修复轮廓。');
    await put(task, prefix + 'repair-' + phase + '.md', '结论：已修复\n完成逐层检查。');
  }
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[3].states.step01, 'done');
  // An unmarked step directory is a leftover the next run deletes and redoes.
  await put(task, 'clothing-raster-layering/step02/clothing-depth.kra');
  value = await snapshot(task, 'test', f.dir);
  assert.equal(value.sections[3].states.step02, 'pending');
  assert.equal(value.sections[3].messages.step02, undefined);
  await rm(join(task, 'clothing-raster-layering/step02'), { recursive: true });
  const run = await configureRun({ name: 'test', dir: f.dir, from: 'clothing-raster-layering', to: 'clothing-raster-layering' }, task);
  run.status = 'running'; run.runner = { id: 'dead', pid: 2147483647, startedAt: new Date().toISOString() };
  await saveRun(task, run);
  assert.equal((await snapshot(task, 'test', f.dir)).status, 'interrupted');
  await put(task, 'part-layering/groups.json', '{broken');
  assert.match((await snapshot(task, 'test', f.dir)).errors.join(), /groups.json/);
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

test('shadow reference routes serve only bundled guides, and inspection previews use declared files', async t => {
  const f=await fixture(t);
  for(const name of ['skirt','hair']) {
    const response=await fetch(f.url+'/shadow-reference/'+name+'.png');assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');
    const meta=await sharp(Buffer.from(await response.arrayBuffer())).metadata();assert.equal(meta.width,2048);assert.equal(meta.height,1280);
  }
  assert.equal((await fetch(f.url+'/shadow-reference/native_worker.py')).status,404);
  const {shadowInspectionArtifacts}=await import(new URL('../progress.js',import.meta.url).href);
  const path='shadow/step01_mask/inspection/relation-001-review.png';
  assert.deepEqual(shadowInspectionArtifacts([path,'shadow/step01_mask/inspection/native-123/offset.png','shadow/step01_normal-depth/inspection/relation-000-review.png']).map((a:any)=>a.path),[path]);
});

test('raster step output stays available until that step has a current agent call', async t => {
  const f = await fixture(t), task = join(f.dir, 'case');
  await mkdir(task);
  const run = await configureRun({ name: 'case', dir: f.dir, from: 'character-assembly', to: 'character-assembly' }, task);
  run.status = 'running'; run.activeSections = ['character-assembly'];
  run.runner = { id: 'assembly-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  await saveRun(task, run);
  const release = await acquireTaskLock(task); t.after(async () => { await release(); });
  await put(task, 'character-assembly/step01/.running');
  await put(task, 'character-assembly/step01/character-assembled.kra');
  let value = await snapshot(task, 'case', f.dir);
  assert.equal(value.sections.find(section => section.id === 'character-assembly')!.states.step01, 'available');
  await put(task, 'character-assembly/agents/steps/step01/request.json', JSON.stringify({ task: { step: 'step01', name: 'assembly' } }));
  value = await snapshot(task, 'case', f.dir);
  assert.equal(value.sections.find(section => section.id === 'character-assembly')!.states.step01, 'running');
  await put(task, 'character-assembly/agents/steps/step01/result.json', JSON.stringify({ status: 'completed' }));
  value = await snapshot(task, 'case', f.dir);
  const settling = value.sections.find(section => section.id === 'character-assembly')!;
  assert.equal(settling.states.step01, 'running');
  assert.ok(settling.messages.step01);
  await put(task, 'character-assembly/step01/.completed');
  value = await snapshot(task, 'case', f.dir);
  assert.equal(value.sections.find(section => section.id === 'character-assembly')!.states.step01, 'done');
});


test('shadow keeps a finished current call running until its step delivery is committed', async t => {
  const f = await fixture(t), task = join(f.dir, 'case'); await mkdir(task);
  const run = await configureRun({ name: 'case', dir: f.dir, from: 'shadow', to: 'shadow' }, task);
  run.status = 'running'; run.activeSections = ['shadow'];
  run.runner = { id: 'shadow-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  await saveRun(task, run); const release = await acquireTaskLock(task); t.after(async () => { await release(); });
  await put(task, 'shadow/step01_mask/.running'); await put(task, 'shadow/step01_mask/report.md.tmp', 'draft');
  await put(task, 'shadow/agents/draw/request.json', JSON.stringify({ task: { outputDirectory: 'shadow/step01_mask' } }));
  await put(task, 'shadow/agents/draw/result.json', JSON.stringify({ status: 'completed' }));
  const value = (await snapshot(task, 'case', f.dir)).sections.find(section => section.id === 'shadow')!;
  assert.equal(value.states.step01, 'running'); assert.ok(value.messages.step01);
});

test('raster review shows activity only for its live call, including retry waits', async t => {
  const f = await fixture(t), task = join(f.dir, 'case');
  await mkdir(task);
  const run = await configureRun({ name: 'case', dir: f.dir, from: 'clothing-raster-layering', to: 'clothing-raster-layering' }, task);
  run.status = 'running'; run.activeSections = ['clothing-raster-layering'];
  run.runner = { id: 'clothing-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  await saveRun(task, run);
  const release = await acquireTaskLock(task); t.after(async () => { await release(); });
  const section = 'clothing-raster-layering', attempts = `${section}/agents/steps/step01/attempts.jsonl`;
  await put(task, `${section}/step01/.running`);
  await put(task, `${section}/step01/report.md`, '绘制完成');
  const get = async () => (await snapshot(task, 'case', f.dir)).sections.find(item => item.id === section)!;
  let value = await get();
  assert.equal(value.states.step01, 'available'); assert.equal(value.states['review-01'], 'pending');

  const attempt = (phase: string) => JSON.stringify({ phase, startedAt: new Date(Date.now() - 100).toISOString() }) + '\n';
  await put(task, attempts, attempt('repair-check-1'));
  await put(task, `${section}/agents/check/request.json`, JSON.stringify({ task: { outputDirectory: `${section}/step01` } }));
  value = await get();
  assert.equal(value.states.step01, 'running'); assert.equal(value.states['review-01'], 'pending');

  await put(task, `${section}/agents/check/result.json`, '{}');
  await appendFile(join(task, attempts), attempt('review-01'));
  await put(task, `${section}/agents/review/request.json`, JSON.stringify({ task: { outputDirectory: `${section}/step01` } }));
  value = await get();
  assert.equal(value.states['review-01'], 'running');
  await put(task, `${section}/agents/review/retry-wait.json`, JSON.stringify({ until: new Date(Date.now() + 60000).toISOString(), error: '429 review' }));
  value = await get();
  assert.equal(value.states['review-01'], 'throttled'); assert.equal(value.messages['review-01'], '429 review');
  await put(task, `${section}/agents/review/result.json`, '{}');
  value = await get();
  assert.equal(value.states['review-01'], 'running');
  assert.ok(value.messages['review-01']);
});

test('开始、继续、恢复、重试先检查 Krita：不可用则 409 且不改动步骤，填写新路径后按同一操作运行', async t => {
  const started: any[] = [];
  const check = async (path: string) => { if (!path.endsWith('good-krita')) throw new Error('不存在或不可执行'); return { executable: path, version: 'test' }; };
  const f = await fixture(t, async options => { started.push(options); return 456; }, options => preflightKrita(options, check)), task = join(f.dir, 'case');
  const oldKrita = join(f.base, 'old-krita'), newKrita = join(f.base, 'good-krita');
  await mkdir(task);
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false, krita: oldKrita }, task));
  await put(task, 'part-layering/step09_outline/head/.running', JSON.stringify({ inputs: {} }));
  await put(task, 'part-layering/agents/sessions/draw.json', JSON.stringify({ threadId: 'thread-1' }));
  for (const [path, value] of [['start', {}], ['task-action', { action: 'retry' }], ['task-action', { action: 'resume' }]] as const) {
    const refused = await f.post(path, { name: 'case', ...value });
    assert.equal(refused.status, 409, path); assert.deepEqual(refused.value.krita, { path: oldKrita });
    assert.ok(refused.value.error.includes(oldKrita));
  }
  assert.equal(started.length, 0);
  assert.equal(JSON.parse(await readFile(join(task, 'part-layering/agents/sessions/draw.json'), 'utf8')).threadId, 'thread-1');
  const resumed = await f.post('task-action', { name: 'case', action: 'resume', krita: newKrita });
  assert.equal(resumed.status, 202); assert.match(resumed.value.message, /thread-1/);
  assert.equal(started.length, 1); assert.equal(started[0].krita, newKrita);
});

test('任务操作接口：恢复、重试人物与衣服分块的未完成步骤后按保存的路线重新运行，快照列出未完成步骤', async t => {
  const started: any[] = [];
  const f = await fixture(t, async options => { started.push(options); return 456; }), task = join(f.dir, 'case');
  await mkdir(task);
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false }, task));
  for (const section of ['part-layering', 'clothing-part-layering']) {
    await put(task, `${section}/step09_outline/head/.running`, JSON.stringify({ inputs: {} }));
    await put(task, `${section}/agents/sessions/draw.json`, JSON.stringify({ threadId: 'thread-' + section }));
  }
  const sections = (await snapshot(task, 'case', f.dir)).sections;
  for (const id of ['part-layering', 'clothing-part-layering']) {
    assert.deepEqual(sections.find(section => section.id === id)!.steps, [{ id: 'step09_outline/head', status: 'running', session: true }]);
  }
  const resumed = await f.post('task-action', { name: 'case', action: 'resume' });
  assert.equal(resumed.status, 202); assert.equal(resumed.value.pid, 456);
  assert.match(resumed.value.message, /thread-part-layering/); assert.match(resumed.value.message, /thread-clothing-part-layering/);
  for (const section of ['part-layering', 'clothing-part-layering']) {
    await assert.rejects(readFile(join(task, `${section}/agents/sessions/draw.json`)), { code: 'ENOENT' });
  }
  const retried = await f.post('task-action', { name: 'case', action: 'retry' });
  assert.equal(retried.status, 202);
  for (const section of ['part-layering', 'clothing-part-layering']) {
    await assert.rejects(readFile(join(task, `${section}/step09_outline/head/.running`)), { code: 'ENOENT' });
  }
  assert.equal(started.length, 2); assert.equal(started[0].name, 'case'); assert.equal(started[0].from, undefined);
  const refused = await f.post('task-action', { name: 'case', action: 'retry' });
  assert.equal(refused.status >= 400, true);
  assert.equal(started.length, 2);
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
    const refs = join(directory, 'references'), baseSubject = join(refs, 'base-subject.png');
    await mkdir(refs);
    await sharp({ create: { width: 100, height: 100, channels: 4, background: '#fff' } }).png().toFile(baseSubject);
    const run = await configureRun({ name: 'case', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering', jobs: 3 }, task);
    await saveRun(task, run);
    const delivered = workingTurn(directory), restarted: string[] = [];
    let initial = true;
    const agents = mockAgents(async (turn, signal) => {
      const [id] = layerInputs(turn).todo, root = id.split('/')[0];
      const workspace = join(directory, 'step09_outline', root, 'children/piece/workspace');
      if (initial && root !== 'body') {
        await put(workspace, 'note.txt', id);
        throw new Error('interrupted root');
      }
      if (!initial) {
        restarted.push(root);
        const note = readFile(join(workspace, 'note.txt'), 'utf8');
        if (action === 'retry') await assert.rejects(note, { code: 'ENOENT' });
        else assert.equal(await note, id);
      }
      return delivered(turn, signal);
    });
    const draw = () => runSvgLayering({ profile, directory, groups: null, range: { from: 9, to: 9 },
      references: { directory: refs, baseSubject, simplifiedSubject: baseSubject }, agentConcurrency: run.jobs },
      agents, fixtureEnvironment(directory));
    await assert.rejects(draw(), /interrupted root/);
    const sessions = () => Promise.all(roots.slice(0, 2).map(async id => (await readRoleSession(directory, 'draw', 'depth02-' + id))?.threadId));
    const previous = await sessions();
    assert.ok(previous.every(Boolean) && previous[0] !== previous[1]);
    const sibling = join(directory, 'parts/body/piece.svg'), saved = await readFile(sibling);
    initial = false;
    const result = await f.post('task-action', { name: 'case', action });
    assert.equal(result.status, 202, JSON.stringify(result.value));
    assert.deepEqual(restarted.sort(), ['face', 'hair']);
    const current = await sessions();
    assert.ok(current.every(Boolean) && current[0] !== current[1]);
    for (const [index, id] of current.entries()) assert.equal(id === previous[index], action === 'continue');
    assert.deepEqual(await readFile(sibling), saved);
    assert.equal((await snapshot(task, 'case', f.dir)).sections[0].states.outline, 'done');
  });
}

test('single-step HTTP retry resets only the requested branch and refreshes the snapshot', async t => {
  const f = await fixture(t, async () => assert.fail('single-step recovery must wait for an explicit start'));
  const task = join(f.dir, 'case'), section = 'part-layering', root = join(task, section);
  await seedInitialGroups(root, [{ id: 'face' }, { id: 'hair', kind: 'part' }]);
  await seedGeometry(root, 'face');
  await seedGeometry(root, 'face/eyes', undefined, false);
  await saveSvgChildren(root, 'face', [{ id: 'face/eyes', kind: 'part' }], 'fixture');
  const hair = await seedReusablePart(root, 'hair');
  await put(root, 'agents/sessions/draw.json', JSON.stringify({ threadId: 'shared-draw', harness: 'codex' }));
  const retry = (step: string) => f.post('step-action', { name: 'case', section, step, action: 'retry' });
  const release = await acquireTaskLock(task);
  try {
    assert.equal((await retry('step09_outline/face')).status, 400);
    assert.equal((await retry('step09_outline/../step08_initial')).status, 400);
    await readFile(join(root, 'parts/face.svg'));
  } finally { await release(); }

  assert.deepEqual(await retry('step09_outline/face'), {
    status: 200, value: { message: 'step09_outline/face：已删除步骤产物、会话；下次运行重做该步骤。' },
  });
  const response = await fetch(f.url + '/api/snapshot?' + new URLSearchParams({ dir: f.dir, name: 'case' }));
  assert.equal(response.status, 200);
  const current = await response.json() as Awaited<ReturnType<typeof snapshot>>;
  const lane = current.sections.find(lane => lane.id === section)!;
  assert.deepEqual(lane.groups.map(group => [group.id, group.groups.length, group.webPhases.outline]), [
    ['face', 0, 'pending'], ['hair', 0, 'done'],
  ]);
  assert.equal(lane.threadId, null);
  assert.deepEqual(await readFile(hair.published), hair.png);
});

test('a completed outline requires its formal SVG and shows the published PNG when present', { timeout: 45_000 }, async t => {
  const starts: string[] = [], f = await fixture(t, async options => { starts.push(options.name); return 321; });
  const task = join(f.dir, 'case'), root = join(task, 'part-layering');
  await seedInitialGroups(root, [{ id: 'hair', kind: 'part' }]);
  const hair = await seedReusablePart(root, 'hair');
  await saveRun(task, await configureRun({ name: 'case', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering' }, task));
  const page = await openPage(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(f.url + '/?name=case&page=preview&stage=0');
  await page.locator('[data-cycle="0"] .cycle-context [data-group-toggle]').evaluate(button => (button as HTMLButtonElement).click());
  const phase = page.locator('[data-phase="0:outline"]'), retry = page.locator('[data-step-toolbar="retry"]');
  await phase.getByAltText('已发布部件 PNG').waitFor();
  assert.equal(await retry.isEnabled(), false);

  await rm(hair.published);
  await phase.getByAltText('已发布部件 PNG').waitFor({ state: 'hidden' });
  assert.equal(await retry.isEnabled(), false);

  await rm(join(root, 'parts/hair.svg'));
  const missing = phase.getByText('缺少交付产物：parts/hair.svg', { exact: true });
  await missing.waitFor();
  assert.equal(await retry.isEnabled(), true);
  assert.equal(await page.locator('[data-step-toolbar="resume"]').isEnabled(), false);
  let confirmation = '';
  page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.accept(); });
  const response = page.waitForResponse(value => value.url().endsWith('/api/task-action'));
  await retry.click();
  assert.equal((await response).status(), 202);
  assert.match(confirmation, /人物分块 step09_outline\/hair/);
  await phase.getByText('待执行', { exact: true }).waitFor();
  assert.equal(await missing.count(), 0);
  await assert.rejects(readFile(join(root, 'step09_outline/hair/.completed')), { code: 'ENOENT' });
  assert.deepEqual(starts, ['case']);
});

test('part snapshots select the current role thread and fall back to preparation sessions in both sections', async t => {
  const f = await fixture(t), task = join(f.dir, 'case');
  const sections = ['part-layering', 'clothing-part-layering'] as const;
  const thread = async (section: typeof sections[number]) => (await snapshot(task, 'case', f.dir))
    .sections.find(lane => lane.id === section)!.threadId;
  for (const section of sections) {
    const prep = section === 'part-layering' ? 'step06_base' : 'step01_preparation';
    const marker = `${section}/${prep}/.running`;
    await put(task, marker, '');
    await put(task, `${section}/agents/steps/${prep}/session.json`, JSON.stringify({ threadId: `${section}-prep` }));
    assert.equal(await thread(section), `${section}-prep`);

    await rename(join(task, marker), join(task, `${section}/${prep}/.completed`));
    await put(task, `${section}/step09_outline/body/.completed`, '');
    await put(task, `${section}/agents/sessions/draw.json`, JSON.stringify({ threadId: `${section}-draw` }));
    assert.equal(await thread(section), `${section}-draw`);

    await put(task, `${section}/step12_children/body/.running`, '');
    await put(task, `${section}/agents/sessions/groups.json`, JSON.stringify({ threadId: `${section}-groups` }));
    assert.equal(await thread(section), `${section}-groups`);
  }
});

for (const [section, index] of [['part-layering', 0], ['clothing-part-layering', 2]] as const) {
  test(`${section}: the workbench displays the SVG, published PNG and extraction as separate artifacts`, { timeout: 45_000 }, async t => {
    const f = await fixture(t), task = join(f.dir, 'case');
    const outline = `${section}/step09_outline/body`, children = `${section}/step12_children/body`;
    const draft = `${outline}/workspace/outline.draft.svg`, extracted = `${outline}/workspace/extracted.png`;
    const incoming = `${outline}/workspace/extracted.incoming.png`;
    const final = `${section}/parts/body.svg`, published = `${section}/parts/body.png`, childrenReport = `${children}/children.json`;
    await put(task, `${section}/groups.json`, JSON.stringify({ groups: [{ id: 'body', kind: 'part' }] }));
    await put(task, 'part-layering/step06_base/decision.json', JSON.stringify({ version: 1, dressed: true, reason: '衣服需要拆分', source: 'agent' }));
    await put(task, 'part-layering/step06_base/.completed', '');
    await put(task, `${outline}/.running`, '');
    await put(task, `${section}/agents/sessions/draw.json`, JSON.stringify({ threadId: `thread-${section}`, harness: 'codex' }));
    await put(task, childrenReport, JSON.stringify({ groupId: 'body', groups: [] }));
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
    await cycle.locator('.cycle-context [data-group-toggle]').evaluate(button => (button as HTMLButtonElement).click());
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
    assert.equal(await cycle.locator(`[data-phase="${index}:children"] ${buttonFor(childrenReport)}`).count(), 1);
    await panel.locator(buttonFor(draft)).evaluate(button => (button as HTMLButtonElement).click());
    const inspector = page.locator('.output-inspector');
    await inspector.locator('img[data-svg-artifact]').waitFor({ state: 'attached' });

    await mkdir(join(task, section, 'parts'), { recursive: true });
    await rename(join(task, draft), join(task, final));
    await writeFile(join(task, published), Buffer.from(await imageUpload(), 'base64'));
    await writeFile(join(task, extracted), Buffer.from(await imageUpload(), 'base64'));
    await rename(join(task, outline, '.running'), join(task, outline, '.completed'));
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
  await put(task, 'nine-axis/step03_angles/model/.running', '');
  await put(task, 'nine-axis/step03_angles/model/deformers.json', 'up author');
  await put(task, 'nine-axis/agents/steps/step03_angles/model/session.json', JSON.stringify({ threadId: 'up-thread' }));
  await put(task, 'part-layering/step09_outline/head/.running', '');
  await put(task, 'part-layering/agents/sessions/draw.json', JSON.stringify({ threadId: 'part-thread' }));
  const response = await f.post('task-action', { name: 'case', action: 'resume', section: 'nine-axis' });
  assert.equal(response.status, 202);
  assert.equal(started[0].from, 'nine-axis'); assert.equal(started[0].to, 'nine-axis');
  assert.equal(await readFile(join(task, 'nine-axis/step03_angles/model/deformers.json'), 'utf8'), 'up author');
  assert.equal((await jsonFile(task, 'part-layering/agents/sessions/draw.json'))!.threadId, 'part-thread');
  assert.equal(await jsonFile(task, 'nine-axis/agents/steps/step03_angles/model/session.json'), undefined);
  const wrongSection = await f.post('task-action', { name: 'case', action: 'retry', section: '6' });
  assert.equal(wrongSection.status, 400);
  const wrongScope = await f.post('task-action', { name: 'case', action: 'retry', section: 'nine-axis', step: 'step03_angles/model/up' });
  assert.equal(wrongScope.status, 400);
  assert.equal(started.length, 1);
});

test('新建人物任务必须选择姿态，且 --live 在内核迁移期暂不可用', async t => {
  const f = await fixture(t, async () => assert.fail('无效路线不能启动'));
  const name = 'pose-choice', upload = await imageUpload();
  const missing = await f.post('tasks', { name, upload });
  assert.equal(missing.status, 400);
  assert.match(missing.value.error, /--standard.*--no-standard/);
  for (const standard of [false, true]) {
    const unavailable = await f.post('tasks', { name, upload, standard, live: true });
    assert.equal(unavailable.status, 400);
    assert.match(unavailable.value.error, /--live.*暂不可用/);
  }
  await assert.rejects(readFile(join(f.dir, name, 'run.json')), { code: 'ENOENT' });
  assert.equal((await f.post('tasks', { name, upload, standard: false })).status, 201);
  assert.equal((await f.post('task-options', { name, live: true })).status, 400);
  assert.equal((await f.post('start', { name, live: true })).status, 409);
  const recorded = await readRun(join(f.dir, name));
  assert.equal(recorded?.standard, false);
  assert.equal(recorded?.live, false);
});

test('web rejects --live while allowing legacy live tasks to turn live off or run explicit routes', async t => {
  const starts: { options: any; live?: boolean }[] = [];
  const f = await fixture(t, async options => {
    const configured = await configureRun(options, join(f.dir, options.name), { execution: true });
    starts.push({ options, live: configured.live });
    return 456;
  });
  const name = 'live-off';
  assert.equal((await f.post('tasks', { standard: true, name, upload: await imageUpload(), live: false })).status, 201);
  const directory = join(f.dir, name);
  const run = await readRun(directory);
  assert.equal(run?.live, false); assert.equal(run?.to, 'shadow');
  const previous = await readFile(join(directory, 'run.json'), 'utf8');
  assert.equal((await f.post('start', { name, live: true })).status, 409);
  for (const action of ['continue', 'resume', 'retry']) {
    await put(directory, 'raster-layering/step02/.running', '{}');
    assert.equal((await f.post('task-action', { name, action, live: true })).status, 409);
    const recovery = await f.post('task-action', { name, action });
    assert.equal(recovery.status, 202, recovery.value.error);
    assert.equal(starts.at(-1)?.live, false);
  }
  assert.equal(await readFile(join(directory, 'run.json'), 'utf8'), previous);
  assert.equal((await f.post('start', { name })).status, 202);
  assert.equal(starts.at(-1)?.options.live, undefined);
  assert.equal(starts.at(-1)?.live, false);
  assert.equal((await f.post('start', { name, live: 'true' })).status, 400);
  // A legacy saved live:true run pointing to nine-axis cannot start until live is turned off or narrowed.
  await saveRun(directory, { ...run!, to: 'nine-axis', live: true });
  assert.equal((await f.post('start', { name })).status, 400);
  assert.equal((await f.post('start', { name, from: 'shadow', to: 'shadow' })).status, 202);
  assert.equal(starts.at(-1)?.options.to, 'shadow');
  const saved = await f.post('task-options', { name, live: false });
  assert.equal(saved.status, 200);
  assert.equal(saved.value.to, 'shadow');
  assert.equal((await f.post('start', { name })).status, 202);
  assert.equal(starts.at(-1)?.live, false);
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
  await put(root, 'part-layering/step06_base/decision.json', JSON.stringify({ version: 1, dressed: false, reason: '当前画幅只有脸部', source: 'agent' }));
  assert.equal((await snapshot(root, name, f.dir)).clothingSkipReason, undefined);
  await put(root, 'part-layering/step06_base/.completed');
  const state = await snapshot(root, name, f.dir);
  assert.equal(state.clothingSkipReason, '当前画幅只有脸部');
  for (const lane of state.sections.filter(section => section.id.startsWith('clothing-'))) {
    assert.equal(lane.status, 'skipped');
    assert.equal(lane.summary, state.clothingSkipReason);
  }
  assert.equal((await f.post('task-options', { name, clothingMode: 'off' })).status, 400);
});
