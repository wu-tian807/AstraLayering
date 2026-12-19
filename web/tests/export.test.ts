import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { exportFixture } from '../../.agents/skills/live2d-maker/workflow/tests/export-fixture.ts';
import { readStep } from '../../.agents/skills/live2d-maker/shared/step-chain.ts';
import { exportCompletedRun } from '../../.agents/skills/live2d-maker/workflow/export.ts';
import { startWorkbench } from './workbench-server.ts';
import { snapshot } from '../snapshot.ts';

test('exported snapshot exposes final artwork and ready sections without reconstructing step history', async t => {
  const f = await exportFixture(t), destination = join(f.base, 'archive/case');
  await exportCompletedRun({ name: f.name, dir: f.dir, output: destination });
  const after = await snapshot(destination, f.name, join(f.base, 'archive'));
  assert.deepEqual(after.errors, []); assert.equal(after.canExport, true); assert.equal(after.canStop, false);
  assert.equal(after.run?.archive, true);
  assert.equal(after.run?.delivered, undefined);
  assert.equal(after.sections.find(s => s.id === 'shadow')?.status, 'done');
  assert.equal(after.sections.find(s => s.id === 'shadow')?.states.step01, 'done');
  assert.equal(after.sections.find(s => s.id === 'part-layering')?.states.occlusion, 'done');
  assert.equal(after.sections.find(s => s.id === 'part-layering')?.states.initial, 'unrecorded');
  assert.equal(after.sections.find(s => s.id === 'raster-layering')?.states.step01, 'done');
  assert.equal(after.files.some(path => path.includes('workspace')), false);
  assert.ok(after.sections.every(section => !section.steps?.length));
  assert.ok(after.files.includes('character.kra'));
  assert.ok(after.files.includes('character.png'));
  assert.equal(after.files.some(path => path.startsWith('agents/')), false);
  assert.equal(after.sections[1].replies?.step01, undefined);
});

test('导入 .run 后只读进度来自明确记录，旧包仍能显示阶段状态', async t => {
  const f = await exportFixture(t), dir = join(f.base, '.run'), output = join(dir, f.name);
  f.run.to = 'nine-axis';
  f.run.live = true;
  for (const id of ['normal-depth', 'body-nine-axis', 'facial-rig', 'default-motion'] as const) delete f.run.sections[id];
  await f.put('physics.json', '{}');
  await f.manager.seed('nine-axis', ['physics.json'], 'step07_head-physics');
  await f.manager.seed('nine-axis', ['character.kra', 'shadows.json'], 'step08_jaw-line');
  await exportCompletedRun({ name: f.name, dir: f.dir, output });
  const file = join(output, 'run.json'), run = JSON.parse(await readFile(file, 'utf8'));
  const step = join(output, 'nine-axis', 'step07_head-physics');
  const head = async () => {
    const view = await snapshot(output, f.name, dir);
    assert.deepEqual(view.errors, []);
    const model = view.sections.find(section => section.id === 'nine-axis')!;
    assert.equal(model.status, 'done');
    assert.equal(model.states.step01_video, 'unrecorded');
    assert.equal(model.steps.length, 0);
    return model.states;
  };
  assert.equal(run.live, true);
  assert.equal((await readStep(step)).status, 'completed');
  assert.equal((await head())['step07_head-physics'], 'done');
  delete run.completedSteps;
  await writeFile(file, JSON.stringify(run));
  assert.equal((await readStep(step)).status, 'absent');
  assert.equal((await head())['step07_head-physics'], 'unrecorded');
  run.delivered = { 'nine-axis/step07_head-physics': ['physics.json'] };
  await writeFile(file, JSON.stringify(run));
  assert.equal((await head())['step07_head-physics'], 'done');
  assert.equal((await head())['step08_jaw-line'], 'unrecorded');
});

test('HTTP export downloads the shared ZIP; incomplete and stale-directory requests are refused', async t => {
  const f = await exportFixture(t);
  const { url: base } = await startWorkbench(t, { defaultDir: f.dir, settingsPath: join(f.base, 'settings.json') });
  const url = base + '/api/export?' + new URLSearchParams({ dir: f.dir, name: f.name });
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition')!, /case.zip/);
  const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
  assert.deepEqual(Buffer.from(zip['case/character.kra']), f.kra);
  assert.ok(zip['case/preview.svg']);
  assert.ok(JSON.parse(new TextDecoder().decode(zip['case/run.json'])).completedSteps.includes('shadow/step01_mask'));
  assert.equal((await fetch(base + '/api/export?' + new URLSearchParams({ dir: f.base, name: f.name }))).status, 409);
  await f.put('run.json', JSON.stringify({ ...f.run, status: 'failed' }));
  assert.equal((await fetch(url)).status, 400);
});
