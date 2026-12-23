import { t as translate, tHtml } from '../i18n.js';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { sectionIds } from '../../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { snapshot } from '../snapshot.ts';
import { modelProgress } from '../model-progress.ts';
import { modelSectionViews } from '../../.agents/skills/live2d-maker/shared/model-sections.ts';
import { inventory } from '../files.ts';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { workflowView, nativeBodySteps, sectionSteps, statusLabel, stepArtifacts } from '../progress.js';
import { bodyModels, firstBodyStage } from '../../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { recordStep, putFile } from './execution-fixture.ts';

test('body steps report their own progress without synthesizing artwork previews', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-physics-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const empty = await modelProgress(root, new Set(), [], 'body-nine-axis');
  assert.deepEqual(Object.keys(empty.states), bodyModels.ids);
  const outputs = ['character.kra','deformers.json','parameters.json'];
  for (const path of outputs) await putFile(root, path);
  const errors: string[] = [];
  assert.deepEqual(nativeBodySteps.map(step => step.id), bodyModels.ids);
  assert.deepEqual(nativeBodySteps.filter(s => stepArtifacts[7][s.id].some(a => a.path === 'vtube.json')).map(s => s.id), ['step08_body-vtube']);
  assert.equal(firstBodyStage.previous?.path, 'nine-axis/step07_jaw-line');
  for (const [i,id] of bodyModels.ids.entries()) {
    assert.ok(stepArtifacts[7][id].some(item => item.path === 'deformers.json'));
    await recordStep(root, 'body-nine-axis/' + id, 'completed', {outputs});
    const progress = await modelProgress(root, new Set(await inventory(root)), errors, 'body-nine-axis');
    assert.equal(progress.status, i === bodyModels.ids.length-1 ? 'done' : 'available');
    assert.equal('previews' in progress, false);
    assert.deepEqual(Object.values(progress.states), bodyModels.ids.map((_,k) => k<=i ? 'done' : 'pending'));
  }
  assert.deepEqual(errors, []);
});

test('web and the orchestrator use the same head, body, face and motion order', () => {
  assert.deepEqual(sectionIds.slice(-4), ['nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion']);

  const steps = sectionSteps[7];
  assert.deepEqual(steps.map(step => step.id), bodyModels.ids);
  assert.deepEqual(steps.slice(0, 5).map(step => step.id), [
    'step01_body-x', 'step02_body-y', 'step03_body-z', 'step04_zpos', 'step05_xpos',
  ]);
  assert.ok(!stepArtifacts[7].step04_zpos.some(item => item.path.startsWith('forms/')));
  for (const step of steps) {
    const card = nineAxisStepCard(step, {
      index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
    });
    assert.ok(card.includes('data-node="7:' + step.id + '"'));
  }
});

test('身体俯仰中断会保留已完成的横转和工作区进展', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-pitch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [x, y, z] = bodyModels.ids;
  const outputs = ['character.kra', 'parameters.json', 'deformers.json'];
  for (const file of outputs) await putFile(root, file);
  await recordStep(root, 'body-nine-axis/'+x, 'completed', {outputs});
  const work = await recordStep(root, 'body-nine-axis/'+y, 'interrupted', {outputs, name:'pitch'});
  await putFile(root, work.workspace+'/view.png');
  const progress = await modelProgress(root, new Set(await inventory(root)), [], 'body-nine-axis');
  assert.deepEqual([x,y,z].map(id => progress.states[id]), ['done','interrupted','pending']);
  assert.equal(progress.products[y], true);
});

test('body-nine-axis execution is active only while an independent Krita reservation is live', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-nine-running-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'demo');
  const section = join(directory, 'body-nine-axis');
  const step = join(directory, firstBodyStage.path);
  await mkdir(step, { recursive: true });
  await recordStep(directory, firstBodyStage.path, 'running');
  const status = async () => (await snapshot(directory, 'demo', root)).sections
    .find(section => section.id === 'body-nine-axis')?.status;
  assert.equal(await status(), 'interrupted');
  await writeFile(join(section, 'krita.json'), JSON.stringify({
    section, owner: process.pid, limit: 1, since: new Date().toISOString(), state: 'reserved',
  }));
  assert.equal(await status(), 'running');
});

test('工作台按路线排列模型，新增的独立阶段也能展示自己的步骤', () => {
  const independent = { id: 'sample-rig', name: '样例', steps: ['step01_sample'], output: 'sample.json' };
  const view = workflowView([...modelSectionViews, independent], sectionIds);
  assert.deepEqual(view.mergeStages.map(i => view.stages[i].id), [...sectionIds.slice(4), independent.id]);
  const index = view.stages.findIndex(stage => stage.id === independent.id);
  assert.deepEqual(view.stepTemplates[index].map(step => step.id), independent.steps);
  assert.equal(view.stepArtifacts[index].step01_sample[0].path, independent.output);
  assert.equal(view.liveRoute.includes(independent.id), false);
  assert.equal(view.workflowSectionVisible(independent.id, { from: 'shadow', to: 'default-motion' }, false), false);
  assert.equal(view.workflowSectionVisible(independent.id, { from: 'shadow', to: 'default-motion' }, true), true);
});

test('Body flow card lists the real steps and links its separate live preview to Studio', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const thumbnail = source.slice(source.indexOf('function rigThumbnail('), source.indexOf('function flowCard('));
  const html = runInNewContext(thumbnail + '\nrigThumbnail(7);', {
    t: translate, tHtml,
    rigPanels: { 7: { name: 'body', preview: { folder: '/runs/case', available: true } } }, stages: { 7: {name:'身体九轴'} }, data: { directory: '/runs/case' }, state: { name: 'case' },
    sectionSteps, URLSearchParams, icon: () => '', esc: String, statusMark: String, statusLabel,
    flowStepList(steps: typeof sectionSteps[7], options: { index: number }) {
      assert.equal(options.index, 7);
      assert.deepEqual(steps, sectionSteps[7]);
      return steps.map(step => `<button data-step="7:${step.id}"></button>`).join('');
    },
  });
  assert.match(html, /data-body-preview data-model="available"/);
  assert.match(html, /data-step="7:step03_body-z"/);
  assert.match(html, /<canvas aria-label="随鼠标运动的模型预览"><\/canvas>/);
  assert.match(html, /href="\.\/studio\?project=case&workspace=rig"/);

  const focus = source.slice(source.indexOf('function focusPreviewStep('), source.indexOf('function updateViewURL('));
  const viewport = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 10 }) };
  const state = { stage: 7, selectedStep: 'step01_body-x', canvasLeft: 0, canvasTop: 0 };
  const queries: string[] = [];
  runInNewContext(focus + '\nfocusPreviewStep();', { state, rigPanels:{7:{name:'body'}}, laneScrollTop: () => 0, document: {
    querySelector(selector: string) {
      queries.push(selector);
      return selector === '.flow-scroll' ? viewport : selector === '[data-body-preview]' ? { getBoundingClientRect: () => ({ left: 400 }) } : null;
    },
  } });
  assert.equal(viewport.scrollLeft, 378);
  assert.deepEqual(queries, ['.flow-scroll', '[data-body-preview]']);
});
