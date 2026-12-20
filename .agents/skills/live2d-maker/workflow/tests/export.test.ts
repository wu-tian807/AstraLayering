import { linkDirectory, linkFile } from '../../shared/tests/link-fixture.ts';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { completeRun, exportCompletedRun, exportFiles } from '../export.ts';
import { parseExportArguments } from '../export-run.ts';
import { configureRun, acquireTaskLock } from '../state.ts';
import { exportFixture } from './export-fixture.ts';
import { steps } from '../executions.ts';
import { nineAxisSteps, headPhysicsStep } from '../../shared/nine-axis.ts';
import { runsDirectory } from '../../shared/paths.ts';

test('CLI arguments follow --name/--dir and provide directory/ZIP output without starting models', () => {
  assert.equal(parseExportArguments(['--name', 'case'])?.output, resolve(runsDirectory, '../demos/case'));
  const custom = resolve(runsDirectory, '../custom/runs');
  assert.equal(parseExportArguments(['--name', 'case', '--dir', custom])?.output, resolve(custom, '../demos/case'));
  assert.equal(parseExportArguments(['--name', 'case', '--output', 'case.zip'])?.output, resolve('case.zip'));
  assert.equal(parseExportArguments(['--help']), undefined);
  assert.throws(() => parseExportArguments(['--name', '../escape']), Error);
  assert.throws(() => parseExportArguments([]), Error);
  assert.throws(() => parseExportArguments(['--name', 'case', '--model', 'anything']), Error);
});

test('directory and ZIP exports contain only completed artifacts and portable facts', async t => {
  const f = await exportFixture(t);
  const output = join(f.base, 'archive', f.name);
  const exportTo = (path: string) => exportCompletedRun({ name: f.name, dir: f.dir, output: path });
  await exportTo(output);
  const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.ok(completeRun(run));
  assert.equal(run.archive, true);
  assert.deepEqual(run.completedSteps, Object.keys(f.run.executions!).sort());
  assert.equal(run.standard, true);
  for (const key of ['executions', 'delivered', 'krita', 'runner']) assert.ok(!(key in run));
  assert.ok(!JSON.stringify(run).includes(f.base));
  await assert.rejects(configureRun({ name: f.name }, output), /交付包/);
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  const paths = Object.keys(manifest.files);
  for (const path of ['run.json', 'character.kra', 'character.png', 'clothing.kra', 'base-character.kra',
    'groups.json', 'clothing-groups.json', 'parts/character/rear.svg', 'parts/clothing/front.svg',
    'occlusion.svg', 'clothing-occlusion.svg', 'shadows.json']) assert.ok(paths.includes(path), path);
  assert.equal(paths.some(path => /^(\.git|input|agents|workspace|orphan|workflow|shadow\/|part-layering)/.test(path)), false);
  assert.equal(manifest.files['character.kra'].sha256, f.artHash);
  assert.deepEqual(await readFile(join(output, 'character.png')), f.png);
  const zip = output + '.zip';
  await exportTo(zip);
  const content = unzipSync(await readFile(zip));
  for (const path of paths) {
    const bytes = content[f.name + '/' + path];
    assert.equal(bytes.length, manifest.files[path].bytes, path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[path].sha256, path);
  }
  assert.equal(Object.keys(content).length, paths.length + 1);
  // Older v2 archives carried an extra per-step index. Only the manifest
  // determines the files included when exporting them again.
  const { completedSteps, ...metadata } = run;
  const legacy = { ...metadata, delivered: { 'shadow/step01_mask': ['character.kra', 'character.png', 'shadows.json'] } };
  const { entries } = await exportFiles(output, legacy);
  assert.deepEqual([...entries.keys()].sort(), [...paths].sort());
  const portable = JSON.parse(entries.get('run.json')!.bytes!.toString());
  assert.deepEqual(portable, { ...metadata, completedSteps: ['shadow/step01_mask'] });
  const copy = join(f.base, 'reexport');
  await exportCompletedRun({ name: f.name, dir: join(f.base, 'archive'), output: copy });
  assert.deepEqual(await readFile(join(copy, 'character.kra')), f.kra);
  assert.deepEqual(JSON.parse(await readFile(join(copy, 'run.json'), 'utf8')).completedSteps, completedSteps);
});

