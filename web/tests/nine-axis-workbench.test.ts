import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { nineAxisProgress } from '../nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { snapshot } from '../snapshot.ts';
import { sectionSteps, stepArtifacts } from '../progress.js';
import { nativeNineAxisSteps, nineAxisSteps, nineAxisPitchSteps, nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { writeStepSession } from '../../.agents/skills/live2d-maker/shared/agents/step-session.ts';
import { stepDeliveries } from '../../.agents/skills/live2d-maker/shared/step-deliveries.ts';
import { angleRoundLabel, angleRounds } from '../../.agents/skills/live2d-maker/nine-axis/angle-progress.ts';
import { hairRounds, hairRoundLabel } from '../../.agents/skills/live2d-maker/nine-axis/hair-progress.ts';

async function fixture(t: any) {
  const root = await mkdtemp(join(tmpdir(), 'nine-workbench-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (path: string, value: unknown = '') => {
    const file = join(root, 'nine-axis', path); await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const errors: string[] = [];
  const get = async (observation = {}) => nineAxisProgress(root, new Set(await inventory(root)), errors, observation);
  const complete = async (id: string) => {
    for (const file of await stepDeliveries(join(root, 'nine-axis'), 'nine-axis', id)) {
      await mkdir(dirname(file), { recursive: true });
      try { await readFile(file); } catch { await writeFile(file, '{}'); }
    }
    await put(id + '/.completed');
  };
  return { root, put, get, errors, complete };
}

test('web presents every current workflow step and keeps hair rounds inside one executable step', () => {
  assert.deepEqual(nineAxisSteps, ['step01_video','step02_frames','step03_angles','step04_mouse-mapping','step05_hair','step06_head-accessories','step07_head-roll','step08_jaw-line','step09_head-physics','step10_head-vtube']);
  const steps = sectionSteps[6]; assert.deepEqual(steps.map(step => step.id), nineAxisSteps);
  const [, , angles, mapping, hair] = steps;
  for (const step of [mapping, hair, steps.find(s => s.id === 'step09_head-physics')!]) {
    for (const name of ['deformers.json', 'parameters.json']) {
      assert.ok(stepArtifacts[6][step.id].some(item => item.path === `nine-axis/${step.id}/${name}`));
    }
    assert.ok(!stepArtifacts[6][step.id].some(item => item.path.endsWith('/forms/head-xy.json')));
  }
  assert.ok(stepArtifacts[6]['step10_head-vtube'].some(item => item.path.endsWith('/vtube.json')));
  assert.deepEqual(angles.children, []);
  assert.deepEqual(angles.rounds?.map(round => [round.id, round.title]), angleRounds.map(round => [round, angleRoundLabel(round)]));
  for (const file of ['deformers.json', 'parameters.json', 'forms/head-xy.json', 'notes.md']) {
    assert.ok(stepArtifacts[6].step03_angles.some(item => item.path === `nine-axis/step03_angles/model/${file}`));
  }
  assert.deepEqual(hair.children,[]);
  assert.deepEqual(hair.rounds?.map(round => [round.id, round.title]), hairRounds.map(round => [round, hairRoundLabel(round)]));
  assert.ok(stepArtifacts[6][hair.id].some(item => item.path.endsWith('/forms/hair-xy.json')));
  assert.equal(steps.some(step => ['step09_head-pitch', 'step10_head-angle-xy'].includes(step.id)), false);
  for (const id of ['step05_hair', 'step06_head-accessories']) {
    for (const name of ['deformers.json', 'character-nine-axis.kra', 'notes.md']) assert.ok(stepArtifacts[6][id].some(item => item.path === `nine-axis/${id}/${name}`));
  }
});

test('native head progress completes at tracking without requiring legacy coupling', async t => {
  const f = await fixture(t);
  for (const step of nativeNineAxisSteps.slice(0, -1)) {
    await f.put((step === 'step03_angles' ? step + '/model' : step) + '/.completed');
  }
  await f.put('step09_head-physics/parameters.json', {});
  await f.put('step09_head-physics/vtube.json', {});
  assert.notEqual((await f.get()).status, 'done');
  await f.put('step10_head-vtube/.completed');
  const state = await f.get();
  assert.deepEqual(state.nativeSteps, nativeNineAxisSteps);
  assert.equal(state.status, 'done');
  assert.equal(state.states['step09_head-physics'], 'done');
});

test('head-pitch shows independent parallel children without completing the unmerged parent',async t=>{
  const f=await fixture(t);await f.put('step09_head-pitch/.running');await f.complete('step09_head-pitch/up');
  await f.put('step09_head-pitch/down/.running');
  let value=await f.get();
  assert.equal(value.states['step09_head-pitch/up'],'done');assert.notEqual(value.states['step09_head-pitch'],'done');
  await f.complete('step09_head-pitch/down');value=await f.get();
  assert.notEqual(value.states['step09_head-pitch'],'done');
  await f.complete('step09_head-pitch');value=await f.get();assert.equal(value.states['step09_head-pitch'],'done');
});

test('whole-head corners expose one step session, current KRA preview and an independent completion marker', async t => {
  const f = await fixture(t), step = 'step10_head-angle-xy';
  await f.complete('step09_head-pitch'); await f.put(step + '/.running');
  const document = 'nine-axis/step06_head-accessories/character-nine-axis.kra';
  await f.put('step06_head-accessories/character-nine-axis.kra', 'saved KRA');
  await f.put(step + '/deformers.json', { source: { document } });
  for (const direction of ['up', 'down'])
    await writeStepSession(join(f.root, 'nine-axis'), `step09_head-pitch/${direction}`, { threadId: direction + '-thread', harness: 'codex' });
  await writeStepSession(join(f.root, 'nine-axis'), step, { threadId: 'four-corner-thread', harness: 'codex' });
  let value = await f.get();
  assert.equal(value.states['step09_head-pitch'], 'done'); assert.equal(value.states[step], 'interrupted');
  assert.equal(value.steps.find(entry => entry.id === step)!.threadId, 'four-corner-thread');
  assert.equal(value.threadId, 'four-corner-thread');
  assert.equal(value.previews[step].path, document);
  await f.complete(step); value = await f.get(); assert.equal(value.states[step], 'done');
  assert.deepEqual(f.errors, []);
});

test('a saved horizontal project keeps its own four rounds and paths without becoming jaw work', async t => {
  const f = await fixture(t);
  const completed = ['front', 'side', 'back', 'remaining'];
  await f.put('step07_hair/.completed');
  await f.put('step07_hair/hair-progress.json', { version: 2, completed, next: 'done' });
  await writeStepSession(join(f.root, 'nine-axis'), 'step07_hair', { threadId: 'original' });
  const view = await f.get();
  assert.equal(view.aliases.step05_hair, 'step07_hair');
  assert.equal(view.states.step05_hair, 'done');
  assert.equal(view.states['step08_jaw-line'], 'pending');
  assert.equal(view.threadId, 'original');
  assert.deepEqual(Object.keys(view.hair!.rounds), completed);
  await assert.rejects(readFile(join(f.root, 'nine-axis/step05_hair/hair-progress.json')), { code: 'ENOENT' });
});

test('hair round activity follows the current call without assigning the previous round to the next', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step05_hair/.running');
  await f.put('step05_hair/hair-progress.json', { version: 2, completed: ['front'], next: 'side' });
  await f.put('agents/00-front/request.json', { task: { name: '前发左右制作', outputDirectory: 'nine-axis/step05_hair' } });
  await f.put('agents/00-front/result.json', { status: 'completed' });
  let value = await f.get({ since });
  assert.deepEqual(value.hair, { rounds: { front: 'done', side: 'pending', back: 'pending', remaining: 'pending', up: 'pending', down: 'pending', xy: 'pending' }, next: 'side', awaitingContinue: true });
  assert.equal(value.states.step05_hair, 'interrupted');
  await f.put('agents/01-side/request.json', { task: { name: '侧发左右制作', outputDirectory: join(f.root, 'nine-axis/step05_hair') } });
  value = await f.get({ active: true, since });
  assert.equal(value.hair!.rounds.side, 'running'); assert.equal(value.hair!.awaitingContinue, false);
  await f.put('agents/01-side/retry-wait.json', { until: new Date(Date.now() + 60000).toISOString(), error: '429 side only' });
  value = await f.get({ active: true, since });
  assert.equal(value.hair!.rounds.side, 'throttled');
  assert.equal(value.messages.step05_hair, '429 side only');
  await rm(join(f.root, 'nine-axis/agents/01-side/retry-wait.json'));
  await f.put('agents/01-side/result.json', { status: 'failed' });
  value = await f.get({ failed: true, since, reason: 'delivery missing' });
  assert.deepEqual(value.hair!.rounds, { front: 'done', side: 'failed', back: 'pending', remaining: 'pending', up: 'pending', down: 'pending', xy: 'pending' });
  assert.equal(value.states['step06_head-accessories'], 'pending');
  assert.deepEqual(f.errors, []);
});

test('the first active hair round is visible before the first progress file is saved', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step05_hair/.running');
  await f.put('agents/front/request.json', { task: { name: '前发左右制作', outputDirectory: 'nine-axis/step05_hair' } });
  const value = await f.get({ active: true, since });
  assert.deepEqual(value.hair!.rounds, { front: 'running', side: 'pending', back: 'pending', remaining: 'pending', up: 'pending', down: 'pending', xy: 'pending' });
  await assert.rejects(readFile(join(f.root, 'nine-axis/step05_hair/hair-progress.json')), { code: 'ENOENT' });
  assert.deepEqual(f.errors, []);
});

test('viewing an unsupported hair progress record leaves its files intact', async t => {
  const f = await fixture(t), progress = { version: 1, completed: ['front', 'side', 'back'], next: 'done' };
  await f.put('step05_hair/hair-progress.json', progress); await f.put('step05_hair/.completed');
  const value = await f.get();
  assert.equal(value.states.step05_hair, 'done', 'the snapshot does not replace completion markers');
  assert.equal(value.hair, undefined);
  assert.deepEqual(JSON.parse(await readFile(join(f.root, 'nine-axis/step05_hair/hair-progress.json'), 'utf8')), progress);
  await readFile(join(f.root, 'nine-axis/step05_hair/.completed'));
  await assert.rejects(readFile(join(f.root, 'nine-axis/step05_hair/.running')), { code: 'ENOENT' });
  assert.match(f.errors[0], /version:2/);
});

test('round records and saved products never complete a step or its downstream accessories', async t => {
  const f = await fixture(t);
  await f.put('step05_hair/.running');
  await f.put('step05_hair/deformers.json', {});
  await f.put('step05_hair/hair-progress.json', { version: 2, completed: [...hairRounds], next: 'done' });
  let value = await f.get();
  assert.equal(value.states.step05_hair, 'interrupted');
  assert.equal(value.products.step05_hair, true);
  assert.deepEqual(Object.values(value.hair!.rounds), Array(hairRounds.length).fill('done'));
  assert.equal(value.states['step06_head-accessories'], 'pending');
  await f.put('step05_hair/.completed');
  await f.put('step05_hair/hair-progress.json', '{unfinished');
  value = await f.get();
  assert.equal(value.states.step05_hair, 'done'); assert.equal(value.hair, undefined);
  assert.match(f.errors.at(-1)!, /hair-progress\.json/);
});

test('hair status uses the saved set and order of configured rounds', async t => {
  const f = await fixture(t);
  await f.put('step05_hair/.running');
  const order = ['front', 'back', 'side'];
  await f.put('step05_hair/hair-progress.json', { version: 2, completed: ['front'], next: 'back',
    rounds: order.map(id => ({ id, prompts: [`prompts/${id}.md`] })) });
  const value = await f.get();
  assert.deepEqual(Object.keys(value.hair!.rounds), order);
  assert.equal(value.hair!.next, 'back');
  assert.equal(value.hair!.rounds.front, 'done');
  assert.equal(value.hair!.rounds.remaining, undefined);
});

test('hair and accessories preview the KRA bound by their cumulative model instead of a stale PNG', async t => {
  const f = await fixture(t);
  for (const id of ['step05_hair', 'step06_head-accessories']) {
    const document = `nine-axis/${id}/character-nine-axis.kra`;
    await f.put(`${id}/character-nine-axis.kra`, 'saved KRA');
    await f.put(`${id}/character-nine-axis.png`, 'stale PNG');
    await f.put(`${id}/deformers.json`, { source: { document } });
    await f.put(`${id}/notes.md`, 'Saved stage notes');
    const value = await f.get();
    assert.equal(value.previews[id].path, document);
    assert.equal(value.reports[id].path, `nine-axis/${id}/notes.md`);
    assert.equal(value.states[id], 'pending', 'a saved preview does not imply execution');
  }
  assert.deepEqual(f.errors, []);
});

test('the current angle round uses its single model call and ignores retired video status', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  const model = 'step03_angles/model', video = 'step03_angles/video';
  await f.put('step03_angles/.running');
  await f.put(model + '/.running');
  await f.put(model + '/deformers.json', { version: 3, kind: 'deformer-tree', deformers: [] });
  await f.put(model + '/angle-progress.json', { version: 2, order: angleRounds, completed: ['left'], next: 'up' });
  await f.put('agents/00-left/request.json', { task: { name: '左右转头', outputDirectory: `nine-axis/${model}` } });
  await f.put('agents/00-left/result.json', { status: 'completed' });
  await f.complete(video);
  let value = await f.get({ since });
  assert.deepEqual(value.angles, { rounds: { left: 'done', up: 'pending', down: 'pending', xy: 'pending' }, next: 'up', awaitingContinue: true });
  assert.equal(value.states.step03_angles, 'interrupted');
  assert.equal(value.states[model], undefined);
  assert.equal(value.states[video], undefined);
  await f.put('agents/01-up/request.json', { task: { name: '抬头', outputDirectory: join(f.root, 'nine-axis', model) } });
  value = await f.get({ active: true, since });
  assert.equal(value.angles!.rounds.up, 'running');
  assert.equal(value.angles!.awaitingContinue, false);
  await f.put('agents/01-up/retry-wait.json', { until: new Date(Date.now() + 60000).toISOString(), error: '429' });
  value = await f.get({ active: true, since });
  assert.equal(value.angles!.rounds.up, 'throttled');
  assert.equal(value.states[video], undefined);
  await rm(join(f.root, 'nine-axis/agents/01-up/retry-wait.json'));
  await f.put('agents/01-up/result.json', { status: 'failed' });
  value = await f.get({ failed: true, since });
  assert.deepEqual(value.angles!.rounds, { left: 'done', up: 'failed', down: 'pending', xy: 'pending' });
  assert.equal(value.states[video], undefined);
  assert.deepEqual(f.errors, []);
});

