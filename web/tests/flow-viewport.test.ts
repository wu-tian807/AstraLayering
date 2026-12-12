import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';
import { sectionSteps, type ProgressStep } from '../progress.js';

test('flow preview retains the right edge, manual zoom and a middle position across layout changes and polling',
  { timeout: 30_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'flow-viewport-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const workspace = join(root, 'case/nine-axis/step07_jaw-line/workspace');
    await mkdir(workspace, { recursive: true });
    await writeFile(join(root, 'case/run.json'), JSON.stringify({
      version: 1, from: 'nine-axis', to: 'nine-axis', status: 'ready', jobs: 1, sections: {},
    }));
    await writeFile(join(workspace, '../.completed'), '');
    const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
    const page = await openPage(t, { viewport: { width: 1708, height: 1418 } });
    if (!page) return;
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
    await page.goto(`${origin}/?name=case&page=preview`);
    const viewport = page.locator('.flow-scroll');
    await viewport.waitFor();
    const position = () => viewport.evaluate(element => ({ left: element.scrollLeft, max: element.scrollWidth - element.clientWidth }));
    const atEnd = async () => { const { left, max } = await position(); assert.ok(Math.abs(max - left) < 2, JSON.stringify({ left, max })); };
    await viewport.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    await page.setViewportSize({ width: 1708, height: 1050 });
    await page.waitForTimeout(150);
    await atEnd();
    await page.setViewportSize({ width: 1708, height: 1418 });
    await page.waitForTimeout(150);
    await atEnd();
    await page.locator('[data-action="zoom-reset"]').click();
    await page.locator('[data-action="zoom-out"]').click();
    assert.equal(await page.locator('#zoom-label').textContent(), '90%');
    await viewport.evaluate(element => { element.scrollLeft = element.scrollWidth; });
    const refresh = async (number: number) => {
      await writeFile(join(workspace, `poll-${number}.md`), 'saved research');
      await page.locator(`[data-details="process:6:step07_jaw-line"] [data-asset$="/poll-${number}.md"]`).waitFor({ state: 'attached' });
      await page.waitForTimeout(100);
      assert.equal(await page.locator('#zoom-label').textContent(), '90%');
    };
    await refresh(1); await atEnd();
    await viewport.evaluate(element => { element.scrollLeft = (element.scrollWidth - element.clientWidth) * .46; });
    const middle = await position();
    await refresh(2);
    assert.ok(Math.abs((await position()).left - middle.left) < 2);
    assert.deepEqual(errors, []);
  });

test('selecting a part and expanding its group details preserve the flow viewport', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'part-viewport-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const section = join(root, 'case/part-layering');
  await mkdir(section, { recursive: true });
  await writeFile(join(section, 'groups.json'), JSON.stringify({ groups: [{ id: 'face', groups: [
    { id: 'face/upper_lip', kind: 'part', groups: [] },
  ] }] }));
  const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 1500, height: 950 } });
  if (!page) return;
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.goto(`${origin}/?name=case&page=preview`);
  const viewport = page.locator('.flow-scroll'), card = viewport.locator('[data-node="0:layers"]');
  const expandTree = card.locator('[data-tree-expand="face"]');
  await expandTree.waitFor({ timeout: 5000 });
  const initial = await viewport.evaluate(element => {
    const card = element.querySelector('[data-node="0:layers"]')!;
    element.scrollLeft += card.getBoundingClientRect().left - element.getBoundingClientRect().left - 160;
    return element.scrollLeft;
  });
  assert.ok(initial > 0);
  const assertPosition = async () => assert.ok(Math.abs(await viewport.evaluate(el => el.scrollLeft) - initial) < 2);
  await expandTree.click();
  assert.equal(await expandTree.getAttribute('aria-expanded'), 'false');
  await expandTree.click();
  assert.equal(await expandTree.getAttribute('aria-expanded'), 'true');
  await assertPosition();
  await card.locator('[data-tree-group="face/upper_lip"]').click();
  assert.equal(await card.locator('.cycle-context b').textContent(), 'face/upper_lip');
  await assertPosition();
  const toggleDetails = card.locator('.cycle-context [data-group-toggle]');
  await toggleDetails.click();
  assert.equal(await toggleDetails.getAttribute('aria-expanded'), 'true');
  await assertPosition();
});

