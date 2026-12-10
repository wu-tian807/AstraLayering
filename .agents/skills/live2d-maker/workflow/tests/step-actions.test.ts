import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { artifactPath } from '../../shared/part/artifact-facts.ts';
import { readRoleSession, roleSessionPath, writeRoleSession } from '../../shared/part/role-session.ts';
import { saveSvgChildren } from '../../shared/part/svg-layer-agents.ts';
import { seedGeometry, seedInitialGroups } from '../../part-layering/tests/layering-fixture.ts';
import { seedReusablePart } from '../../shared/tests/upstream-fixture.ts';
import { groupStepId } from '../../shared/part/part-steps.ts';
import { clothingPreparationStep, partSteps } from '../../shared/step-paths.js';
import { readStep } from '../../shared/step-chain.ts';
import { sessionPath } from '../../shared/agents/step-session.ts';
import { acquireTaskLock } from '../state.ts';
import { applyStepAction, applyTaskAction, listSteps, validStepId } from '../step-actions.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'step-actions-')), task = join(dir, 'case');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(task);
  return { dir, task, act: (section: string, step: string, action: string) => applyStepAction({ name: 'case', dir, section, step, action }) };
}
async function put(path: string, value: string) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, value); }
const text = (path: string) => readFile(path, 'utf8');
const gone = (path: string) => assert.rejects(readFile(path), { code: 'ENOENT' }, path);
const completed = (outputs: Record<string, string>) => JSON.stringify({ stamp: 's', inputs: {}, outputs });

test('关闭或自动跳过衣服管线后，步骤重试保留已有文件', async t => {
  for (const mode of ['off', 'auto']) {
    const f = await fixture(t), section = 'clothing-raster-layering', step = 'step01';
    const saved = join(f.task, section, step, 'draft.png');
    await put(join(f.task, 'run.json'), JSON.stringify({ clothingMode: mode }));
    await put(join(f.task, section, step, '.running'), '');
    await put(saved, '留存稿');
    if (mode === 'auto') {
      const base = join(f.task, 'part-layering', partSteps.base);
      await put(join(base, '.completed'), '');
      await put(join(base, 'decision.json'), JSON.stringify({ version: 1, dressed: false, reason: '当前画幅只有头部', source: 'agent' }));
    }
    await assert.rejects(f.act(section, step, 'retry'), /衣服管线无需执行/);
    await assert.rejects(applyTaskAction({ name: 'case', dir: f.dir, section, action: 'retry' }), /衣服管线无需执行/);
    assert.equal(await text(saved), '留存稿');
  }
});

test('重试历史姿态判断仍可清除所选参考分支及其交付', async t => {
  const f = await fixture(t), section = 'part-layering', root = join(f.task, section);
  const standard = join(root, 'references/standard.png'), input = join(f.task, 'input/original.png');
  for (const step of [partSteps.original, 'step03_pose', partSteps.cutout, partSteps.simplified]) await put(join(root, step, '.completed'), '');
  await put(input, 'original');
  await put(standard, 'standard');
  await f.act(section, 'step03_pose', 'retry');
  await gone(standard);
  assert.equal((await readStep(join(root, 'step03_pose'))).status, 'absent');
  assert.equal((await readStep(join(root, partSteps.cutout))).status, 'absent');
  assert.equal((await readStep(join(root, partSteps.simplified))).status, 'completed');
  assert.equal(await text(input), 'original');
});

