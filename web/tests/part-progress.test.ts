import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshot } from '../snapshot.ts';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';
import { applyStepAction } from '../../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { acquireTaskLock, configureRun, saveRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';
import { svgHash } from '../../.agents/skills/live2d-maker/shared/part/artifact-facts.ts';
import { groupArtifacts, groupStagePreviewArtifacts, groupStageNodes, groupSummary } from '../progress.js';

const partSections = ['part-layering', 'clothing-part-layering'] as const;
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10Z"/></svg>');
async function fixture(t: any, section: typeof partSections[number] | 'clothing-raster-layering' = 'part-layering') {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'part-progress-'))), task = join(dir, 'test');
  await mkdir(task);
  let release: (() => Promise<void>) | undefined;
  t.after(async () => {
    try { await release?.(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  const lock = async () => { release = await acquireTaskLock(task); };
  const put = async (path: string, value: any) => {
    const target = join(task, section, path); await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const get = async () => {
    const value = await snapshot(task, 'test', dir);
    return { ...value, part: value.sections.find(item => item.id === section)! };
  };
  // Step markers as the scheduler leaves them (see shared/step-chain.ts).
  const mark = (step: string, status: 'completed' | 'running' = 'completed') => put(`${step}/.${status}`, '');
  const start = async () => {
    const run = await configureRun({ name: 'test', dir, ...(section === 'part-layering' ? { standard: false } : {}), from: section, to: section }, task);
    run.status = 'running'; run.activeSections = [section];
    run.runner = { id: 'live', pid: process.pid, startedAt: new Date(Date.now() - 10_000).toISOString() };
    run.sections[section]!.status = 'running';
    await saveRun(task, run);
    await lock();
    return run;
  };
  return { dir, task, put, get, mark, lock, start };
}

for (const section of partSections) test(`${section}: outline exposes published PNG and SVG separately from the workspace drafts`, async t => {
  const f = await fixture(t, section);
  const item = 'body/children/arm', outline = `step09_outline/${item}`, children = `step12_children/${item}`;
  const draft = `${outline}/workspace/outline.draft.svg`, extract = `${outline}/workspace/extracted.png`;
  await f.put('groups.json', { groups: [{ id: 'body', groups: [{ id: 'body/arm', kind: 'part' }] }] });
  await f.mark(outline, 'running');
  await f.put(draft, svg);
  await f.put(extract, Buffer.from('fixture PNG'));

  let value = await f.get(), arm = value.part.groups[0].groups[0];
  assert.deepEqual(arm.webPhases, { outline: 'interrupted', children: 'pending' });
  assert.equal(arm.webDetails.children, '终止 part，不再拆分');
  assert.deepEqual(groupStageNodes(arm).map(stage => stage.id), ['outline', 'children']);
  const artifacts = groupArtifacts(section, arm);
  assert.deepEqual(artifacts.outline.filter(artifact => artifact.path.endsWith('.png')), [
    { path: `${section}/parts/body/arm.png`, label: '已发布部件 PNG', kind: 'image' },
    { path: `${section}/${extract}`, label: '提取草稿 PNG', kind: 'image' },
  ]);
  assert.deepEqual(artifacts.children.map(artifact => artifact.path), [`${section}/${children}/children.json`]);
  assert.equal(groupStagePreviewArtifacts('outline', artifacts, new Set(value.files), value.fileVersions)[0]?.path, `${section}/${draft}`);

  await f.put('parts/body/arm.svg', svg);
  await f.put('parts/body/arm.png', Buffer.from('published fixture PNG'));
  await f.mark(outline);
  await f.put(`${children}/children.json`, { groupId: 'body/arm', groups: [], note: '终止 part' });
  await f.mark(children);
  value = await f.get(); arm = value.part.groups[0].groups[0];
  assert.deepEqual(arm.webPhases, { outline: 'done', children: 'done' });
  assert.equal(arm.webDetails.outline, '已发布部件 PNG');
  assert.ok(value.files.includes(`${section}/parts/body/arm.png`));
  assert.equal(arm.webDetails.children, '终止 part，不再拆分');
  assert.deepEqual(groupStagePreviewArtifacts('children', artifacts, new Set(value.files)), []);
});

for (const section of partSections) test(`${section}: archived markers and final SVG display completion without intermediate deliveries`, async t => {
  const f = await fixture(t, section);
  const group = { id: 'body', kind: 'part', groups: [] };
  await f.put('groups.json', { groups: [group] });
  await f.put('parts/body.svg', svg);
  await f.mark('step09_outline/body');
  await f.mark('step12_children/body');
  const before = await readFile(join(f.task, section, 'groups.json'));
  const { part, files } = await f.get();
  assert.deepEqual(part.groups[0].webPhases, { outline: 'done', children: 'done' });
  assert.equal(part.states.layers, 'done');
  assert.equal(files.some(path => path.endsWith('/geometry.json') || path.endsWith('/children.json')), false);
  assert.deepEqual(await readFile(join(f.task, section, 'groups.json')), before);
});

for (const section of partSections) test(`${section}: initial and depth requests show running without outputs, and candidates remain previewable`, async t => {
  const f = await fixture(t, section);
  const run = await configureRun({ name: 'test', dir: f.dir, ...(section === 'part-layering' ? { standard: false } : {}), from: section, to: section }, f.task);
  run.status = 'running'; run.activeSections = [section];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  run.sections[section]!.status = 'running';
  await saveRun(f.task, run);
  await f.lock();
  await f.mark('step08_initial', 'running');
  await f.put('agents/initial/request.json', { task: { name: '首次分组识别' } });
  assert.equal((await f.get()).part.states.initial, 'running');
  await f.put('groups.json', { groups: [{ id: 'body', kind: 'part', groups: [] }] });
  await f.mark('step08_initial');
  assert.equal((await f.get()).part.states.initial, 'done', 'the completion marker takes precedence over a stale call');
  await f.put('agents/initial/result.json', { status: 'completed' });
  assert.equal((await f.get()).part.states.initial, 'done');
  await f.mark('step14_occlusion', 'running');
  await f.put('agents/depth/request.json', { task: { name: '最终遮挡层级规划' } });
  assert.equal((await f.get()).part.states.occlusion, 'running');
  await f.mark('step14_occlusion', 'running');
  await f.put('step14_occlusion/workspace/candidate.svg', svg);
  let value = await f.get();
  assert.equal(value.part.states.occlusion, 'running');
  assert.ok(value.files.includes(section + '/step14_occlusion/workspace/candidate.svg'));
  await f.put('agents/depth/result.json', { status: 'completed' });
  assert.equal((await f.get()).part.states.occlusion, 'available');
  await f.put('occlusion.json', { version: 3, direction: 'back-to-front', sourceHash: 'input',
    layers: [{ id: 'body', level: 0, note: 'body', check: { passed: true, note: 'checked' } }] });
  assert.equal((await f.get()).part.states.occlusion, 'available', 'the saved table stays visible before its completion marker');
  await f.mark('step14_occlusion');
  assert.equal((await f.get()).part.states.occlusion, 'done');
  await rm(join(f.task, section, 'occlusion.json'));
  run.runner.finishedAt = new Date().toISOString(); await saveRun(f.task, run);
  value = await f.get();
  assert.equal(value.part.states.occlusion, 'done', 'completed outcomes survive omitted previews');
  assert.equal(value.part.messages.occlusion, undefined);
});

test('preparation activity is visible before an image, and matching published references complete independently', async t => {
  const f = await fixture(t);
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering' }, f.task);
  run.status = 'running'; run.activeSections = ['part-layering'];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  await saveRun(f.task, run);
  await f.lock();
  for (const [step, phase] of [['part_pose_judgment', 'standard'], ['part_simplify', 'simplified'], ['part_base_subject', 'base']]) {
    await f.mark(({standard:'step04_standard', simplified:'step05_simplified', base:'step06_base'} as Record<string,string>)[phase], 'running');
    await f.put(`agents/${step}/request.json`, { task: { step, name: step } });
    const value = await f.get();
    assert.equal(value.part.states[phase], 'running'); assert.equal(value.part.states.preparation, 'running');
    await f.put(`agents/${step}/result.json`, { status: 'completed' });
  }
  for (const [step, name] of [['step04_standard', 'standard'], ['step05_simplified', 'simplified-subject'], ['step06_base', 'base-subject']]) {
    await f.put(`references/${name}.png`, svg);
    await f.mark(step);
  }
  let value = await f.get();
  assert.equal(value.part.states.preparation, 'done');
  assert.deepEqual(['standard', 'simplified', 'base'].map(phase => value.part.states[phase]), ['done', 'done', 'done']);
  // Without its marker the step is a leftover the next run deletes and redoes.
  await rm(join(f.task, 'part-layering/step06_base/.completed'));
  await rm(join(f.task, 'part-layering/step06_base/.running'));
  value = await f.get();
  assert.equal(value.part.states.base, 'pending'); assert.equal(value.part.states.preparation, 'available');
});

test('a saved preparation reference stays available until its own agent call starts', async t => {
  const f = await fixture(t);
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering' }, f.task);
  run.status = 'running'; run.activeSections = ['part-layering'];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  await saveRun(f.task, run);
  await f.lock();
  await f.mark('step04_standard', 'running');
  await f.put('references/standard.png', svg);
  let value = await f.get();
  assert.equal(value.part.states.standard, 'available');
  assert.equal(value.part.states.preparation, 'available');
  await f.put('agents/standard/request.json', { task: { name: '标准姿态' } });
  value = await f.get();
  assert.equal(value.part.states.standard, 'running');
  assert.equal(value.part.states.preparation, 'running');
});

for (const id of ['step04_cutout', 'step04_passthrough']) {
  test(`${id} 完成后更新同一张标准参考卡片`, async t => {
    const f = await fixture(t);
    await f.put('references/standard.png', svg);
    await f.mark(id);
    const { part } = await f.get();
    assert.equal(part.states.standard, 'done');
    assert.equal(part.states[id], undefined);
  });
}

test('人物参考以完成标记判定成功，缺少展示图不会改变执行状态', async t => {
  const f = await fixture(t);
  for (const [step, name] of [['step04_standard', 'standard'], ['step05_simplified', 'simplified-subject'], ['step06_base', 'base-subject']] as const) {
    await f.put(`references/${name}.png`, svg);
    await f.mark(step);
  }
  let value = await f.get();
  assert.equal(value.part.states.preparation, 'done');
  assert.deepEqual(['standard', 'simplified', 'base'].map(phase => value.part.states[phase]), ['done', 'done', 'done']);
  assert.equal(value.files.some(file => file.endsWith('/judgment.json')), false);
  await rm(join(f.task, 'part-layering/references/base-subject.png'));
  value = await f.get();
  assert.equal(value.part.states.base, 'done');
  assert.equal(value.part.messages.base, undefined);
  assert.equal(value.part.states.preparation, 'done');
});

test('a completed merge step is complete before the whole part section finishes', async t => {
  const f = await fixture(t), group = { id: 'body', kind: 'part', groups: [] };
  await f.put('groups.json', { groups: [group] });
  await f.put('parts/body.svg', svg);
  await f.put('step08_initial/groups.json', { groups: [group] });
  await f.put('step12_children/body/children.json', { groupId: 'body', groups: [] });
  for (const step of ['step08_initial', 'step09_outline/body', 'step12_children/body']) await f.mark(step);
  await f.put('preview.svg', svg);
  assert.equal((await f.get()).part.states.merge, 'pending', 'a merge output without its step marker is a leftover');
  await f.mark('step13_merge', 'running');
  assert.equal((await f.get()).part.states.merge, 'interrupted');
  await f.mark('step13_merge');
  assert.equal((await f.get()).part.states.merge, 'done');
  // Current step records store task-relative output keys; the view reads them against the task root.
  await f.put('step13_merge/.completed', { stamp: 'stamp', inputs: {}, outputs: { 'part-layering/preview.svg': svgHash(svg) }, paths: 'task' });
  const current = await f.get();
  assert.equal(current.part.states.merge, 'done');
  assert.deepEqual(current.errors ?? [], []);
  await rm(join(f.task, 'part-layering/step13_merge/.completed'));
  assert.equal((await f.get()).part.states.merge, 'interrupted');
});

test('part tree updates the active batch and selected phases during polling', { timeout: 35_000 }, async t => {
  const f = await fixture(t);
  await f.start();
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.dir, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  page.setDefaultTimeout(12_000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await f.put('groups.json', { groups: ['face', 'hair'].map(id => ({ id, groups: [{ id: id + '/piece' }] })) });
  for (const id of ['face', 'hair']) {
    await f.mark('step09_outline/' + id);
    await f.mark('step12_children/' + id);
  }
  const outline = (id: string) => 'step09_outline/' + id + '/children/piece';
  const request = (id: string) => f.put('agents/' + id + '/request.json', { task: { step: 'part_outline', name: '分层SVG制作-depth02-' + id } });
  await f.mark(outline('face'), 'running');
  await request('face');
  await page.goto(url + '/?name=test&page=preview&stage=0');
  const cycle = page.locator('[data-cycle="0"]');
  const row = (id: string) => cycle.locator(`[data-tree-group="${id}"]`);
  await row('face/piece').locator('.phase-mark.running').waitFor();
  assert.equal(await row('face').locator('small').textContent(), '进行中');
  assert.equal(await row('hair').locator('small').textContent(), '已有产物');
  await row('face/piece').evaluate(button => (button as HTMLButtonElement).click());
  await cycle.locator('.cycle-context [data-group-toggle]').evaluate(button => (button as HTMLButtonElement).click());
  const phase = cycle.locator('[data-phase="0:outline"] .phase-state');
  await phase.filter({ hasText: '进行中' }).waitFor();

  await f.mark(outline('hair'), 'running');
  await request('hair');
  await row('hair').locator('.phase-mark.running').waitFor();
  assert.equal(await row('face/piece').locator('small').textContent(), '进行中');
  await f.mark(outline('face'));
  await f.put('agents/face/result.json', { status: 'completed' });
  await phase.filter({ hasText: '已完成' }).waitFor();
  assert.equal(await row('hair').locator('small').textContent(), '进行中');
  assert.equal(await row('face/piece').locator('small').textContent(), '已有产物');
  assert.equal(await phase.textContent(), '已完成');
  assert.equal(await cycle.locator('.cycle-context b').textContent(), 'face/piece');
});

for (const section of partSections) {
  test(`${section}: active, throttled, failed and queued roots remain independent`, async t => {
    const f = await fixture(t, section), run = await f.start();
    const roots = ['face', 'hair', 'body'];
    await f.put('groups.json', { groups: roots.map(id => ({ id, groups: [{ id: id + '/piece' }] })) });
    for (const id of roots) await f.mark(`step09_outline/${id}/children/piece`, 'running');
    const status = async () => (await f.get()).part.groups.map(group => group.groups[0].webPhases.outline);
    await f.put('agents/face/request.json', { task: { name: '分层SVG制作-depth02-face' } });
    await f.put('agents/sessions/draw/depth02-face.json', { threadId: 'face-session' });
    await f.put('agents/face/retry-wait.json', { error: '429', until: new Date(Date.now() + 60_000).toISOString() });
    await f.put('agents/hair/request.json', { task: { name: '分层SVG制作-depth02-hair' } });
    await f.put('agents/sessions/draw/depth02-hair.json', { threadId: 'hair-session' });
    assert.deepEqual(await status(), ['throttled', 'running', 'pending']);
    const { part } = await f.get();
    assert.deepEqual(roots.map(id => part.steps.find(step => step.id === `step09_outline/${id}/children/piece`)?.session),
      [true, true, false]);
    await f.put('agents/hair/result.json', { status: 'failed' });
    assert.deepEqual(await status(), ['throttled', 'failed', 'pending']);
    await f.mark('step09_outline/face/children/piece');
    await f.put('agents/face/result.json', { status: 'completed' });
    run.sections[section]!.status = 'failed';
    await saveRun(f.task, run);
    assert.deepEqual(await status(), ['done', 'failed', 'interrupted']);
  });

  test(`${section}: scoped outline follows only the current parent through retries, failure and interruption`, async t => {
    const f = await fixture(t, section);
    const run = await f.start();

    const parents = ['eyes', 'eyes_left'];
    await f.put('groups.json', { groups: [{ id: 'face', groups: parents.map(id => ({
      id: 'face/' + id, groups: [{ id: `face/${id}/iris` }, { id: `face/${id}/lash` }],
    })) }] });
    for (const parent of parents) {
      const dir = `step09_outline/face/children/${parent}/children`;
      await f.mark(dir + '/iris', 'running');
      await f.put(dir + '/iris/workspace/outline.draft.svg', svg);
      await f.mark(dir + '/lash');
    }
    const name = '分层SVG制作-depth03-face-eyes';
    const request = { task: { name, step: section === 'part-layering' ? 'part_outline' : 'clothing_outline' } };
    await f.put('agents/batch/request.json', request);
    const read = async () => {
      const { part } = await f.get();
      const root = part.groups[0], [target, other] = root.groups;
      assert.equal(target.groups[1].webPhases.outline, 'done');
      return [part.states.layers, groupSummary(root).status, target.groups[0].webPhases.outline, other.groups[0].webPhases.outline];
    };
    assert.deepEqual(await read(), ['running', 'running', 'running', 'available']);
    await f.put('agents/batch/retry-wait.json', { error: '429', until: new Date(Date.now() + 60_000).toISOString() });
    assert.deepEqual(await read(), ['throttled', 'throttled', 'throttled', 'available']);
    const older = new Date(Date.now() - 3000);
    await utimes(join(f.task, section, 'agents/batch/request.json'), older, older);
    await f.put('agents/retry/request.json', request);
    assert.deepEqual(await read(), ['running', 'running', 'running', 'available']);
    await f.put('agents/retry/result.json', { status: 'failed' });
    run.sections[section]!.status = 'failed';
    await saveRun(f.task, run);
    assert.deepEqual(await read(), ['failed', 'failed', 'failed', 'interrupted']);
    run.sections[section]!.status = 'interrupted';
    await saveRun(f.task, run);
    assert.deepEqual(await read(), ['interrupted', 'interrupted', 'interrupted', 'interrupted']);
  });

  test(`${section}: a local merge runs only after the layers complete and stops with the lane`, async t => {
    const f = await fixture(t, section);
    const run = await f.start();
    await f.put('groups.json', { groups: [{ id: 'body' }] });
    await f.mark('step09_outline/body');
    await f.mark('step13_merge', 'running');
    assert.equal((await f.get()).part.states.merge, 'pending');
    await f.mark('step12_children/body');
    assert.equal((await f.get()).part.states.merge, 'running');
    await f.put('preview.draft.svg', svg);
    assert.equal((await f.get()).part.states.merge, 'running');
    run.runner!.finishedAt = new Date().toISOString();
    await saveRun(f.task, run);
    assert.equal((await f.get()).part.states.merge, 'interrupted');
  });

  for (const phase of ['outline', 'children'] as const) test(`${section}: ${phase} calls affect only running nodes at their depth`, async t => {
    const f = await fixture(t, section);
    const outline = phase === 'outline', step = outline ? 'step09_outline' : 'step12_children';
    const depth = outline ? '01' : '02';
    const activeItem = outline ? 'body' : 'body/children/arm';
    const pendingItem = outline ? 'hair' : 'body/children/hand';
    const doneItem = outline ? 'face' : 'body/children/neck';
    const otherDepth = outline ? 'body/children/arm' : 'body';
    const callName = `${outline ? '分层SVG制作' : '逐层结构拆分'}-depth${depth}`;
    const run = await configureRun({ name: 'test', dir: f.dir, ...(section === 'part-layering' ? { standard: false } : {}), from: section, to: section }, f.task);
    run.status = 'running'; run.activeSections = [section];
    run.runner = { id: 'live', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
    run.sections[section]!.status = 'running';
    await saveRun(f.task, run);
    await f.lock();

    const body = { id: 'body', groups: [{ id: 'body/arm' }, { id: 'body/hand' }, { id: 'body/neck' }] };
    await f.put('groups.json', { groups: [body, { id: 'hair' }, { id: 'face' }] });
    await f.mark(`${step}/${activeItem}`, 'running');
    await f.mark(`${step}/${otherDepth}`, 'running');
    await f.mark(`${step}/${doneItem}`);
    await f.put(`${step}/${pendingItem}/workspace/note.txt`, 'Unmarked workspace');
    await f.put(outline ? `${step}/${activeItem}/workspace/extracted.incoming.png` : `${step}/${activeItem}/children.json`,
      outline ? Buffer.from('incoming extraction') : { groupId: 'body/arm', groups: [] });

    const status = async () => {
      const { part } = await f.get();
      const [root, hair, face] = part.groups;
      const [arm, hand, neck] = root.groups;
      return { lane: part, targets: outline ? [root, hair, face, arm] : [arm, hand, neck, root] };
    };
    const beforeCall = await status();
    assert.equal(beforeCall.targets[0].webHasProducts[phase], true);
    assert.equal(beforeCall.targets[0].webPhases[phase], 'available', 'a saved intermediate is visible before the call starts');
    await f.put('agents/layer/request.json', { task: { name: callName } });
    let observed = await status();
    const { targets } = observed;
    assert.equal(observed.lane.states[phase], 'running');
    assert.deepEqual(targets.map(node => node.webPhases[phase]), ['running', 'pending', 'done', !outline ? 'available' : 'pending']);
    assert.equal(targets[0].webDetails[phase], outline ? '正在提取 / 修刻 SVG' : '正在分析直属结构');
    assert.equal(observed.lane.steps.find(entry => entry.id === `${step}/${pendingItem}`)?.status, 'unmarked');

    const error = 'API Error: 429 rate_limit_error';
    await f.put('agents/layer/retry-wait.json', { error, until: new Date(Date.now() + 60_000).toISOString() });
    observed = await status();
    assert.equal(observed.lane.states.layers, 'throttled');
    assert.deepEqual(observed.targets.map(node => node.webPhases[phase]), ['throttled', 'pending', 'done', !outline ? 'available' : 'pending']);
    assert.equal(observed.targets[0].webDetails[phase], error);

    await rm(join(f.task, section, 'agents/layer/retry-wait.json'));
    await f.put('agents/layer/result.json', { status: 'failed' });
    run.status = 'failed'; run.sections[section]!.status = 'failed';
    run.runner.finishedAt = new Date().toISOString(); await saveRun(f.task, run);
    observed = await status();
    assert.equal(observed.lane.states[phase], 'failed');
    assert.equal(observed.targets[0].webMessages[phase], '执行失败');
    assert.equal(observed.targets[0].webDetails[phase], '调用失败，请查看运行记录：' + callName);
    assert.equal(observed.targets[1].webPhases[phase], 'pending');
    assert.equal(observed.targets[2].webPhases[phase], 'done');
    assert.ok(!observed.targets[3].webDetails[phase]?.includes(callName));
  });

  test(`${section}: retrying one node leaves its stale failed layer call and resets only that node`, async t => {
    const f = await fixture(t, section);
    const run = await configureRun({ name: 'test', dir: f.dir, ...(section === 'part-layering' ? { standard: false } : {}), from: section, to: section }, f.task);
    run.status = 'failed'; run.activeSections = [section];
    run.runner = { id: 'failed', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString(), finishedAt: new Date().toISOString() };
    run.sections[section]!.status = 'failed';
    await saveRun(f.task, run);

    const groups = [{ id: 'body', kind: 'group' }, { id: 'head', kind: 'group' }];
    await f.put('groups.json', { groups });
    await f.put('step08_initial/groups.json', { groups });
    await f.mark('step08_initial');
    for (const { id } of groups) await f.mark(`step09_outline/${id}`, 'running');
    const callName = '分层SVG制作-depth01';
    await f.put('agents/layer/request.json', { task: { name: callName, outputDirectory: `${section}/step09_outline` } });
    await f.put('agents/layer/result.json', { status: 'failed' });
    assert.deepEqual((await f.get()).part.groups.map(node => node.webPhases.outline), ['failed', 'failed']);

    await applyStepAction({ section, step: 'step09_outline/body', action: 'retry', dir: f.dir, name: 'test' });
    await assert.rejects(stat(join(f.task, section, 'step09_outline/body')), { code: 'ENOENT' });
    const retainedResult = await readFile(join(f.task, section, 'agents/layer/result.json'), 'utf8');
    assert.equal(JSON.parse(retainedResult).status, 'failed');
    const { part } = await f.get();
    assert.deepEqual(part.groups.map(node => node.webPhases.outline), ['pending', 'failed']);
    assert.equal(part.groups[1].webDetails.outline, '调用失败，请查看运行记录：' + callName);
  });
}

test('a CLI attempt that failed and scheduled a retry stays 限流等待; a result ends the call', async t => {
  const f = await fixture(t);
  await f.put('groups.json', { groups: [{ id: 'body', groups: [] }] });
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'part-layering' }, f.task);
  run.status = 'running'; run.activeSections = ['part-layering'];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 10_000).toISOString() };
  run.sections['part-layering']!.status = 'running';
  await saveRun(f.task, run);
  await f.lock();
  const at = (path: string, seconds: number) => utimes(join(f.task, 'part-layering', path), new Date(), new Date(Date.now() - seconds * 1000));
  // Claude and AGV CLI: each attempt has its own record, finished as failed before the retry wait is written.
  await f.mark('step09_outline/body', 'running');
  await f.put('agents/body/request.json', { task: { name: '分层SVG制作-depth01' } });
  await f.put('agents/body/result.json', { status: 'failed' });
  await f.put('agents/body/retry-wait.json', { reason: 'rate-limit', error: 'API Error: 429 rate_limit_error', until: new Date(Date.now() + 60_000).toISOString() });
  await at('agents/body/result.json', 2); await at('agents/body/retry-wait.json', 1);
  let value = await f.get();
  assert.equal(value.part.groups[0].webPhases.outline, 'throttled');
  assert.equal(value.part.groups[0].webDetails.outline, 'API Error: 429 rate_limit_error');
  // Codex keeps one record across retries: its later result ends the call.
  await f.put('agents/body/result.json', { status: 'completed' });
  value = await f.get();
  assert.notEqual(value.part.groups[0].webPhases.outline, 'throttled');
  assert.equal(value.part.groups[0].webPhases.outline, 'pending', 'without a live call or saved output, the phase is not running');
});

test('unsafe group paths and symlinked drafts cannot expose outside files', async t => {
  const f = await fixture(t);
  await f.put('groups.json', { groups: [{ id: '../../../private', groups: [] }] });
  assert.match((await f.get()).errors.join(), /group id/);
  await f.put('groups.json', { groups: [{ id: 'body', groups: [] }] });
  await mkdir(join(f.task, 'part-layering/step09_outline'), { recursive: true });
  await mkdir(join(f.dir, 'private'));
  await mkdir(join(f.dir, 'private/workspace'));
  await writeFile(join(f.dir, 'private/workspace/outline.draft.svg'), svg);
  // A directory junction covers symlinked parents without requiring Windows'
  // file-symlink privilege (or enabling Developer Mode on the user's machine).
  await symlink(join(f.dir, 'private'), join(f.task, 'part-layering/step09_outline/body'), process.platform === 'win32' ? 'junction' : 'dir');
  const value = await f.get();
  assert.equal(value.part.groups[0].webPhases.outline, 'pending');
  assert.ok(!value.files.includes('part-layering/step09_outline/body/workspace/outline.draft.svg'));
});

test('lanes skipped because the subject was not dressed show as skipped with their reason, not pending', async t => {
  const f = await fixture(t);
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'shadow' }, f.task);
  const summary = '素体换装沿用了简化参考，没有衣服需要拆分和绘制，跳过';
  for (const id of ['clothing-part-layering', 'clothing-raster-layering'] as const)
    run.sections[id] = { status: 'completed', skipped: true, updatedAt: new Date().toISOString(), summary };
  await saveRun(f.task, run);
  const { sections } = await f.get();
  for (const id of ['clothing-part-layering', 'clothing-raster-layering']) {
    const lane = sections.find(item => item.id === id)!;
    assert.equal(lane.status, 'skipped'); assert.equal(lane.skipped, true);
    assert.ok(Object.values(lane.states).every(state => state === 'skipped'), id);
  }
  assert.notEqual(sections.find(item => item.id === 'raster-layering')!.status, 'skipped');
});

