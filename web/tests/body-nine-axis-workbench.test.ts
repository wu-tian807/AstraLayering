import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { sectionIds } from '../../.agents/skills/live2d-maker/shared/paths.ts';
import { bodyNineAxisArtifacts, bodyNineAxisSteps } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { acquireBodyPlanLock } from '../../.agents/skills/live2d-maker/body-nine-axis/plan-runner-lock.ts';
import { bodyNineAxisProgress } from '../body-nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { nativeBodySteps, sectionSteps, statusLabel, stepArtifacts } from '../progress.js';
import { bodyModels, firstBodyStage } from '../../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { nativeBodyFiles } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';

test('native body Y shows the inherited artwork and only its own progress', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-physics-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const empty = await bodyNineAxisProgress(root, new Set(), []);
  assert.deepEqual(Object.keys(empty.states), bodyModels.ids);
  const files = new Set([firstBodyStage.artwork!, firstBodyStage.path + '/.completed',
    ...stepArtifacts[7][nativeBodySteps[0].id].map(item => item.path)]);
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), '{}');
  }
  const errors: string[] = [];
  const section = await bodyNineAxisProgress(root, files, errors);
  assert.deepEqual(errors, []);
  assert.equal(section.status, 'available');
  assert.deepEqual(nativeBodySteps.map(step => step.id), bodyModels.ids);
  assert.equal(firstBodyStage.previous?.path, 'nine-axis/step09_head-physics');
  assert.deepEqual(nativeBodySteps.flatMap(({ id }) => stepArtifacts[7][id]
    .filter(item => item.path.endsWith('/vtube.json')).map(item => item.path)), ['body-nine-axis/step08_body-vtube/vtube.json']);
  assert.deepEqual(Object.values(section.states), ['done', ...Array(7).fill('pending')]);
  assert.equal(section.previews[nativeBodySteps[0].id].path, firstBodyStage.artwork);
  for (const id of bodyModels.ids.slice(1)) {
    const prefix = bodyModels.stage(id).path + '/';
    const paths = nativeBodyFiles[id].map(file => prefix + file);
    assert.deepEqual(new Set(stepArtifacts[7][id].map(item => item.path)), new Set(paths));
    for (const file of [...paths, prefix + '.completed']) {
      files.add(file);
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), '{}');
    }
  }
  const completed = await bodyNineAxisProgress(root, files, errors);
  assert.deepEqual(errors, []);
  assert.equal(completed.status, 'done');
  for (const id of bodyModels.ids) assert.equal(completed.previews[id].path, bodyModels.stage(id).artwork);
});
import { snapshot } from '../snapshot.ts';

test('web presents body-nine-axis right after head nine-axis without registering it in orchestrator sectionIds', () => {
  assert.equal(sectionIds.at(-1), 'nine-axis', 'orchestrator sectionIds must not schedule body-nine-axis yet');
  assert.ok(!(sectionIds as readonly string[]).includes('body-nine-axis'));

  const steps = sectionSteps[7];
  assert.deepEqual(steps.map(step => step.id), [...bodyNineAxisSteps]);
  for (const name of ['source.json', 'body_parts_manifest.json', 'deformers.json']) {
    assert.ok(stepArtifacts[7].step01_preparation.some(item => item.path === `body-nine-axis/step01_preparation/${name}`));
  }

  const card = nineAxisStepCard(steps[0], {
    index: 7,
    esc: value => String(value),
    icon: name => `<i data-icon="${name}"></i>`,
    statusMark: status => `<i data-status="${status}"></i>`,
    statusLabel,
    content: () => '',
    collapsed: new Set(),
  });
  assert.match(card, /data-node="7:step01_preparation"/);
  for (const name of ['rig.json', 'body-progress.json', 'deformers.json']) {
    assert.ok(stepArtifacts[7]['step02_body-y'].some(item => item.path === `body-nine-axis/step02_body-y/${name}`));
  }
  const bodyYCard = nineAxisStepCard({ ...steps[1], rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'running' }] }, {
    index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
  });
  assert.match(bodyYCard, /data-node="7:step02_body-y"/);
  assert.match(bodyYCard, /class="nine-task running" data-body-round="body_y"/);
  assert.doesNotMatch(bodyYCard, /data-node="7:body_y"/);
  const planCard = nineAxisStepCard(steps[2], {
    index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
  });
  assert.match(planCard, /data-node="7:step03_body-plan"/);
  assert.match(planCard, /身体方案/);
  assert.ok(stepArtifacts[7]['step03_body-plan'].some(item => item.path === bodyNineAxisArtifacts.bodyPlan));
  for (const [index, id, title, files] of [
    [3, 'step04_body-x', '身体 X 轴', [bodyNineAxisArtifacts.bodyXDeformers, bodyNineAxisArtifacts.bodyXState]],
    [4, 'step05_body-z', '身体 Z 轴', [bodyNineAxisArtifacts.bodyZDeformers, bodyNineAxisArtifacts.bodyZState]],
    [5, 'step06_body-lean', '身体前倾', [bodyNineAxisArtifacts.bodyLeanDeformers, bodyNineAxisArtifacts.bodyLeanState]],
  ] as const) {
    const card = nineAxisStepCard(steps[index], {
      index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
    });
    assert.ok(card.includes(`data-node="7:${id}"`));
    assert.ok(card.includes(title));
    assert.doesNotMatch(card, /data-body-round/);
    assert.deepEqual(stepArtifacts[7][id].map(item => item.path), [...files, `body-nine-axis/${id}/notes.md`]);
  }
});

