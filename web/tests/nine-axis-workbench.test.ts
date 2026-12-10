import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { nineAxisProgress } from '../nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { snapshot } from '../snapshot.ts';
import { sectionSteps, stepArtifacts } from '../progress.js';
import { nineAxisSteps, nineAxisGroupSteps, nineAxisPitchSteps, nineAxisArtifacts } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { applyStepAction, applyTaskAction } from '../../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { readStepSession, writeStepSession } from '../../.agents/skills/live2d-maker/shared/agents/step-session.ts';
import { stepDeliveries } from '../../.agents/skills/live2d-maker/shared/step-deliveries.ts';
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
  assert.deepEqual(nineAxisSteps, ['step01_preparation','step02_video','step03_frames','step04_angles','step05_frames','step06_angle-xy','step07_jaw-line','step08_hair','step09_head-accessories','step10_head-pitch','step11_head-angle-xy','step12_head-roll','step13_head-physics','step14_head-coupling']);
  const steps = sectionSteps[6]; assert.deepEqual(steps.map(step => step.id), nineAxisSteps);
  assert.equal(steps[3].childrenMode, 'parallel');
  assert.deepEqual(steps[3].children.map(step => step.id), ['step04_angles/model','step04_angles/video']);
  assert.deepEqual(steps[3].children[0].children.map(step => step.id), nineAxisGroupSteps);
  for (const id of nineAxisGroupSteps) assert.ok(stepArtifacts[6][id].some(item => item.path === `nine-axis/${id}/deformers.json`));
  assert.deepEqual(steps[7].children,[]);
  assert.deepEqual(steps[7].rounds?.map(round => [round.id, round.title]), hairRounds.map(round => [round, hairRoundLabel(round)]));
  assert.equal(steps[9].childrenMode,'parallel');assert.deepEqual(steps[9].children.map(step=>step.id),nineAxisPitchSteps);
  assert.equal(steps[9].rounds,undefined);
  assert.deepEqual(steps[10].children, []); assert.equal(steps[10].rounds, undefined);
  for (const name of ['head-xy.json', 'deformers.json', 'notes.md'])
    assert.ok(stepArtifacts[6]['step11_head-angle-xy'].some(item => item.path === `nine-axis/step11_head-angle-xy/${name}`));
  for (const id of ['step08_hair', 'step09_head-accessories']) {
    for (const name of ['deformers.json', 'character-nine-axis.kra', 'notes.md']) assert.ok(stepArtifacts[6][id].some(item => item.path === `nine-axis/${id}/${name}`));
  }
});

test('head-pitch shows independent parallel children without completing the unmerged parent',async t=>{
  const f=await fixture(t);await f.put('step10_head-pitch/.running');await f.complete('step10_head-pitch/up');
  await f.put('step10_head-pitch/down/.running');
  let value=await f.get();
  assert.equal(value.states['step10_head-pitch/up'],'done');assert.notEqual(value.states['step10_head-pitch'],'done');
  await f.complete('step10_head-pitch/down');value=await f.get();
  assert.notEqual(value.states['step10_head-pitch'],'done');
  await f.complete('step10_head-pitch');value=await f.get();assert.equal(value.states['step10_head-pitch'],'done');
});

test('whole-head corners expose one step session, current KRA preview and an independent completion marker', async t => {
  const f = await fixture(t), step = 'step11_head-angle-xy';
  await f.complete('step10_head-pitch'); await f.put(step + '/.running');
  const document = 'nine-axis/step09_head-accessories/character-nine-axis.kra';
  await f.put('step09_head-accessories/character-nine-axis.kra', 'saved KRA');
  await f.put(step + '/deformers.json', { source: { document } });
  for (const direction of ['up', 'down'])
    await writeStepSession(join(f.root, 'nine-axis'), `step10_head-pitch/${direction}`, { threadId: direction + '-thread', harness: 'codex' });
  await writeStepSession(join(f.root, 'nine-axis'), step, { threadId: 'four-corner-thread', harness: 'codex' });
  let value = await f.get();
  assert.equal(value.states['step10_head-pitch'], 'done'); assert.equal(value.states[step], 'interrupted');
  assert.equal(value.steps.find(entry => entry.id === step)!.threadId, 'four-corner-thread');
  assert.equal(value.threadId, 'four-corner-thread');
  assert.equal(value.previews[step].path, document);
  await f.complete(step); value = await f.get(); assert.equal(value.states[step], 'done');
  assert.deepEqual(f.errors, []);
});

