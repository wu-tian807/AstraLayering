import { recordStep, putFile } from './execution-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { nineAxisProgress } from '../nine-axis-progress.ts';
import { inventory } from '../files.ts';
import { executionIndex } from '../execution-index.ts';
import { snapshot } from '../snapshot.ts';
import { sectionSteps, stepArtifacts, statusLabel } from '../progress.js';
import { nineAxisSteps } from '../../.agents/skills/live2d-maker/shared/nine-axis.ts';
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
  return { root, put, get, errors };
}

test('web presents every current workflow step and keeps hair rounds inside one executable step', () => {
  assert.deepEqual(nineAxisSteps, ['step01_video','step02_frames','step03_angles','step04_hair','step05_head-accessories','step06_head-roll','step07_head-physics','step08_jaw-line']);
  const steps = sectionSteps[6]; assert.deepEqual(steps.map(step => step.id), nineAxisSteps);
  const angles = steps.find(s => s.id === 'step03_angles')!;
  const hair = steps.find(s => s.id === 'step04_hair')!;
  for (const step of [hair, steps.find(s => s.id === 'step07_head-physics')!]) {
    for (const name of ['deformers.json', 'parameters.json']) {
      assert.ok(stepArtifacts[6][step.id].some(item => item.path === name));
    }
    assert.ok(!stepArtifacts[6][step.id].some(item => item.path.endsWith('/forms/head-xy.json')));
  }
  assert.ok(!Object.values(stepArtifacts[6]).flat().some(item => item.path.endsWith('/vtube.json')));
  assert.deepEqual(angles.children, []);
  assert.deepEqual(angles.rounds?.map(round => [round.id, round.title]), angleRounds.map(round => [round, angleRoundLabel(round)]));
  for (const file of ['deformers.json', 'parameters.json', 'forms/head-xy.json']) {
    assert.ok(stepArtifacts[6].step03_angles.some(item => item.path === file));
  }
  assert.deepEqual(hair.children,[]);
  assert.deepEqual(hair.rounds?.map(round => [round.id, round.title]), hairRounds.map(round => [round, hairRoundLabel(round)]));
  assert.ok(stepArtifacts[6][hair.id].some(item => item.path.endsWith('forms/hair-xy.json')));
  assert.equal(steps.some(step => ['step09_head-pitch', 'step10_head-angle-xy'].includes(step.id)), false);
  for (const id of ['step04_hair', 'step05_head-accessories']) {
    for (const name of ['deformers.json', 'character.kra']) assert.ok(stepArtifacts[6][id].some(item => item.path === name));
  }
});

test('八步完成到头物理，未启动的步骤不认其他步骤已写入的累计表', async t => {
  const f = await fixture(t);
  for (const file of ['deformers.json', 'character.kra', 'parameters.json']) await putFile(f.root, file);
  assert.equal((await f.get()).status, 'pending');
  for (const id of nineAxisSteps) {
    const outputs = stepArtifacts[6][id].map(file => file.path);
    for (const path of outputs) await putFile(f.root, path);
    await recordStep(f.root, 'nine-axis/' + id, 'completed', { outputs });
  }
  const state = await f.get();
  assert.equal(state.status, 'done');
  assert.deepEqual(state.steps.map(entry => entry.id), nineAxisSteps);
  assert.equal(state.previews.step04_hair.path, 'character.kra');
  assert.deepEqual(f.errors, []);
});

for (const [id, rounds, field] of [['step03_angles', angleRounds, 'angles'], ['step04_hair', hairRounds, 'hair']] as const) {
  test(id + ' 单工作区的中断、限流与全部轮次完成未提交', async t => {
    const f = await fixture(t);
    const since = new Date(Date.now() - 2000).toISOString();
    const work = await recordStep(f.root, 'nine-axis/' + id, 'running', { name: id, unit: rounds[0], outputs: ['deformers.json'] });
    await putFile(f.root, work.workspace + '/views/preview.png');
    const start = await f.get({active:true, since});
    assert.equal(start[field]?.next, rounds[0]);
    assert.equal(start.products[id], true);
    await putFile(f.root, work.request + '/retry-wait.json', {error: 'retrying', until: new Date(Date.now()+60_000).toISOString()});
    const waiting = await f.get({active:true, since});
    assert.equal(waiting.states[id], 'throttled');
    assert.equal(waiting.messages[id], 'retrying');
    work.execution.units[0].state = 'completed';
    await work.save();
    const stopped = await f.get();
    assert.equal(stopped.states[id], 'interrupted');
    assert.equal(stopped[field]?.next, rounds[1]);
    assert.equal(stopped[field]?.awaitingContinue, true);
    work.execution.units = rounds.map(id => ({id, state:'completed'}));
    await work.save();
    const all = await f.get();
    assert.equal(all[field]?.next, 'done');
    assert.equal(all.states[id], 'interrupted');
    assert.equal(all.steps.length, 1);
    work.execution.state = 'completed';
    await work.save();
    assert.equal((await f.get()).states[id], 'done');
    assert.deepEqual(f.errors, []);
  });
}

test('a stopped publisher shows pending commit on the owning cards and keeps recovery actions', async t => {
  const { root } = await fixture(t);
  const keys = [['nine-axis', 'step04_hair', 'step04_hair'], ['part-layering', 'step08_initial', 'initial'],
    ['raster-layering', 'step01', 'step01'], ['shadow', 'step01_mask', 'step01']];
  for (const [section, id] of keys) await recordStep(root, section + '/' + id, 'saving');
  const view = await snapshot(root, basename(root), dirname(root));
  assert.deepEqual(view.errors, []);
  for (const [section, id, card] of keys) {
    const lane = view.sections.find(item => item.id === section)!;
    assert.equal(lane.status, 'saving');
    assert.equal(lane.states[card], 'saving');
    assert.notEqual(statusLabel(lane.states[card]), statusLabel('interrupted'));
    assert.ok(lane.steps.some(item => item.id === id && item.status === 'running'), id);
  }
});

test('completed archive steps show finished rounds without agent logs', async t => {
  const f = await fixture(t);
  const delivered = { 'nine-axis/step03_angles': [], 'nine-axis/step04_hair': [] };
  const index = await executionIndex(f.root, {}, new Set(), f.errors, delivered);
  const head = await f.get({ index: index.get('nine-axis') });
  assert.deepEqual(f.errors, []);
  for (const [field, rounds] of [['angles', angleRounds], ['hair', hairRounds]] as const) {
    assert.equal(head[field]?.next, 'done');
    assert.deepEqual(head[field]?.rounds, Object.fromEntries(rounds.map(id => [id, 'done'])));
  }
});

test('empty tasks use the current staged progress and a live section reports startup before the first model call', async t => {
  const f = await fixture(t);
  const pending = await f.get(); assert.equal(pending.status, 'pending');
  const active = await f.get({ active: true }); assert.equal(active.status, 'running');
});

test('a previous section success cannot become a later standalone step error, while actual failures retain their reason', async t => {
  const f = await fixture(t), step = 'step03_angles';
  const { run } = await recordStep(f.root, 'nine-axis/' + step, 'running');
  for (const status of ['completed', 'failed']) {
    const summary = status === 'completed' ? 'previous operation succeeded' : 'current operation failed';
    await writeFile(join(f.root, 'run.json'), JSON.stringify({ ...run, from: 'nine-axis', to: 'nine-axis', jobs: 1,
      status, sections: { 'nine-axis': { status, updatedAt: run.updatedAt, summary } } }));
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
