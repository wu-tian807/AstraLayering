import { deliverRasterStep, isRasterReview } from './raster-delivery.ts';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { runWorkflow } from '../raster/workflow.ts';
import { section as character } from '../../raster-layering/run.ts';
import { section as clothing } from '../../clothing-raster-layering/run.ts';
import { seedUpstream } from './upstream-fixture.ts';
import { splitStructure } from './structure-fixture.ts';
import { type AgentRequest } from '../raster/agent.ts';

test('两套 raster 经受控工具新增分组及 SVG 后，中断与主动重跑保留上游修改', async t => {
  for (const section of [character, clothing]) await t.test(section.id, async t => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'structure-resume-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    const source = await seedUpstream('case', section.inputSection, root);
    const task = join(root, 'case');
    const { managedTask } = await import('./managed-task.ts');
    const { mockRaster } = await import('./raster-delivery.ts');
    const managed = await managedTask(task);
    const key = section.id + '/step01';
    const run = (agent: (request: AgentRequest) => Promise<import('../raster/agent.ts').StepResult>) => managed.run(() =>
      runWorkflow(section, { name: 'case', krita: process.execPath }, { runsDirectory: root, steps: [section.steps[0]],
        preflight: async executable => ({ executable }), agent }));
    let changed: Record<string, string> = {};
    await assert.rejects(run(async request => {
      await mockRaster(request, 'fixed-thread');
      changed = await splitStructure(source);
      throw new Error('结构保存后中断');
    }), /结构保存后中断/);
    await managed.recover(key, 'continue');
    await run(async request => {
      if (!isRasterReview(request)) assert.equal(request.threadId, 'fixed-thread');
      for (const [file, bytes] of Object.entries(changed)) assert.equal(await readFile(file, 'utf8'), bytes);
      return deliverRasterStep(request, section.steps[0]);
    });
    const execution = await managed.execution(key);
    const commit = await managed.history.find(execution.executionId, key);
    const svg = execution.outputs!.find(file => file.endsWith('/new_part.svg'))!;
    assert.equal((await managed.history.read(commit!, svg)).toString(), changed[join(task, svg)]);
  });
});