test('hair round activity follows the current call without assigning the previous round to the next', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step08_hair/.running');
  await f.put('step08_hair/hair-progress.json', { version: 2, completed: ['front'], next: 'side' });
  await f.put('agents/00-front/request.json', { task: { name: '前发左右制作', outputDirectory: 'nine-axis/step08_hair' } });
  await f.put('agents/00-front/result.json', { status: 'completed' });
  let value = await f.get({ since });
  assert.deepEqual(value.hair, { rounds: { front: 'done', side: 'pending', back: 'pending', remaining: 'pending' }, next: 'side', awaitingContinue: true });
  assert.equal(value.states.step08_hair, 'interrupted');
  await f.put('agents/01-side/request.json', { task: { name: '侧发左右制作', outputDirectory: join(f.root, 'nine-axis/step08_hair') } });
  value = await f.get({ active: true, since });
  assert.equal(value.hair!.rounds.side, 'running'); assert.equal(value.hair!.awaitingContinue, false);
  await f.put('agents/01-side/retry-wait.json', { until: new Date(Date.now() + 60000).toISOString(), error: '429 side only' });
  value = await f.get({ active: true, since });
  assert.equal(value.hair!.rounds.side, 'throttled');
  assert.equal(value.messages.step08_hair, '429 side only');
  await rm(join(f.root, 'nine-axis/agents/01-side/retry-wait.json'));
  await f.put('agents/01-side/result.json', { status: 'failed' });
  value = await f.get({ failed: true, since, reason: 'delivery missing' });
  assert.deepEqual(value.hair!.rounds, { front: 'done', side: 'failed', back: 'pending', remaining: 'pending' });
  assert.equal(value.states['step09_head-accessories'], 'pending');
  assert.deepEqual(f.errors, []);
});

test('the first active hair round is visible before the first progress file is saved', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step08_hair/.running');
  await f.put('agents/front/request.json', { task: { name: '前发左右制作', outputDirectory: 'nine-axis/step08_hair' } });
  const value = await f.get({ active: true, since });
  assert.deepEqual(value.hair!.rounds, { front: 'running', side: 'pending', back: 'pending', remaining: 'pending' });
  await assert.rejects(readFile(join(f.root, 'nine-axis/step08_hair/hair-progress.json')), { code: 'ENOENT' });
  assert.deepEqual(f.errors, []);
});

test('viewing an unsupported hair progress record leaves its files intact', async t => {
  const f = await fixture(t), progress = { version: 1, completed: ['front', 'side', 'back'], next: 'done' };
  await f.put('step08_hair/hair-progress.json', progress); await f.put('step08_hair/.completed');
  const value = await f.get();
  assert.equal(value.states.step08_hair, 'done', 'the snapshot does not replace completion markers');
  assert.equal(value.hair, undefined);
  assert.deepEqual(JSON.parse(await readFile(join(f.root, 'nine-axis/step08_hair/hair-progress.json'), 'utf8')), progress);
  await readFile(join(f.root, 'nine-axis/step08_hair/.completed'));
  await assert.rejects(readFile(join(f.root, 'nine-axis/step08_hair/.running')), { code: 'ENOENT' });
  assert.match(f.errors[0], /version:2/);
});

