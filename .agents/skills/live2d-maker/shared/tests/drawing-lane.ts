import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { runWorkflow, type WorkflowOptions } from '../raster/workflow.ts';
import type { Agent } from '../raster/agent.ts';
import { section as character } from '../../raster-layering/run.ts';
import { section as clothing } from '../../clothing-raster-layering/run.ts';
import { seedUpstream, seedReusablePart } from './upstream-fixture.ts';
import { deliverRasterStep, mockRaster } from './raster-delivery.ts';
import { managedTask } from './managed-task.ts';
import { partFiles } from '../step-paths.js';
import { stageStep } from '../part/preparation-steps.ts';
import { AgentIndex } from '../agents/assignments.ts';

export function checkDrawingLane(lane: typeof character | typeof clothing) {
  const [first, second] = lane.steps;
  const start = lane.id + '/step01', edge = lane.id + '/step02';
  const paths = partFiles(lane.inputSection);
  const doc = first.requiredFiles[0];
  async function fixture(t: TestContext) {
    const runs = await realpath(await mkdtemp(join(tmpdir(), 'drawing-')));
    t.after(() => rm(runs, { recursive: true, force: true }));
    const root = join(runs, 'sample');
    const input = await seedUpstream('sample', lane.inputSection, runs);
    const managed = await managedTask(root);
    await managed.seed(lane.inputSection, [paths.reference, paths.groups, paths.occlusion, paths.parts + '/fixture.svg']);
    const run = (agent: Agent, options?: Partial<WorkflowOptions>) => managed.run(() => runWorkflow(lane, {
      name: 'sample', krita: process.execPath, dir: runs, ...options,
    }, { preflight: async executable => ({ executable }), agent }));
    const calls: string[] = [];
    const deliver: Agent = async request => {
      calls.push(request.step!);
      const step = lane.steps.find(item => request.step === item.modelStep) ?? first;
      assert.equal(request.outputDirectory, root);
      return deliverRasterStep(request, step, request.step);
    };
    return { root, input, managed, calls, run, deliver };
  }
  test('预览按所选路线解析，缺少直接上游不调用画师', async t => {
    const f = await fixture(t);
    const selection = { fromStep: 'step01' };
    const preview = await f.run(f.deliver, { dryRun: true, selection });
    assert.ok(preview.includes(join(f.root, doc)));
    assert.ok(preview.includes(join(f.root, paths.parts)));
    assert.equal(f.managed.state.executions![start], undefined);
    await rm(join(f.root, paths.occlusion));
    await assert.rejects(f.run(f.deliver), error => String(error).includes(paths.occlusion));
    assert.deepEqual(f.calls, []);
  });
  test('完成审阅后沿用同一个工程，按范围调度，保留各步原始版本与独立会话', async t => {
    const f = await fixture(t);
    await assert.rejects(f.run(f.deliver, { selection: { fromStep: second.id } }), /前置步骤/);
    await f.run(f.deliver, { selection: { fromStep: first.id } });
    const firstCommit = await f.managed.history.head();
    await f.run(async request => {
      if (request.step === second.modelStep) {
        assert.deepEqual(request.tools?.map(tool => tool.name).sort(), ['edit_occlusion', 'krita']);
        assert.equal(request.threadId, undefined);
      }
      return f.deliver(request);
    });
    assert.equal((await f.managed.history.read(firstCommit, doc)).toString(), 'fixturestep01');
    assert.equal(await readFile(join(f.root, doc), 'utf8'), 'fixture' + lane.steps.at(-1)!.id);
    const order = [first.modelStep, first.review.modelStep, ...lane.steps.slice(1).map(step => step.modelStep)];
    assert.deepEqual(f.calls, order);
    await f.run(f.deliver);
    assert.deepEqual(f.calls, order);
    const index = await AgentIndex.open(f.root);
    assert.deepEqual([...index.entries()].map(record => record.agentNo), [1, 2, ...lane.steps.slice(1).map(() => 1)]);
    assert.equal((await f.managed.execution(edge)).state, 'completed');
  });
  test('已交付的上游丢失时在消费者开工前拦截，不能重画', async t => {
    const f = await fixture(t);
    await f.run(f.deliver, { selection: { fromStep: first.id } });
    await rm(join(f.root, doc));
    await assert.rejects(f.run(f.deliver), error => String(error).includes(doc));
    assert.equal(f.calls.length, 2);
  });
  test('工程没有修改不能冒充精修完成，两次返修后继续仍能接回本步骤', async t => {
    const f = await fixture(t);
    await f.run(f.deliver, { selection: { fromStep: first.id } });
    let attempts = 0;
    await assert.rejects(f.run(async request => {
      attempts++;
      const mock = await mockRaster(request, 'edge');
      for (const file of second.requiredFiles) if (file.endsWith('.png')) await writeFile(join(f.root, file), 'png');
      return mock.finish('工程未写入');
    }), /工程未写入/);
    assert.equal(attempts, 3);
    await f.managed.recover(edge, 'continue');
    await f.run(async request => {
      assert.equal(request.threadId, 'edge');
      return f.deliver(request);
    }, { selection: { fromStep: second.id } });
    assert.equal((await f.managed.execution(edge)).state, 'completed');
  });
  test('中断保留已改过的预置 PNG，重试分配新工作区并重新取源图', async t => {
    const f = await fixture(t);
    const { png } = await seedReusablePart(f.input, 'fixture');
    const selection = { fromStep: first.id };
    const reused = (workspace: string) => join(workspace, 'reused-parts/fixture.png');
    let old = '';
    await assert.rejects(f.run(async request => {
      const mock = await mockRaster(request, 'original');
      old = mock.context.workspace;
      assert.deepEqual(await readFile(reused(old)), png);
      await writeFile(reused(old), 'edited');
      throw new Error('interrupted');
    }, { selection }), /interrupted/);
    await f.managed.recover(start, 'continue');
    await f.run(async request => {
      if (request.role !== 'review') {
        assert.equal(request.threadId, 'original');
        assert.equal(await readFile(reused(old), 'utf8'), 'edited');
      }
      return f.deliver(request);
    }, { selection });
    await f.managed.recover(start, 'retry');
    await f.run(async request => {
      if (request.role !== 'review') {
        assert.equal(request.assignment?.agentNo, 3);
        assert.equal(request.threadId, undefined);
        assert.deepEqual(await readFile(reused(join(f.root, 'workspace', start, '003'))), png);
      }
      return f.deliver(request);
    }, { selection });
    assert.equal(await readFile(reused(old), 'utf8'), 'edited');
  });
  if (lane.id === 'raster-layering') test('无需精修时跳过画师，仍保存独立步骤提交', async t => {
    const f = await fixture(t);
    await writeFile(join(f.root, 'dressup.json'), JSON.stringify({ version: 1, dressed: false, reason: 'fixture' }));
    await f.managed.seed(lane.inputSection, ['dressup.json'], stageStep('base'));
    await f.run(f.deliver);
    assert.equal(f.calls.length, 3);
    assert.equal(await readFile(join(f.root, doc), 'utf8'), 'fixturestep02');
    const step = await f.managed.execution(lane.id + '/step03');
    assert.equal(step.state, 'completed');
    assert.deepEqual(step.units, []);
    assert.notEqual(await f.managed.history.head(), step.baseCommit);
  });
}
