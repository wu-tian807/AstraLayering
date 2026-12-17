import { managedTask } from './managed-task.ts';
import { deliverRasterStep, isRasterReview } from './raster-delivery.ts';
import { seedUpstream } from './upstream-fixture.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { sectionDirectory, resolveInput, taskDirectory } from '../paths.ts';
import { runWorkflow } from '../../raster-layering/run.ts';
import { steps } from '../../raster-layering/steps.ts';

test('相对输入总是从任务根解析，不受管线或启动目录影响', () => {
  assert.equal(resolveInput('sample', 'part-layering/parts'), join(taskDirectory('sample'), 'part-layering/parts'));
  const external = resolve(tmpdir(), 'external');
  assert.equal(resolveInput('sample', external), external);
  assert.equal(sectionDirectory('sample', 'raster-layering'), join(taskDirectory('sample'), 'raster-layering'));
});

test('同名任务的管线互为输入；raster 根据执行记录复用完成交付', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'shared-run-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = 'case', part = sectionDirectory(name, 'part-layering', root);
  const raster = sectionDirectory(name, 'raster-layering', root);
  const clothing = sectionDirectory(name, 'clothing-raster-layering', root);
  await seedUpstream(name, 'part-layering', root);
  await writeFile(join(root, name, 'parts/character/face.svg'), 'original part');
  await mkdir(clothing, { recursive: true });
  await writeFile(join(clothing, '.completed'), 'another section');
  const managed = await managedTask(join(root, name));
  let calls = 0;
  const deps = { runsDirectory: root, steps: [steps[0]], preflight: async (executable: string) => ({ executable }),
    agent: async (request: import('../raster/agent.ts').AgentRequest) => {
      if (!isRasterReview(request)) calls++;
      assert.equal(request.threadId, undefined);
      return deliverRasterStep(request, steps[0], `thread-${calls}`);
    } };
  await managed.run(() => runWorkflow({ name, krita: process.execPath }, deps));
  assert.equal(await readFile(join(root, name, 'parts/character/face.svg'), 'utf8'), 'original part');
  await assert.rejects(readFile(join(raster, 'step01/.completed')), { code: 'ENOENT' });
  await managed.run(() => runWorkflow({ name, krita: process.execPath }, deps));
  assert.equal(calls, 1);
  assert.equal((await managed.execution('raster-layering/step01')).state, 'completed');
  assert.equal(await readFile(join(root, name, 'parts/character/face.svg'), 'utf8'), 'original part');
  assert.equal(await readFile(join(clothing, '.completed'), 'utf8'), 'another section');
});