test('Step03 shows one card with four progress rows and direct outputs', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const model = join(root, 'case/nine-axis/step03_angles/model');
  await mkdir(model, { recursive: true });
  await writeFile(join(model, '.running'), '');
  await writeFile(join(model, 'deformers.json'), '{}');
  await writeFile(join(model, 'angle-progress.json'), JSON.stringify({ version: 1, order: ['left', 'up', 'down'], completed: ['left'], next: 'up' }));
  const hair = join(root, 'case/nine-axis/step05_hair'), accessories = join(root, 'case/nine-axis/step06_head-accessories');
  await mkdir(hair, { recursive: true }); await mkdir(accessories, { recursive: true });
  await writeFile(join(hair, '.running'), '');
  await writeFile(join(hair, 'hair-progress.json'), JSON.stringify({ version: 2, completed: ['front'], next: 'side' }));
  await writeFile(join(accessories, 'deformers.json'), '{}');
  await writeFile(join(accessories, 'notes.md'), 'Stage notes');
  const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 1000, height: 850 } });
  if (!page) return;
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rig: { available: false }, rigSteps: [] } }));
  await page.goto(`${origin}/?name=case&page=preview&stage=6`);
  const card = page.locator('[data-node="6:step03_angles"]'); await card.waitFor();
  const section = page.locator('[data-section="6"]');
  const plan = section.locator('.preview-step-plan');
  const count = (steps: ProgressStep[]): number => steps.reduce((sum, step) => sum + 1 + count(step.children), 0);
  const currentPlan = sectionSteps[6];
  const steps = await plan.locator('[data-step]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-step')));
  assert.equal(steps.length, count(currentPlan));
  assert.equal(steps[steps.indexOf('6:step04_mouse-mapping') + 1], '6:step05_hair');
  const sizes = await page.evaluate(() => {
    const common = document.querySelector('[data-node="0:initial"]') as HTMLElement;
    const nine = document.querySelector('[data-node="6:step01_video"]') as HTMLElement;
    return { common: [common.clientWidth, common.clientHeight], nine: [nine.clientWidth, nine.clientHeight] };
  });
  assert.deepEqual(sizes.nine, sizes.common, 'pending nine-axis cards use the existing card geometry');
  assert.equal(await plan.locator('[data-step="6:step01_preparation"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step03_angles/model/left"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step03_angles/model"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step03_angles/video"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step06_head-accessories"]').count(), 1);
  const pendingToggle = section.locator('[data-step-toggle="6:step01_video"]');
  await pendingToggle.click();
  assert.equal(await pendingToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await plan.locator('[data-step]').count(), count(currentPlan), 'folding a card does not remove the plan');
  await pendingToggle.click();
  assert.equal(await pendingToggle.getAttribute('aria-expanded'), 'true');
  await page.locator('.flow-scroll').evaluate(element => {
    const node = element.querySelector('[data-node="6:step03_angles"]')!;
    element.scrollLeft += node.getBoundingClientRect().left - element.getBoundingClientRect().left - 20;
  });
  assert.equal(await card.locator('.step-node').count(), 0);
  assert.equal(await card.locator('[data-angle-round]').count(), 4);
  assert.equal(await card.locator('.step-content').count(), 1);
  assert.equal(await page.locator('[data-section="6"] a[href*="studio?"]').count(), 1);
  assert.equal(await page.locator('[data-head-preview] canvas').isVisible(), false, 'an unavailable model does not reserve an empty canvas');
  assert.equal(await card.locator('[data-angle-round="left"].done').count(), 1);
  assert.equal(await card.locator('[data-angle-round="up"].pending').count(), 1);
  assert.equal(await card.locator('[data-node]').count(), 0);
  await card.locator('button[data-asset$="/deformers.json"]').click();
  await page.waitForFunction(() => document.querySelector('.output-inspector .artifact-text')?.textContent === '{}');
  assert.equal(await page.locator('.output-inspector .artifact-text').textContent(), '{}');
  await page.locator('[data-action="close-inspector"]').click();
  assert.equal(await card.locator('.nine-task-title').evaluateAll(elements => elements.some(element => element.scrollWidth > element.clientWidth + 1)), false);
  const hairCard = page.locator('[data-node="6:step05_hair"]');
  assert.equal(await hairCard.locator('[data-hair-round]').count(), 7);
  for (const id of ['up', 'down', 'xy']) {
    assert.equal(await hairCard.locator(`[data-hair-round="${id}"].pending`).count(), 1);
  }
  assert.equal(await hairCard.locator('[data-hair-round="front"].done').count(), 1);
  assert.equal(await hairCard.locator('[data-hair-round="side"].pending').count(), 1);
  assert.equal(await hairCard.locator('.nine-task-group > .step-activity').count(), 1);
  assert.equal(await hairCard.locator('[data-node]').count(), 0, 'rounds are not executable children');
  const accessoriesCard = page.locator('[data-node="6:step06_head-accessories"]');
  assert.equal(await accessoriesCard.locator('button[data-asset$="/deformers.json"]').count(), 1);
  assert.equal(await accessoriesCard.locator('button[data-asset$="/notes.md"]').count(), 1);
  await writeFile(join(hair, 'hair-progress.json'), JSON.stringify({ version: 2, completed: ['front', 'side'], next: 'back' }));
  await hairCard.locator('[data-hair-round="side"].done').waitFor();
  assert.equal(await hairCard.locator('[data-hair-round="back"].pending').count(), 1);
  assert.equal(await page.locator('[data-section="6"] a[href*="studio?"]').count(), 1);
  const cause = '请先在全局设置中选择 Krita';
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rig: { available: true, stepDir: 'nine-axis/step03_angles/model', version: '1' }, rigSteps: ['nine-axis/step03_angles/model'] } }));
  await page.route('**/api/studio/rig/snapshot?*', route => route.fulfill({ status: 400, json: { error: cause } }));
  await page.locator('[data-head-status]').filter({ hasText: cause }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('[data-head-preview] canvas').isVisible(), false);
  assert.deepEqual(errors, []);
});
