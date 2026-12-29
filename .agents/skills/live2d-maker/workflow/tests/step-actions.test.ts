import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import { acquireTaskLock } from '../state.ts';
import { applyStepAction, applyTaskAction, listSteps, validStepId } from '../step-actions.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'step-actions-')), task = join(dir, 'case');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(task);
  stubHistoryReader(t);
  const manager = await managedTask(task);
  return { dir, task, manager, act: (section: string, step: string, action: string) => applyStepAction({ name: 'case', dir, section, step, action }) };
}
async function put(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); }
const text = (path: string) => readFile(path, 'utf8');
const gone = (path: string) => assert.rejects(readFile(path), { code: 'ENOENT' }, path);
test('步骤 id 只接受管线自己的步骤目录', () => {
  assert.ok(validStepId('part-layering', 'step12_children/head/children/eye'));
  assert.ok(validStepId('part-layering', 'step05_simplified'));
  assert.ok(!validStepId('clothing-part-layering', 'step10_reduce/depth02'));
  assert.ok(validStepId('shadow', 'step01_mask'));
  assert.ok(validStepId('body-nine-axis', 'step08_body-vtube'));
  assert.ok(validStepId('facial-rig', 'step09_expressions'));
  assert.ok(validStepId('default-motion', 'step02_active-idle'));
  assert.ok(!validStepId('default-motion', 'step09_expressions'));
  assert.ok(!validStepId('facial-rig', 'step03_mouth/group'));
  assert.ok(!validStepId('part-layering', 'step11_completion'));
  assert.ok(!validStepId('part-layering', 'step11_completion/head/eye'));
  assert.ok(!validStepId('part-layering', 'step13_merge/head'));
  assert.ok(!validStepId('raster-layering', 'step09_outline/head'));
  assert.ok(!validStepId('part-layering', 'step09_outline/../step08_initial'));
});

for (const action of ['continue', 'resume', 'retry']) {
  test('任务操作只处理未完成会话 ' + action, async t => {
    const f = await fixture(t);
    for (const section of ['part-layering', 'clothing-part-layering']) {
      const file = section + '.svg';
      await f.manager.agent(section + '/step08_initial', section + '-done', []);
      await f.manager.agent(section + '/step13_merge', section, [file], false);
      await put(join(f.task, file), 'draft');
    }
    const before = await f.manager.history.head();
    await applyTaskAction({ dir: f.dir, name: 'case', action });
    assert.equal(await f.manager.history.head(), before);
    for (const section of ['part-layering', 'clothing-part-layering'] as const) {
      const rows = await listSteps(join(f.task, section), section);
      assert.equal(rows[0].status, 'completed');
      assert.equal(rows[0].threadId, section + '-done');
      if (action === 'retry') {
        assert.equal(rows.length, 1);
        await gone(join(f.task, section + '.svg'));
      } else {
        assert.equal(await text(join(f.task, section + '.svg')), 'draft');
        assert.equal(rows[1].threadId, action === 'continue' ? section : undefined);
      }
    }
  });
}

test('整任务恢复只接手执行范围内的模型阶段', async t => {
  const f = await fixture(t);
  const body = 'body-nine-axis', face = 'facial-rig';
  f.manager.state.to = body;
  await f.manager.agent(body + '/step08_body-vtube', 'body-thread', [], false);
  await f.manager.agent(face + '/step03_mouth', 'face-thread', [], false);
  await applyTaskAction({ dir: f.dir, name: 'case', action: 'resume' });
  assert.equal((await listSteps(f.task, body))[0].threadId, undefined);
  assert.equal((await listSteps(f.task, face))[0].threadId, 'face-thread');
});

test('缺损的合并交付仅能重试，保留无关分支和历史', async t => {
  const f = await fixture(t);
  await put(join(f.task, 'preview.svg'), 'merged');
  await f.manager.seed('part-layering', ['preview.svg'], 'step13_merge');
  await f.manager.seed('shadow', [], 'step01_mask');
  const head = await f.manager.history.head();
  await rm(join(f.task, 'preview.svg'));
  assert.deepEqual((await listSteps(f.task, 'part-layering'))[0].missing, ['preview.svg']);
  await assert.rejects(f.act('part-layering', 'step13_merge', 'resume'), /已完成/);
  await applyTaskAction({ dir: f.dir, name: 'case', action: 'retry' });
  assert.equal((await listSteps(f.task, 'part-layering')).length, 0);
  assert.equal((await listSteps(f.task, 'shadow'))[0].status, 'completed');
  assert.equal((await f.manager.history.read(head, 'preview.svg')).toString(), 'merged');
});

