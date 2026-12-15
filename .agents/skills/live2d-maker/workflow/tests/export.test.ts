import { linkDirectory, linkFile } from '../../shared/tests/link-fixture.ts';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { completeRun, exportCompletedRun } from '../export.ts';
import { parseExportArguments } from '../export-run.ts';
import { configureRun, acquireTaskLock } from '../state.ts';
import { exportFixture } from './export-fixture.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { writeHeadMouseMapping } from '../../nine-axis/mouse-mapping.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { groupStepId } from '../../shared/part/part-steps.ts';
import { stepDeliveries } from '../../shared/step-deliveries.ts';
import { headVtubeStep, headMouseMappingStep, nineAxisSteps, nineAxisLegacyCornerSteps } from '../../shared/nine-axis.ts';
import { relative } from 'node:path';

test('configured simulation publishes its maps alongside the mandatory mask in the export', async t => {
  const f = await exportFixture(t), output = join(f.base, 'lighting-result');
  const run = JSON.parse(await readFile(join(f.root, 'run.json'), 'utf8'));
  run.normalDepth = true;
  await f.put('run.json', JSON.stringify(run));
  const maps = 'normal-depth/step01_normal-depth';
  await f.put(maps + '/.completed', '');
  await f.put(maps + '/report.md', '验收通过');
  for (const name of ['normal.png', 'depth.png']) {
    await f.put(maps + '/' + name, f.png);
    await f.put('lighting/' + name, f.png);
  }
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  for (const path of ['shadow/step01_mask/character-shadowed.kra', 'lighting/normal.png', 'lighting/depth.png', maps + '/report.md']) {
    assert.ok((await readFile(join(output, path))).length, path);
  }
  assert.equal(JSON.parse(await readFile(join(output, 'run.json'), 'utf8')).normalDepth, true);
});

test('completed legacy map-only routes remain exportable and keep maps selected for future runs', async t => {
  const f = await exportFixture(t), output = join(f.base, 'legacy-lighting-result');
  await f.put('run.json', JSON.stringify({ ...f.run, normalDepth: undefined, shadowMode: 'normal-depth' }));
  await rm(join(f.root, 'shadow', 'step01_mask'), { recursive: true });
  const maps = 'shadow/step01_normal-depth';
  await f.put(maps + '/.completed', '');
  await f.put(maps + '/report.md', '验收通过');
  for (const name of ['normal.png', 'depth.png']) {
    await f.put(maps + '/' + name, f.png);
    await f.put('lighting/' + name, f.png);
  }
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  assert.deepEqual(await readFile(join(output, maps, 'normal.png')), f.png);
  assert.deepEqual(await readFile(join(output, 'lighting/depth.png')), f.png);
  await assert.rejects(readFile(join(output, 'shadow/step01_mask/character-shadowed.kra')), { code: 'ENOENT' });
  const options = { name: f.name, dir: f.dir };
  assert.equal(completeRun(await configureRun(options, f.root)), true);
  assert.equal((await configureRun(options, f.root, { execution: true })).normalDepth, true);
});

test('a narrow head-only rerun can export without waiting on a lighting stage outside its route', async t => {
  const f = await exportFixture(t);
  const run = { ...f.run, normalDepth: true,
    sections: { ...f.run.sections, 'normal-depth': { status: 'pending' as const, updatedAt: f.run.updatedAt } } };
  assert.equal(completeRun(run), false);
  assert.equal(completeRun({ ...run, from: 'nine-axis', to: 'nine-axis' }), true);
});

