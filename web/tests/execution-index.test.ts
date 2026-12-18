import { recordStep } from './execution-fixture.ts';
import { managedTask, stubHistoryReader } from '../../.agents/skills/live2d-maker/shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { AgentIndex } from '../../.agents/skills/live2d-maker/shared/agents/assignments.ts';
import { configureRun, saveRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';
import { snapshot } from '../snapshot.ts';
import { processFileList } from '../process-files.js';

test('预览只读生效请求的回复与工具结论，同一步聚合工作区并共用 1000 文件限制', async t => {
  const runs = await mkdtemp(join(tmpdir(), 'astra-index-')), root = join(runs, 'test');
  await mkdir(root);
  t.after(() => rm(runs, { recursive: true, force: true }));
  const dir = 'part-layering/step05_simplified', executionId = 'e1';
  const index = await AgentIndex.open(root, 'write');
  const put = async (path: string, data: unknown) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), JSON.stringify(data));
  };
  const run = await configureRun({ name: 'test', standard: false }, root);
  run.executions = { [dir]: executionId };
  await saveRun(root, run);
  const evidence = 'workspace/' + dir + '/002/views/marked.png';
  const units = [];
  for (const id of ['painting', 'review']) {
    const owner = await index.allocate({ id, step: dir, executionId, work: id, dir, reason: 'start' });
    const request = 'agents/' + owner.sessionId + '/requests/';
    units.push({ id, assignment: id, requestId: 'accepted', state: 'completed', role: id === 'review' ? 'review' : 'reviewed' });
    await put(request + 'accepted/result.json', { status: 'completed', finalResponse: id === 'review' ? 'not the verdict' : '最后的解释' });
    await put(request + 'unrelated/result.json', { status: 'completed', finalResponse: 'unrelated' });
    if (id === 'review') await put(request + 'accepted/review.json', {
      tool: 'submit_review', requestId: 'accepted', scope: { executionId, assignment: id, unit: id },
      result: { verdict: 'pass', summary: '通过的依据', evidence: [evidence] },
    });
  }
  await put('agents/progress/e1.json', { executionId, dir, step: dir, baseCommit: 'b'.repeat(40), state: 'completed', units });
  await put(evidence, 1);
  await put('workspace/' + dir + '/001/draft.png', 1);
  const ui = await snapshot(root, 'test', dirname(root));
  assert.deepEqual(ui.errors, []);
  const section = ui.sections.find(s => s.id === 'part-layering')!;
  assert.equal(section.states.simplified, 'done');
  assert.deepEqual(section.replies?.simplified.map(reply => reply.text), ['最后的解释', '通过的依据']);
  assert.deepEqual(section.replies?.simplified[1].evidence, [evidence]);
  assert.ok(!ui.files.some(file => file.startsWith('agents/')));
  const base = section.workspaces!.simplified;
  assert.equal(base, 'workspace/' + dir);
  const items = processFileList([...ui.files, ...Array.from({ length: 1100 }, (_, i) => base + '/001/' + i + '.png')], [base]);
  assert.equal(items.shown, 1000);
  assert.ok(items.folders.some(folder => folder.files.includes(evidence)));
  await t.test('浏览器展示当前请求的摘要、审阅证据和同一步的过程文件', async t => {
    const { url } = await startWorkbench(t, { defaultDir: runs, settingsPath: join(runs, 'settings.json') });
    const page = await openPage(t);
    if (!page) return;
    page.setDefaultTimeout(10_000);
    await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url + '/?name=test&page=preview&stage=0');
    const node = page.locator('[data-node="0:simplified"]');
    await node.locator('.agent-reply').last().waitFor();
    await node.locator('[data-unit="painting"] summary').click();
    assert.ok(await node.locator('.agent-reply').first().isVisible());
    assert.deepEqual(await node.locator('.agent-reply').allTextContents(), ['最后的解释', '通过的依据']);
    assert.equal(await node.locator('.report-evidence').count(), 1);
    assert.match(await node.locator('.process-files > summary').first().innerText(), /2 个过程文件/);
    assert.deepEqual(errors, []);
  });
});