for (const complete of [true, false]) {
  test('编号深度内重试只撤出所选轮廓，保留同批其他 SVG ' + complete, async t => {
    const f = await fixture(t);
    const files = ['a', 'b'].map(id => 'parts/character/' + id + '.svg');
    for (const file of files) await put(join(f.task, file), file);
    await f.manager.agent('part-layering/step09_outline/depth01', 'draw', files, complete, 'draw', ['a', 'b']);
    await assert.rejects(f.act('part-layering', 'step09_outline/x', 'retry'), /尚未派发/);
    const before = await f.manager.history.head();
    await f.act('part-layering', 'step09_outline/a', 'retry');
    assert.equal(await f.manager.history.head() !== before, complete);
    await gone(join(f.task, files[0]));
    assert.equal(await text(join(f.task, files[1])), files[1]);
  });
}

async function seedOutlineDepth(t: TestContext, withPng = false) {
  const f = await fixture(t);
  const key = 'part-layering/step09_outline/depth01';
  const a = 'parts/character/a.svg', b = 'parts/character/b.svg', bPng = 'parts/character/b.png';
  const files = withPng ? ['groups.json', a, b, bPng] : ['groups.json', a, b];
  await put(join(f.task, 'groups.json'), 'v0');
  await f.manager.seed('part-layering', ['groups.json'], 'step08_initial');
  await put(join(f.task, 'groups.json'), 'v1');
  await put(join(f.task, a), 'a-v1');
  await put(join(f.task, b), 'b-v1');
  if (withPng) await put(join(f.task, bPng), 'b-png-v1');
  await f.manager.agent(key, 'draw-1', files, true, 'draw', ['a', 'b']);
  const retryA = async (complete = true) => {
    await f.act('part-layering', 'step09_outline/a', 'retry');
    await put(join(f.task, 'groups.json'), 'v2');
    await put(join(f.task, a), complete ? 'a-v2' : 'a-draft');
    await (await managedTask(f.task)).agent(key, 'draw-2', files, complete, 'draw', ['a']);
  };
  return { ...f, key, a, b, bPng, files, retryA };
}

test('同层连续单成员重试保留全员派发谱系、清理可选 PNG 且不影响 continue/resume 边界', async t => {
  const f = await seedOutlineDepth(t, true);
  await f.retryA(true);

  await f.act('part-layering', 'step09_outline/b', 'retry');
  await gone(join(f.task, f.b));
  await gone(join(f.task, f.bPng));
  assert.equal(await text(join(f.task, f.a)), 'a-v2');
  assert.equal(await text(join(f.task, 'groups.json')), 'v0');

  await put(join(f.task, 'groups.json'), 'v3');
  await put(join(f.task, f.b), 'b-v2');
  await (await managedTask(f.task)).agent(f.key, 'draw-3', ['groups.json', f.a, f.b], true, 'draw', ['b']);

  await f.act('part-layering', 'step09_outline/a', 'retry');
  await gone(join(f.task, f.a));
  assert.equal(await text(join(f.task, f.b)), 'b-v2');

  await put(join(f.task, f.a), 'a-draft');
  await (await managedTask(f.task)).agent(f.key, 'draw-4', ['groups.json', f.a, f.b], false, 'draw', ['a']);
  for (const action of ['continue', 'resume'] as const) {
    await assert.rejects(f.act('part-layering', 'step09_outline/b', action), /尚未派发/);
  }
});