test('four delivered rounds are visible before the model marker commits', async t => {
  const f = await fixture(t), model = 'step03_angles/model';
  await f.put(model + '/.running');
  await f.put(model + '/angle-progress.json', { version: 2, order: angleRounds, completed: angleRounds, next: 'done' });
  let value = await f.get();
  assert.deepEqual(value.angles, { rounds: { left: 'done', up: 'done', down: 'done', xy: 'done' }, next: 'done', awaitingContinue: false });
  assert.equal(value.states.step03_angles, 'interrupted');
  assert.equal(value.states[model], undefined);
  assert.equal(value.states['step04_mouse-mapping'], 'pending');
  await f.complete(model);
  value = await f.get();
  assert.equal(value.states[model], undefined);
  assert.equal(value.states.step03_angles, 'done');
});

test('a completed legacy model reports saved corner geometry without claiming the agent ran the new round', async t => {
  const f = await fixture(t), model = 'step03_angles/model';
  await f.complete(model);
  await f.put(model + '/angle-progress.json', { version: 1, order: ['left', 'up', 'down'], completed: ['left', 'up', 'down'], next: 'done' });
  const value = await f.get();
  assert.equal(value.states.step03_angles, 'done');
  assert.equal(value.angles!.rounds.xy, 'available');
  assert.equal(value.angles!.next, 'done');
});