for (const section of ['part-layering', 'clothing-part-layering'] as const) {
  test(`${section} enumerates nested steps without descending into drawing workspaces`, async t => {
    const f = await fixture(t), root = join(f.task, section);
    const parent = groupStepId('body', 'outline'), child = groupStepId('body/arm/hand', 'outline');
    for (const id of [parent, child]) await put(join(root, id, '.running'), '');
    const ignored = [join(root, 'agents/attempt/cli-data'), join(root, parent, 'workspace')];
    for (const path of ignored) { await mkdir(path, { recursive: true }); await chmod(path, 0); }
    try {
      assert.deepEqual((await listSteps(root, section)).map(step => step.id),
        [parent, groupStepId('body/arm', 'outline'), child]);
    } finally {
      for (const path of ignored) await chmod(path, 0o700);
    }
  });

  for (const phase of ['outline', 'children'] as const) {
    test(`${section} retry ${phase} prunes descendants and refreshes the tree while preserving siblings`, async t => {
      const f = await fixture(t), root = join(f.task, section);
      await seedInitialGroups(root, [{ id: 'head' }, { id: 'body' }]);
      const headImage = await seedReusablePart(root, 'head');
      const parent = artifactPath(root, 'head', 'completion');
      const sibling = await seedGeometry(root, 'body');
      const child = await seedGeometry(root, 'head/eye');
      await saveSvgChildren(root, 'head', [{ id: 'head/eye', kind: 'part' }], 'eye');
      await saveSvgChildren(root, 'head/eye', [], 'leaf');
      await saveSvgChildren(root, 'body', [], 'leaf');
      for (const step of [partSteps.merge, partSteps.occlusion]) await put(join(root, step, '.completed'), '');
      for (const path of ['preview.svg', 'preview.draft.svg', 'occlusion.json']) await put(join(root, path), 'fixture');
      for (const role of ['initial', 'draw', 'groups', 'occlusion'] as const) await writeRoleSession(root, role, { threadId: role });
      const sideBefore = await readFile(sibling);
      const id = groupStepId('head', phase);
      await f.act(section, id, 'retry');

      assert.equal((await readStep(join(root, groupStepId('head/eye', 'outline')))).status, 'absent');
      assert.equal((await readStep(join(root, groupStepId('head/eye', 'children')))).status, 'absent');
      await gone(child);
      const parentStatus = (await readStep(join(root, groupStepId('head', 'outline')))).status;
      if (phase === 'outline') {
        await gone(parent);
        await gone(headImage.published);
        assert.equal(parentStatus, 'absent');
      } else {
        await readFile(parent);
        assert.deepEqual(await readFile(headImage.published), headImage.png);
        assert.equal(parentStatus, 'completed');
      }
      assert.deepEqual(await readFile(sibling), sideBefore);
      assert.equal((await readStep(join(root, groupStepId('body', 'children')))).status, 'completed');
      assert.equal((await readStep(join(root, groupStepId('head', 'children')))).status, 'absent');
      const tree = JSON.parse(await text(join(root, 'groups.json')));
      assert.deepEqual(tree.groups.map((group: { id: string; groups: unknown[] }) => [group.id, group.groups]), [['head', []], ['body', []]]);
      assert.equal((await readRoleSession(root, 'initial'))?.threadId, 'initial');
      for (const role of ['draw', 'groups', 'occlusion'] as const) assert.equal(await readRoleSession(root, role), undefined);
      for (const path of ['preview.svg', 'preview.draft.svg', 'occlusion.json']) await gone(join(root, path));
    });
  }

  test(`${section} lists an altered or missing published PNG as requiring retry`, async t => {
    const f = await fixture(t), root = join(f.task, section);
    const id = 'head/eye', step = groupStepId(id, 'outline');
    const { published } = await seedReusablePart(root, id);
    const missing = async () => (await listSteps(root, section)).find(entry => entry.id === step)?.missing;
    assert.equal(await missing(), undefined);
    await writeFile(published, 'altered PNG');
    assert.deepEqual(await missing(), ['parts/head/eye.png']);
    await rm(published);
    assert.deepEqual(await missing(), ['parts/head/eye.png']);
  });
}

test('task-wide resume clears each shared role once and keeps interrupted artifacts across sections', async t => {
  const f = await fixture(t);
  const action = (action: string) => applyTaskAction({ name: 'case', dir: f.dir, action });
  const part = join(f.task, 'part-layering'), clothing = join(f.task, 'clothing-part-layering');
  const face = groupStepId('face', 'outline'), neck = groupStepId('neck', 'outline'), shirt = groupStepId('shirt', 'children');
  const draft = join(part, face, 'workspace', 'extracted.incoming.png');
  for (const [root, id] of [[part, face], [part, neck], [clothing, shirt]]) await put(join(root, id, '.running'), '');
  await put(draft, 'candidate');
  await writeRoleSession(part, 'draw', { threadId: 'thread-person', harness: 'codex' });
  await writeRoleSession(clothing, 'groups', { threadId: 'thread-clothing', harness: 'claude' });
  await put(sessionPath(part, face), JSON.stringify({ threadId: 'legacy per-node' }));
  await action('continue');
  assert.equal((await readRoleSession(part, 'draw'))?.threadId, 'thread-person');
  const summary = await action('resume');
  assert.match(summary, /face.*thread-person/);
  assert.match(summary, /neck.*共用.*已清除/);
  assert.match(summary, /shirt.*thread-clothing/);
  assert.doesNotMatch(summary, /没有保存的会话/);
  assert.equal(await readRoleSession(part, 'draw'), undefined);
  assert.equal(await readRoleSession(clothing, 'groups'), undefined);
  const history = (await text(join(dirname(roleSessionPath(part, 'draw')), 'draw.history.jsonl'))).trim().split('\n');
  assert.equal(history.length, 1);
  assert.equal(JSON.parse(history[0]).threadId, 'thread-person');
  assert.equal(await text(draft), 'candidate');
  assert.equal((await listSteps(part, 'part-layering')).find(entry => entry.id === face)?.session, false);
});