for (const mode of ['off', 'auto'] as const) test(`${mode} exports a finished character without clothing deliverables`, async t => {
  const f = await exportFixture(t), output = join(f.base, 'character-only');
  f.run.clothingMode = mode;
  for (const id of ['clothing-part-layering', 'clothing-raster-layering'] as const) {
    if (mode === 'off') delete f.run.sections[id];
    else f.run.sections[id] = { status: 'completed', skipped: true, updatedAt: f.run.updatedAt, summary: '没有独立服装' };
    await rm(join(f.root, id), { recursive: true });
  }
  await f.put('run.json', JSON.stringify(f.run));
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  assert.deepEqual(await readFile(join(output, 'character-assembly/step01/character-assembled.kra')), f.kra);
  const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.equal(run.clothingMode, mode);
  assert.equal(run.sections['clothing-raster-layering']?.skipped, mode === 'auto' ? true : undefined);
  assert.ok(!(await readdir(output)).some(id => id.startsWith('clothing-')));
});

test('directory/ZIP exports retain artwork and completion facts without report-only images or runtime files', async t => {
  const f = await exportFixture(t), destination = join(f.base, 'result');
  const model = 'raster-layering/step01/points.json';
  const data = { label: '发片  A\nB', points: Array.from({ length: 2048 }, (_, i) => [i + 0.25, -0.1234567890123456]) };
  const source = JSON.stringify(data, null, 2) + '\n';
  await f.put(model, source);
  const partPngs = [];
  const pngHash = createHash('sha256').update(f.png).digest('hex');
  for (const section of ['part-layering', 'clothing-part-layering']) {
    const step = join(section, groupStepId('front', 'outline'));
    await f.put(join(step, 'geometry.json'), '{obsolete');
    await f.put(join(step, 'outline.svg'), '<svg/>');
    const png = section + '/parts/front.png';
    await f.put(png, f.png);
    await f.put(join(step, 'workspace/extracted.png'), f.png);
    partPngs.push(png);
  }
  const result = await exportCompletedRun({ name: f.name, dir: f.dir, output: destination });
  assert.equal(result.warnings.length, 0);
  const manifest = JSON.parse(await readFile(join(destination, 'manifest.json'), 'utf8'));
  assert.equal(manifest.files['raster-layering/step01/character-depth.kra'].sha256, f.artHash);
  assert.deepEqual(await readFile(join(destination, 'raster-layering/step01/composite.png')), f.png);
  assert.equal(manifest.files['raster-layering/step01/report-assets/inspect/cited.png'], undefined);
  assert.doesNotMatch(await readFile(join(destination, 'raster-layering/step01/report.md'), 'utf8'), /cited\.png/);
  assert.ok(Object.keys(manifest.files).some(path => path.endsWith('/.completed')));
  assert.ok(!Object.keys(manifest.files).some(path => /workspace|agents|unused|orphan|workflow\.log|\.runtime|physics/.test(path)));
  assert.ok(!Object.keys(manifest.files).some(path => /\/(?:geometry\.json|outline\.svg)$/.test(path)));
  for (const path of partPngs) {
    assert.deepEqual(await readFile(join(destination, path)), f.png);
    assert.equal(manifest.files[path].sha256, pngHash);
    assert.ok(manifest.files[path.replace(/\.png$/, '.svg')]);
    assert.equal(manifest.files[path.replace('front.png', 'rear.png')], undefined);
  }
  // Keep the delivered review image and exclude orphaned scratch previews.
  assert.ok(manifest.files['shadow/step01_mask/face-review.png']);
  assert.ok(!Object.keys(manifest.files).some(path => path.startsWith('shadow/step01_mask/inspection/')));
  const run = JSON.parse(await readFile(join(destination, 'run.json'), 'utf8'));
  assert.equal(run.archive, undefined); assert.equal(run.krita, undefined); assert.equal(run.runner, undefined); assert.equal('dir' in run, false);
  assert.equal(JSON.stringify(run).includes(f.root), false);
  const depth = await readFile(join(destination, 'part-layering/step14_occlusion/preview.svg'), 'utf8');
  assert.match(depth, /data-depth-preview="whole-parts"/);
  assert.ok(depth.indexOf('data-group-path="front"') < depth.indexOf('data-group-path="rear"'));
  const zipPath = join(f.base, 'result.zip');
  await exportCompletedRun({ name: f.name, dir: f.dir, output: zipPath });
  const zip = unzipSync(await readFile(zipPath), { filter(file) {
    if (file.name === 'case/' + model) assert.ok(file.size < file.originalSize);
    return true;
  } });
  const compact = Buffer.from(JSON.stringify(data) + '\n');
  assert.equal(await readFile(join(f.root, model), 'utf8'), source);
  assert.deepEqual(await readFile(join(destination, model)), compact);
  assert.deepEqual(Buffer.from(zip['case/' + model]), compact);
  const digest = { bytes: compact.length, sha256: createHash('sha256').update(compact).digest('hex') };
  assert.deepEqual(manifest.files[model], digest);
  assert.deepEqual(JSON.parse(Buffer.from(zip['case/manifest.json']).toString()).files[model], digest);
  for (const [name, bytes] of Object.entries(zip)) {
    if (name.endsWith('.json')) assert.equal(Buffer.from(bytes).toString().trim().includes('\n'), false, name);
  }
  assert.deepEqual(Object.keys(zip).sort(), [...Object.keys(manifest.files), 'manifest.json'].map(path => f.name + '/' + path).sort());
  assert.deepEqual(Buffer.from(zip['case/raster-layering/step01/character-depth.kra']), f.kra);
  for (const path of partPngs) assert.deepEqual(Buffer.from(zip[`case/${path}`]), f.png);
  // Source and workspace have not been moved, rewritten or deleted.
  assert.equal((JSON.parse(await readFile(join(f.root, 'run.json'), 'utf8'))).archive, undefined);
  assert.match(await readFile(join(f.root, 'raster-layering/step01/report.md'), 'utf8'), /workspace/);
  const configured = await configureRun({ name: f.name, dir: f.base }, destination);
  assert.deepEqual(configured.sections, run.sections);
  await assert.rejects(exportCompletedRun({ name: f.name, dir: f.dir, output: zipPath }), Error);
  const svg = partPngs[0].replace(/\.png$/, '.svg');
  await rm(join(f.root, svg));
  await assert.rejects(exportCompletedRun({ name: f.name, dir: f.dir, output: join(f.base, 'invalid-result') }), /请重试.*part-layering\/parts\/front\.svg/);
});

