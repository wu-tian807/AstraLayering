import { recordStep, putFile } from './execution-fixture.ts';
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
    const task = join(root,'case');
    const work = await recordStep(task, 'nine-axis/step07_jaw-line', 'completed', {name:'jaw'});
    const workspace = join(task, work.workspace);
    await mkdir(workspace, {recursive:true});
    const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
    const page = await openPage(t, { viewport: { width: 1708, height: 1418 } });
    if (!page) return;
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
    await page.goto(`${origin}/?name=case&page=preview`);
    const viewport = page.locator('.flow-scroll');
    await viewport.waitFor();
    const position = () => viewport.evaluate(element => ({ left: element.scrollLeft, max: element.scrollWidth - element.clientWidth }));
    const atEnd = async () => { const { left, max } = await position(); assert.ok(Math.abs(max - left) < 2, JSON.stringify({ left, max })); };
    // A temporarily collapsed side pane must not reset a focused preview to the first section.
    await viewport.evaluate(element => { element.scrollLeft = 2500; });
    const focused = await position();
    await page.setViewportSize({ width: 1708, height: 120 });
    await page.waitForTimeout(150);
    await page.setViewportSize({ width: 1708, height: 1418 });
    await page.waitForTimeout(150);
    assert.ok(Math.abs((await position()).left - focused.left) < 2, JSON.stringify(await position()));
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

test('selecting groups and leaf parts keeps both phases in one fixed-width card', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'part-viewport-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const section = join(root, 'case');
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
  const width = await card.evaluate(el => el.clientWidth);
  const phases = card.locator('[data-phase] .phase-info');
  assert.equal(await phases.count(), 2);
  assert.equal(await card.locator('[data-group-toggle]').count(), 0);
  assert.ok(await phases.last().isVisible());
  const parent = await phases.last().innerText();
  await card.locator('[data-tree-group="face/upper_lip"]').click();
  assert.equal(await card.locator('.cycle-context b').textContent(), 'face/upper_lip');
  await assertPosition();
  assert.notEqual(await phases.last().innerText(), parent);
  assert.equal(await card.evaluate(el => el.clientWidth), width);
  assert.ok(await card.locator('[data-svg-preview]').isVisible());
  await card.locator('[data-tree-group="face"]').click();
  assert.equal(await phases.last().innerText(), parent);
  assert.equal(await card.evaluate(el => el.clientWidth), width);
  await assertPosition();
});

test('the shadow and lighting branches share one card width while model stages run left to right', { timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'flow-columns-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  for (const step of ['normal-depth/step01_normal-depth', 'nine-axis/step02_angles',
    'body-nine-axis/step01_body-x', 'facial-rig/step06_eyes', 'default-motion/step01_plan']) {
    await recordStep(task, step, 'interrupted');
  }
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 809, height: 764 } });
  if (!page) return;
  page.setDefaultTimeout(5000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rig: { available: false }, rigSteps: [] } }));
  await page.goto(`${url}/?name=case&page=preview&stage=8`);
  await page.locator('[data-facial-preview]').waitFor();
  for (const id of ['assembly-normal-depth', 'shadow-nine-axis', 'head-body-nine-axis', 'body-facial-rig', 'facial-default-motion']) {
    await page.locator(`[data-connection="${id}"]`).waitFor({ state: 'attached' });
  }
  assert.equal(await page.locator('[data-node="5:step01"] .shadow-references a').count(), 2);
  for (const step of ['step04_zpos', 'step06_body-physics', 'step07_body-shading', 'step08_body-vtube']) {
    const ordinal = page.locator(`[data-step="7:${step}"] .step-ordinal`);
    assert.equal(await ordinal.textContent(), step.slice(4, 6));
  }
  for (const size of [{width: 809, height: 764}, {width: 1440, height: 960}]) {
    await page.setViewportSize(size);
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => {
        const {left, right, top, bottom, width, height} = document.querySelector(selector)!.getBoundingClientRect();
        return {left, right, top, bottom, width, height};
      };
      return {
        stages: [4,5,6,7,8,10].map(index => box(`[data-section="${index}"]`)),
        map: box('[data-section="9"]'), mask: box('[data-node="5:step01"]'),
        pending: box('[data-node="8:step01_artwork"]'), panel: box('[data-facial-preview]'),
        tree: box('[data-node="0:layers"]'), artwork: box('[data-kra-preview="1"]'),
        viewport: box('.flow-scroll'),
      };
    });
    const { stages, map, mask, pending, panel, viewport } = boxes;
    for (const [index, stage] of stages.entries()) {
      assert.ok(Math.abs(stage.top - stages[0].top) < 1);
      if (index) assert.ok(stage.left > stages[index - 1].right);
    }
    assert.ok(Math.abs(stages[1].width - mask.width) < 1 && Math.abs(map.left - mask.left) < 1);
    assert.ok(map.top > mask.bottom && map.bottom <= panel.bottom + 1);
    assert.ok([mask, pending, boxes.tree, boxes.artwork].every(card => card.height < viewport.height / 2));
    assert.ok(panel.width >= 240 && panel.bottom <= viewport.bottom + 1);
  }
});