test('empty tasks use the current staged progress and a live section reports startup before the first model call', async t => {
  const f = await fixture(t);
  const pending = await f.get(); assert.equal(pending.status, 'pending');
  const active = await f.get({ active: true }); assert.equal(active.status, 'running');
});

test('a previous section success cannot become a later standalone step error, while actual failures retain their reason', async t => {
  const f = await fixture(t), time = new Date().toISOString(), step = 'step10_head-angle-xy';
  await f.put(step + '/.running');
  for (const status of ['completed', 'failed']) {
    const summary = status === 'completed' ? 'previous operation succeeded' : 'current operation failed';
    await writeFile(join(f.root, 'run.json'), JSON.stringify({ version: 1, from: 'nine-axis', to: 'nine-axis', jobs: 1,
      status, createdAt: time, updatedAt: time, sections: { 'nine-axis': { status, updatedAt: time, summary } } }));
    const value = (await snapshot(f.root, basename(f.root), dirname(f.root))).sections.find(section => section.id === 'nine-axis')!;
    assert.equal(value.states[step], status === 'failed' ? 'failed' : 'interrupted');
    assert.deepEqual(value.messages, status === 'failed' ? { [step]: summary } : {});
  }
});

test('nine-axis shows actual Krita queue/reservation/use and discards a dead owner record', async t => {
  const f = await fixture(t), name = basename(f.root), dir = dirname(f.root);
  const get = async () => (await snapshot(f.root, name, dir)).sections.find(section => section.id === 'nine-axis')!;
  const base = { section: join(f.root, 'nine-axis'), owner: process.pid, since: new Date().toISOString(), limit: 4 };
  for (const state of ['waiting', 'reserved', 'running']) {
    await f.put('krita.json', { ...base, state, ...(state === 'running' ? { pid: process.pid, version: '5.3', startedAt: base.since, bridge: '/private/bridge' } : {}) });
    assert.equal((await get()).krita?.state, state);
  }
  await f.put('krita.json', { ...base, state: 'running', owner: 2147483647, pid: process.pid });
  assert.equal((await get()).krita, null);
  await f.put('krita.json', { ...base, state: 'running', pid: 2147483647 });
  assert.equal((await get()).krita?.state, 'reserved', 'a crashed application still holds the worker reservation');
  await rm(join(f.root, 'nine-axis/krita.json')); assert.equal((await get()).krita, null);
});