test('records naming the task through a symlinked runs root still export task-relative', async t => {
  const f = await exportFixture(t), link = join(f.base, 'linked-runs'), destination = join(f.base, 'result');
  await linkDirectory(f.dir, link);
  const lexical = join(link, f.name), cited = 'raster-layering/step01/workspace/inspect/cited.png';
  const record = join('part-layering', groupStepId('front', 'children'), 'children.json');
  const value = JSON.parse(await readFile(join(f.root, record), 'utf8'));
  value.observations = [join(lexical, cited), join(f.root, cited), '/outside/resource.png'];
  await f.put(record, JSON.stringify(value));
  await f.put('raster-layering/step01/report.md', '结论：已完成\n![检查图](' + join(lexical, cited) + ')\n');
  await exportCompletedRun({ name: f.name, dir: link, output: destination });
  const exported = JSON.parse(await readFile(join(destination, record), 'utf8'));
  assert.deepEqual(exported.observations, [cited, cited, '/outside/resource.png']);
  const report = await readFile(join(destination, 'raster-layering/step01/report.md'), 'utf8');
  assert.doesNotMatch(report, /!\[检查图\]/);
});

test('a standalone native handoff exports its authored form and rejects broken dependencies', async t => {
  const f = await exportFixture(t);
  const model = 'nine-axis/step03_angles/model', step = 'nine-axis/' + headMouseMappingStep;
  await f.put(kraTaskPaths.characterShadowed, await readFile(contourKra));
  await saveStepSnapshot(f.root, model, { ...initialAngleSnapshot([24, 20], []),
    motions: { version: 1, kind: 'motions', motions: [{ id: 'turn', source: 'turn', role: 'idle' }] },
    animations: new Map([['turn', { Version: 3, Meta: { Duration: 1, Fps: 30, Loop: true, AreBeziersRestricted: true,
      CurveCount: 1, TotalSegmentCount: 1, TotalPointCount: 2, UserDataCount: 0, TotalUserDataSize: 0 },
      Curves: [{ Target: 'Parameter', Id: 'ParamAngleX', Segments: [0, 0, 0, 1, 10] }] }]]),
  });
  await f.put(model + '/.completed', '');
  await f.put('nine-axis/step03_angles/.completed', '');
  await writeHeadMouseMapping(join(f.root, 'nine-axis'));
  await f.put(step + '/.completed', '');
  const output = join(f.base, 'mapped');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  const snapshot = await loadStepSnapshot(output, step, []);
  assert.ok(snapshot.forms.has(model + '/forms/head-xy.json'));
  assert.ok(snapshot.animations?.has(model + '/animations/turn.motion3.json'));
  await assert.rejects(readFile(join(output, step, 'animations/turn.motion3.json')), { code: 'ENOENT' });
  assert.equal(snapshot.vtube, undefined);
  await assert.rejects(readFile(join(output, step, 'forms/head-xy.json')), { code: 'ENOENT' });
  await rm(join(f.root, model, 'forms/head-xy.json'));
  await assert.rejects(exportCompletedRun({ name: f.name, dir: f.dir, output: join(f.base, 'broken') }), /head-xy\.json/);
});

