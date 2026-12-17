import { managedTask } from '../../shared/tests/managed-task.ts';
import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { configureRun, saveRun } from '../state.ts';
import { preflightTaskInputs } from '../preflight-inputs.ts';
import { main } from '../run.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';

async function fixture(t: any) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'astra-preflight-'))), task = join(dir, 'case');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const step = join(task, 'part-layering/step13_merge'), output = join(task, 'part-layering/preview.svg');
  await mkdir(step, { recursive: true }); await writeFile(join(step, '.running'), ''); await writeFile(output, 'existing output');
  const options = { name: 'case', dir, from: 'part-layering' as const, to: 'part-layering' as const, standard: false };
  await saveRun(task, await configureRun(options, task));
  return { dir, task, step, output, options };
}

test('CLI retry refuses invalid knowledge before deleting its existing output', async t => {
  const f = await fixture(t), record = await readFile(join(f.task, 'run.json'));
  await assert.rejects(main(['--name', 'case', '--dir', f.dir, '--retry', '--knowledge', join(f.dir, 'missing')]), Error);
  assert.equal(await readFile(f.output, 'utf8'), 'existing output');
  assert.equal(await readFile(join(f.step, '.running'), 'utf8'), '');
  assert.deepEqual(await readFile(join(f.task, 'run.json')), record);
  await readFile(join(f.task, 'workflow.log'), 'utf8');
});

test('only a route generating turn videos needs video credentials, and refusal leaves a new name free', async t => {
  const f = await fixture(t), environment = loadWorkflowEnvironment({});
  await preflightTaskInputs(f.options, environment);
  await assert.rejects(preflightTaskInputs({ ...f.options, to: 'nine-axis' }, environment), /video_base_url、video_api_key/);
  await preflightTaskInputs({ ...f.options, to: 'nine-axis' }, environment, { video: false });
  const fresh = { ...f.options, name: 'fresh', to: 'nine-axis' as const };
  await assert.rejects(preflightTaskInputs(fresh, environment), /video_api_key/);
  await assert.rejects(access(join(f.dir, 'fresh')), { code: 'ENOENT' });
});

test('preflight follows MP4 reuse and distinguishes a targeted retry from recovery of other steps', async t => {
  const f = await fixture(t), folder = join(f.task, 'videos');
  const options = { name: f.options.name, dir: f.dir, from: 'nine-axis' as const, to: 'nine-axis' as const };
  const environment = loadWorkflowEnvironment({ video_api_key: 'private-fixture' });
  await mkdir(folder, { recursive: true });
  const manager = await managedTask(f.task);
  const key = 'nine-axis/step01_video';
  const files = ['crop.json', 'videos.json', 'upper-body.png', 'left.mp4', 'up.mp4', 'down.mp4'].map(name => 'videos/' + name);
  await manager.agent(key, 'video', files, false);
  for (const file of ['crop.json', 'upper-body.png', 'left.mp4', 'up.mp4', 'videos.json', 'down.job.json']) {
    await writeFile(join(folder, file), 'fixture');
  }
  for (const empty of [false, true]) {
    if (empty) await writeFile(join(folder, 'down.mp4'), '');
    await assert.rejects(preflightTaskInputs(options, environment), /video_base_url/);
  }
  assert.doesNotMatch(await readFile(join(f.task, 'workflow.log'), 'utf8'), /private-fixture|video_api_key/);
  await writeFile(join(folder, 'down.mp4'), 'saved');
  await preflightTaskInputs(options, environment);
  await assert.rejects(preflightTaskInputs(options, environment, { retryVideo: 'task' }), /video_base_url/);
  await manager.agent(key, 'video', files);
  await preflightTaskInputs(options, environment, { retryVideo: 'task' });
  await assert.rejects(preflightTaskInputs(options, environment, { retryVideo: 'step' }), /video_base_url/);
  await rm(join(folder, 'crop.json'));
  await preflightTaskInputs(options, environment);
  await assert.rejects(preflightTaskInputs(options, environment, { retryVideo: 'task' }), /video_base_url/);
  assert.equal(await readFile(join(folder, 'down.mp4'), 'utf8'), 'saved');
});

test('workflow preflight resolves saved task knowledge before recovery can mutate files', async t => {
  const f = await fixture(t);
  const knowledge = join(f.dir, 'missing');
  await saveRun(f.task, await configureRun({ ...f.options, knowledge }, f.task));
  await assert.rejects(preflightTaskInputs({ name: 'case', dir: f.dir }), /missing/);
  assert.equal(await readFile(f.output, 'utf8'), 'existing output');
  assert.equal(await readFile(join(f.step, '.running'), 'utf8'), '');
});