test('round records and saved products never complete a step or its downstream accessories', async t => {
  const f = await fixture(t);
  await f.put('step08_hair/.running');
  await f.put('step08_hair/deformers.json', {});
  await f.put('step08_hair/hair-progress.json', { version: 2, completed: [...hairRounds], next: 'done' });
  let value = await f.get();
  assert.equal(value.states.step08_hair, 'interrupted');
  assert.equal(value.products.step08_hair, true);
  assert.deepEqual(Object.values(value.hair!.rounds), Array(4).fill('done'));
  assert.equal(value.states['step09_head-accessories'], 'pending');
  await f.put('step08_hair/.completed');
  await f.put('step08_hair/hair-progress.json', '{unfinished');
  value = await f.get();
  assert.equal(value.states.step08_hair, 'done'); assert.equal(value.hair, undefined);
  assert.match(f.errors.at(-1)!, /hair-progress\.json/);
});

test('hair status uses the saved set and order of configured rounds', async t => {
  const f = await fixture(t);
  await f.put('step08_hair/.running');
  const order = ['front', 'back', 'side'];
  await f.put('step08_hair/hair-progress.json', { version: 2, completed: ['front'], next: 'back',
    rounds: order.map(id => ({ id, prompts: [`prompts/${id}.md`] })) });
  const value = await f.get();
  assert.deepEqual(Object.keys(value.hair!.rounds), order);
  assert.equal(value.hair!.next, 'back');
  assert.equal(value.hair!.rounds.front, 'done');
  assert.equal(value.hair!.rounds.remaining, undefined);
});