test('未完成单成员重试后重试保留兄弟，不破坏在途会话与分组修改且局部恢复不复活旧轮廓', async t => {
  const f = await fixture(t);
  const key = 'part-layering/step09_outline/depth01';
  const a = 'parts/character/a.svg', b = 'parts/character/b.svg', bPng = 'parts/character/b.png', c = 'parts/character/c.svg';
  const files = ['groups.json', a, b, bPng, c];
  await put(join(f.task, 'groups.json'), 'v0');
  await f.manager.seed('part-layering', ['groups.json'], 'step08_initial');
  await put(join(f.task, 'groups.json'), 'v1');
  await put(join(f.task, a), 'a-v1');
  await put(join(f.task, b), 'b-v1');
  await put(join(f.task, bPng), 'b-png-v1');
  await put(join(f.task, c), 'c-v1');
  await f.manager.agent(key, 'draw-1', files, true, 'draw', ['a', 'b', 'c']);

  await f.act('part-layering', 'step09_outline/a', 'retry');
  const headAfterA = await f.manager.history.head();
  await put(join(f.task, 'groups.json'), 'v2-with-a-note');
  await put(join(f.task, a), 'a-draft');
  await (await managedTask(f.task)).agent(key, 'draw-2', files, false, 'draw', ['a']);
  const beforeB = await (await managedTask(f.task)).execution(key);

  // Retrying retained B while A is interrupted removes B in place, keeping A's session and groups.json intact.
  await f.act('part-layering', 'step09_outline/b', 'retry');
  assert.equal(await f.manager.history.head(), headAfterA);
  await gone(join(f.task, b));
  await gone(join(f.task, bPng));
  assert.equal(await text(join(f.task, a)), 'a-draft');
  assert.equal(await text(join(f.task, 'groups.json')), 'v2-with-a-note');
  const afterB = await (await managedTask(f.task)).execution(key);
  assert.equal(afterB.executionId, beforeB.executionId);
  assert.equal(afterB.units[0].requestId, beforeB.units[0].requestId);

  // Retrying C too adds no restore commit and keeps B's pre-dispatch base intact.
  await f.act('part-layering', 'step09_outline/c', 'retry');
  assert.equal(await f.manager.history.head(), headAfterA);
  await gone(join(f.task, c));

  // If B is redrawn and interrupted again, partial retry removes B instead of resurrecting B1 from HEAD.
  await put(join(f.task, b), 'b-draft');
  await put(join(f.task, bPng), 'b-png-draft');
  await (await managedTask(f.task)).agent(key, 'draw-3', files, false, 'draw-b', ['b']);
  await f.act('part-layering', 'step09_outline/b', 'retry');
  await gone(join(f.task, b));
  await gone(join(f.task, bPng));

  // Completing B without optional PNG stages the removal of stale B1 PNG from HEAD.
  await put(join(f.task, b), 'b-v2');
  await put(join(f.task, c), 'c-v2');
  await (await managedTask(f.task)).agent(key, 'draw-4', ['groups.json', a, b, c], false, 'draw-b', ['b', 'c']);
  const current = await (await managedTask(f.task)).execution(key);
  current.units.find(u => u.id === 'draw-b')!.state = 'completed';
  await (await managedTask(f.task)).run(async () => {
    const { writeExecution } = await import('../executions.ts');
    await writeExecution(f.task, current);
  });
  await (await managedTask(f.task)).agent(key, 'draw-5', ['groups.json', a, b, c], true, 'draw', ['a']);
  const finalHead = await f.manager.history.head();
  assert.equal((await f.manager.history.tree(finalHead, [bPng], false)).size, 0);
});

test('保留草稿和保留已提交成员在崩溃与 stop 路径下均保护手工修改，且同层重做已完成单元不干扰在途单元', async t => {
  // 1. Committed retained sibling B is never treated as a live draft if A crashes before stop.
  const crash = await seedOutlineDepth(t);
  await crash.retryA(false);
  await put(join(crash.task, crash.b), 'manual-edit-of-committed-b');
  await assert.rejects(crash.act('part-layering', 'step09_outline/b', 'retry'), /手工修改/);

  // 2. Uncommitted retained draft A keeps its original fingerprint across stop() after re-dispatching B.
  const f = await seedOutlineDepth(t);
  await f.act('part-layering', 'step09_outline/a', 'retry');
  await put(join(f.task, 'groups.json'), 'v2');
  await put(join(f.task, f.a), 'a-draft');
  await (await managedTask(f.task)).agent(f.key, 'draw-a', f.files, false, 'draw-a', ['a']);
  const exec = await (await managedTask(f.task)).execution(f.key);
  exec.units[0].state = 'completed';
  await (await managedTask(f.task)).run(async () => {
    const { writeExecution } = await import('../executions.ts');
    await writeExecution(f.task, exec);
  });
  await f.act('part-layering', 'step09_outline/b', 'retry');
  assert.equal((await (await managedTask(f.task)).execution(f.key)).state, 'pending');

  await (await managedTask(f.task)).agent(f.key, 'draw-b', f.files, false, 'draw-b', ['b']);
  await put(join(f.task, f.a), 'manual-edit-of-a');
  const running = await (await managedTask(f.task)).execution(f.key);
  await (await managedTask(f.task)).run(async () => {
    const { steps } = await import('../executions.ts');
    await steps.getStore()!({ kind: 'stop', executionId: running.executionId, state: 'interrupted' });
  });
  await assert.rejects(f.act('part-layering', 'step09_outline/a', 'retry'), /手工修改/);

  // 3. Retrying a completed unit A while sibling unit B is interrupted preserves B's session and groups.json.
  const split = await fixture(t);
  const key = 'part-layering/step09_outline/depth01';
  const a = 'parts/character/a.svg', b = 'parts/character/b.svg';
  const files = ['groups.json', a, b];
  await put(join(split.task, 'groups.json'), 'v0');
  await split.manager.seed('part-layering', ['groups.json'], 'step08_initial');
  await put(join(split.task, 'groups.json'), 'v1-with-notes');
  await put(join(split.task, a), 'a-v1');
  await split.manager.agent(key, 'draw-a', files, false, 'unit-a', ['a']);
  await (await managedTask(split.task)).agent(key, 'draw-b', files, false, 'unit-b', ['b']);
  const both = await (await managedTask(split.task)).execution(key);
  both.units.find(u => u.id === 'unit-a')!.state = 'completed';
  await (await managedTask(split.task)).run(async () => {
    const { writeExecution } = await import('../executions.ts');
    await writeExecution(split.task, both);
  });
  const reqB = both.units.find(u => u.id === 'unit-b')!.requestId;
  await split.act('part-layering', 'step09_outline/a', 'retry');
  await gone(join(split.task, a));
  assert.equal(await text(join(split.task, 'groups.json')), 'v1-with-notes');
  const afterA = await (await managedTask(split.task)).execution(key);
  assert.equal(afterA.executionId, both.executionId);
  assert.equal(afterA.units.find(u => u.id === 'unit-a')!.state, 'pending');
  assert.equal(afterA.units.find(u => u.id === 'unit-b')!.requestId, reqB);
});

