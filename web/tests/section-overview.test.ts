import { facialStepPreviews, processFileList } from '../process-files.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { t, tHtml } from '../i18n.js';
import { modelSectionViews } from '../../.agents/skills/live2d-maker/shared/model-sections.ts';
import { sectionIds } from '../../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { displayStatus, sectionSteps, statusLabel, stepArtifacts, workflowSectionHasProducts, workflowView } from '../progress.js';
const { workflowSectionVisible, liveRoute, mergeStages } = workflowView(modelSectionViews, sectionIds);

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const renderer = source.slice(source.indexOf('function overviewCard('), source.indexOf('function graph('));
const lanes = source.match(/^const flowLanes = .*$/m)![0];
const observed = source.slice(source.indexOf('function observedDisplayStatus('), source.indexOf('function rasterItems('));
function render(statuses: string[], files: string[] = [], running = false, locked = false, sections?: unknown[], kritaInUse?: number) {
  return runInNewContext(lanes + '\n' + observed + renderer + '\nprojectPage();', {
    document: { documentElement: { lang: 'zh-CN' } },
    visibleStage: (index: number) => index < statuses.length,
    stages: statuses.map((status, i) => ({ name: '管线 ' + i, id: i === 6 ? 'nine-axis' : 'section-' + i, status })),
    state: { name: 'case', stage: 0 }, data: { files, runnerAlive: running, lockHeld: locked, ...(sections ? { sections } : {}), kritaInUse },
    mergeStages, stepArtifacts: {}, available: () => [], pageHeading: () => '', runNotice: () => '',
    esc: String, icon: () => '', displayStatus, statusLabel, t, tHtml,
    statusMark: (status: string) => `<i data-status="${status}"></i>`,
  }) as string;
}

test('九轴与其他管线共用总览卡片，编号、状态与预览入口一致', () => {
  const html = render(Array(7).fill('done'));
  const card = (index: number) => html.match(new RegExp(`data-overview="${index}"[\\s\\S]*?</article>`))![0];
  assert.match(card(6), /class="node-number">07<\/span>/);
  assert.doesNotMatch(card(6), /data-head-preview|<canvas|overview-progress|overview-step-list|data-nine-step/);
  assert.equal(card(6).replace(/\d+/g, '#'), card(1).replace(/\d+/g, '#'));
});

test('九轴预览定位到真实步骤，并把唯一缩略头带入视野', () => {
  const defaults = source.slice(source.indexOf('function defaultStep('), source.indexOf('if (Number.isInteger(requestedStage)'));
  for (const steps of [sectionSteps[6] ]) {
    assert.equal(runInNewContext(defaults + '\ndefaultStep(6);', { sectionSteps: [...sectionSteps.slice(0, 6), steps] }), steps[0].id);
  }
  const focus = source.slice(source.indexOf('function focusPreviewStep('), source.indexOf('function updateViewURL('));
  const viewport = { scrollLeft: 0, scrollTop: 0, getBoundingClientRect: () => ({ left: 10 }) };
  const queries: string[] = [], state = { stage: 6, selectedStep: 'step01_video', canvasLeft: 0, canvasTop: 0 };
  runInNewContext(focus + '\nfocusPreviewStep();', { state, rigPanels:{6:{name:'head'}}, laneScrollTop: () => 0, document: {
    querySelector(selector: string) { queries.push(selector); return selector === '.flow-scroll' ? viewport : selector === '[data-head-preview]' ? { getBoundingClientRect: () => ({ left: 400 }) } : null; },
  } });
  assert.equal(viewport.scrollLeft, 378);
  assert.deepEqual(queries, ['.flow-scroll', '[data-head-preview]']);
});

