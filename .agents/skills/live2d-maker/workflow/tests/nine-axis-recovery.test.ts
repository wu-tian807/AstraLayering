import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readStep } from '../../shared/step-chain.ts';
import { sessionPath } from '../../shared/agents/step-session.ts';
import { missingDeliveries, stepDeliveries } from '../../shared/step-deliveries.ts';
import { headHairStep, headMouseMappingStep, nineAxisAngleRounds, nineAxisSteps, nineAxisBranchSteps } from '../../shared/nine-axis.ts';
import { applyStepAction, applyTaskAction, listSteps, validStepId } from '../step-actions.ts';
import { sections } from '../sections.ts';

async function put(path: string, text = path) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}
async function snapshot(directory: string) {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[relative(directory, path)] = (await readFile(path)).toString('base64');
    }
  }
  return files;
}
const absent = (path: string) => assert.rejects(readFile(path), { code: 'ENOENT' });
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'nine-axis-recovery-')), task = join(dir, 'case'), root = join(task, 'nine-axis');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(root, { recursive: true });
  const act = (step: string, action: string) => applyStepAction({ name: 'case', dir, section: 'nine-axis', step, action });
  const all = (action: string) => applyTaskAction({ name: 'case', dir, section: 'nine-axis', action });
  async function deliver(id: string) {
    for (const path of await stepDeliveries(root, 'nine-axis', id)) {
      if (!path.startsWith(join(root, id) + sep)) continue;
      await put(path, path.endsWith('deformers.json') ? JSON.stringify({ parts: [{ texture: 'layers/face.png' }] }) : path);
    }
    // The document records the textures that are also required for recovery.
    for (const path of await stepDeliveries(root, 'nine-axis', id)) {
      if (path.endsWith(join('layers', 'face.png'))) await put(path, 'original PNG bytes');
    }
    await put(join(root, id, '.completed'), '');
  }
  await deliver('step03_angles/model');
  await deliver(headMouseMappingStep);
  await deliver('step01_video');
  await deliver('step05_angle-xy');
  await put(join(root, 'step05_angle-xy/face-xy.json'), 'existing XY author');
  await put(join(root, 'step05_angle-xy/layers/face.png'), 'existing XY PNG');
  const model = 'step03_angles/model';
  await put(sessionPath(root, model), JSON.stringify({ threadId: 'model-thread', harness: 'codex' }));
  await put(join(root, 'agents/attempt-model/request.json'), JSON.stringify({ outputDirectory: `nine-axis/${model}` }));
  await put(join(root, 'agents/attempt-video/request.json'), JSON.stringify({ outputDirectory: 'nine-axis/step03_angles/video' }));
  await put(join(task, 'raster-layering/step01/.running'), '');
  await put(sessionPath(join(task, 'raster-layering'), 'step01'), JSON.stringify({ threadId: 'raster-thread' }));
  return { dir, task, root, act, all, deliver };
}

test('delivery discovery works before task creation and recognizes a partial native hair snapshot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nine-axis-discovery-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'case', 'nine-axis'), hair = join(root, headHairStep);
  const deliveries = () => stepDeliveries(root, 'nine-axis', headHairStep);
  const planned = await deliveries();
  assert.ok(planned.includes(join(hair, 'hair.json')));
  assert.deepEqual(await readdir(dir), []);

  const tree = join(hair, 'deformers.json');
  await put(tree, JSON.stringify({ version: 3, kind: 'deformer-tree', deformers: [] }));
  const partial = await deliveries();
  assert.ok(partial.includes(join(hair, 'parameters.json')));
  assert.ok(!partial.includes(join(hair, 'hair.json')));
  await put(tree, '{');
  await assert.rejects(deliveries(), SyntaxError);
});