for (const section of ['part-layering', 'clothing-part-layering'] as const) {
  test(`${section} reports missing initial and child deliveries and retry clears dependent artifacts`, async t => {
    const f = await fixture(t), root = join(f.task, section), child = groupStepId('head', 'children');
    await put(join(root, partSteps.initial, '.completed'), '');
    await put(join(root, child, '.completed'), '');
    await put(join(root, 'groups.json'), '{"groups":[]}');
    const ids = [partSteps.initial, child];
    assert.deepEqual((await listSteps(root, section)).map(entry => [entry.id, entry.missing]),
      ids.map((id, index) => [id, [id + (index ? '/children.json' : '/groups.json')]]));
    for (const role of ['initial', 'draw', 'groups', 'occlusion'] as const) await writeRoleSession(root, role, { threadId: role });
    for (const [name, step] of [['draw-attempt', partSteps.outline], ['groups-attempt', partSteps.children], ['sessions', partSteps.outline]]) {
      await put(join(root, 'agents', name, 'request.json'), JSON.stringify({ outputDirectory: join(root, step) }));
    }
    await f.act(section, partSteps.initial, 'retry');
    for (const id of ids) assert.equal((await readStep(join(root, id))).status, 'absent');
    await gone(join(root, 'groups.json'));
    for (const role of ['initial', 'draw', 'groups', 'occlusion'] as const) assert.equal(await readRoleSession(root, role), undefined);
    for (const name of ['draw-attempt', 'groups-attempt']) await gone(join(root, 'agents', name, 'request.json'));
    await readFile(join(root, 'agents', 'sessions', 'request.json'));
  });
}

test('任务级重试也重做已标记完成但缺少交付的步骤；继续与恢复不碰它们', async t => {
  const f = await fixture(t), task = (action: string) => applyTaskAction({ name: 'case', dir: f.dir, action });
  const raster = join(f.task, 'raster-layering'), part = join(f.task, 'part-layering');
  const intact = join(raster, 'step01'), lost = join(raster, 'step02'), merge = join(part, partSteps.merge);
  for (const step of [intact, lost]) await put(join(step, '.completed'), '');
  for (const file of ['character-depth.kra', 'report.md']) await put(join(intact, file), 'x');
  await put(join(lost, 'report.md'), 'x');
  await put(join(merge, '.completed'), '');
  const listed = Object.fromEntries((await listSteps(raster, 'raster-layering')).map(entry => [entry.id, entry.missing]));
  assert.equal(listed.step01, undefined);
  assert.ok(listed.step02?.length && listed.step02.every(path => path.startsWith('step02/')));
  assert.deepEqual((await listSteps(part, 'part-layering')).find(entry => entry.id === partSteps.merge)?.missing, ['preview.svg']);
  await task('continue');
  await assert.rejects(task('resume'), Error);
  assert.match(await task('retry'), /step02[\s\S]*step13_merge|step13_merge[\s\S]*step02/);
  assert.equal((await readStep(lost)).status, 'absent'); assert.equal((await readStep(merge)).status, 'absent');
  assert.equal((await readStep(intact)).status, 'completed');
});

test('任务级恢复也能清除无标记步骤的会话，保留草稿', async t => {
  const f = await fixture(t), root = join(f.task, 'raster-layering'), step = join(root, 'step02');
  const session = sessionPath(root, 'step02');
  await put(join(step, 'draft.kra'), 'saved draft');
  await put(session, JSON.stringify({ threadId: 'lost-marker' }));
  await applyTaskAction({ name: 'case', dir: f.dir, action: 'resume' });
  assert.equal((await readStep(step)).status, 'unmarked');
  await gone(session);
  assert.equal(await text(join(step, 'draft.kra')), 'saved draft');
});