for (const legacy of [false, true]) test(`a completed ${legacy ? 'legacy' : 'current'} nine-axis route exports the original model paths`, async t => {
  const jaw = legacy ? 'step06_jaw-line' : 'step08_jaw-line';
  const f = await exportFixture(t), nine = join(f.root, 'nine-axis');
  for (const step of ['step03_angles/model', 'step03_angles/model/merged', ...['left','up','down'].map(g => 'step03_angles/model/' + g), 'step05_angle-xy', jaw]) {
    await f.put(`nine-axis/${step}/deformers.json`, JSON.stringify({ parts: [{ texture: 'layers/face.png' }] }));
  }
  const steps = legacy ? [...nineAxisSteps.slice(0, 4), 'step06_jaw-line', 'step07_hair', 'step08_head-accessories',
    'step09_head-pitch', 'step10_head-angle-xy', 'step11_head-roll', 'step12_head-physics'] : nineAxisSteps;
  for (const id of [...steps, ...nineAxisLegacyCornerSteps]) {
    if (id === headMouseMappingStep || id === headVtubeStep) continue; // Legacy models predate the native mapping snapshot.
    for (const path of await stepDeliveries(nine, 'nine-axis', id)) {
      try { await readFile(path); } catch { await f.put(relative(f.root, path), path.endsWith('.kra') ? f.kra : path.endsWith('.png') ? f.png : path.endsWith('.json') ? '{}' : 'delivery'); }
    }
    await f.put(`nine-axis/${id}/.completed`, '');
  }
  for (const file of ['character-nine-axis.kra', 'character-nine-axis.png', 'notes.md', 'jaw-check.png', 'review/left-up.png']) await f.put(`nine-axis/${jaw}/` + file, file.endsWith('.kra') ? f.kra : file.endsWith('.png') ? f.png : 'artwork note');
  const old = 'nine-axis/step02_angles/deformers.json';
  await f.put(old, 'retired delivery');
  const output = join(f.base, 'nine-result');
  await f.put('nine-axis/step01_preparation/original-full-face.png', f.png);
  await f.put('shadow/selection.json', JSON.stringify({ version: 1, mode: 'mask' }));
  await f.put('shadow/step01_normal-depth/.completed', '');
  await f.put('shadow/step01_normal-depth/normal.png', f.png);
  await f.put('shadow/step01_normal-depth/depth.png', f.png);
  await f.put('shadow/step01_normal-depth/report.md', '法线深度已完成\n');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  for (const file of ['deformers.json', 'layers/face.png', 'character-nine-axis.kra', 'character-nine-axis.png']) assert.ok(manifest.files[`nine-axis/${jaw}/${file}`], file);
  for (const file of [
    'nine-axis/step01_video/upper-body.png',
    'nine-axis/step02_frames/left.png',
    'nine-axis/step04_frames/left-up.png',
    'nine-axis/step03_angles/video/left-up.mp4',
    legacy ? 'nine-axis/step12_head-physics/physics.json' : 'nine-axis/step09_head-physics/physics.json',
    'shadow/selection.json',
    'shadow/step01_normal-depth/normal.png',
    'shadow/step01_normal-depth/depth.png',
    'shadow/step01_normal-depth/report.md',
  ]) assert.ok(manifest.files[file], file);
  for (const file of ['jaw-check.png', 'review/left-up.png']) assert.equal(manifest.files[`nine-axis/${jaw}/${file}`], undefined, file);
  assert.equal(JSON.parse(await readFile(join(output, 'run.json'), 'utf8')).to, 'nine-axis');
  assert.equal(manifest.files[old], undefined);
  assert.equal(manifest.files['nine-axis/step01_preparation/original-full-face.png'], undefined);
  assert.equal(await readFile(join(f.root, old), 'utf8'), 'retired delivery');
  await f.put(`nine-axis/${jaw}/layers/arbitrary-cast-name.png`, f.png);
  await f.put(`nine-axis/${jaw}/workspace/draft.png`, f.png);
  const second = join(f.base, 'nine-result-with-cast');
  await exportCompletedRun({ name: f.name, dir: f.dir, output: second });
  const actual = JSON.parse(await readFile(join(second, 'manifest.json'), 'utf8'));
  assert.ok(actual.files[`nine-axis/${jaw}/layers/arbitrary-cast-name.png`]);
  assert.equal(actual.files[`nine-axis/${jaw}/workspace/draft.png`], undefined);
});

