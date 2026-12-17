import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { GroupStore, normalizeGroups, writeAtomic } from '../../shared/part/groups.ts';
import { groupStep } from '../../shared/part/part-steps.ts';
import { readStep } from '../../shared/step-chain.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';
import { callTool, fixture, layerInputs, runFixture, seedGeometry, seedInitialGroups, shape, workingTurn } from './layering-fixture.ts';

const split = { head: [{ id: 'head/face', kind: 'group' as const }, { id: 'head/eye', kind: 'part' as const }] };
const noTurn = async () => assert.fail('unexpected model turn');

for (const jobs of [1, 2]) test(`同层根组按 jobs=${jobs} 并发，同一根组的父批次按序复用会话并保留各组说明`, { timeout: 15_000 }, async t => {
  const f = await fixture(t), roots = ['face', 'hair', 'body'];
  await seedInitialGroups(f.directory, roots.map(id => ({ id })));
  for (const root of roots) {
    await seedGeometry(f.directory, root);
    const parents = ['left', 'right'].map(side => ({ id: root + '/' + side }));
    await saveSvgChildren(f.directory, root, parents, 'split');
    for (const parent of parents) {
      await seedGeometry(f.directory, parent.id);
      await saveSvgChildren(f.directory, parent.id, [{ id: parent.id + '/piece', note: 'before' }], 'piece');
    }
  }
  const active = new Set<string>(), completed = new Set<string>();
  const together = Promise.withResolvers<void>(), turn = workingTurn(f.directory);
  let peak = 0;
  const result = await runFixture(f, async (task, signal) => {
    const [id] = layerInputs(task).todo, [root, side] = id.split('/');
    assert.ok(!active.has(root));
    assert.equal(side === 'right', completed.has(root + '/left/piece'));
    assert.equal(!!task.resumeContext, side === 'right');
    active.add(root);
    peak = Math.max(peak, active.size);
    if (active.size === jobs) together.resolve();
    await together.promise;
    await callTool(task, 'update_group_note', { groupId: id, oldText: 'before', newText: id });
    const response = await turn(task, signal);
    active.delete(root); completed.add(id);
    return response;
  }, { range: { from: 9, to: 9 }, agentConcurrency: jobs });
  assert.equal(peak, jobs);
  assert.equal(completed.size, 6);
  for (const root of result.groups) for (const parent of root.groups) {
    assert.equal(parent.groups[0].note, parent.groups[0].id);
    assert.equal(parent.groups[0].steps.outline.status, 'completed');
  }
});

test('无效深度和递归次数在首次分组前被拒绝', async t => {
  const f = await fixture(t);
  for (const maxDepth of [0, -1, 1.5, NaN]) await assert.rejects(runFixture(f, noTurn, { maxDepth }), /maxDepth/);
  await assert.rejects(runFixture(f, noTurn, { maxRecursiveCounts: -1 }), /max-recursive-counts/);
});

test('范围与递归限制逐层收尾，已完成层续跑时不消耗本轮预算', async t => {
  const f = await fixture(t), events: AgentTask[] = [];
  const run = workingTurn(f.directory, { events, children: split });
  const first = await runFixture(f, run, { maxRecursiveCounts: 0 });
  assert.equal(first.stoppedAt, 'step12_children');
  assert.deepEqual(events.map(turn => turn.step), ['part_initial_groups', 'part_outline', 'part_children']);
  assert.equal(first.groups[0].groups[0].steps.outline.status, 'pending');
  events.length = 0;
  const second = await runFixture(f, run, { maxRecursiveCounts: 0 });
  assert.equal(second.status, 'completed');
  assert.deepEqual(events.map(turn => turn.step), ['part_outline', 'part_children', 'part_occlusion']);
  assert.equal(layerInputs(events[0]).depth, 1);
  assert.ok(!events[0].resumeContext && !events[1].resumeContext);
  assert.deepEqual(layerInputs(events[1]).groups.map(group => group.id), ['head/face']);
  await runFixture(f, noTurn);
});

