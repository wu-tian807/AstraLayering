import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { managedTask, stubHistoryReader } from '../../shared/tests/managed-task.ts';
import { acquireTaskLock } from '../state.ts';
import { steps } from '../executions.ts';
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

test('同批轮廓两次中断后，只可继续本轮成员，仍可单独重试先前提交的草稿', async t => {
  const f = await fixture(t), section = 'part-layering', key = section + '/step09_outline/depth01';
  const a = 'parts/character/a.svg', b = 'parts/character/b.svg';
  const draw = (targets: string[]) => f.manager.agent(key, 'draw', [a, b], false, 'draw', targets);
  const stop = async () => {
    const { executionId } = await f.manager.execution(key);
    await f.manager.run(() => steps.getStore()!({ kind: 'stop', executionId, state: 'interrupted' }));
  };
  const before = await f.manager.history.head();
  await draw(['a', 'b']);
  await put(join(f.task, a), 'submitted');
  await stop();
  await f.act(section, 'step09_outline/depth01', 'continue');
  await draw(['b']);
  await put(join(f.task, a), 'manual');
  await stop();
  const request = (await f.manager.execution(key)).units[0].requestId;
  for (const action of ['continue', 'resume']) await assert.rejects(f.act(section, 'step09_outline/a', action), /尚未派发/);
  await assert.rejects(f.act(section, 'step09_outline/a', 'retry'), /手工修改/);
  assert.equal(await text(join(f.task, a)), 'manual');
  await put(join(f.task, a), 'submitted');
  await f.act(section, 'step09_outline/a', 'retry');
  await gone(join(f.task, a));
  assert.equal((await f.manager.execution(key)).units[0].requestId, request);
  assert.equal(await f.manager.history.head(), before);
});

test('衣服分件追加重试不重复提交还原，交付时撤下被替换的可选 PNG', async t => {
  const f = await fixture(t), section = 'clothing-part-layering', key = section + '/step09_outline/depth01';
  const groups = 'clothing-groups.json', a = 'parts/clothing/a.svg', b = 'parts/clothing/b.svg', png = 'parts/clothing/b.png';
  await put(join(f.task, groups), 'initial');
  await f.manager.seed(section, [groups], 'step08_initial');
  for (const file of [a, b, png]) await put(join(f.task, file), 'first');
  await f.manager.agent(key, 'draw', [groups, a, b, png], true, 'draw', ['a', 'b']);
  await f.act(section, 'step09_outline/a', 'retry');
  const restored = await f.manager.history.head();
  assert.equal(await text(join(f.task, b)), 'first');
  await put(join(f.task, b), 'manual');
  await assert.rejects(f.act(section, 'step09_outline/b', 'retry'), /手工修改/);
  await put(join(f.task, b), 'first');
  await f.act(section, 'step09_outline/b', 'retry');
  assert.equal(await f.manager.history.head(), restored);
  for (const file of [a, b, png]) await gone(join(f.task, file));
  const next = await managedTask(f.task);
  assert.deepEqual((await next.execution(key)).units.map(unit => unit.targets), [['a', 'b']]);
  for (const file of [a, b]) await put(join(f.task, file), 'second');
  await next.agent(key, 'second', [groups, a, b], true, 'draw', ['a', 'b']);
  assert.equal((await next.history.tree(await next.history.head(), [png])).size, 0);
  assert.deepEqual((await next.execution(key)).outputs, [groups, a, b]);
  await f.act(section, 'step09_outline/depth01', 'retry');
  for (const file of [a, b, png]) await gone(join(f.task, file));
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