test('retired corner video receipts are preserved during workflow recovery', async t => {
  const f = await fixture(t), step = 'step03_angles/video', video = join(f.root, step);
  const pending = { version: 1, submittedAt: '2026-11-23T01:43:12.000Z', requestHash: '1'.repeat(64) };
  const confirmed = { version: 1, requestHash: '2'.repeat(64), id: 'provider-original' };
  await put(join(video, '.running'), '');
  await put(join(video, 'left-up.job.json'), JSON.stringify(pending));
  await put(join(video, 'left-down.job.json'), JSON.stringify(confirmed));
  await put(join(video, 'left-down.mp4'), 'existing video');
  const before = await snapshot(video);
  await f.all('continue');
  assert.deepEqual(await snapshot(video), before);
  await f.all('resume');
  assert.deepEqual(await snapshot(video), before);

  await assert.rejects(f.all('retry'), /没有中断或失败的步骤/);
  assert.deepEqual(await snapshot(video), before);
  assert.equal((await readStep(join(f.root, 'step03_angles/model'))).status, 'completed');
  assert.equal((await readStep(join(f.root, headMouseMappingStep))).status, 'completed');
});

test('video and frame recovery do not probe the saved Krita path', async t => {
  const f = await fixture(t);
  for (const step of ['step01_video', 'step02_frames']) {
    const options = { name: 'case', dir: f.dir, size: '1K' as const, step, krita: join(f.dir, 'missing-krita') };
    await sections['nine-axis'].checkRecovery(options, 'continue');
    await sections['nine-axis'].checkRecovery(options, 'resume');
    if (step === 'step02_frames') await sections['nine-axis'].checkRecovery(options, 'retry');
  }
  assert.equal(validStepId('nine-axis', 'step01_preparation'), false);
});

test('Step 03 exposes its model session, without executable round or retired targets', async t => {
  for (const id of [...nineAxisSteps, ...nineAxisBranchSteps]) assert.equal(validStepId('nine-axis', id), true, id);
  for (const id of ['step03_angles/model/left', 'step03_angles/model/up', 'step03_angles/model/down', 'step03_angles/model/xy',
    'step03_angles/video', 'step04_frames', 'step05_angle-xy',
    'step03_angles/model/merged', 'step03_outline', 'step06_retired-xy', '../step03_angles/model']) {
    assert.equal(validStepId('nine-axis', id), false, id);
  }
  const f = await fixture(t), steps = await listSteps(f.root, 'nine-axis');
  assert.deepEqual(steps.map(step => [step.id, step.session]), [
    ['step01_video', false], ['step03_angles', false], ['step03_angles/model', true],
    [headMouseMappingStep, false],
  ]);
  const before = await snapshot(f.root);
  await assert.rejects(f.act('step03_angles/model/up', 'retry'), Error);
  assert.deepEqual(await snapshot(f.root), before);
});

test('the parent resume clears the pending model session and preserves rounds, videos, and other sections', async t => {
  const f = await fixture(t), model = join(f.root, 'step03_angles/model');
  await f.deliver('step03_angles/video');
  await rm(join(model, '.completed'));
  await put(join(model, '.running'), '');
  await put(join(f.root, 'step03_angles/.running'), '');
  const before = await snapshot(join(f.root, 'step03_angles'));
  await f.act('step03_angles', 'continue');
  assert.deepEqual(await snapshot(join(f.root, 'step03_angles')), before);
  await f.act('step03_angles', 'resume');
  await absent(sessionPath(f.root, 'step03_angles/model'));
  assert.deepEqual(await snapshot(join(f.root, 'step03_angles')), before);
  assert.match(await readFile(sessionPath(join(f.task, 'raster-layering'), 'step01'), 'utf8'), /raster-thread/);
});

test('task retry preserves completed hair missing only an inherited table', async t => {
  const f = await fixture(t);
  await put(join(f.root, headHairStep, 'parameters.json'), '{}');
  await put(join(f.root, headMouseMappingStep, 'physics.json'), '{}');
  await f.deliver(headHairStep);
  const hair = join(f.root, headHairStep);
  await rm(join(hair, 'physics.json'));
  await put(join(f.root, headMouseMappingStep, 'motions.json'), JSON.stringify({ version: 1, kind: 'motions', motions: [] }));
  const before = await snapshot(hair);
  await f.all('retry');
  assert.deepEqual(await snapshot(hair), before);
  await f.act(headHairStep, 'retry');
  assert.equal((await readStep(hair)).status, 'absent');
});