test('incomplete, active, missing-delivery and missing-marker exports fail without leaving partial outputs', async t => {
  const f = await exportFixture(t), output = join(f.base, 'refused');
  const tryExport = () => exportCompletedRun({ name: f.name, dir: f.dir, output });
  const run = structuredClone(f.run); run.sections.shadow!.status = 'pending';
  await f.put('run.json', JSON.stringify(run)); await assert.rejects(tryExport(), Error);
  await f.put('run.json', JSON.stringify(f.run));
  const release = await acquireTaskLock(f.root);
  try { await assert.rejects(tryExport(), Error); } finally { await release(); }
  await rm(join(f.root, 'raster-layering/step02/.completed'));
  await assert.rejects(tryExport(), Error);
  await f.put('raster-layering/step02/.completed', '');
  await rm(join(f.root, 'shadow/step01_mask/face-review.png'));
  await assert.rejects(tryExport(), Error);
  assert.equal((await readdir(f.base)).includes('refused'), false);
  assert.equal((await readdir(f.base)).some(path => path.startsWith('.live2d-export')), false);
});

test('export leaves report evidence alone and refuses destinations inside the source', async t => {
  const f = await exportFixture(t), output = join(f.base, 'out');
  await t.test('report evidence through a file link stays out of the export', async t => {
    await f.put('raster-layering/step01/report.md', '![private](workspace/inspect/link.png)');
    if (!await linkFile(t, join(f.root, 'input/original.png'), join(f.root, 'raster-layering/step01/workspace/inspect/link.png'))) return;
    await exportCompletedRun({ name: f.name, dir: f.dir, output });
    await rm(output, { recursive: true, force: true });
  });
  // Prose is kept as text: paths in it are not resolved, so they cannot warn.
  await f.put('raster-layering/step01/report.md', `\`${'很长的说明'.repeat(60)}.png\` 与 \`input/original.png/zoom.png\``);
  const exported = await exportCompletedRun({ name: f.name, dir: f.dir, output });
  assert.deepEqual(exported.warnings, []);
  await rm(output, { recursive: true, force: true });
  await assert.rejects(exportCompletedRun({ name: f.name, dir: f.dir, output: join(f.root, 'out') }), Error);
  await assert.rejects(exportCompletedRun({ name: f.name, dir: f.dir, output: join(f.root, 'input/original.png') }), Error);
});

