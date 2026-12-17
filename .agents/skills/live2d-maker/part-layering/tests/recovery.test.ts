import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { GroupStore, writeAtomic } from '../../shared/part/groups.ts';
import { groupStep } from '../../shared/part/part-steps.ts';
import { workspaceKey } from '../../shared/run-layout.ts';
import { AgentIndex } from '../../shared/agents/assignments.ts';
import { gitInstallation } from '../../shared/git.ts';
import { taskHistory } from '../../workflow/task-history.ts';
import { coordinator, readExecution, steps } from '../../workflow/executions.ts';
import { configureRun, saveRun } from '../../workflow/state.ts';
import { recoverExecution } from '../../workflow/recovery.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';
import { readStep } from '../../shared/step-chain.ts';
import { listSteps } from '../../workflow/step-actions.ts';
import {
callTool, fakeResult, fixture, fixtureEnvironment, layerInputs, mockAgents, runFixture, seedGeometry,
seedInitialGroups, submitDraft, workingTurn,
} from './layering-fixture.ts';
import { runSvgLayering } from '../../shared/part/layer-scheduler.ts';

async function managed(directory: string, depth: number) {
  const root = dirname(directory);
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  const history = taskHistory(root, { executable: 'git', env });
  await history.initialize();
  const run = await configureRun({ name: basename(root), standard: false }, root);
  const layer = 'part-layering/step09_outline/depth0' + depth;
  return {
    async start<T>(fn: () => Promise<T>) {
      return steps.run(await coordinator(root, history, run, () => saveRun(root, run)), fn);
    },
    action: (action: 'continue' | 'resume' | 'retry', target: string) =>
      recoverExecution(root, run, layer, action, history, target),
    current: () => readExecution(root, run.executions![layer]),
  };
}

for (const action of ['continue', 'resume'] as const) {
  test(action + ' preserves the paid extraction and reruns only the unfinished node', async t => {
    const f = await fixture(t), ids = ['face', 'neck'];
    await seedInitialGroups(f.directory, ids.map(id => ({ id })));
    const service = await managed(f.directory, 1);
    const image = await sharp(Buffer.from('<svg width="100" height="100"><rect x="15" y="15" width="60" height="60"/></svg>')).png().toBuffer();
    const options = { ...f, groups: null, range: { from: 9, to: 9 } };
    let first = '', second = '';
    let runs = 0;
    const agents = mockAgents(async task => {
      runs++;
      const workspace = join(dirname(f.directory), workspaceKey(task.assignment!), 'parts/neck');
      const incoming = join(workspace, 'extracted.incoming.png');
      if (runs === 1) {
        first = workspace;
        assert.equal((await service.current()).units[0].state, 'running');
        assert.ok(task.tools?.some(tool => tool.name === 'imagegen'));
        await submitDraft(task, f.directory, 'face');
        await writeAtomic(incoming, image);
        throw new Error('interrupted after imagegen');
      }
      assert.deepEqual(layerInputs(task).todo, ['neck']);
      assert.equal(layerInputs(task).groups.find(group => group.id === 'face')?.submitted, true);
      assert.equal(!!task.resumeContext, action === 'continue');
      assert.deepEqual(await readFile(incoming), image);
      second = workspace;
      const draft = join(workspace, 'outline.draft.svg');
      await callTool(task, 'trace_part_alpha', { groupId: 'neck' });
      for (const mode of ['svg', 'blend', 'edge']) await callTool(task, 'preview_svg', { path: draft, mode });
      await callTool(task, 'submit_part_svg', { groupId: 'neck', reuseExtraction: true });
      return fakeResult;
    });
    const environment = fixtureEnvironment(f.directory);
    const start = () => service.start(() => runSvgLayering(options, agents, environment));
    await assert.rejects(start(), /interrupted after imagegen/);
    const face = await readFile(artifactPath(f.directory, 'face', 'completion'));
    await service.action(action, 'neck');
    assert.deepEqual(await readFile(join(first, 'extracted.incoming.png')), image);
    await start();
    assert.equal((await service.current()).state, 'completed');
    assert.equal(runs, 2);
    assert.equal(first === second, action === 'continue');
    assert.deepEqual(await readFile(artifactPath(f.directory, 'face', 'completion')), face);
    assert.deepEqual(await readFile(join(second, 'extracted.png')), image);
    if (action === 'resume') assert.deepEqual(await readFile(join(first, 'extracted.incoming.png')), image);
  });
}