test('明确重试参考准备时清除本步存于 references 的交付', async t => {
  const f = await fixture(t);
  const part = join(f.task, 'part-layering'), clothing = join(f.task, 'clothing-part-layering');
  const standard = join(part, 'references/standard.png');
  await put(standard, 'retained');
  for (const [section, root, id, output] of [
    ['part-layering', part, partSteps.subject, 'subject.png'],
    ['part-layering', part, partSteps.simplified, 'simplified-subject.png'],
    ['part-layering', part, partSteps.base, 'base-subject.png'],
    ['clothing-part-layering', clothing, clothingPreparationStep, 'clothing.png'],
  ]) {
    const path = join(root, 'references', output);
    await put(join(root, id, '.completed'), '');
    await put(path, 'published reference');
    await f.act(section, id, 'retry');
    await gone(path);
    assert.equal((await readStep(join(root, id))).status, 'absent');
  }
  assert.equal(await text(standard), 'retained');
});

test('part 合并与遮挡重试删除步骤外的产物；已完成步骤只能重试', async t => {
  const f = await fixture(t), root = join(f.task, 'part-layering');
  await put(join(root, partSteps.merge, '.completed'), completed({ '../preview.svg': 'h' }));
  await put(join(root, 'preview.svg'), 'preview'); await put(join(root, 'preview.draft.svg'), 'draft');
  await put(join(root, partSteps.occlusion, '.running'), JSON.stringify({ inputs: {} })); await put(join(root, 'occlusion.json'), '{}');
  await assert.rejects(f.act('part-layering', partSteps.merge, 'continue'), Error);
  await assert.rejects(f.act('part-layering', partSteps.merge, 'resume'), Error);
  await f.act('part-layering', partSteps.merge, 'retry');
  await gone(join(root, 'preview.svg')); await gone(join(root, 'preview.draft.svg'));
  assert.equal((await readStep(join(root, partSteps.occlusion))).status, 'absent');
  await gone(join(root, 'occlusion.json'));
  await assert.rejects(f.act('part-layering', 'step09_outline/../step08_initial', 'retry'), Error);
  await assert.rejects(f.act('part-layering', partSteps.initial, 'retry'), Error);
});

for (const section of ['raster-layering', 'clothing-raster-layering', 'character-assembly']) {
  test(`${section} 步骤：恢复清除本步骤会话并记录，重试只删除该步骤`, async t => {
    const f = await fixture(t), root = join(f.task, section);
    await put(sessionPath(root, 'step02'), JSON.stringify({ threadId: 'thread-r', harness: 'claude' }));
    await put(join(root, 'step01', '.completed'), 'legacy'); await put(join(root, 'step01', 'kept.kra'), 'kra');
    await put(join(root, 'step02', '.running'), JSON.stringify({ inputs: {} })); await put(join(root, 'step02', 'draft.kra'), 'draft');
    assert.deepEqual((await listSteps(root, section as any)).map(entry => entry.id), ['step01', 'step02']);
    await f.act(section, 'step02', 'resume');
    await gone(sessionPath(root, 'step02'));
    const history = JSON.parse(await text(sessionPath(root, 'step02') + '.history.jsonl'));
    assert.equal(history.threadId, 'thread-r');
    assert.equal(history.harness, 'claude');
    assert.equal(await text(join(root, 'step02', 'draft.kra')), 'draft');
    await f.act(section, 'step02', 'resume');
    await f.act(section, 'step02', 'retry');
    assert.equal((await readStep(join(root, 'step02'))).status, 'absent');
    assert.equal(await text(join(root, 'step01', 'kept.kra')), 'kra');
    await assert.rejects(f.act(section, 'merge', 'retry'), Error);
  });
}

