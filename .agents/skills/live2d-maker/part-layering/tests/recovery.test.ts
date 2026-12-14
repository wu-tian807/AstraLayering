import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { GroupStore, writeAtomic } from '../../shared/part/groups.ts';
import { groupStep } from '../../shared/part/part-steps.ts';
import { currentPartRoleSession, readRoleSession } from '../../shared/part/role-session.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';
import { readStep } from '../../shared/step-chain.ts';
import { applyStepAction, listSteps } from '../../workflow/step-actions.ts';
import {
  callTool, fakeResult, fixture, fixtureEnvironment, layerInputs, mockAgents, runFixture, seedGeometry,
  seedInitialGroups, submitDraft, workingTurn,
} from './layering-fixture.ts';
import { runSvgLayering } from '../../shared/part/layer-scheduler.ts';

for (const action of ['continue', 'resume'] as const) {
  test(`${action} preserves a saved extraction and completes only the unfinished node in an interrupted batch`, async t => {
    const f = await fixture(t), ids = ['face', 'neck'];
    await seedInitialGroups(f.directory, ids.map(id => ({ id })));
    const image = await sharp(Buffer.from('<svg width="100" height="100"><rect x="15" y="15" width="60" height="60"/></svg>')).png().toBuffer();
    const directory = (id: string) => groupStep(f.directory, id, 'outline').directory;
    const incoming = join(directory('neck'), 'workspace/extracted.incoming.png');
    const options = { ...f, groups: null, range: { from: 9, to: 9 } };
    let runs = 0;
    const agents = mockAgents(async task => {
      runs++;
      if (runs === 1) {
        for (const id of ids) assert.equal((await readStep(directory(id))).status, 'running');
        assert.ok(task.tools?.some(tool => tool.name === 'imagegen'));
        await submitDraft(task, f.directory, 'face');
        await writeAtomic(incoming, image);
        throw new Error('interrupted after imagegen');
      }
      assert.deepEqual(layerInputs(task).todo, ['neck']);
      assert.equal(layerInputs(task).groups.find(group => group.id === 'face')?.submitted, true);
      assert.equal(!!task.resumeContext, action === 'continue');
      assert.deepEqual(await readFile(incoming), image);
      const draft = join(directory('neck'), 'workspace/outline.draft.svg');
      await callTool(task, 'trace_part_alpha', { groupId: 'neck' });
      for (const mode of ['svg', 'blend', 'edge']) await callTool(task, 'preview_svg', { path: draft, mode });
      await callTool(task, 'submit_part_svg', { groupId: 'neck', reuseExtraction: true });
      return fakeResult;
    });
    const environment = fixtureEnvironment(f.directory);
    await assert.rejects(runSvgLayering(options, agents, environment), /interrupted after imagegen/);
    assert.equal((await readStep(directory('face'))).status, 'completed');
    const face = await readFile(artifactPath(f.directory, 'face', 'completion'));
    const original = (await readRoleSession(f.directory, 'draw'))?.threadId;
    const parent = dirname(f.directory);
    await applyStepAction({ name: basename(parent), dir: dirname(parent), section: 'part-layering',
      step: 'step09_outline/neck', action });
    assert.deepEqual(await readFile(incoming), image);
    await runSvgLayering(options, agents, environment);
    assert.equal((await readStep(directory('neck'))).status, 'completed');
    assert.deepEqual(await readFile(artifactPath(f.directory, 'face', 'completion')), face);
    assert.deepEqual(await readFile(join(directory('neck'), 'workspace/extracted.png')), image);
    assert.equal((await readRoleSession(f.directory, 'draw'))?.threadId === original, action === 'continue');
  });
}

test('valid geometry and children recover before .completed, even without a marker', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'head' }, { id: 'neck', kind: 'part' }]);
  for (const id of ['head', 'neck']) await seedGeometry(f.directory, id, undefined, false);
  const head = groupStep(f.directory, 'head', 'outline').directory;
  await rm(join(head, '.running'));
  await saveSvgChildren(f.directory, 'head', [], 'already submitted');
  const split = groupStep(f.directory, 'head', 'children').directory;
  await rm(join(split, '.completed'));
  await runFixture(f, async () => assert.fail('valid saved outputs need no turn'), { range: { from: 9, to: 12 } });
  assert.equal((await readStep(head)).status, 'completed');
  assert.equal((await readStep(split)).status, 'completed');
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
      assert.equal((await readStep(step.directory)).status, 'running');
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
    let interrupted = false;
    const seenThreads: Record<string, string[]> = {};
    const agents = mockAgents(async task => {
      const { todo } = layerInputs(task);
      const threadId = (await readRoleSession(f.directory, 'draw', 'depth02-arms'))?.threadId;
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
    await assert.rejects(runSvgLayering(options, agents, environment), /interrupted mid-root/);
    const originalArms = (await readRoleSession(f.directory, 'draw', 'depth02-arms'))?.threadId;
    assert.ok(originalArms);
    const stepsBefore = await listSteps(f.directory, 'part-layering');
    assert.equal(stepsBefore.find(s => s.id === 'step09_outline/arms/children/a2')?.session, true);
    assert.equal(stepsBefore.find(s => s.id === 'step09_outline/legs/children/l1')?.status, 'completed');
    assert.equal((await currentPartRoleSession(f.directory, stepsBefore))?.threadId, originalArms);
    const parent = dirname(f.directory);
    const msg = await applyStepAction({
      name: basename(parent), dir: dirname(parent), section: 'part-layering',
      step: 'step09_outline/arms/children/a2', action,
    });
    if (action === 'resume') {
      assert.match(msg, /已清除会话/);
      assert.equal(await readRoleSession(f.directory, 'draw', 'depth02-arms'), undefined);
      const history = await readFile(join(f.directory, 'agents/sessions/draw/depth02-arms.history.jsonl'), 'utf8');
      assert.match(history, new RegExp(originalArms));
    }
    if (action === 'retry') {
      assert.equal(await readRoleSession(f.directory, 'draw', 'depth02-arms'), undefined);
      assert.equal((await readStep(groupStep(f.directory, 'arms/a1', 'outline').directory)).status, 'completed');
    }
    await runSvgLayering(options, agents, environment);
    const afterArms = (await readRoleSession(f.directory, 'draw', 'depth02-arms'))?.threadId;
    assert.equal(afterArms === originalArms, action === 'continue');
    assert.equal((await readStep(groupStep(f.directory, 'arms/a2', 'outline').directory)).status, 'completed');
    assert.equal((await readStep(groupStep(f.directory, 'legs/l1', 'outline').directory)).status, 'completed');
    assert.equal(seenThreads['legs/l1'].length, 1);
  });
}
