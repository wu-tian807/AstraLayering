import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { sectionIds } from '../../.agents/skills/live2d-maker/shared/paths.ts';
import { snapshot } from '../snapshot.ts';
import { bodyNineAxisProgress } from '../body-nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { nineAxisStepCard } from '../nine-axis-flow.js';
import { nativeBodySteps, sectionSteps, statusLabel, stepArtifacts } from '../progress.js';
import { bodyModels, firstBodyStage } from '../../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { nativeBodyFiles } from '../../.agents/skills/live2d-maker/shared/body-nine-axis.ts';

test('native body X shows the inherited artwork and only its own progress', async t => {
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
  assert.equal(firstBodyStage.previous?.path, 'nine-axis/step08_head-physics');
  assert.deepEqual(nativeBodySteps.flatMap(({ id }) => stepArtifacts[7][id]
    .filter(item => item.path.endsWith('/vtube.json')).map(item => item.path)), ['body-nine-axis/step08_body-vtube/vtube.json']);
  assert.deepEqual(Object.values(section.states), ['done', ...Array(bodyModels.ids.length - 1).fill('pending')]);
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

test('web presents body-nine-axis right after head nine-axis without registering it in orchestrator sectionIds', () => {
  assert.equal(sectionIds.at(-1), 'nine-axis', 'orchestrator sectionIds must not schedule body-nine-axis yet');
  assert.ok(!(sectionIds as readonly string[]).includes('body-nine-axis'));

  const steps = sectionSteps[7];
  assert.deepEqual(steps.map(step => step.id), bodyModels.ids);
  assert.deepEqual(steps.slice(0, 5).map(step => step.id), [
    'step01_body-x', 'step02_body-y', 'step03_body-z', 'step04_zpos', 'step05_xpos',
  ]);
  for (const step of steps) {
    const card = nineAxisStepCard(step, {
      index: 7, esc: String, icon: String, statusMark: String, statusLabel, content: () => '', collapsed: new Set(),
    });
    assert.ok(card.includes('data-node="7:' + step.id + '"'));
  }
});

test('an interrupted pitch keeps the completed turn, inherited artwork and its own report', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-pitch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [x, y, z] = bodyModels.ids;
  const turn = bodyModels.stage(x), pitch = bodyModels.stage(y);
  assert.equal(pitch.previous, turn);
  assert.equal(bodyModels.stage(z).previous, pitch);
  for (const file of [turn.artwork!, turn.path + '/.completed', turn.path + '/deformers.json',
    pitch.path + '/.running', pitch.path + '/deformers.json', pitch.path + '/forms/bodyY.json', pitch.path + '/notes.md']) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), '{}');
  }
  const files = new Set(await inventory(root)), errors: string[] = [];
  const paused = await bodyNineAxisProgress(root, files, errors);
  assert.deepEqual([paused.states[x], paused.states[y], paused.states[z]], ['done', 'interrupted', 'pending']);
  assert.equal(paused.products[y], true);
  assert.equal(paused.previews[y]?.path, turn.artwork);
  assert.equal(paused.reports[y]?.path, pitch.path + '/notes.md');
  assert.equal((await bodyNineAxisProgress(root, files, errors, true)).states[y], 'running');
  assert.deepEqual(errors, []);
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
  assert.match(html, /data-step="7:step03_body-z"/);
  assert.match(html, /<canvas aria-label="随鼠标运动的模型预览"><\/canvas>/);
  assert.match(html, /href="\.\/studio\?project=case&workspace=rig"/);

  const focus = source.slice(source.indexOf('function focusPreviewStep('), source.indexOf('function updateViewURL('));
  const viewport = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 10 }) };
  const state = { stage: 7, selectedStep: 'step01_body-x', canvasLeft: 0, canvasTop: 0 };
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