test('bodyNineAxisProgress and snapshot expose read-only progress and KRA preview after head nine-axis', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-nine-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskDir = join(root, 'demo');
  const put = async (rel: string, value: unknown = '') => {
    const file = join(taskDir, rel);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  };

  const kra = 'shadow/step01_mask/Character-Shadowed.KRA';
  await put(kra, 'saved kra');

  // Pending before any body-nine-axis artifacts exist.
  const emptySnap = await snapshot(taskDir, 'demo', root);
  const emptyBody = emptySnap.sections.find(section => section.id === 'body-nine-axis');
  assert.equal(emptySnap.sections.some(section => section.id === 'nine-axis'), true);
  assert.equal(emptyBody?.status, 'pending');
  assert.deepEqual(emptyBody?.steps, []);

  // Completed step01_preparation reflects done status and resolves KRA preview from deformers.json.
  await put('body-nine-axis/step01_preparation/Deformers.JSON', {
    source: { document: 'SHADOW/STEP01_MASK/CHARACTER-SHADOWED.KRA' },
  });
  await put('body-nine-axis/step01_preparation/body_parts_manifest.json', { version: 1 });
  await put('body-nine-axis/step01_preparation/export-record.json', { version: 1 });
  await put('body-nine-axis/step01_preparation/source.json', { version: 1, sourceDocument: kra });
  await put('body-nine-axis/step01_preparation/.completed');

  const errors: string[] = [];
  const progress = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors);
  assert.deepEqual(errors, []);
  assert.equal(progress.status, 'available');
  assert.equal(progress.states.step01_preparation, 'done');
  assert.equal(progress.previews.step01_preparation?.path, kra);
  assert.equal(progress.states['step02_body-y'], 'pending');
  assert.deepEqual(progress.body, { next: 'body_y', rounds: [{ id: 'body_y', title: '身体 Y 轴', status: 'pending' }] });
  assert.equal(progress.orchestrator, false);
  assert.deepEqual(progress.steps, []);

  const step = 'body-nine-axis/step02_body-y';
  const rounds = [{ id: 'body_y', prompts: ['prompts/body-y.md'] }];
  await put(step + '/.running');
  await put(step + '/notes.md', '# Y 轴验收\n');
  await put(step + '/body-progress.json', { version: 1, rounds, completed: [], next: 'body_y' });
  const running = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors, true);
  assert.deepEqual(errors, []);
  assert.equal(running.states['step02_body-y'], 'running');
  assert.equal(running.body.rounds[0].status, 'running');
  assert.equal(running.previews['step02_body-y']?.path, kra);
  assert.equal(running.reports['step02_body-y']?.path, step + '/notes.md');

  await rm(join(taskDir, step, '.running'));
  await put(step + '/.completed');
  await put(step + '/Deformers.JSON', { source: { document: kra.toLowerCase() } });
  await put(step + '/report.md', '# 身体 Y 轴\n');
  await put(step + '/body-progress.json', { version: 1, rounds, completed: ['body_y'], next: 'done' });
  const completed = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors);
  assert.deepEqual(errors, []);
  assert.equal(completed.previews['step02_body-y']?.path, kra);
  assert.equal(completed.reports['step02_body-y']?.path, step + '/report.md');
  assert.equal(completed.body.next, 'done');
  assert.equal(completed.body.rounds[0].status, 'done');
  assert.equal(completed.states['step03_body-plan'], 'pending');
  const planDir = dirname(bodyNineAxisArtifacts.bodyPlan);
  await put(bodyNineAxisArtifacts.bodyPlan, { version: 1, deformationStyle: 'c_sway', binding: { x: 'forward', z: 'reverse' }, reason: '服装适合轻摆。' });
  await put(planDir + '/.running');
  const release = await acquireBodyPlanLock(join(taskDir, planDir));
  try {
    const runningPlan = await snapshot(taskDir, 'demo', root);
    const runningBody = runningPlan.sections.find(section => section.id === 'body-nine-axis');
    assert.equal(runningBody?.states['step03_body-plan'], 'running');
    assert.equal(runningBody?.krita, null);
  } finally { await release(); }
  assert.equal((await snapshot(taskDir, 'demo', root)).sections
    .find(section => section.id === 'body-nine-axis')?.states['step03_body-plan'], 'interrupted');
  await rm(join(taskDir, planDir, '.running'));
  await put(planDir + '/.completed');
  for (const [id, model, state] of [
    ['step04_body-x', bodyNineAxisArtifacts.bodyXDeformers, bodyNineAxisArtifacts.bodyXState],
    ['step05_body-z', bodyNineAxisArtifacts.bodyZDeformers, bodyNineAxisArtifacts.bodyZState],
    ['step06_body-lean', bodyNineAxisArtifacts.bodyLeanDeformers, bodyNineAxisArtifacts.bodyLeanState],
  ] as const) {
    const stepDir = dirname(model);
    await put(stepDir + '/.running');
    const running = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors, true);
    assert.equal(running.states[id], 'running');
    assert.equal(running.previews[id]?.path, kra);
    await rm(join(taskDir, stepDir, '.running'));
    await put(stepDir + '/.completed');
    await put(stepDir + '/notes.md', '# 轴向验收');
    await put(model, { source: { document: kra } });
    await put(state, { version: 1 });
    const done = await bodyNineAxisProgress(taskDir, new Set(await inventory(taskDir)), errors);
    assert.equal(done.states[id], 'done');
    assert.equal(done.reports[id]?.path, stepDir + '/notes.md');
  }
  const doneSnap = await snapshot(taskDir, 'demo', root);
  assert.deepEqual(errors, []);
  const doneBody = doneSnap.sections.find(section => section.id === 'body-nine-axis');
  assert.equal(doneBody?.status, 'done');
  assert.equal(doneBody?.states['step03_body-plan'], 'done');
  assert.ok(doneSnap.files.includes(bodyNineAxisArtifacts.bodyPlan));
});