test('同名 KRA 的早期卡片只读对应交付，当前卡片实时读取，重试后旧链接失效', async t => {
  const runs = await realpath(await mkdtemp(join(tmpdir(), 'astra-versions-'))), root = join(runs, 'case');
  await mkdir(root);
  t.after(() => rm(runs, { recursive: true, force: true }));
  stubHistoryReader(t);
  const task = await managedTask(root);
  const path = 'base-character.kra', dir = 'raster-layering';
  for (const id of ['step01', 'step02']) {
    await writeFile(join(root, path), id);
    await task.seed(dir, [path], id);
  }
  const id = task.state.executions![dir + '/step01'];
  const head = await task.history.head();
  await writeFile(join(root, path), 'live');
  const ui = await snapshot(root, 'case', runs);
  const versions = ui.sections.find(s => s.id === dir)?.versions;
  assert.equal(versions?.step01[path], id);
  assert.equal(versions?.step02, undefined);
  const { url } = await startWorkbench(t, { defaultDir: runs, settingsPath: join(runs, 'settings.json') });
  const request = (file: string, execution?: string) => fetch(url + '/artifact?' +
    new URLSearchParams({ name: 'case', path: file, dir: runs, ...(execution && { execution }) }));
  assert.equal(await (await request(path, id)).text(), 'step01');
  await assert.rejects(lstat(join(root, '.cache/step-versions')), { code: 'ENOENT' });
  assert.equal(await (await request(path)).text(), 'live');
  assert.equal((await request('clothing.kra', id)).ok, false);
  assert.equal((await request('agents/agent.jsonl', id)).ok, false);
  assert.equal((await request(path, head)).ok, false);
  assert.equal(await task.history.head(), head);
  await t.test('浏览器区分两个步骤的文件链接', async t => {
    const page = await openPage(t);
    if (!page) return;
    await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
    await page.goto(url + '/?name=case&page=preview&stage=1');
    for (const step of ['step01', 'step02']) {
      const link = page.locator('[data-node="1:' + step + '"] a.artifact-file').first();
      const href = new URL((await link.getAttribute('href', { timeout: 6000 }))!, url);
      assert.equal(href.searchParams.get('execution'), step === 'step01' ? id : null);
      assert.equal(await (await fetch(href)).text(), step === 'step01' ? 'step01' : 'live');
    }
  });
  // The live preview above includes an unsaved-to-Git manual edit.
  await assert.rejects(task.recover(dir + '/step01', 'retry'), /手工修改.*base-character\.kra/);
  assert.equal(await (await request(path)).text(), 'live');
  assert.equal(await (await request(path, id)).text(), 'step01');
  await writeFile(join(root, path), await task.history.read(head, path));
  await task.recover(dir + '/step01', 'retry');
  assert.equal((await request(path, id)).ok, false);
  assert.notEqual(await task.history.head(), head);
  assert.equal((await task.history.read(head, path)).toString(), 'step02');
});

test('历史 KRA、SVG 和视频分段可从提交直接读取，不落地步骤副本', async t => {
  const runs = await realpath(await mkdtemp(join(tmpdir(), 'astra-media-'))), root = join(runs, 'case');
  t.after(() => rm(runs, { recursive: true, force: true }));
  stubHistoryReader(t);
  const task = await managedTask(root);
  const png = await sharp({ create: { width: 12, height: 8, channels: 4, background: '#aabbcc' } }).png().toBuffer();
  const files = ['character.kra', 'preview.svg', 'clip.mp4'];
  await writeFile(join(root, files[0]), zipSync({ 'mergedimage.png': png }));
  await writeFile(join(root, files[1]), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
  await writeFile(join(root, files[2]), 'abcdefgh');
  await task.seed('character-assembly', files, 'step01');
  const execution = task.state.executions!['character-assembly/step01'];
  for (const file of files) await writeFile(join(root, file), 'live');
  const { url } = await startWorkbench(t, { defaultDir: runs, settingsPath: join(runs, 'settings.json') });
  const asset = (path: string, preview = '') => url + '/artifact?' + new URLSearchParams({ dir: runs, name: 'case', path, execution, preview });
  for (const [path, preview] of [[files[0], 'kra'], [files[1], 'content']]) {
    const image = await fetch(asset(path, preview));
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal((await sharp(Buffer.from(await image.arrayBuffer())).metadata()).format, 'png');
  }
  const clip = await fetch(asset(files[2]), { headers: { Range: 'bytes=2-4' } });
  assert.equal(clip.status, 206);
  assert.equal(await clip.text(), 'cde');
  await assert.rejects(lstat(join(root, '.cache/step-versions')), { code: 'ENOENT' });
});

test('步骤卡片和复制按钮保留完整多行阻断原因', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'astra-reason-')), root = join(dir, 'case');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reason = '缺少上游画稿 ' + '细节'.repeat(250) + '\n核对图层 <hair> 和遮挡关系。';
  const { run } = await recordStep(root, 'raster-layering/step01', 'blocked');
  run.status = 'blocked';
  run.sections['raster-layering'] = { status: 'blocked', summary: reason, updatedAt: new Date().toISOString() };
  await saveRun(root, run);
  const section = (await snapshot(root, 'case', dir)).sections.find(s => s.id === 'raster-layering')!;
  assert.equal(section.messages.step01, reason);
  const { url } = await startWorkbench(t, { defaultDir: dir, settingsPath: join(dir, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(url + '/?name=case&page=preview&stage=1');
  const card = page.locator('[data-node="1:step01"] .error-box').first();
  await card.waitFor({ timeout: 8000 });
  assert.equal(await card.locator('.status-error').textContent(), reason);
  assert.equal(await card.locator('[data-copy-error]').getAttribute('data-copy-error'), reason);
});
