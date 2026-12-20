import { recordStep, putFile } from './execution-fixture.ts';
import { managedTask, stubHistoryReader } from '../../.agents/skills/live2d-maker/shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { snapshot } from '../snapshot.ts';
import { openPage } from './browser-page.ts';
import { t as translate } from '../i18n.js';
import { startWorkbench } from './workbench-server.ts';
import { applyStepAction } from '../../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { acquireTaskLock, configureRun, saveRun } from '../../.agents/skills/live2d-maker/workflow/state.ts';
import { partFiles } from '../../.agents/skills/live2d-maker/shared/step-paths.js';
import { groupArtifacts, groupStagePreviewArtifacts, groupStageNodes } from '../progress.js';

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
    const keys = partFiles(section);
    const official = ({ 'groups.json': keys.groups, 'occlusion.json': keys.occlusion,
      'preview.svg': keys.preview } as Record<string, string>)[path];
    const target = official ? join(task, official) : path.startsWith('parts/')
      ? join(task, keys.parts, path.slice(6)) : join(task, section, path); await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  };
  const get = async () => {
    const value = await snapshot(task, 'test', dir);
    return { ...value, part: value.sections.find(item => item.id === section)! };
  };
  const start = async () => {
    const run = await configureRun({ name: 'test', dir, ...(section === 'part-layering' ? { standard: false } : {}), from: section, to: section }, task);
    run.status = 'running'; run.activeSections = [section];
    run.runner = { id: 'live', pid: process.pid, startedAt: new Date(Date.now() - 10_000).toISOString() };
    run.sections[section]!.status = 'running';
    await saveRun(task, run);
    await lock();
    return run;
  };
  return { dir, task, put, get, lock, start };
}
test('part tree updates the active batch and selected phases during polling', { timeout: 35_000 }, async t => {
  const f = await fixture(t);
  await f.start();
  const { url } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.dir, 'settings.json') });
  const page = await openPage(t, { locale: 'en-US' });
  if (!page) return;
  page.setDefaultTimeout(12_000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await f.put('groups.json', { groups: ['face', 'hair'].map(id => ({ id, groups: [{ id: id + '/piece' }] })) });
  for (const id of ['face','hair']) await f.put('parts/'+id+'.svg', svg);
  const stage = await recordStep(f.task,'part-layering/step09_outline/depth02','running');
  const request = (id:string)=>stage.agent('分层SVG制作-depth02-'+id,id,[id+'/piece']);
  const face = await request('face');
  await page.goto(url + '/?name=test&page=preview&stage=0');
  const cycle = page.locator('[data-cycle="0"]');
  const row = (id: string) => cycle.locator(`[data-tree-group="${id}"]`);
  await row('face/piece').locator('.phase-mark.running').waitFor();
  const label = (status: string, lng = 'en') => translate('status.' + status, { lng });
  assert.equal(await row('face').locator('small').textContent(), label('running'));
  assert.equal(await row('hair').locator('small').textContent(), label('available'));
  await row('face/piece').evaluate(button => (button as HTMLButtonElement).click());
  const phase = cycle.locator('[data-phase="0:outline"]');
  await phase.locator('.phase-state.running').waitFor();
  for (const lng of ['zh-CN', 'en']) {
    await page.selectOption('.language-picker', lng);
    await page.waitForFunction(lng => document.documentElement.lang === lng, lng);
    assert.equal(await cycle.locator('.cycle-context b').textContent(), 'face/piece');
    assert.equal(await row('face/piece').locator('small').textContent(), label('running', lng));
    assert.equal(await cycle.locator('.cycle-context span:last-child').textContent(), label('running', lng));
    assert.equal(await phase.locator('.phase-state.running').textContent(), label('running', lng));
  }

  await request('hair');
  await row('hair').locator('.phase-mark.running').waitFor();
  assert.equal(await row('face/piece').locator('small').textContent(), label('running'));
  await f.put('parts/face/piece.svg',svg);
  await putFile(f.task,face.request+'/result.json',{status:'completed'});
  face.member.state='completed'; await stage.save();
  await phase.locator('.phase-state.done').waitFor();
  assert.equal(await row('hair').locator('small').textContent(), label('running'));
  assert.equal(await row('face/piece').locator('small').textContent(), label('available'));
  assert.equal(await phase.locator('.phase-state').textContent(), label('done'));
  assert.equal(await cycle.locator('.cycle-context b').textContent(), 'face/piece');
});