test('单成员重试处于 pending 或完成后，重做上游或整层均会清理保留的兄弟轮廓且不放行未派发成员', async t => {
  // Pending single-member retry followed immediately by upstream retry.
  const pending = await seedOutlineDepth(t, true);
  await pending.act('part-layering', 'step09_outline/a', 'retry');
  await gone(join(pending.task, pending.a));
  assert.equal(await text(join(pending.task, pending.b)), 'b-v1');
  await pending.act('part-layering', 'step08_initial', 'retry');
  await gone(join(pending.task, pending.b));
  await gone(join(pending.task, pending.bPng));

  // Upstream retry clears retained lineage: undispatched or retired members must stay rejected.
  await put(join(pending.task, 'groups.json'), 'v3');
  await (await managedTask(pending.task)).seed('part-layering', ['groups.json'], 'step08_initial');
  await put(join(pending.task, 'groups.json'), 'v4');
  await put(join(pending.task, pending.a), 'a-v3');
  await (await managedTask(pending.task)).agent(pending.key, 'draw-3', ['groups.json', pending.a, pending.b], false, 'draw', ['a']);
  await assert.rejects(pending.act('part-layering', 'step09_outline/b', 'retry'), /尚未派发/);

  // Completed single-member retry followed by whole-step retry removes both members.
  const whole = await seedOutlineDepth(t);
  await whole.retryA(true);
  await whole.act('part-layering', 'step09_outline/depth01', 'retry');
  await gone(join(whole.task, whole.a));
  await gone(join(whole.task, whole.b));
});

test('同批中断续跑仅派发剩余成员后，已完成成员不干扰在途会话且完成后可单独重试', async t => {
  const f = await fixture(t);
  const key = 'part-layering/step09_outline/depth01';
  const a = 'parts/character/a.svg', b = 'parts/character/b.svg';
  const files = ['groups.json', a, b];
  await put(join(f.task, 'groups.json'), 'v0');
  await f.manager.seed('part-layering', ['groups.json'], 'step08_initial');
  await put(join(f.task, a), 'a-v1');
  await f.manager.agent(key, 'draw-1', files, false, 'draw', ['a', 'b']);

  await f.act('part-layering', 'step09_outline/depth01', 'continue');
  await (await managedTask(f.task)).agent(key, 'draw-2', files, false, 'draw', ['b']);
  for (const action of ['continue', 'resume'] as const) {
    await assert.rejects(f.act('part-layering', 'step09_outline/a', action), /尚未派发/);
  }
  assert.equal((await (await managedTask(f.task)).execution(key)).units[0].replace, undefined);

  await put(join(f.task, 'groups.json'), 'v1');
  await put(join(f.task, b), 'b-v1');
  await (await managedTask(f.task)).agent(key, 'draw-2', files, true, 'draw', ['b']);

  await f.act('part-layering', 'step09_outline/a', 'retry');
  await gone(join(f.task, a));
  assert.equal(await text(join(f.task, b)), 'b-v1');
});

test('锁和非法操作不能改写已登记的执行', async t => {
  const f = await fixture(t);
  const key = 'raster-layering/step01';
  await f.manager.agent(key, 'drafter', [], false);
  const release = await acquireTaskLock(f.task);
  try { await assert.rejects(f.act('raster-layering', 'step01', 'retry')); }
  finally { await release(); }
  await assert.rejects(f.act('raster-layering', 'step01', 'redo'), /未知操作/);
  await assert.rejects(f.act('raster-layering', '', 'retry'));
  await f.act('raster-layering', '', 'continue');
  assert.equal((await f.manager.execution(key)).state, 'interrupted');
});