test('连线标签读取调度保存的 live 值，并区分显式范围和独立九轴', () => {
  const component = source.slice(source.indexOf('function modelConnection('), source.indexOf('function connectFlow('));
  const stages = liveRoute.map(id => ({id, name: id}));
  const observe = (run: unknown, from?: string, to?: string) =>
    runInNewContext(component + '\nmodelConnection(run,from,to);', { t, run, from, to, stages, liveRoute });
  const live = { from: 'part-layering', to: 'default-motion', live: true };
  const whole = observe(live);
  for (let i = 1; i < liveRoute.length; i++) {
    assert.equal(observe(live, liveRoute[i - 1], liveRoute[i]).serial, true);
  }
  assert.equal(observe({ ...live, to: 'body-nine-axis' }, 'body-nine-axis', 'facial-rig').serial, false);
  assert.equal(whole.enabled, true); assert.equal(whole.serial, true);
  const explicit = observe({ from: 'shadow', to: 'nine-axis', live: false });
  assert.equal(explicit.enabled, false); assert.equal(explicit.serial, true);
  assert.ok(explicit.detail && explicit.label);
  const narrow = observe({ from: 'part-layering', to: 'shadow', live: true });
  assert.equal(narrow.enabled, true); assert.equal(narrow.serial, false);
  const independent = observe({ from: 'nine-axis', to: 'nine-axis' });
  assert.equal(independent.enabled, false); assert.equal(independent.serial, false);
  assert.notEqual(independent.label, explicit.label);
  assert.equal(observe(undefined).serial, false);
});

test('执行面板逐管线展示真实状态，完成与失败不再显示为未运行', () => {
  const html = render(['done', 'running', 'available', 'pending', 'failed']);
  for (const [i, status] of ['done', 'running', 'available', 'pending', 'failed'].entries()) {
    const card = html.match(new RegExp(`data-overview="${i}"[\\s\\S]*?</article>`))![0];
    assert.ok(card.includes(`class="execution-state ${status}"`), card);
  }
});

test('失败的管线卡片在概览上直接给出失败原因', () => {
  const html = render(['done', 'failed'], [], false, false, [{ status: 'done' }, { status: 'failed', summary: 'ENAMETOOLONG\nstack' }]);
  const card = (i: number) => html.match(new RegExp(`data-overview="${i}"[\\s\\S]*?</article>`))![0];
  assert.match(card(1), /class="overview-reason status-error"[^>]*>ENAMETOOLONG\nstack<\/p>/);
  assert.doesNotMatch(card(0), /overview-reason/);
});

test('section 占用或排队等 Krita 时，在原有执行状态旁加标识', () => {
  const running = { state: 'running', since: '2026-10-27T08:00:00.000Z', limit: 3, pid: 4242, version: '5.3.4', startedAt: '2026-10-27T08:00:00.000Z' };
  const reserved = { state: 'reserved', since: '2026-10-27T08:00:00.000Z', limit: 3 };
  const waiting = { state: 'waiting', since: '2026-10-27T08:00:00.000Z', limit: 3 };
  const html = render(['running', 'running', 'running', 'pending'], [], true, true,
    [{ krita: running }, { krita: reserved }, { krita: waiting }, { krita: null }], 3);
  const card = (i: number) => html.match(new RegExp(`data-overview="${i}"[\\s\\S]*?</article>`))![0];
  assert.match(card(0), /krita-badge running[^>]*pid 4242[^>]*>[^<]*<small>3\/3<\/small>/);
  assert.match(card(1), /krita-badge reserved/);
  assert.match(card(2), /krita-badge waiting[^>]*>[^<]*<small>3\/3<\/small>/);
  // The badge sits beside the section's own state, which stays as it is.
  for (const i of [0, 1, 2]) assert.match(card(i), /execution-state running/);
  assert.doesNotMatch(card(3), /krita-badge/);
  assert.doesNotMatch(render(['running']), /krita-badge/);
});

test('停止后的中断与待续跑状态各自保留，不能误报完成或进行中', () => {
  const html = render(['interrupted', 'unconfirmed'], ['section-0/step01/draft.kra']);
  assert.match(html, /execution-state interrupted/);
  assert.match(html, /execution-state unconfirmed/);
});

