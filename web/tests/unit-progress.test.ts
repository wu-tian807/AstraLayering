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
import { saveRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';
import { modelSectionIds, modelSections } from '../../.agents/skills/live2d-maker/shared/model-sections.ts';
import { expectedRounds, seedUnits } from './unit-fixture.ts';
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
  assert.deepEqual(section.units?.step06_eyes.map(row => row.name), [undefined, 'later', undefined]);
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
  assert.match(await eye.locator('[data-unit="initial"]').innerText(), /Agent #001/);
  assert.match(await eye.locator('[data-unit="smile"]').innerText(), /Agent #002/);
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

test('所有固定多轮制作在开工前及首轮完成后都按执行顺序展示，条件复核只展示确定的轮次', async t => {
  const { base, root } = await fixture(t);
  const plans = modelSectionIds.flatMap(section => modelSections[section].steps.flatMap(step => {
    const ids = expectedRounds(section, step);
    return ids ? [{ section, step, ids }] : [];
  }));
  assert.ok(plans.length);
  const draw = await recordStep(root, 'raster-layering/step01', 'running', { units: [{ id: 'draw', state: 'completed' }] });
  await saveRun(root, { ...draw.run, live: true, to: 'default-motion' });
  const { url } = await startWorkbench(t, { defaultDir: base, settingsPath: join(base, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(url + '/?name=case&page=preview&stage=6');
  const units = (card: Locator) => card.locator('[data-unit]').evaluateAll(rows => rows.map(row => row.getAttribute('data-unit')));
  const review = page.locator('[data-node="1:step01"]');
  const check = async (done: number) => {
    await page.locator('[data-node="6:step03_hair"] [data-unit]').first().waitFor({ timeout: 8000 });
    for (const { section, step, ids } of plans) {
      const card = page.locator(`[data-node$=":${step}"]`);
      assert.deepEqual(await units(card), ids, section + '/' + step);
      assert.equal(await card.locator('[data-unit].pending').count(), ids.length - done);
      const labels = await card.locator('.nine-task-title').evaluateAll(rows => rows.map(row => row.getAttribute('title')));
      assert.ok(labels.every((label, i) => label && label !== ids[i]), step);
      assert.equal(await card.locator('.unit-heading span').innerText(), done + ' / ' + ids.length);
      assert.equal(await card.locator('.unit-progress > .step-activity').filter({ hasText: '继续后制作' }).count(), done);
    }
  };
  await check(0);
  assert.deepEqual(await units(review), ['draw', 'review-01']);
  for (const { section, step, ids } of plans) {
    await recordStep(root, section + '/' + step, 'interrupted', { units: [{ id: ids[0], state: 'completed' }] });
  }
  draw.execution.units.push({ id: 'review-01', state: 'completed' }, { id: 'repair-01', state: 'running' });
  await draw.save();
  await page.reload();
  await check(1);
  assert.deepEqual(await units(review), ['draw', 'review-01', 'repair-01']);
});

test('计划失配、旧版完成和缺失知识库均保留真实请求名及顺序，不推测剩余轮次', async t => {
  const { base, root } = await fixture(t);
  const work = await recordStep(root, 'nine-axis/step06_head-physics', 'interrupted');
  for (const [id, title] of [['initial', '旧发束'], ['legacy', '旧版 <附件>']]) {
    const { member } = await work.agent(title, id);
    member.state = 'completed';
  }
  await work.save();
  const published = await recordStep(root, 'nine-axis/step03_hair', 'completed');
  await published.agent('原先前发', 'front');
  await published.agent('原先侧发', 'side');
  const { url } = await startWorkbench(t, { defaultDir: base, settingsPath: join(base, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(url + '/?name=case&page=preview&stage=6');
  const physics = page.locator('[data-node="6:step06_head-physics"]');
  const hair = page.locator('[data-node="6:step03_hair"]');
  await physics.locator('[data-unit="legacy"]').waitFor();
  for (const card of [physics, hair]) {
    assert.equal(await card.locator('[data-unit]').count(), 2);
    assert.doesNotMatch(await card.locator('.unit-heading').innerText(), /\//);
    assert.equal(await card.locator('.unit-progress > .step-activity').count(), 0);
  }
  const names = (card: Locator) => card.locator('.nine-task-title').evaluateAll(rows => rows.map(row => row.getAttribute('title')));
  assert.deepEqual(await names(physics), ['旧发束', '旧版 <附件>']);
  assert.deepEqual(await names(hair), ['原先前发', '原先侧发']);
  const missing = await snapshot(root, 'case', base, join(base, 'missing'));
  const section = missing.sections.find(s => s.id === 'nine-axis')!;
  assert.deepEqual(section.unitPlans, {});
  assert.deepEqual(section.units?.step03_hair.map(row => row.name), ['原先前发', '原先侧发']);
});