test('Head angle and hair cards show fixed rounds, direct outputs and live updates', { timeout: 35_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'nine-axis-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root,'case');
  await putFile(task, 'deformers.json', {});
  await recordStep(task,'nine-axis/step02_angles','interrupted',{units:[{id:'left',state:'completed'}]});
  const hair = await recordStep(task,'nine-axis/step03_hair','interrupted',{units:[{id:'front',state:'completed'}]});
  const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 1000, height: 850 } });
  if (!page) return;
  page.setDefaultTimeout(5000);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rig: { available: false }, rigSteps: [] } }));
  await page.goto(`${origin}/?name=case&page=preview&stage=6`);
  const card = page.locator('[data-node="6:step02_angles"]'); await card.waitFor();
  const section = page.locator('[data-section="6"]');
  const plan = section.locator('.preview-step-plan');
  const count = (steps: ProgressStep[]): number => steps.reduce((sum, step) => sum + 1 + count(step.children), 0);
  const currentPlan = sectionSteps[6];
  const steps = await plan.locator('[data-step]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-step')));
  assert.equal(steps.length, count(currentPlan));
  assert.equal(steps[steps.indexOf('6:step02_angles') + 1], '6:step03_hair');
  const sizes = await page.evaluate(() => {
    const common = document.querySelector('[data-node="0:initial"]') as HTMLElement;
    const nine = document.querySelector('[data-node="6:step01_video"]') as HTMLElement;
    return { common: [common.clientWidth, common.clientHeight], nine: [nine.clientWidth, nine.clientHeight] };
  });
  assert.deepEqual(sizes.nine, sizes.common, 'pending nine-axis cards use the existing card geometry');
  assert.equal(await plan.locator('[data-step="6:step01_preparation"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step02_angles/model/left"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step02_angles/model"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step02_angles/video"]').count(), 0);
  assert.equal(await plan.locator('[data-step="6:step04_head-accessories"]').count(), 1);
  const pendingToggle = section.locator('[data-step-toggle="6:step01_video"]');
  await pendingToggle.click();
  assert.equal(await pendingToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await plan.locator('[data-step]').count(), count(currentPlan), 'folding a card does not remove the plan');
  await pendingToggle.click();
  assert.equal(await pendingToggle.getAttribute('aria-expanded'), 'true');
  await page.locator('.flow-scroll').evaluate(element => {
    const node = element.querySelector('[data-node="6:step02_angles"]')!;
    element.scrollLeft += node.getBoundingClientRect().left - element.getBoundingClientRect().left - 20;
  });
  assert.equal(await card.locator('.step-node').count(), 0);
  assert.equal(await card.locator('[data-unit]').count(), 4);
  assert.equal(await card.locator('.step-content').count(), 1);
  assert.equal(await page.locator('[data-section="6"] a[href*="studio?"]').count(), 1);
  assert.equal(await page.locator('[data-head-preview] canvas').isVisible(), false, 'an unavailable model does not reserve an empty canvas');
  assert.equal(await card.locator('[data-unit="left"].done').count(), 1);
  assert.equal(await card.locator('[data-unit="up"].pending').count(), 1);
  assert.equal(await card.locator('[data-node]').count(), 0);
  await card.locator('button[data-asset="deformers.json"]').click();
  await page.waitForFunction(() => document.querySelector('.output-inspector .artifact-text')?.textContent === '{}');
  assert.equal(await page.locator('.output-inspector .artifact-text').textContent(), '{}');
  await page.locator('[data-action="close-inspector"]').click();
  assert.equal(await card.locator('.nine-task-title').evaluateAll(elements => elements.some(element => element.scrollWidth > element.clientWidth + 1)), false);
  const hairCard = page.locator('[data-node="6:step03_hair"]');
  assert.equal(await hairCard.locator('[data-unit]').count(), 7);
  for (const id of ['up', 'down', 'xy']) {
    assert.equal(await hairCard.locator(`[data-unit="${id}"].pending`).count(), 1);
  }
  assert.equal(await hairCard.locator('[data-unit="front"].done').count(), 1);
  assert.equal(await hairCard.locator('[data-unit="side"].pending').count(), 1);
  assert.equal(await hairCard.locator('.nine-task-group > .step-activity').count(), 1);
  assert.equal(await hairCard.locator('[data-node]').count(), 0, 'rounds are not executable children');
  const accessoriesCard = page.locator('[data-node="6:step04_head-accessories"]');
  assert.equal(await accessoriesCard.locator('[data-unit].pending').count(), 2);
  assert.equal(await accessoriesCard.locator('button[data-asset="deformers.json"]').count(), 0);
  hair.execution.units.push({id:'side', state:'completed'});
  await hair.save();
  // Four-second polling can miss a tick while an earlier snapshot is in flight.
  await hairCard.locator('[data-unit="side"].done').waitFor({ timeout: 12_000 });
  assert.equal(await hairCard.locator('[data-unit="back"].pending').count(), 1);
  assert.equal(await page.locator('[data-section="6"] a[href*="studio?"]').count(), 1);
  const cause = '请先在全局设置中选择 Krita';
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rig: { available: true, stepDir: 'nine-axis/step02_angles', version: '1' }, rigSteps: ['nine-axis/step02_angles'] } }));
  await page.route('**/api/studio/rig/snapshot?*', route => route.fulfill({ status: 400, json: { error: cause } }));
  await page.locator('[data-head-status]').filter({ hasText: cause }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('[data-head-preview] canvas').isVisible(), false);
  assert.deepEqual(errors, []);
});