test('管线卡片只保留预览，运行统一由标题栏的继续 / 恢复 / 重试负责', () => {
  const html = render(['done', 'failed'], [], true, true);
  assert.doesNotMatch(html, /data-run-stage/);
  assert.equal((html.match(/data-stage="\d+"/g) ?? []).length, 4, 'title and preview keep opening the detailed section');
});

test('九轴卡片只列交付，头发与头饰保留画稿文件，身体转身不附带画稿', () => {
  const component = source.slice(source.indexOf('function nineAxisContent('), source.indexOf('function processArtifacts('));
  for (const [index, id] of [[6, 'step03_hair'], [6, 'step04_head-accessories'], [7, 'step01_body-x']] as const) {
    const path = 'character.kra';
    const items = runInNewContext(component + '\nmodelContent(index, step);', {
      index, step: { id, status: 'done' }, stepArtifacts,
      data: { sections: { [index]: { versions: { [id]: { [path]: 'earlier' } } } } },
      available: (items: unknown) => structuredClone(items),
      artifacts: (items: unknown) => JSON.stringify(items), processArtifacts: () => '',
    });
    const outputs = JSON.parse(items);
    assert.deepEqual(outputs.filter((item: any) => item.kind === 'image'), []);
    assert.equal(outputs.filter((item: any) => item.path === path).length, index === 6 ? 1 : 0);
    assert.ok(outputs.some((item: any) => item.path === 'deformers.json'));
  }
});

test('人物和衣服跳过的 review/repair 共用紧凑节点，明确为无需执行', () => {
  const node = source.slice(source.indexOf('function stepNode('), source.indexOf('function processArtifacts('));
  for (const index of [1, 3]) {
    const html = runInNewContext(node + `\nstepNode(${index}, step, true);`, {
      tHtml,
      step: { id: 'repair-02', title: '第 2 轮修复', status: 'skipped' },
      observedDisplayStatus: () => 'done', icon: () => '', esc: String,
    });
    assert.match(html, /skipped-node/);
  }
});

