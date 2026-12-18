import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import type { Locator } from 'playwright';
import { snapshot } from '../snapshot.ts';
import { openPage } from './browser-page.ts';
import { putFile, recordStep } from './execution-fixture.ts';
import { seedUnits } from './unit-fixture.ts';
import { startWorkbench } from './workbench-server.ts';

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'workbench-units-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  return { base, root: join(base, 'case') };
}

test('全流程卡片保留每轮摘要、同会话的多次请求、并行分组与审阅证据', { timeout: 60000 }, async t => {
  const { base, root } = await fixture(t);
  const picture = await sharp({ create: { width: 20, height: 20, channels: 4, background: '#10626c' } }).png().toBuffer();
  const expected = await seedUnits(root, picture);
  const result = await snapshot(root, 'case', base);
  assert.deepEqual(result.errors, []);
  const eyes = result.sections.find(section => section.id === 'facial-rig')!;
  assert.deepEqual(eyes.units?.step06_eyes.map(row => [row.agentNo, row.reply]), [[1, 0], [1, 1], [1, 2]]);
  const { url } = await startWorkbench(t, { defaultDir: base, settingsPath: join(base, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 809, height: 764 } });
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(url + '/?name=case&page=preview&stage=8');
  await page.locator('[data-node="8:step06_eyes"] .agent-reply').last().waitFor();
  assert.equal(await page.locator('.section-lane').count(), result.sections.length);
  for (const { node, phase, count } of expected) {
    const index = node.split(':')[0];
    const card: Locator = page.locator(`[data-node="${node}"]`);
    const files = card.locator(`[data-details="process:${index}:${phase}"]`);
    const activity: Locator = node.endsWith(':layers') ? card.locator('.layer-activity').filter({ has: page.locator(`[data-details="process:${index}:${phase}"]`) }) : card;
    assert.equal(await activity.locator('.nine-task.done').count(), count, node + ' ' + phase);
    assert.equal(await activity.locator('.agent-reply').count(), count, node + ' ' + phase);
    assert.equal(await files.count(), 1, node + ' ' + phase);
    assert.ok(await files.locator('.process-artifacts [data-asset]').count(), node + ' ' + phase);
  }
  const ids = await page.locator('.unit-progress [data-details]').evaluateAll(rows => rows.map(row => row.getAttribute('data-details')));
  assert.equal(ids.length, new Set(ids).size, 'repeated units must have independent expansion state');
  const reviews = page.locator('[data-node="1:step01"]');
  assert.equal(await reviews.locator('.report-evidence').count(), 2);
  assert.equal(await reviews.locator('[data-verdict="revise"]').count(), 1);
  assert.equal(await reviews.locator('[data-verdict="pass"]').count(), 1);
  const eye = page.locator('[data-node="8:step06_eyes"]');
  assert.match(await eye.locator('details[open] .agent-reply').innerText(), /第 3 轮/);
  await eye.locator('[data-unit="initial"] summary').click();
  assert.match(await eye.locator('[data-unit="initial"] .agent-reply').innerText(), /第 1 轮/);
  for (const viewport of [{ width: 809, height: 764 }, { width: 1440, height: 960 }]) {
    await page.setViewportSize(viewport);
    const overflow: string[] = await page.locator('.unit-progress, .unit-progress summary, .step-content').evaluateAll(elements =>
      elements.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
        .map(el => el.closest('[data-node]')?.getAttribute('data-node') + ' ' + el.className));
    assert.deepEqual(overflow, []);
  }
  assert.deepEqual(errors, []);
});

test('不串读错误请求或已替换的会话，保留同一步其他结果', async t => {
  const { base, root } = await fixture(t);
  const work = await recordStep(root, 'facial-rig/step06_eyes', 'interrupted');
  const first = await work.agent('first', 'initial');
  const later = await work.agent('later', 'smile');
  const retry = await work.agent('retry', 'gaze');
  for (const a of [first, later, retry]) {
    a.member.state = 'completed';
    await putFile(root, a.request + '/result.json', { status: 'completed', finalResponse: a.member.id });
  }
  await putFile(root, first.request + '/request.json', { task: { scope: { unit: 'other' } } });
  retry.member.replace = 'retry';
  await work.save();
  const result = await snapshot(root, 'case', base);
  const section = result.sections.find(s => s.id === 'facial-rig')!;
  assert.equal(result.errors.length, 1);
  assert.ok(section.units?.step06_eyes[0].error);
  assert.deepEqual(section.replies?.step06_eyes.map(reply => reply.text), ['smile']);
  assert.deepEqual(section.units?.step06_eyes.map(row => row.reply), [undefined, 0, undefined]);
});

test('中断、阻断、失败和历史交付分别展示，恢复后不再展示上一请求', { timeout: 30000 }, async t => {
  const { base, root } = await fixture(t);
  const work = await recordStep(root, 'facial-rig/step06_eyes', 'interrupted');
  const first = await work.agent('眼睛', 'initial');
  first.member.state = 'completed';
  await putFile(root, first.request + '/result.json', { status: 'completed', finalResponse: '保留第一轮' });
  const next = await work.agent('笑眼', 'smile');
  next.member.state = 'running';
  await work.save();
  const blocked = await recordStep(root, 'body-nine-axis/step02_body-y', 'blocked');
  const a = await blocked.agent('俯仰', 'initial');
  await putFile(root, a.request + '/blocker.json', { tool: 'report_blocker', requestId: a.member.requestId,
    scope: { executionId: blocked.execution.executionId, assignment: a.member.assignment, unit: a.member.id },
    result: { verdict: 'blocked', summary: '缺少上游画稿' } });
  const failed = await recordStep(root, 'body-nine-axis/step03_body-z', 'failed', { name: '侧倾', unit: 'initial' });
  await putFile(root, failed.request + '/result.json', { status: 'completed', finalResponse: '校验失败 <i>原文</i>' });
  await recordStep(root, 'body-nine-axis/step04_zpos', 'completed');
  const { url } = await startWorkbench(t, { defaultDir: base, settingsPath: join(base, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(10000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(url + '/?name=case&page=preview&stage=8');
  const eye = page.locator('[data-node="8:step06_eyes"]');
  await eye.locator('[data-unit="smile"].interrupted').waitFor();
  assert.equal(await eye.locator('[data-unit="gaze"].pending').count(), 1);
  assert.equal(await eye.locator('.agent-reply').innerText(), '保留第一轮');
  assert.equal(await page.locator('[data-node="7:step02_body-y"] .blocked .agent-reply').innerText(), '缺少上游画稿');
  assert.equal(await page.locator('[data-node="7:step03_body-z"] .unit-notice').innerText(), '校验失败 <i>原文</i>');
  assert.equal(await page.locator('[data-node="7:step04_zpos"] .unit-archive').count(), 1);
  first.member.replace = 'resume';
  first.member.state = 'pending';
  await work.save();
  await page.reload();
  await eye.locator('[data-unit="initial"].pending').waitFor();
  assert.equal(await eye.locator('.agent-reply').count(), 0);
});