test('body-nine-axis .running is active only while an independent Krita reservation is live', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-nine-running-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'demo');
  const section = join(directory, 'body-nine-axis');
  const step = join(directory, firstBodyStage.path);
  await mkdir(step, { recursive: true });
  await writeFile(join(step, '.running'), '');
  const status = async () => (await snapshot(directory, 'demo', root)).sections
    .find(section => section.id === 'body-nine-axis')?.status;
  assert.equal(await status(), 'interrupted');
  await writeFile(join(section, 'krita.json'), JSON.stringify({
    section, owner: process.pid, limit: 1, since: new Date().toISOString(), state: 'reserved',
  }));
  assert.equal(await status(), 'running');
});

test('flow and overview list the body stage after the head stage', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(source, /\{name:'头部九轴',id:'nine-axis'\},\s*\{name:'身体九轴',id:'body-nine-axis'\}/);
  const order = source.match(/mergeStages\s*=\s*\[([\d,]+)\]/)?.[1].split(',').map(Number);
  assert.ok(order && order.indexOf(6) >= 0 && order.indexOf(7) > order.indexOf(6));
  assert.match(source, /head-body-nine-axis/);
});


test('Body flow card lists the real steps and links its separate live preview to Studio', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const thumbnail = source.slice(source.indexOf('function bodyThumbnail('), source.indexOf('function flowCard('));
  const html = runInNewContext(thumbnail + '\nbodyThumbnail();', {
    bodyPreview: { folder: '/runs/case', available: true }, data: { directory: '/runs/case' }, state: { name: 'case' },
    sectionSteps, URLSearchParams, icon: () => '', esc: String, statusMark: String, statusLabel,
    flowStepList(steps: typeof sectionSteps[7], options: { index: number }) {
      assert.equal(options.index, 7);
      assert.deepEqual(steps, sectionSteps[7]);
      return steps.map(step => `<button data-step="7:${step.id}"></button>`).join('');
    },
  });
  assert.match(html, /class="kra-preview-panel head-preview-panel body-preview-panel" data-body-preview data-model="available"/);
  assert.match(html, /data-step="7:step05_body-z"/);
  assert.match(html, /<canvas aria-label="随鼠标运动的模型预览"><\/canvas>/);
  assert.match(html, /href="\.\/studio\?project=case&workspace=rig"/);

  const focus = source.slice(source.indexOf('function focusPreviewStep('), source.indexOf('function updateViewURL('));
  const viewport = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 10 }) };
  const state = { stage: 7, selectedStep: 'step01_preparation', canvasLeft: 0, canvasTop: 0 };
  const queries: string[] = [];
  runInNewContext(focus + '\nfocusPreviewStep();', { state, laneScrollTop: () => 0, document: {
    querySelector(selector: string) {
      queries.push(selector);
      return selector === '.flow-scroll' ? viewport : selector === '[data-body-preview]' ? { getBoundingClientRect: () => ({ left: 400 }) } : null;
    },
  } });
  assert.equal(viewport.scrollLeft, 378);
  assert.deepEqual(queries, ['.flow-scroll', '[data-body-preview]']);
});