test('CLI arguments follow --name/--dir and provide directory/ZIP output without starting models', () => {
  assert.equal(parseExportArguments(['--name', 'case'])?.output.endsWith('case.zip'), true);
  assert.equal(parseExportArguments(['--help']), undefined);
  assert.throws(() => parseExportArguments(['--name', '../escape']), Error);
  assert.throws(() => parseExportArguments([]), Error);
  assert.throws(() => parseExportArguments(['--name', 'case', '--model', 'anything']), Error);
});

test('a completed body-nine-axis section exports Step01 through Step05 deliverables without observations or workspace files', async t => {
  const f = await exportFixture(t);
  const compact = JSON.stringify({ version: 2, kind: 'body-nine-axis', source: { document: 'shadow/step01_mask/character-shadowed.kra' }, parts: [] }) + '\n';
  await f.put('body-nine-axis/step01_preparation/.completed', '');
  await f.put('body-nine-axis/step01_preparation/deformers.json', compact);
  await f.put('body-nine-axis/step01_preparation/source.json', JSON.stringify({ version: 1, document: join(f.root, 'shadow/step01_mask/character-shadowed.kra') }));
  await f.put('body-nine-axis/step02_body-y/.completed', '');
  await f.put('body-nine-axis/step02_body-y/deformers.json', compact);
  await f.put('body-nine-axis/step02_body-y/rig.json', JSON.stringify({ version: 1, framing: 'full-body' }));
  await f.put('body-nine-axis/step02_body-y/notes.md', '已校准 Y 轴\n![检查](observations/check.png)\n');
  await f.put('body-nine-axis/step02_body-y/observations/check.png', f.png);
  await f.put('body-nine-axis/step02_body-y/workspace/draft.json', '{}');
  await f.put('body-nine-axis/step02_body-xyz/deformers.json', '{}');
  const bodyPlan = { version: 1, deformationStyle: 'upright', binding: { x: 'forward', z: 'forward' }, reason: '正装与挺拔站姿。' };
  const planStep = 'body-nine-axis/step03_body-plan';
  await f.put(planStep + '/.completed', '');
  await f.put(planStep + '/plan.json', JSON.stringify(bodyPlan));
  await f.put(planStep + '/workspace/draft.json', '{}');
  await f.put(planStep + '/observations/detail.png', f.png);
  await f.put(planStep + '/observations/metadata.json', '{}');
  const rotations = [['step04_body-x', 'x.json'], ['step05_body-z', 'z.json']] as const;
  for (const [id, state] of rotations) {
    const step = 'body-nine-axis/' + id;
    await f.put(step + '/.completed', '');
    await f.put(step + '/deformers.json', compact);
    await f.put(step + '/' + state, JSON.stringify({ version: 1, plan: bodyPlan }));
    await f.put(step + '/notes.md', '已检查。\n');
    await f.put(step + '/workspace/draft.json', '{}');
    await f.put(step + '/observations/frame.json', '{}');
  }
  const output = join(f.base, 'body-result');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  for (const path of [
    'body-nine-axis/step01_preparation/.completed',
    'body-nine-axis/step01_preparation/deformers.json',
    'body-nine-axis/step01_preparation/source.json',
    'body-nine-axis/step02_body-y/.completed',
    'body-nine-axis/step02_body-y/deformers.json',
    'body-nine-axis/step02_body-y/rig.json',
    'body-nine-axis/step02_body-y/notes.md',
    planStep + '/.completed',
    planStep + '/plan.json',
    ...rotations.flatMap(([id, state]) => ['.completed', 'deformers.json', state, 'notes.md'].map(name => 'body-nine-axis/' + id + '/' + name)),
  ]) assert.ok(manifest.files[path], path);
  assert.ok(!Object.keys(manifest.files).some(path => path.startsWith(planStep + '/workspace/') || path.startsWith(planStep + '/observations/')));
  for (const [id] of rotations) {
    const step = 'body-nine-axis/' + id;
    assert.equal(manifest.files[step + '/workspace/draft.json'], undefined);
    assert.equal(manifest.files[step + '/observations/frame.json'], undefined);
    assert.equal(manifest.files[step + '/body-progress.json'], undefined);
  }
  assert.deepEqual(JSON.parse(await readFile(join(output, planStep, 'plan.json'), 'utf8')), bodyPlan);
  assert.equal(manifest.files['body-nine-axis/step02_body-y/observations/check.png'], undefined);
  assert.equal(manifest.files['body-nine-axis/step02_body-y/workspace/draft.json'], undefined);
  assert.equal(manifest.files['body-nine-axis/step02_body-xyz/deformers.json'], undefined);
  assert.equal(await readFile(join(output, 'body-nine-axis/step02_body-y/deformers.json'), 'utf8'), compact);
  assert.equal(JSON.parse(await readFile(join(output, 'body-nine-axis/step01_preparation/source.json'), 'utf8')).document, 'shadow/step01_mask/character-shadowed.kra');
  assert.doesNotMatch(await readFile(join(output, 'body-nine-axis/step02_body-y/notes.md'), 'utf8'), /check\.png/);
});