test('蒙版与贴图的过程文件分别读取各自目录，排除已展示文件', () => {
  const component = source.slice(source.indexOf('function processArtifacts('), source.indexOf('function flowCard('));
  const mask = sectionSteps[5][0], maps = sectionSteps[9][0];
  const render = (section: string, step: object, files: string[], known: typeof stepArtifacts[number]) => runInNewContext(component + '\nprocessArtifacts(0, step);', {
    tHtml, processFileList, artifact: String, stages: [{ id: section }], step, data: { files, sections: [{workspaces:{step01:'workspace/'+section+'/'+(section==='shadow'?'step01_mask':section==='normal-depth'?'step01_normal-depth':'step01')}}] }, stepArtifacts: [known],
    esc: String, artifacts: (items: { path: string; label: string }[]) => JSON.stringify(items),
  }) as string;
  const files = ['shadow/step01_mask/character-shadowed.kra', 'shadow/step01_mask/face-review.png',
    'workspace/shadow/step01_mask/001/inspection/native-case/clip-base.png', 'workspace/normal-depth/step01_normal-depth/001/draft.png',
    'shadow/agents/request/workspace/temporary.png'];
  const maskHtml = render('shadow', mask, files, stepArtifacts[5]);
  assert.match(maskHtml, /<details/);
  assert.match(maskHtml, /inspection\/native-case\/clip-base\.png/);
  assert.doesNotMatch(maskHtml, /character-shadowed|face-review|step01_normal-depth|\/agents\//);
  const mapsHtml = render('normal-depth', maps, files, stepArtifacts[9]);
  assert.match(mapsHtml, /<details/); assert.match(mapsHtml, /step01_normal-depth\/001\/draft\.png/);
  assert.doesNotMatch(mapsHtml, /shadow\/step01_mask/);
  assert.equal(render('shadow', mask, files.slice(0, 2), stepArtifacts[5]), '');
  const raster = render('raster-layering', sectionSteps[1][0], ['workspace/raster-layering/step01/001/draft.png'], stepArtifacts[1]);
  assert.match(raster, /<details/); assert.match(raster, /raster-layering\/step01\/001\/draft\.png/);
});

test('五官步骤按轮展示最新对照图，有旧预览的任务也能展示', () => {
  const root = 'workspace/facial-rig/step06_eyes/001/';
  const old = root + 'observations/initial-facial-review-aaaaaaaaaaaa.png';
  const current = root + 'observations/initial-facial-review-bbbbbbbbbbbb.png';
  const smile = root + 'observations/smile-facial-review.png';
  const draft = root + 'views/rig-edit.png';
  const mouth = 'workspace/facial-rig/step03_mouth/001/observations/initial-facial-review.png';
  const versions = { [old]: '10:1024', [current]: '20:512', [draft]: '30:512' };
  const previews = facialStepPreviews([draft, smile, old, mouth, current], 'step06_eyes', versions);
  assert.deepEqual(previews.map(item => item.path), [current, smile]);
  assert.deepEqual(facialStepPreviews([mouth, draft], 'step06_eyes', versions).map(item => item.path), [draft]);
  assert.deepEqual(facialStepPreviews([mouth, root + 'other/internal.png'], 'step06_eyes'), []);
});

test('任务的执行范围与可选贴图决定总览和画布的阶段可见性', () => {
  const ids = ['shadow', 'normal-depth', 'nine-axis', 'body-nine-axis'];
  const visible = (run: Parameters<typeof workflowSectionVisible>[1], files: string[] = []) =>
    ids.filter(id => workflowSectionVisible(id, run, workflowSectionHasProducts(id, new Set(files))));
  const base = { from: 'part-layering', to: 'shadow' };
  const head = 'forms/head-xy.json';
  const body = 'forms/bodyX.json';
  const maps = 'lighting/normal.png';
  assert.deepEqual(visible(base), ['shadow']);
  assert.deepEqual(visible({ ...base, live: false }, [head, body, maps]), ids);
  assert.deepEqual(visible(base, ['nine-axis/step07_jaw-line/.completed', 'nine-axis/step07_jaw-line/report.md',
    'body-nine-axis/step01_body-x/workspace/draft.png']), ['shadow']);
  assert.equal(workflowSectionHasProducts('nine-axis', new Set([head]), { [head]: '1:0' }), false);
  assert.deepEqual(visible({ ...base, normalDepth: true }), ['shadow', 'normal-depth']);
  assert.deepEqual(visible({ ...base, live: true }), ['shadow']);
  const selected = (from: string, to: string) => ['normal-depth', ...liveRoute].filter(id =>
    workflowSectionVisible(id, { from, to, normalDepth: true }, false));
  assert.deepEqual(selected('part-layering', 'default-motion'), ['normal-depth', ...liveRoute]);
  assert.deepEqual(selected('body-nine-axis', 'facial-rig'), ['body-nine-axis', 'facial-rig']);
  assert.deepEqual(visible({ ...base, live: true, to: 'nine-axis' }), ['shadow', 'nine-axis']);
  assert.deepEqual(visible({ from: 'nine-axis', to: 'nine-axis' }), ['shadow', 'nine-axis']);
  assert.deepEqual(visible({ from: 'normal-depth', to: 'normal-depth' }), ['shadow', 'normal-depth']);
  assert.deepEqual(visible(undefined, [maps, head, body]), ids);
});

test('衣服栏目仅在自动模式实际需要拆衣时显示', () => {
  const route = { from: 'part-layering', to: 'shadow' };
  for (const id of ['clothing-part-layering', 'clothing-raster-layering']) {
    assert.equal(workflowSectionVisible(id, { ...route, clothingMode: 'auto' }, false), false);
    assert.equal(workflowSectionVisible(id, { ...route, clothingMode: 'auto' }, true), true);
    assert.equal(workflowSectionVisible(id, { ...route, clothingMode: 'off' }, true), false);
  }
  assert.equal(workflowSectionVisible('character-assembly', { ...route, clothingMode: 'off' }, false), true);
});