test('valid geometry and children recover before .completed, even without a marker', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'neck', kind: 'part' }]);
  for (const id of ['head', 'neck']) await seedGeometry(f.directory, id, undefined, false);
  const head = groupStep(f.directory, 'head', 'outline').directory;
  await saveSvgChildren(f.directory, 'head', [], 'already submitted');
  await runFixture(f, async () => assert.fail('valid saved outputs need no turn'), { range: { from: 9, to: 12 } });
  for (const group of (await GroupStore.open(f.directory)).snapshot().groups) {
    assert.equal(group.steps.outline.status, 'completed');
    assert.equal(group.steps.children.status, 'completed');
  }
});

test('an unmarked draft remains available on dispatch, and a child submission survives a turn failure', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'neck' }]);
  const step = groupStep(f.directory, 'head', 'outline');
  const draft = join(step.directory, 'workspace/outline.draft.svg');
  await mkdir(dirname(draft), { recursive: true });
  await writeAtomic(draft, 'draft retained');
  const run = workingTurn(f.directory);
  await assert.rejects(runFixture(f, async task => {
    if (task.step === 'part_outline') {
      assert.equal((await readStep(join(f.directory, 'step09_outline/depth01'))).status, 'running');
      assert.equal(await readFile(draft, 'utf8'), 'draft retained');
      // The turn may overwrite a draft once it has inspected it.
      await rm(draft);
    }
    if (task.step === 'part_children') {
      await callTool(task, 'preview_svg', { path: artifactPath(f.directory, 'head', 'completion'), mode: 'svg' });
      await callTool(task, 'preview_svg', { path: artifactPath(f.directory, 'head', 'completion'), mode: 'blend' });
      await callTool(task, 'submit_layer_groups', { parentId: 'head', children: [], note: 'terminal' });
      throw new Error('after one split');
    }
    return run(task);
  }), /after one split/);
  const result = await runFixture(f, async task => {
    assert.deepEqual(layerInputs(task).groups.map(group => group.id), ['neck']);
    return run(task);
  }, { range: { from: 12, to: 12 } });
  assert.ok(result.groups.every(group => group.steps.children.status === 'completed'));
});

for (const action of ['continue', 'resume', 'retry'] as const) {
  test(`depth>=1 scoped draw session preserves ${action} semantics, listSteps visibility, and history`, async t => {
    const f = await fixture(t);
    await seedInitialGroups(f.directory, [{ id: 'arms' }, { id: 'legs' }]);
    await seedGeometry(f.directory, 'arms');
    await seedGeometry(f.directory, 'legs');
    await saveSvgChildren(f.directory, 'arms', [
      { id: 'arms/a1', name: 'a1', kind: 'part', note: 'a1' },
      { id: 'arms/a2', name: 'a2', kind: 'part', note: 'a2' },
    ], 'arms split');
    await saveSvgChildren(f.directory, 'legs', [
      { id: 'legs/l1', name: 'l1', kind: 'part', note: 'l1' },
    ], 'legs split');
    const options = { ...f, groups: null, range: { from: 9, to: 9 }, maxDepth: 2, maxRecursiveCounts: 1 };
    const service = await managed(f.directory, 2);
    let interrupted = false;
    const seenThreads: Record<string, string[]> = {};
    const agents = mockAgents(async task => {
      const { todo } = layerInputs(task);
      const threadId = task.assignment!.sessionId;
      for (const id of todo) {
        if (!interrupted && id === 'arms/a2') {
          interrupted = true;
          throw new Error('interrupted mid-root');
        }
        await submitDraft(task, f.directory, id);
        (seenThreads[id] ??= []).push(threadId ?? 'other');
      }
      return fakeResult;
    });
    const environment = fixtureEnvironment(f.directory);
    const start = () => service.start(() => runSvgLayering(options, agents, environment));
    await assert.rejects(start(), /interrupted mid-root/);
    const before = await service.current();
    const arms = before.units.find(unit => unit.targets?.includes('arms/a2'))!;
    const legs = before.units.find(unit => unit.targets?.includes('legs/l1'))!;
    assert.equal(arms.state, 'failed');
    assert.equal(legs.state, 'completed');
    const list = await listSteps(f.directory, 'part-layering');
    assert.ok(list.some(step => step.id === 'step09_outline/depth02' && step.session));
    await service.action(action, 'arms/a2');
    await start();
    const after = await service.current();
    const index = await AgentIndex.open(dirname(f.directory));
    const original = index.assignment(arms.assignment!)!;
    const latest = index.current(original)!;
    assert.equal(after.state, 'completed');
    assert.ok(after.units.some(unit => unit.assignment === legs.assignment));
    assert.equal(latest.sessionId === original.sessionId, action === 'continue');
    if (action !== 'continue') {
      assert.equal(latest.replaces, arms.assignment);
      assert.equal(latest.reason, action);
    }
    for (const id of ['arms/a1', 'arms/a2', 'legs/l1']) {
      assert.equal(seenThreads[id].length, 1);
      assert.ok(await readFile(artifactPath(f.directory, id, 'completion')));
    }
  });
}
