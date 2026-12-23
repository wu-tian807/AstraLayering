import { t as translate, tHtml } from '../i18n.js';
import { recordStep } from './execution-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { zipSync } from 'fflate';
import sharp from 'sharp';
import { KRAPreviews } from '../kra-preview.ts';
import { startWorkbench } from './workbench-server.ts';
import { snapshot } from '../snapshot.ts';
import { sectionSteps } from '../progress.js';

test('当前画稿仅取三个根目录文件，不跟随步骤提交或工作区草稿', async () => {
  const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const helpers = source.slice(source.indexOf('const currentArtwork ='), source.indexOf('async function post('));
  const renderer = source.slice(source.indexOf('function kraPreviewPanel('), source.indexOf('function subjectPanel('));
  const ids = ['raster-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'facial-rig', 'normal-depth'];
  const files = ['base-character.kra', 'clothing.kra', 'character.kra'];
  const context = {
    stages: ids.map(id => ({ id })), esc: String, icon: () => '', defaultStep: () => 'step01',
    data: { sections: ids.map(() => ({ versions: { step01: { 'character.kra': 'previous' } } })) },
    artifacts: (items: {path:string}[]) => items[0].path,
  };
  const run = (expr: string) => runInNewContext(helpers + renderer + '\n' + expr, { t: translate, tHtml, ...context });
  for (const [index, id] of ids.entries()) {
    const html = run('kraPreviewPanel(' + index + ')');
    if (index < 3) assert.ok(html.includes(files[index]), id);
    else assert.equal(html, '', id);
  }
  assert.equal(run("assetVersion({path:'character.kra',sharedPreview:true},2,'step01')"), undefined);
  assert.equal(run("assetVersion({path:'character.kra'},2,'step01')"), 'previous');
});

test('人物与衣服的复核属于 step01 的内部轮次，step02 只有边缘精修', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'raster-plan-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { sections } = await snapshot(root, 'case', tmpdir());
  for (const [index, id] of [[1, 'raster-layering'], [3, 'clothing-raster-layering']] as const) {
    const plans = sections.find(section => section.id === id)!.unitPlans;
    assert.equal(plans.step01.kind, 'review');
    assert.deepEqual(plans.step01.rounds.map(row => row.id), ['draw', 'review-01', 'repair-01', 'review-02', 'repair-02']);
    assert.deepEqual(plans.step01.rounds.filter(row => !row.conditional).map(row => row.id), ['draw', 'review-01']);
    assert.equal(plans.step02, undefined);
    assert.ok(sectionSteps[index].every(step => !step.children.length));
  }
});

test('工作区的 KRA 作为中间文件独立预览，重写后刷新', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kra-workbench-'))), task = join(base, 'case'), step = join(task, 'workspace/raster-layering/step02/001');
  await recordStep(task, 'raster-layering/step02', 'running', {name:'draw'});
  await mkdir(step, { recursive: true });
  t.after(() => rm(base, { recursive: true, force: true }));
  const png = async (color: string) => sharp({ create: { width: 16, height: 20, channels: 4, background: color } }).png().toBuffer();
  const old = await png('#ff0000'), current = await png('#00ff00');
  const main = join(task, 'character.kra'), draft = join(step, 'working.kra');
  await writeFile(main, zipSync({ 'mergedimage.png': old })); await utimes(main, 1, 1);
  await writeFile(draft, zipSync({ 'mergedimage.png': current, 'huge-unused-entry': new Uint8Array(1024) }));
  await writeFile(join(step, 'old-export.png'), old);
  const before = await readFile(draft), value = await snapshot(task, 'case', base);
  const path = 'workspace/raster-layering/step02/001/working.kra';
  assert.ok(value.fileVersions[path]);
  const { url: origin } = await startWorkbench(t, { defaultDir: base, settingsPath: join(base, 'settings.json') });
  const url = `${origin}/artifact?` + new URLSearchParams({ name: 'case', dir: base,
    path, preview: 'kra' });
  const first = await fetch(url);
  assert.equal(first.status, 200); assert.equal(first.headers.get('content-type'), 'image/png');
  assert.deepEqual(await sharp(Buffer.from(await first.arrayBuffer())).raw().toBuffer(), await sharp(current).raw().toBuffer());
  assert.deepEqual(await readFile(draft), before);
  await writeFile(draft, zipSync({ 'mergedimage.png': old }));
  const changed = await fetch(url);
  assert.deepEqual(await sharp(Buffer.from(await changed.arrayBuffer())).raw().toBuffer(), await sharp(old).raw().toBuffer());
  const after = await snapshot(task, 'case', base);
  assert.notEqual(after.fileVersions[path], value.fileVersions[path]);
});

test('损坏或缺少合成图的 KRA 明确报错，不伪装为其他图片', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kra-preview-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const file = join(base, 'draft.kra'), previews = new KRAPreviews();
  await writeFile(file, zipSync({ 'preview.png': new Uint8Array(0) }));
  await assert.rejects(previews.get(file, 'first'), Error);
  await writeFile(file, 'incomplete zip');
  await assert.rejects(previews.get(file, 'second'));
});

test('KRA 略缩图按实际透明内容适配，完整预览保留画布和半透明像素', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kra-content-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const file = join(base, 'clothing.kra'), previews = new KRAPreviews();
  const patch = await sharp({ create: { width: 20, height: 40, channels: 4, background: { r: 255, g: 0, b: 0, alpha: .2 } } }).png().toBuffer();
  const projection = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: patch, left: 80, top: 140 }]).png().toBuffer();
  await writeFile(file, zipSync({ 'mergedimage.png': projection }));
  const full = await previews.get(file, '1'), thumbnail = await previews.get(file, '1', true);
  assert.deepEqual(await sharp(full).raw().toBuffer(), await sharp(projection).raw().toBuffer());
  const info = await sharp(thumbnail).metadata();
  assert.ok(info.height! > info.width! * 1.8);
  const { data, info: raw } = await sharp(thumbnail).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[(Math.floor(raw.height / 2) * raw.width + Math.floor(raw.width / 2)) * raw.channels + 3] < 255);
});
