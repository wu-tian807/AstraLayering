import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { groupStep } from '../../shared/part/part-steps.ts';
import { readRoleSession } from '../../shared/part/role-session.ts';
import { fixture, runFixture } from './layering-fixture.ts';
import { fakeResult, seedGeometry, seedInitialGroups, submitSplit } from '../../part-layering/tests/layering-fixture.ts';

test('衣服恢复完整绘制事实、跳过已提交子组，只重新派发未完成拆分', async t => {
  const f = await fixture(t);
  await seedInitialGroups(f.directory, [{ id: 'coat' }, { id: 'belt' }]);
  const coat = await seedGeometry(f.directory, 'coat', undefined, false);
  const belt = await seedGeometry(f.directory, 'belt');
  await rm(join(groupStep(f.directory, 'coat', 'outline').directory, '.running'));
  await assert.rejects(runFixture(f, async task => {
    assert.equal(task.step, 'clothing_children');
    await submitSplit(task, f.directory, 'coat', []);
    throw new Error('interrupted');
  }, { range: { from: 9, to: 12 } }), /interrupted/);
  const thread = await readRoleSession(f.directory, 'groups'), preserved = await readFile(coat);
  const restored = await runFixture(f, async task => {
    assert.equal(task.step, 'clothing_children');
    assert.ok(task.resumeContext);
    await submitSplit(task, f.directory, 'belt', []);
    return fakeResult;
  }, { range: { from: 9, to: 12 } });
  assert.deepEqual(await readRoleSession(f.directory, 'groups'), thread);
  assert.deepEqual(await readFile(coat), preserved);
  assert.deepEqual(await readFile(belt), await readFile(join(groupStep(f.directory, 'belt', 'outline').directory, 'outline.svg')));
  assert.ok(restored.groups.every(group => group.steps.children.status === 'completed'));
});
