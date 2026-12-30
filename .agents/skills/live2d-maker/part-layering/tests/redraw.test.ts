import './forbid-model-processes.ts';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { AgentDispatcher, type AgentTask } from '../../shared/agents/dispatcher.ts';
import { defaultKnowledgeDirectory } from '../../shared/knowledge.ts';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';
import { managedTask } from '../../shared/tests/managed-task.ts';
import { runSectionCommand } from '../../workflow/section-cli.ts';
import { acquireTaskLock, readRun } from '../../workflow/state.ts';
import { profile } from '../profile.ts';
import { callTool, layerInputs, mockAgents, outlineApi, runFixture, seedGeometry, seedInitialGroups, workingTurn } from './layering-fixture.ts';
import { seedPreparedReferences } from './preparation-fixture.ts';

async function setup(t: TestContext, beforeDraw?: (task: AgentTask) => Promise<void>) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'part-redraw-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'sample', source = join(dir, name), directory = join(source, profile.id);
  const references = await seedPreparedReferences(name, dir);
  const events: AgentTask[] = [];
  Object.assign(process.env, outlineApi, { ASTRA_TEST_CODEX_EXECUTABLE: process.execPath });
  const agents = mockAgents(async (task, signal) => {
    await beforeDraw?.(task);
    return workingTurn(task.cwd!, { events })(task, signal);
  });
  t.mock.method(AgentDispatcher.prototype, 'createSession', agents.createSession);
  const run = (id: string, ...args: string[]) => runSectionCommand([
    id, '--name', name, '--dir', dir, '--knowledge', defaultKnowledgeDirectory, ...args,
  ], undefined, () => {}, undefined, { prepareHistory: async root => (await managedTask(root)).history });
  return { source, directory, references, profile, events, run };
}

test('已交付层只在独立副本中缺少指定稿件，重复重绘保留分组、同组上下文和原任务历史', async t => {
  const f = await setup(t, async task => {
    const { todo, groups } = layerInputs(task);
    const sibling = groups.find(group => group.submitted)!;
    assert.ok(sibling);
    const directory = task.cwd!;
    for (const kind of ['completion', 'image'] as const) {
      await assert.rejects(readFile(artifactPath(directory, todo[0], kind)), { code: 'ENOENT' });
    }
    assert.deepEqual(await readFile(artifactPath(directory, sibling.id, 'completion')),
      await readFile(artifactPath(f.directory, sibling.id, 'completion')));
    await assert.rejects(callTool(task, 'edit_part_svg', {
      groupId: sibling.id, preserve: [{ d: 'M10 10H90V90H10Z' }], directReason: 'fixture',
    }), /待制作节点/);
  });
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'body', kind: 'part' }]);
  await runFixture(f, workingTurn(f.directory, { children: { head: [
    { id: 'head/face', kind: 'part' }, { id: 'head/pin', kind: 'part' },
  ] } }));
  await copyFile(f.references.baseSubject, artifactPath(f.directory, 'head', 'image'));
  const { history } = await managedTask(f.source);
  const original = async () => Promise.all([history.head(), ...[
    'run.json', 'agents/agent.jsonl', 'groups.json', 'preview.svg', 'occlusion.json',
    'parts/character/head.svg', 'parts/character/head.png', 'parts/character/head/pin.svg', 'parts/character/body.svg',
  ].map(file => readFile(join(f.source, file)))]);
  const before = await original();
  const trials = new Set<string>();
  for (const id of ['head', 'body', 'head/pin', 'head']) {
    await f.run(f.profile.id, '--redraw', id);
    const task = f.events.pop()!;
    assert.equal(f.events.length, 0);
    assert.equal(task.step, 'part_outline');
    assert.deepEqual(layerInputs(task).todo, [id]);
    const root = dirname(task.cwd!);
    assert.notEqual(root, f.source);
    assert.ok(!trials.has(root));
    trials.add(root);
    assert.deepEqual(await readFile(join(root, 'groups.json')), await readFile(join(f.source, 'groups.json')));
    assert.ok((await readFile(artifactPath(task.cwd!, id, 'completion'))).length);
    const depth = id.includes('/') ? 'depth02' : 'depth01';
    assert.deepEqual(Object.keys((await readRun(root))!.executions!), ['part-layering/step09_outline/' + depth]);
  }
  assert.deepEqual(await original(), before);
});

test('子件重绘需要直属父稿，无关根组尚未拆分时仍能独立制作', async t => {
  const f = await setup(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'body' }]);
  await saveSvgChildren(f.directory, 'head', [{ id: 'head/pin', kind: 'part' }], 'split');
  const redraw = () => f.run(f.profile.id, '--redraw', 'head/pin');
  await assert.rejects(redraw(), /head\.svg/);
  assert.equal(f.events.length, 0);
  await runFixture(f, workingTurn(f.directory), { groups: { id: 'head' }, range: { from: 9, to: 9 } });
  await redraw();
  assert.equal(f.events.length, 1);
  assert.deepEqual(layerInputs(f.events[0]).todo, ['head/pin']);
  await assert.rejects(readFile(artifactPath(f.directory, 'head/pin', 'completion')), { code: 'ENOENT' });
});

test('衣服分件重绘使用两张参考，只派发指定的同层衣片', async t => {
  const f = await setup(t), section = 'clothing-part-layering', directory = join(f.source, section);
  await copyFile(f.references.baseSubject, join(f.source, 'clothing.png'));
  await seedInitialGroups(directory, ['collar', 'skirt', 'belt'].map(id => ({ id, kind: 'part' })));
  await seedGeometry(directory, 'collar');
  await f.run(section, '--redraw', 'collar', '--redraw', 'belt');
  assert.equal(f.events.length, 1);
  const [task] = f.events;
  assert.equal(task.step, 'clothing_outline');
  assert.deepEqual(layerInputs(task).todo, ['collar', 'belt']);
  for (const file of ['clothing.png', 'simplified-subject.png', 'clothing-groups.json']) {
    assert.deepEqual(await readFile(join(task.cwd!, '..', file)), await readFile(join(f.source, file)));
  }
  await assert.rejects(readFile(artifactPath(directory, 'belt', 'completion')), { code: 'ENOENT' });
});

test('重绘拒绝未知组、跨层选择、非分件入口、步骤操作和正在执行的源任务', async t => {
  const f = await setup(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }]);
  await saveSvgChildren(f.directory, 'head', [{ id: 'head/pin', kind: 'part' }], 'split');
  const redraw = (...args: string[]) => f.run(f.profile.id, '--redraw', 'head', ...args);
  for (const flags of [['--step', 'step09'], ['--from-step', 'step09'], ['--resume'], ['--retry'], ['--continue']]) {
    await assert.rejects(redraw(...flags), /--redraw/);
  }
  await assert.rejects(f.run('raster-layering', '--redraw', 'head'), /--redraw/);
  await assert.rejects(redraw('--redraw', '../body'), /未登记/);
  await assert.rejects(redraw('--redraw', 'head/pin'), /同一深度/);
  const release = await acquireTaskLock(f.source);
  try { await assert.rejects(redraw(), /已有总调度/); }
  finally { await release(); }
  assert.equal(f.events.length, 0);
});