test('a live route needs a completed nine-axis section and its final deliveries', async t => {
  const f = await exportFixture(t), output = join(f.base, 'live-result');
  const run = structuredClone(f.run);
  run.to = 'nine-axis';
  run.sections['nine-axis']!.status = 'pending';
  await f.put('run.json', JSON.stringify(run));
  const tryExport = () => exportCompletedRun({ name: f.name, dir: f.dir, output });
  await assert.rejects(tryExport(), Error);

  run.sections['nine-axis']!.status = 'completed';
  await f.put('run.json', JSON.stringify(run));
  await f.put('nine-axis/step01_video/.completed', '');
  await assert.rejects(tryExport(), /step09_head-physics\/\.completed/);
  await f.put('nine-axis/step09_head-physics/.completed', '');
  await assert.rejects(tryExport(), /step09_head-physics\/physics\.json/);
  await f.put('nine-axis/step09_head-physics/physics.json', '{}');
  await f.put('nine-axis/step09_head-physics/notes.md', 'physics');
  await f.put('nine-axis/step09_head-physics/source.json', '{}');
  await tryExport();
  assert.equal((await readdir(f.base)).includes('live-result'), true);
});

test('a static route keeps its endpoint and exports only completed optional steps', async t => {
  const f = await exportFixture(t), output = join(f.base, 'partial-motion');
  const run = structuredClone(f.run);
  delete run.sections['nine-axis'];
  await f.put('run.json', JSON.stringify(run));

  await f.put('nine-axis/step01_video/.completed', '');
  for (const step of ['nine-axis/step08_jaw-line',
    'body-nine-axis/step01_preparation', 'body-nine-axis/step02_body-y']) {
    await f.put(step + '/.completed', '');
    await f.put(step + '/deformers.json', '{}');
  }
  await f.put('nine-axis/step05_hair/.running', '');
  await f.put('nine-axis/step05_hair/deformers.json', '{}');
  await f.put('nine-axis/step05_hair/character-nine-axis.kra', f.kra);
  await f.put('body-nine-axis/step03_body-plan/plan.json', '{}');

  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  assert.ok(manifest.files['nine-axis/step08_jaw-line/deformers.json']);
  assert.ok(manifest.files['body-nine-axis/step02_body-y/deformers.json']);
  assert.ok(Object.keys(manifest.files).every(path => !path.startsWith('nine-axis/step05_hair/')
    && !path.startsWith('body-nine-axis/step03_body-plan/')));
  const archived = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.equal(archived.to, 'shadow');
});