test('hair and accessories preview the KRA bound by their cumulative model instead of a stale PNG', async t => {
  const f = await fixture(t);
  for (const id of ['step08_hair', 'step09_head-accessories']) {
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

test('independent waits and failures never mark running or completed siblings throttled', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step04_angles/model/.running');
  await f.put('step04_angles/model/left/.completed'); await f.put('step04_angles/model/left/deformers.json', '{}');
  await f.complete('step04_angles/model/left');
  for (const group of ['up', 'down']) {
    await f.put(`step04_angles/model/${group}/.running`);
    await f.put(`agents/${group}/request.json`, { task: { step: 'nine_axis_head', name: `单轴 ${group}`,
      outputDirectory: group === 'up' ? join(f.root, 'nine-axis/step04_angles/model/up') : 'nine-axis/step04_angles/model/down' } });
  }
  await f.put('agents/up/retry-wait.json', { until: new Date(Date.now() + 60000).toISOString(), error: '429 up only' });
  let value = await f.get({ active: true, since });
  assert.deepEqual(nineAxisGroupSteps.map(id => value.states[id]), ['done', 'throttled', 'running']);
  assert.equal(value.states['step04_angles/model'], 'throttled');
  assert.equal(value.messages['step04_angles/model/up'], '429 up only'); assert.equal(value.messages['step04_angles/model/down'], undefined);
  await f.put('agents/down/result.json', { status: 'failed' });
  value = await f.get({ active: true, since });
  assert.deepEqual(nineAxisGroupSteps.map(id => value.states[id]), ['done', 'throttled', 'failed']);
  assert.equal(value.status, 'throttled');
  assert.deepEqual(f.errors, []);
});

test('a running axis with saved output and no current call is shown as available', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  await f.put('step04_angles/model/.running');
  await f.put('step04_angles/model/left/.running');
  await f.put('step04_angles/model/left/deformers.json', '{}');
  await f.put('step04_angles/model/up/.running');
  await f.put('step04_angles/model/up/deformers.json', '{}');
  await f.put('agents/up/request.json', { task: { step: 'nine_axis_head', name: '单轴 up', outputDirectory: 'nine-axis/step04_angles/model/up' } });
  const value = await f.get({ active: true, since });
  assert.deepEqual(nineAxisGroupSteps.map(id => value.states[id]), ['available', 'running', 'pending']);
  assert.equal(value.products['step04_angles/model/left'], true);
  assert.deepEqual(f.errors, []);
});

test('a model merge call remains active when a child only has saved output', async t => {
  const f = await fixture(t), since = new Date(Date.now() - 1000).toISOString();
  const parent = 'step04_angles/model', child = nineAxisGroupSteps[0];
  await f.put(`${parent}/.running`);
  await f.put(`${child}/.running`); await f.put(`${child}/deformers.json`, '{}');
  await f.put('agents/merge/request.json', { task: { name: '模型合并', outputDirectory: `nine-axis/${parent}` } });
  let value = await f.get({ active: true, since });
  assert.equal(value.states[parent], 'running');
  assert.equal(value.states[child], 'available');
  await f.put('agents/merge/retry-wait.json', { until: new Date(Date.now() + 60000).toISOString(), error: '429 merge' });
  value = await f.get({ active: true, since });
  assert.equal(value.states[parent], 'throttled');
  assert.equal(value.states[child], 'available');
  assert.deepEqual(f.errors, []);
});

test('child retry marker layout keeps completed siblings; retained XY keeps its own completed result', async t => {
  const f = await fixture(t);
  for (const id of [...nineAxisGroupSteps, 'step04_angles/model', 'step06_angle-xy']) {
    await f.put(`${id}/.completed`); await f.put(`${id}/deformers.json`, '{}');
    await f.complete(id);
  }
  assert.equal((await f.get()).states['step04_angles/model'], 'done');
  // This is the layout the workflow retry must leave, under its task lock.
  await rm(join(f.root, 'nine-axis/step04_angles/model/up'), { recursive: true });
  await rm(join(f.root, 'nine-axis/step04_angles/model/.completed'));
  await f.put('step04_angles/model/.running');
  const before = await readFile(join(f.root, 'nine-axis/step04_angles/model/down/deformers.json'));
  let value = await f.get();
  assert.equal(value.states['step04_angles/model'], 'interrupted'); assert.equal(value.states['step04_angles/model/left'], 'done');
  assert.equal(value.states['step04_angles/model/down'], 'done'); assert.equal(value.states['step04_angles/model/up'], 'pending');
  assert.equal(value.states['step06_angle-xy'], 'done');
  assert.equal(value.messages['step06_angle-xy'], undefined);
  assert.deepEqual(await readFile(join(f.root, 'nine-axis/step04_angles/model/down/deformers.json')), before);
  await f.put('step04_angles/model/up/.completed'); await f.put('step04_angles/model/up/deformers.json', '{}');
  await f.complete('step04_angles/model/up');
  assert.equal((await f.get()).states['step04_angles/model'], 'interrupted', 'finished children still wait for the parent merge');
  await rm(join(f.root, 'nine-axis/step04_angles/model/.running')); await f.put('step04_angles/model/.completed');
  value = await f.get(); assert.equal(value.states['step04_angles/model'], 'done'); assert.equal(value.states['step06_angle-xy'], 'done');
});

test('completion markers remain authoritative when intermediate deliveries are missing', async t => {
  const f = await fixture(t);
  for (const id of [...nineAxisGroupSteps, 'step04_angles/model']) await f.complete(id);
  await rm(join(f.root, 'nine-axis/step04_angles/model/up/deformers.json'));
  const value = await f.get();
  assert.equal(value.states['step04_angles/model'], 'done');
  assert.equal(value.states['step04_angles/model/up'], 'done');
  assert.deepEqual(value.messages, {});
  const result = await snapshot(f.root, 'case', dirname(f.root));
  assert.deepEqual(result.sections.find(section => section.id === 'nine-axis')!.steps.map(step => step.id), ['step04_angles', 'step04_angles/model', ...nineAxisGroupSteps]);
});

test('native child continue preserves its thread, resume keeps authors, retry reopens only its parent merge', async t => {
  const f = await fixture(t), root = join(f.root, 'nine-axis');
  await f.put('step04_angles/model/.completed'); await f.put('step04_angles/model/deformers.json', 'old merged');
  for (const group of ['left', 'up', 'down']) {
    await f.put(`step04_angles/model/${group}/.${group === 'up' ? 'running' : 'completed'}`);
    await f.put(`step04_angles/model/${group}/deformers.json`, `author ${group}`);
    await writeStepSession(root, `step04_angles/model/${group}`, { threadId: `thread-${group}` });
  }
  const act = (action: string) => applyStepAction({ name: basename(f.root), dir: dirname(f.root), section: 'nine-axis', step: 'step04_angles/model/up', action });
  await act('continue');
  assert.equal((await readStepSession(root, 'step04_angles/model/up'))!.threadId, 'thread-up');
  assert.equal(await readFile(join(root, 'step04_angles/model/up/deformers.json'), 'utf8'), 'author up');
  const progress = await f.get();
  assert.deepEqual(nineAxisGroupSteps.map(id => progress.steps.find(step => step.id === id)!.threadId), ['thread-left', 'thread-up', 'thread-down']);
  await act('resume');
  assert.equal(await readStepSession(root, 'step04_angles/model/up'), undefined);
  assert.equal(await readFile(join(root, 'step04_angles/model/up/deformers.json'), 'utf8'), 'author up');
  await writeStepSession(root, 'step04_angles/model/up', { threadId: 'new-up-thread' });
  await act('retry');
  await assert.rejects(readFile(join(root, 'step04_angles/model/up/deformers.json')), { code: 'ENOENT' });
  assert.equal(await readStepSession(root, 'step04_angles/model/up'), undefined);
  await assert.rejects(readFile(join(root, 'step04_angles/model/.completed')), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, 'step04_angles/model/.running'), 'utf8'), '');
  for (const group of ['left', 'down']) {
    assert.equal(await readFile(join(root, `step04_angles/model/${group}/deformers.json`), 'utf8'), `author ${group}`);
    assert.equal((await readStepSession(root, `step04_angles/model/${group}`))!.threadId, `thread-${group}`);
    await readFile(join(root, `step04_angles/model/${group}/.completed`));
  }
});