test('a lane that failed shows as failed while the other lane runs on', async t => {
  const f = await fixture(t, 'clothing-raster-layering');
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'shadow' }, f.task);
  run.status = 'running'; run.activeSections = ['part-layering', 'clothing-raster-layering'];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  run.sections['part-layering']!.status = 'running';
  run.sections['clothing-raster-layering'] = { status: 'failed', updatedAt: new Date().toISOString(), summary: 'ENAMETOOLONG' };
  await saveRun(f.task, run);
  await f.lock();
  // The failed section never cleared its running marker.
  await f.mark('step01', 'running');
  const { sections } = await f.get();
  const lane = sections.find(item => item.id === 'clothing-raster-layering')!;
  assert.equal(lane.status, 'failed'); assert.equal(lane.states.step01, 'failed');
  assert.equal(sections.find(item => item.id === 'part-layering')!.status, 'running');
  // The step it left mid-way says why; a review it was on carries the reason instead of the draw step.
  assert.equal(lane.messages.step01, 'ENAMETOOLONG');
  await f.put('step01/report.md', 'drawn');
  const review = (await f.get()).sections.find(item => item.id === 'clothing-raster-layering')!;
  assert.equal(review.states['review-01'], 'failed');
  assert.deepEqual(review.messages, { 'review-01': 'ENAMETOOLONG' });
});

test('after a run fails, a step another lane left running is not shown as failed', async t => {
  const f = await fixture(t, 'clothing-raster-layering');
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'shadow' }, f.task);
  run.status = 'failed'; run.activeSections = [];
  run.sections['clothing-raster-layering'] = { status: 'failed', updatedAt: new Date().toISOString(), summary: 'ENAMETOOLONG' };
  await saveRun(f.task, run);
  await f.mark('step01', 'running');
  await mkdir(join(f.task, 'raster-layering/step01'), { recursive: true });
  await writeFile(join(f.task, 'raster-layering/step01/.running'), '');
  const { sections } = await f.get();
  assert.equal(sections.find(item => item.id === 'clothing-raster-layering')!.states.step01, 'failed');
  // Stopped or interrupted, it continues on the next run.
  const interrupted = sections.find(item => item.id === 'raster-layering')!;
  assert.equal(interrupted.states.step01, 'interrupted');
  assert.notEqual(interrupted.status, 'failed');
  assert.ok(!Object.values(interrupted.messages).includes('ENAMETOOLONG'), 'another lane does not inherit the failure');
});