test('retrying Step03 resets its native hair and mouse mapping and keeps the saved legacy video', async t => {
  const f = await fixture(t);
  await f.deliver('step03_angles/video');
  await put(join(f.root, headHairStep, 'parameters.json'), '{}');
  await f.deliver(headHairStep);
  await put(sessionPath(f.root, headHairStep), JSON.stringify({ threadId: 'hair-thread', harness: 'codex' }));
  await put(join(f.root, 'step03_angles/.completed'), '');
  await f.act('step03_angles', 'retry');
  assert.equal((await readStep(join(f.root, 'step03_angles/model'))).status, 'absent');
  assert.equal((await readStep(join(f.root, 'step03_angles/video'))).status, 'completed');
  assert.equal((await readStep(join(f.root, headMouseMappingStep))).status, 'absent');
  assert.equal((await readStep(join(f.root, headHairStep))).status, 'absent');
  await absent(sessionPath(f.root, headHairStep));
  assert.equal((await readStep(join(f.root, 'step03_angles'))).status, 'running');
});

test('a missing completed model delivery is recoverable without regenerating its video sibling', async t => {
  const f = await fixture(t), model = join(f.root, 'step03_angles/model'), video = join(f.root, 'step03_angles/video');
  await f.deliver('step03_angles/video');
  await put(join(f.root, 'step03_angles/.completed'), '');
  const preserved = await snapshot(video);
  await rm(join(model, 'forms/head-xy.json'));
  assert.deepEqual(await missingDeliveries(f.root, 'nine-axis', 'step03_angles/model'), [join(model, 'forms/head-xy.json')]);
  await f.all('retry');
  assert.equal((await readStep(model)).status, 'absent');
  assert.equal((await readStep(join(f.root, headMouseMappingStep))).status, 'absent');
  assert.equal((await readStep(join(f.root, 'step03_angles'))).status, 'running');
  assert.deepEqual(await snapshot(video), preserved);
  await absent(sessionPath(f.root, 'step03_angles/model'));
  await absent(join(f.root, 'agents/attempt-model/request.json'));
  assert.match(await readFile(join(f.root, 'agents/attempt-video/request.json'), 'utf8'), /step03_angles\/video/);

  const inputs = (await stepDeliveries(f.root, 'nine-axis', 'step01_video')).map(path => relative(f.root, path).replaceAll('\\', '/'));
  for (const view of nineAxisAngleRounds) assert.ok(inputs.includes(`step01_video/${view}.mp4`));
  const oldModel = await readFile(join(f.root, 'step05_angle-xy/face-xy.json'), 'utf8');
  assert.equal(oldModel, 'existing XY author');
});

test('九轴独立 CLI 无 ongoing 时 continue 可新跑，resume/retry 要求存在可恢复步骤', async t => {
  const f = await fixture(t);
  await rm(f.root, { recursive: true });
  await f.all('continue');
  await assert.rejects(f.all('resume'), Error);
  await assert.rejects(f.all('retry'), Error);
});

test('status only reports the active Step03 model session', async t => {
  const f = await fixture(t);
  await rm(join(f.root, 'step03_angles/model/.completed'));
  for (const id of ['step03_angles', 'step03_angles/model', 'step03_angles/video']) await put(join(f.root, id, '.running'), '');
  await put(join(f.task, 'run.json'), JSON.stringify({version: 1, jobs: 3, from: 'nine-axis', to: 'nine-axis',
    status: 'running', sections: { 'nine-axis': { status: 'running' } }}));
  const { taskStatus } = await import('../state.ts');
  const value = await taskStatus({ name: 'case', dir: f.dir }), section = value.sections[0];
  assert.equal(section.threadId, 'model-thread');
  assert.deepEqual(section.steps.filter(step => step.name.startsWith('step03_angles')).map(step => step.name),
    ['step03_angles', 'step03_angles/model']);
});