test('显式分支不打开兄弟节点，且拒绝未登记或不完整的祖先层', async t => {
  const f = await fixture(t), roots = [{ id: 'head' }, { id: 'neck' }], events: AgentTask[] = [];
  const run = workingTurn(f.directory, { roots, children: split, events });
  await seedInitialGroups(f.directory, roots);
  for (const groups of [[], { id: 'alien' }]) await assert.rejects(runFixture(f, noTurn, { groups }), /groups|未登记/);
  const head = await runFixture(f, run, { groups: { id: 'head' }, maxDepth: 1 });
  assert.deepEqual(layerInputs(events[0]).todo, ['head']);
  assert.equal(head.groups[1].steps.outline.status, 'pending');
  assert.equal(head.groups[0].groups[0].steps.outline.status, 'pending');
  assert.equal((await readStep(groupStep(f.directory, 'neck', 'outline').directory)).status, 'absent');
  await assert.rejects(runFixture(f, noTurn, { groups: { id: 'head/face' } }), /前层尚未全部完成/);
  await runFixture(f, run, { groups: { id: 'neck' } });
  const final = await runFixture(f, run, { groups: { id: 'head/face' } });
  assert.equal(final.status, 'pending');
  assert.equal(final.groups[0].groups[0].steps.children.status, 'completed');
  assert.equal(final.groups[0].groups[1].steps.outline.status, 'pending');
  assert.equal((await runFixture(f, run)).status, 'completed');
});

test('历史未知进度键被忽略，根 groups.json 中的伪造进度不算交付', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }]);
  const output = { path: 'elsewhere.svg' };
  const archived = { id: 'head', note: '保留的说明', steps: {
    outline: { status: 'completed', output }, review: ['opaque'], completion: 42, reduction: null,
  } };
  assert.deepEqual(Object.keys(normalizeGroups([archived])[0].steps), ['outline', 'children']);
  const groups = join(f.references.directory, 'groups.json');
  await writeAtomic(groups, JSON.stringify({ groups: [archived] }));
  const snapshot = (await GroupStore.open(f.directory)).snapshot();
  assert.equal(snapshot.groups[0].note, '保留的说明');
  assert.equal(snapshot.groups[0].steps.outline.status, 'pending');
  const unrelated = join(f.directory, 'progress.json');
  await writeAtomic(unrelated, 'broken');
  await runFixture(f);
  await runFixture(f, noTurn);
  assert.equal(await readFile(unrelated, 'utf8'), 'broken');
});

test('完成标记要求有效的正式 SVG，缺失或组绑定错误时报告对应的组', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'neck' }, { id: 'head' }]);
  const path = await seedGeometry(f.directory, 'head');
  await writeAtomic(path, shape('neck'));
  await assert.rejects(runFixture(f, noTurn), /head.*分层产物.*重试/);
  assert.equal((await readStep(groupStep(f.directory, 'neck', 'outline').directory)).status, 'absent');
  await writeAtomic(path, shape('head'));
  await runFixture(f, undefined, { range: { from: 9, to: 9 } });
  await rm(path);
  await assert.rejects(runFixture(f, noTurn), /head.*分层产物.*重试/);
});

test('合并适配器可返回自己的草稿，正式结果只在有效交付后发布', async t => {
  const f = await fixture(t), path = join(f.directory, 'custom.svg');
  await runFixture(f, undefined, { range: { from: 8, to: 12 } });
  const range = { from: 13, to: 13 };
  await assert.rejects(runFixture(f, noTurn, { range, mergeSvg: async () => ({ status: 'completed', output: { path } }) }), /未生成 SVG/);
  await writeAtomic(path, shape('merge'));
  const result = await runFixture(f, noTurn, { range, mergeSvg: async () => ({ status: 'completed', output: { path } }) });
  assert.equal(result.stoppedAt, 'step13_merge');
  assert.equal(await readFile(result.output!, 'utf8'), await readFile(path, 'utf8'));
});