test('taskwide retry of a nested group never deletes its parent subtree or completed siblings', async t => {
  const f = await fixture(t), root = join(f.root, 'nine-axis');
  await f.put('step04_angles/model/.running');
  await f.put('step01_preparation/deformers.json', 'neutral');
  for (const group of ['left', 'up', 'down']) {
    await f.put(`step04_angles/model/${group}/.${group === 'up' ? 'running' : 'completed'}`);
    await f.put(`step04_angles/model/${group}/deformers.json`, group);
    if (group === 'left' || group === 'down') await f.complete(`step04_angles/model/${group}`);
  }
  await applyTaskAction({ name: basename(f.root), dir: dirname(f.root), action: 'retry' });
  assert.equal(await readFile(join(root, 'step01_preparation/deformers.json'), 'utf8'), 'neutral');
  for (const group of ['left', 'down']) assert.equal(await readFile(join(root, `step04_angles/model/${group}/deformers.json`), 'utf8'), group);
  await assert.rejects(readFile(join(root, 'step04_angles/model/up/deformers.json')), { code: 'ENOENT' });
  await readFile(join(root, 'step04_angles/model/.running'));
});


test('staged progress shows draft model and generated video before branches complete independently', async t => {
  const f = await fixture(t);
  await f.put('step01_preparation/.running');
  await f.put('step04_angles/.running');
  await f.put('step04_angles/model/.running');
  await f.put('step04_angles/model/up/.running');
  await f.put('step04_angles/model/up/deformers.json', { version: 3, kind: 'deformer-tree', deformers: [] });
  await f.put('step04_angles/video/.running');
  await f.put('step04_angles/video/left-up.mp4', 'generated video');
  let value = await f.get();
  assert.equal(value.states['step04_angles/model/up'], 'interrupted');
  assert.equal(value.states['step04_angles/video'], 'interrupted');
  await f.complete('step04_angles/video');
  value = await f.get({ active: true });
  assert.equal(value.states['step04_angles/video'], 'done');
  assert.equal(value.states['step04_angles/model/up'], 'available');
  assert.equal(value.states.step04_angles, 'available');
});


test('empty tasks use the current staged progress and a live section reports startup before the first model call', async t => {
  const f = await fixture(t);
  const pending = await f.get(); assert.equal(pending.status, 'pending');
  const active = await f.get({ active: true }); assert.equal(active.status, 'running');
});

test('a previous section success cannot become a later standalone step error, while actual failures retain their reason', async t => {
  const f = await fixture(t), time = new Date().toISOString(), step = 'step11_head-angle-xy';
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
