import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import type { GroupSeed } from '../../shared/part/layering-types.ts';
import { runSvgLayering } from '../../shared/part/layer-scheduler.ts';
import { groupStepId } from '../../shared/step-paths.js';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { callTool, fixture, fixtureEnvironment, layerInputs, mockAgents, seedInitialGroups, workingTurn } from './layering-fixture.ts';

const section = 'part-layering';
const roots = [{ id: 'hair', note: 'clip' }, { id: 'body', note: 'shirt' }];
const svg = (id: string) => 'parts/character/' + id + '.svg';
const children: Record<string, GroupSeed[]> = {
  hair: [{ id: 'hair/pin', kind: 'part' }, { id: 'hair/bow', kind: 'part' }],
  body: [{ id: 'body/torso', kind: 'group' }, { id: 'body/neck', kind: 'part' }],
};

async function setup(t: TestContext) {
  const f = await fixture(t), root = dirname(f.directory);
  await seedInitialGroups(f.directory, roots);
  stubHistoryReader(t);
  const events: AgentTask[] = [];
  const split = structuredClone(children);
  const turn = workingTurn(f.directory, { roots, children: split, events });
  const act = (step: string, action = 'retry') =>
    applyStepAction({ name: basename(root), dir: dirname(root), section, step, action });
  async function run(interrupt?: string) {
    events.length = 0;
    const manager = await managedTask(root);
    const agents = mockAgents(async (task, signal) => {
      if (task.step === interrupt) throw Error('disconnected');
      if (task.step === 'part_outline') for (const { id, note } of roots) {
        if (layerInputs(task).todo.includes(id)) await callTool(task, 'update_group_note',
          { groupId: id, oldText: note, newText: note + ' drawn' });
      }
      return turn(task, signal);
    });
    const result = await manager.run(() => runSvgLayering({ ...f, groups: null }, agents, fixtureEnvironment(f.directory)));
    assert.equal(result.status, 'completed');
    return {
      drawn: events.filter(e => e.step === 'part_outline').flatMap(e => layerInputs(e).todo),
      split: events.filter(e => e.step === 'part_children').flatMap(e => layerInputs(e).groups.map(group => group.id)),
    };
  }
  await run();
  const { history } = await managedTask(root);
  return { act, run, history, split, tree: () => readFile(join(root, 'groups.json'), 'utf8'),
    execution: async (key: string) => (await managedTask(root)).execution(section + '/' + key) };
}

test('连续重做同层不同部件时，Git 原样还原分组文件，各层分别复用兄弟的说明和拆分', async t => {
  const { act, run, history, tree, execution } = await setup(t);
  const original = JSON.parse(await tree());
  for (const [phase, id] of [['outline', 'hair'], ['outline', 'body'], ['outline', 'hair'],
    ['children', 'body'], ['children', 'hair']] as const) {
    const other = id === 'hair' ? 'body' : 'hair';
    const kept = [svg(other), ...children[other].map(child => svg(child.id))];
    const key = (phase === 'outline' ? 'step09_outline' : 'step12_children') + '/depth01';
    const prior = await execution(key);
    const before = await history.tree(await history.head(), kept);
    await act(groupStepId(id, phase));
    const pending = await execution(key);
    const restored = await history.head();
    assert.equal(await history.find(pending.executionId, pending.dir, 'Restore-Id'), restored);
    assert.equal((await history.read(restored, 'groups.json')).toString(), (await history.read(prior.baseCommit, 'groups.json')).toString());
    assert.equal(await tree(), (await history.read(restored, 'groups.json')).toString());
    assert.deepEqual(await history.tree(restored, kept), before);
    assert.deepEqual(pending.units.map(({ state, targets, assignment }) => [state, targets, assignment]), [['pending', [id], undefined]]);
    const work = await run();
    assert.deepEqual(work.drawn, [...(phase === 'outline' ? [id] : []), ...children[id].map(child => child.id)]);
    assert.deepEqual(work.split, id === 'hair' ? [id] : [id, 'body/torso']);
    assert.deepEqual(JSON.parse(await tree()), original);
    const delivered = await execution(key);
    assert.equal(delivered.executionId, pending.executionId);
    assert.deepEqual(delivered.units.map(unit => unit.targets), [[id]]);
    assert.ok(delivered.units[0].assignment && delivered.units[0].requestId);
    assert.notEqual(delivered.units[0].assignment, prior.units[0].assignment);
  }
});

test('定向拆分在派发后中断，续跑保留兄弟分支，整层重试仍会重新拆分全部组', async t => {
  const { act, run, history, tree } = await setup(t);
  const original = JSON.parse(await tree());
  await act('step12_children/hair');
  const restored = await history.head();
  await assert.rejects(run('part_children'), /disconnected/);
  await act('step12_children/hair', 'continue');
  assert.equal(await history.head(), restored);
  await assert.rejects(run('part_children'), /disconnected/);
  const partial = await tree();
  await act('step12_children/hair');
  assert.equal(await tree(), partial);
  assert.equal(await history.head(), restored);
  assert.deepEqual(await run(), { drawn: ['hair/pin', 'hair/bow'], split: ['hair'] });
  assert.deepEqual(JSON.parse(await tree()), original);
  await act('step12_children/depth01');
  assert.deepEqual((await run()).split, ['hair', 'body', 'body/torso']);
});

test('重拆后改成终止节点，下一层只剩复用成果时仍能交付，再追加重试可覆盖旧子件', async t => {
  const { act, run, history, execution, split } = await setup(t);
  await act('step12_children/hair');
  split.hair = [];
  assert.deepEqual(await run(), { drawn: [], split: ['hair'] });
  for (const step of ['step09_outline', 'step12_children']) {
    const layer = await execution(step + '/depth02');
    assert.equal(layer.state, 'completed');
    assert.deepEqual(layer.units, []);
  }
  const before = await history.head();
  assert.equal((await history.tree(before, [svg('hair/pin'), svg('hair/bow')])).size, 0);
  await act('step12_children/hair');
  const restored = await history.head();
  await act('step12_children/body');
  assert.equal(await history.head(), restored);
  split.hair = children.hair;
  const work = await run();
  assert.deepEqual(work.drawn.sort(), ['body/neck', 'body/torso', 'hair/bow', 'hair/pin']);
  assert.deepEqual(work.split, ['hair', 'body', 'body/torso']);
});