test('unsafe group paths and symlinked drafts cannot expose outside files', async t => {
  const f = await fixture(t);
  await f.put('groups.json', { groups: [{ id: '../../../private', groups: [] }] });
  assert.match((await f.get()).errors.join(), /group id/);
  await f.put('groups.json', { groups: [{ id: 'body', groups: [] }] });
  await mkdir(join(f.task, 'workspace/part-layering/step09_outline/001/parts'), { recursive: true });
  await mkdir(join(f.dir, 'private'));
  await mkdir(join(f.dir, 'private/drafts'));
  await writeFile(join(f.dir, 'private/drafts/outline.draft.svg'), svg);
  // A directory junction covers symlinked parents without requiring Windows'
  // file-symlink privilege (or enabling Developer Mode on the user's machine).
  await symlink(join(f.dir, 'private'), join(f.task, 'workspace/part-layering/step09_outline/001/parts/body'), process.platform === 'win32' ? 'junction' : 'dir');
  const value = await f.get();
  assert.equal(value.part.groups[0].webPhases.outline, 'pending');
  assert.ok(!value.files.includes('workspace/part-layering/step09_outline/001/parts/body/drafts/outline.draft.svg'));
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

async function rasterProgress(task: string, executionId: string, section: string, review = false) {
  const step = section + '/step01';
  const units = review ? [{ id: 'draw', state: 'completed' }, { id: 'review-01', state: 'running' }] : [];
  await mkdir(join(task, 'agents/progress'), { recursive: true });
  await writeFile(join(task, 'agents/progress', executionId + '.json'), JSON.stringify({
    executionId, step, dir: step, units, state: 'running', baseCommit: 'a'.repeat(40),
  }));
}

test('a lane that failed shows as failed while the other lane runs on', async t => {
  const f = await fixture(t, 'clothing-raster-layering');
  const run = await configureRun({ name: 'test', dir: f.dir, standard: false, from: 'part-layering', to: 'shadow' }, f.task);
  run.status = 'running'; run.activeSections = ['part-layering', 'clothing-raster-layering'];
  run.runner = { id: 'test-runner', pid: process.pid, startedAt: new Date(Date.now() - 1000).toISOString() };
  run.sections['part-layering']!.status = 'running';
  run.sections['clothing-raster-layering'] = { status: 'failed', updatedAt: new Date().toISOString(), summary: 'ENAMETOOLONG' };
  await saveRun(f.task, run);
  await f.lock();
  run.executions = { 'clothing-raster-layering/step01': 'c1' };
  await saveRun(f.task, run);
  await rasterProgress(f.task, 'c1', 'clothing-raster-layering');
  const { sections } = await f.get();
  const lane = sections.find(item => item.id === 'clothing-raster-layering')!;
  assert.equal(lane.status, 'failed'); assert.equal(lane.states.step01, 'failed');
  assert.equal(sections.find(item => item.id === 'part-layering')!.status, 'running');
  // The step it left mid-way says why; a review it was on carries the reason instead of the draw step.
  assert.equal(lane.messages.step01, 'ENAMETOOLONG');
  await rasterProgress(f.task, 'c1', 'clothing-raster-layering', true);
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
  run.executions = { 'clothing-raster-layering/step01': 'c1', 'raster-layering/step01': 'r1' };
  await saveRun(f.task, run);
  await rasterProgress(f.task, 'c1', 'clothing-raster-layering');
  await rasterProgress(f.task, 'r1', 'raster-layering');
  const { sections } = await f.get();
  assert.equal(sections.find(item => item.id === 'clothing-raster-layering')!.states.step01, 'failed');
  // Stopped or interrupted, it continues on the next run.
  const interrupted = sections.find(item => item.id === 'raster-layering')!;
  assert.equal(interrupted.states.step01, 'interrupted');
  assert.notEqual(interrupted.status, 'failed');
  assert.ok(!Object.values(interrupted.messages).includes('ENAMETOOLONG'), 'another lane does not inherit the failure');
});

for (const section of partSections) {
  const files = partFiles(section);
  test(section + ' 草稿、提取过程图、正式 SVG、透明 PNG 和拆分结果各自归位', async t => {
    const f = await fixture(t, section);
    await f.put('groups.json', {groups:[{id:'body',groups:[{id:'body/arm',kind:'part'}]}]});
    const work = await recordStep(f.task, section+'/step09_outline/depth02', 'interrupted', {name:'arm', targets:['body/arm']});
    const workspace = work.workspace+'/parts/body/arm';
    const draft = workspace+'/outline.draft.svg', extract = workspace+'/extracted.png';
    await putFile(f.task,draft,svg); await putFile(f.task,extract);
    const initial = await f.get(), arm = initial.part.groups[0].groups[0];
    assert.deepEqual(arm.webPhases, {outline:'interrupted',children:'pending'});
    assert.deepEqual(groupStageNodes(arm).map(stage=>stage.id),['outline','children']);
    const artifacts = groupArtifacts(section,arm);
    assert.deepEqual(artifacts.outline.filter(item=>item.path.endsWith('.png')).map(item=>item.path),
      [files.parts+'/body/arm.png',extract]);
    assert.equal(groupStagePreviewArtifacts('outline',artifacts,new Set(initial.files),initial.fileVersions)[0]?.path,draft);
    await f.put('parts/body/arm.svg',svg);
    await f.put('parts/body/arm.png','published');
    const after = (await f.get()).part.groups[0].groups[0];
    assert.deepEqual(after.webPhases, {outline:'done',children:'done'});
    assert.equal(after.webDetails.outline,'已发布部件 PNG');
    assert.equal(after.webDetails.children,'终止 part，不再拆分');
    assert.deepEqual(artifacts.children,[]);
  });

  test(section + ' 同层独立会话按目标定位，不依赖 CLI 的任务名', async t => {
    const f = await fixture(t,section);
    await f.start();
    const roots=['face','hair','body'];
    await f.put('groups.json',{groups:roots.map(id=>({id,groups:[{id:id+'/piece'}]}))});
    const stage=await recordStep(f.task,section+'/step09_outline/depth02','running');
    const face=await stage.agent('same','face',['face/piece'],'face-thread');
    const hair=await stage.agent('same','hair',['hair/piece'],'hair-thread');
    const status=async()=> (await f.get()).part.groups.map(group=>group.groups[0].webPhases.outline);
    await putFile(f.task,face.request+'/result.json',{status:'failed'});
    await putFile(f.task,face.request+'/retry-wait.json',{error:'429',until:new Date(Date.now()+60000).toISOString()});
    assert.deepEqual(await status(),['throttled','running','pending']);
    await putFile(f.task,hair.request+'/result.json',{status:'failed'});
    assert.deepEqual(await status(),['throttled','failed','pending']);
    await f.put('parts/face/piece.svg',svg);
    await putFile(f.task,face.request+'/result.json',{status:'completed'});
    stage.run.sections[section]!.status='failed';
    await saveRun(f.task,stage.run);
    assert.deepEqual(await status(),['done','failed','pending']);
    assert.notEqual(face.workspace,hair.workspace);
  });

  for (const phase of ['outline','children']) test(section+' '+phase+' 当前呼叫只影响同批未完成成员',async t=>{
    const f=await fixture(t,section);
    await f.start();
    const outline=phase==='outline';
    const key=section+(outline?'/step09_outline/depth01':'/step12_children/depth01');
    const groups=[{id:'active'},{id:'queued'},{id:'done',splitReason:'terminal'}];
    await f.put('groups.json',{groups});
    await f.put('parts/done.svg',svg);
    const stage=await recordStep(f.task,key,'running');
    const {workspace,request}=await stage.agent('batch','one',['active','done']);
    if(outline)await putFile(f.task,workspace+'/parts/active/extracted.incoming.png');
    const status=async()=> (await f.get()).part.groups.map(node=>node.webPhases[phase]);
    assert.deepEqual(await status(),['running','pending','done']);
    await putFile(f.task,request+'/retry-wait.json',{error:'limit',until:new Date(Date.now()+60000).toISOString()});
    assert.deepEqual(await status(),['throttled','pending','done']);
    await rm(join(f.task,request,'retry-wait.json'));
    await putFile(f.task,request+'/result.json',{status:'failed'});
    stage.run.sections[section]!.status='failed';
    await saveRun(f.task,stage.run);
    assert.deepEqual(await status(),['failed','pending','done']);
    assert.equal((await f.get()).part.groups[0].webDetails[phase],'调用失败，请查看运行记录：batch');
  });

  test(section+' 重试时旧请求留档，其他分件可见',async t=>{
    const f=await fixture(t,section);
    stubHistoryReader(t);
    const manager=await managedTask(f.task);
    await f.put('groups.json',{groups:[{id:'head'},{id:'body'}]});
    await manager.seed(section,[files.groups],'step08_initial');
    for(const id of ['head','body'])await f.put('parts/'+id+'.svg',svg);
    await manager.agent(section+'/step09_outline/depth01','drawing',['head','body'].map(id=>files.parts+'/'+id+'.svg'),true,'outline',['head','body']);
    const journal=await readFile(join(f.task,'agents/agent.jsonl'));
    await applyStepAction({ section, step:'step09_outline/head',action:'retry',dir:f.dir,name:'test' });
    assert.deepEqual((await f.get()).part.groups.map(g=>g.webPhases.outline),['pending','done']);
    assert.deepEqual(await readFile(join(f.task,'agents/agent.jsonl')),journal);
  });

  test(section+' 首次分组、合并与遮挡分别受执行记录控制',async t=>{
    const f=await fixture(t,section);
    await f.start();
    const initial=await recordStep(f.task,section+'/step08_initial','running',{name:'首次分组识别'});
    assert.equal((await f.get()).part.states.initial,'running');
    await f.put('groups.json',{groups:[{id:'body',kind:'part'}]});
    await f.put('parts/body.svg',svg);
    initial.execution.state=initial.execution.units[0].state='completed'; await initial.save();
    await f.put('preview.svg',svg);
    assert.equal((await f.get()).part.states.merge,'pending');
    const merge=await recordStep(f.task,section+'/step13_merge','running');
    assert.equal((await f.get()).part.states.merge,'running');
    merge.execution.state='completed';await merge.save();
    const depth=await recordStep(f.task,section+'/step14_occlusion','running',{name:'最终遮挡层级规划'});
    assert.equal((await f.get()).part.states.occlusion,'running');
    await putFile(f.task,depth.workspace+'/candidate.svg',svg);
    await putFile(f.task,depth.request+'/result.json',{status:'completed'});
    assert.equal((await f.get()).part.states.occlusion,'available');
    depth.execution.state=depth.execution.units[0].state='completed';await depth.save();
    assert.equal((await f.get()).part.states.occlusion,'done');
  });
}

for(const branch of ['step04_standard','step04_cutout','step04_passthrough']){
  test(branch+' 只占一张标准参考卡片，参考图独立于执行结果',async t=>{
    const f=await fixture(t);
    await f.start();
    await recordStep(f.task,'part-layering/step03_subject','completed');
    const work=await recordStep(f.task,'part-layering/'+branch,'running',{name:'标准姿态'});
    assert.equal((await f.get()).part.states.standard,'running');
    await putFile(f.task,'standard.png');
    await putFile(f.task,work.request+'/result.json',{status:'completed'});
    assert.equal((await f.get()).part.states.standard,branch==='step04_passthrough'?'running':'available');
    work.execution.state=work.execution.units[0].state='completed';await work.save();
    await rm(join(f.task,'standard.png'));
    assert.equal((await f.get()).part.states.standard,'done');
    assert.equal((await f.get()).part.states.simplified,'pending');
  });
}