test('只读交付按 HEAD 选取文件，不依赖步骤展示记录', async t => {
  const f = await exportFixture(t), output = join(f.base, 'head-export');
  const key = 'shadow/step01_mask';
  await rm(join(f.root, 'agents', 'progress', f.manager.state.executions![key] + '.json'));
  await f.put('shadows.json', 'draft');
  const result = await exportCompletedRun({ name: f.name, dir: f.dir, output });
  assert.deepEqual(result.warnings, []);
  const { completedSteps } = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.ok(!completedSteps.includes(key));
  assert.ok(completedSteps.includes('character-assembly/step01'));
  assert.deepEqual(JSON.parse(await readFile(join(output, 'shadows.json'), 'utf8')), { version: 2, shadows: [] });
  assert.equal(await readFile(join(f.root, 'shadows.json'), 'utf8'), 'draft');
});

test('unfinished work is excluded even when it overwrites a delivered KRA', async t => {
  const f = await exportFixture(t);
  const output = join(f.base, 'export');
  await f.manager.run(async () => {
    await steps.getStore()!({ kind: 'begin', step: 'nine-axis/step02_angles', dir: 'nine-axis/step02_angles',
      outputs: ['deformers.json', 'character.kra'] });
  });
  await f.put('character.kra', 'unfinished');
  await f.put('deformers.json', '{}');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  assert.deepEqual(await readFile(join(output, 'character.kra')), f.kra);
  await assert.rejects(readFile(join(output, 'deformers.json')), { code: 'ENOENT' });
  const { completedSteps } = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.ok(!completedSteps.includes('nine-axis/step02_angles'));
  assert.equal(await readFile(join(f.root, 'character.kra'), 'utf8'), 'unfinished');
});

test('configured maps and completed post-shadow files follow their declarations', async t => {
  const f = await exportFixture(t), output = join(f.base, 'result');
  f.run.normalDepth = true;
  for (const path of ['lighting/normal.png', 'lighting/depth.png']) await f.put(path, f.png);
  await f.manager.seed('normal-depth', ['lighting/normal.png', 'lighting/depth.png'], 'step01_normal-depth');
  const files = ['forms/body-physics.json', 'animations/idle.motion3.json', 'expressions/smile.exp3.json'];
  for (const path of files) await f.put(path, '{}');
  await f.put('parameters.json', JSON.stringify({ version: 1, kind: 'parameters',
    parameters: [{ id: 'ParamAngleX', min: -1, default: 0, max: 1 }], bindings: [{ id: 'turn', mode: 'primary',
      source: 'body-physics', axes: [{ parameterId: 'ParamAngleX', keys: [-1, 0, 1] }], keyforms: { 0: 'l', 1: 'rest', 2: 'r' } }] }));
  await f.put('motions.json', JSON.stringify({ version: 1, kind: 'motions', motions: [{ id: 'idle', source: 'idle', role: 'idle' }] }));
  await f.put('expressions.json', JSON.stringify({ version: 1, kind: 'expressions', expressions: [{ id: 'smile', source: 'smile' }] }));
  const extras = ['parts/character/orphan.svg', 'parts/character/rear.png', 'debug.json', 'frames/views.json',
    'videos/left.mp4', 'face-review.png', 'motion-plan.json', 'forms/old.json', 'animations/old.motion3.json', 'expressions/old.exp3.json'];
  for (const path of extras) await f.put(path, 'unused');
  await f.manager.seed('body-nine-axis', [...files, ...extras, 'parameters.json', 'motions.json', 'expressions.json'], 'step06_body-physics');
  await f.put('parameters.json', 'uncommitted draft');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  for (const path of files) assert.equal(await readFile(join(output, path), 'utf8'), '{}');
  for (const path of extras) await assert.rejects(readFile(join(output, path)), { code: 'ENOENT' });
  for (const name of ['normal', 'depth']) assert.deepEqual(await readFile(join(output, 'lighting', name + '.png')), f.png);
  const run = JSON.parse(await readFile(join(output, 'run.json'), 'utf8'));
  assert.ok(run.normalDepth);
  assert.equal(run.to, 'shadow');
});

test('live export requires completed physics and the selected route, including on a narrow rerun', async t => {
  const f = await exportFixture(t), output = join(f.base, 'live');
  f.run.from = f.run.to = 'nine-axis';
  f.run.sections['nine-axis']!.status = 'running';
  await f.manager.persist();
  const publish = () => exportCompletedRun({ name: f.name, dir: f.dir, output });
  await assert.rejects(publish(), /九轴/);
  f.run.sections['nine-axis']!.status = 'completed';
  await f.manager.persist();
  await f.put('physics.json', '{}');
  await assert.rejects(publish(), /物理模型/);
  await f.manager.seed('nine-axis', ['physics.json'], 'step06_head-physics');
  await f.manager.seed('nine-axis', ['character.kra', 'shadows.json'], 'step07_jaw-line');
  await publish();
  assert.equal(await readFile(join(output, 'physics.json'), 'utf8'), '{}');
});