test('重试清除输出写在该步骤的 agent 尝试记录，其他步骤与无输出记录的保留', async t => {
  const f = await fixture(t), root = join(f.task, 'raster-layering'), agents = join(root, 'agents');
  await put(join(root, 'step01', '.running'), JSON.stringify({ inputs: {} }));
  await put(join(root, 'step02', '.running'), JSON.stringify({ inputs: {} }));
  const attempt = (name: string, request: unknown) => put(join(agents, name, 'request.json'), JSON.stringify(request));
  await attempt('t1-raster_step01-a', { outputDirectory: 'raster-layering/step01', task: { step: 'raster_step01' } });
  await attempt('t2-raster_step01_review-b', { task: { outputDirectory: join(root, 'step01', 'review') } });
  await attempt('t3-raster_step02-c', { outputDirectory: 'raster-layering/step02' });
  await attempt('t4-legacy-d', { task: {} });
  await put(join(agents, 't1-raster_step01-a', 'cli-data', 'x'), 'x');
  await put(join(agents, 'sessions.json'), JSON.stringify({
    s1: { harness: 'claude', data: 'raster-layering/agents/t1-raster_step01-a/cli-data', workspace: 'raster-layering/step01/workspace' },
    s2: { harness: 'claude', data: 'raster-layering/agents/t3-raster_step02-c/cli-data', workspace: 'raster-layering/step02/workspace' } }));
  await f.act('raster-layering', 'step01', 'retry');
  await gone(join(agents, 't1-raster_step01-a', 'request.json'));
  await gone(join(agents, 't2-raster_step01_review-b', 'request.json'));
  assert.ok(await text(join(agents, 't3-raster_step02-c', 'request.json')));
  assert.ok(await text(join(agents, 't4-legacy-d', 'request.json')));
  assert.deepEqual(Object.keys(JSON.parse(await text(join(agents, 'sessions.json')))), ['s2']);
});

test('阴影重试只重置所选模式的 step01，另一模式不动', async t => {
  const f = await fixture(t), root = join(f.task, 'shadow');
  await put(join(root, 'step01_normal-depth', '.running'), JSON.stringify({ inputs: {} }));
  await put(join(root, 'step01_mask', '.running'), JSON.stringify({ inputs: {} }));
  assert.deepEqual((await listSteps(root, 'shadow')).map(entry => entry.id), ['step01_mask', 'step01_normal-depth']);
  await f.act('shadow', 'step01_normal-depth', 'retry');
  assert.equal((await readStep(join(root, 'step01_normal-depth'))).status, 'absent');
  assert.equal((await readStep(join(root, 'step01_mask'))).status, 'running');
});

test('空步骤 id 只能继续整条管线，保留工作区与步骤记录', async t => {
  const f = await fixture(t), root = join(f.task, 'part-layering');
  const step = join(root, groupStepId('face', 'outline'));
  await put(join(step, '.running'), JSON.stringify({ inputs: {} }));
  await put(join(step, 'workspace', 'draft.svg'), 'working draft');
  await assert.rejects(f.act('part-layering', '', 'retry'), Error);
  await f.act('part-layering', '', 'continue');
  assert.equal((await readStep(step)).status, 'running');
  assert.equal(await text(join(step, 'workspace', 'draft.svg')), 'working draft');
});

test('运行中的任务持有锁时拒绝步骤操作', async t => {
  const f = await fixture(t), root = join(f.task, 'raster-layering');
  await put(join(root, 'step01', '.running'), JSON.stringify({ inputs: {} }));
  const release = await acquireTaskLock(f.task);
  try { await assert.rejects(f.act('raster-layering', 'step01', 'retry')); }
  finally { await release(); }
  assert.equal((await readStep(join(root, 'step01'))).status, 'running');
  await assert.rejects(f.act('raster-layering', 'step01', 'redo'), Error);
});

test('步骤 id 只接受管线自己的步骤目录', () => {
  assert.ok(validStepId('part-layering', 'step12_children/head/children/eye'));
  assert.ok(validStepId('part-layering', 'step05_simplified'));
  assert.ok(!validStepId('clothing-part-layering', 'step10_reduce/depth02'));
  assert.ok(validStepId('shadow', 'step01_mask'));
  assert.ok(!validStepId('part-layering', 'step11_completion'));
  assert.ok(!validStepId('part-layering', 'step11_completion/head/eye'));
  assert.ok(!validStepId('part-layering', 'step13_merge/head'));
  assert.ok(!validStepId('raster-layering', 'step09_outline/head'));
  assert.ok(!validStepId('part-layering', 'step09_outline/../step08_initial'));
});