test('全流程导出要求正式提交面捕、表情和动画，保留清单引用的文件', async t => {
  const f = await exportFixture(t), output = join(f.base, 'live-model');
  f.run.to = 'default-motion';
  f.run.live = true;
  const publish = () => exportCompletedRun({ name: f.name, dir: f.dir, output });
  await f.put('physics.json', '{}');
  await f.manager.seed('nine-axis', ['physics.json'], 'step06_head-physics');
  await assert.rejects(publish(), /vtube.json/);
  await f.put('vtube.json', '{}');
  await f.manager.seed('body-nine-axis', ['vtube.json'], 'step08_body-vtube');
  await assert.rejects(publish(), /expressions.json/);
  await f.put('expressions.json', JSON.stringify({ version: 1, kind: 'expressions', expressions: [{ id: 'smile', source: 'smile' }] }));
  await f.put('expressions/smile.exp3.json', '{}');
  await f.manager.seed('facial-rig', ['expressions.json', 'expressions/smile.exp3.json'], 'step09_expressions');
  await f.put('motions.json', JSON.stringify({ version: 1, kind: 'motions', motions: [{ id: 'idle', source: 'idle', role: 'idle' }] }));
  await assert.rejects(publish(), /motions.json/);
  await f.put('animations/idle.motion3.json', '{}');
  await f.manager.seed('default-motion', ['motions.json', 'animations/idle.motion3.json'], 'step02_active-idle');
  await publish();
  for (const file of ['vtube.json', 'expressions/smile.exp3.json', 'animations/idle.motion3.json']) {
    assert.equal(await readFile(join(output, file), 'utf8'), '{}');
  }
  assert.ok(completeRun(JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))));
});

test('单独重做模型后须完成全部头部步骤才能导出，导出不改写任务状态', async t => {
  const f = await exportFixture(t), output = join(f.base, 'ready');
  f.run.status = 'ready';
  f.run.from = 'character-assembly';
  f.run.to = 'nine-axis';
  delete f.run.sections['nine-axis'];
  const publish = () => exportCompletedRun({ name: f.name, dir: f.dir, output });
  await f.put('physics.json', '{}');
  for (const id of nineAxisSteps) {
    if (id === headPhysicsStep) await assert.rejects(publish(), /九轴/);
    await f.manager.seed('nine-axis', id === headPhysicsStep ? ['physics.json'] : [], id);
  }
  const original = await readFile(join(f.root, 'run.json'));
  await publish();
  assert.deepEqual(await readFile(join(f.root, 'run.json')), original);
  assert.ok(completeRun(JSON.parse(await readFile(join(output, 'run.json'), 'utf8'))));
});

test('locks, incomplete tasks, broken records and embedded destinations leave no partial output', async t => {
  const f = await exportFixture(t), output = join(f.base, 'result');
  const publish = (target = output) => exportCompletedRun({ name: f.name, dir: f.dir, output: target });
  const release = await acquireTaskLock(f.root);
  try { await assert.rejects(publish(), /占用/); } finally { await release(); }
  await assert.rejects(publish(join(f.root, 'nested')), /覆盖/);
  await assert.rejects(publish(f.base), /覆盖/);
  f.run.status = 'failed';
  await f.manager.persist();
  await assert.rejects(publish(), /完成/);
  f.run.status = 'completed';
  await f.manager.persist();
  // The run document carries the completion contract. Step cards are optional.
  await f.put('run.json', '{');
  await assert.rejects(publish(), SyntaxError);
  assert.deepEqual(await readdir(f.base), ['runs']);
});

test('an aliased runs directory is portable but links inside delivered files are rejected', async t => {
  const f = await exportFixture(t), link = join(f.base, 'linked-runs');
  await linkDirectory(f.dir, link);
  const publish = (name: string) => exportCompletedRun({ name: f.name, dir: link, output: join(f.base, name) });
  await assert.rejects(publish('linked-runs/case/nested'), /覆盖/);
  await publish('ok');
  assert.deepEqual(await readFile(join(f.base, 'ok/character.kra')), f.kra);
  await rm(join(f.root, 'character.kra'));
  if (!await linkFile(t, join(f.base, 'ok/character.kra'), join(f.root, 'character.kra'))) return;
  await assert.rejects(publish('bad'), /符号链接/);
});
