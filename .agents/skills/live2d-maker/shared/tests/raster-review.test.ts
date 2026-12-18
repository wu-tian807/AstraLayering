import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { seedUpstream } from './upstream-fixture.ts';
import { mockRaster } from './raster-delivery.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { AgentIndex } from '../agents/assignments.ts';
import { taskHistory } from '../../workflow/task-history.ts';
import { configureRun, saveRun } from '../../workflow/state.ts';
import { coordinator, readExecution, steps } from '../../workflow/executions.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { stubHistoryReader } from './managed-task.ts';
import { gitInstallation } from '../git.ts';
import { runWorkflow } from '../raster/workflow.ts';
import { section as character } from '../../raster-layering/run.ts';
import { section as clothing } from '../../clothing-raster-layering/run.ts';

async function fixture(t: TestContext, lane: typeof character | typeof clothing, pass = 1) {
  const runs = await realpath(await mkdtemp(join(tmpdir(), 'raster-review-')));
  t.after(() => rm(runs, { recursive: true, force: true }));
  const root = dirname(await seedUpstream('test', lane.inputSection, runs));
  const { env } = gitInstallation(root);
  delete env.GIT_EXEC_PATH;
  delete env.GIT_TEMPLATE_DIR;
  env.PATH = process.env.PATH;
  const history = taskHistory(root, { executable: 'git', env });
  await history.initialize();
  const state = await configureRun({ name: 'test', standard: false }, root);
  const step = lane.id + '/step01';
  const document = join(root, lane.steps[0].requiredFiles[0]);
  const calls: string[] = [], progress: string[] = [];
  const control = { interrupt: '', omit: 0, block: false, brokenRepair: false };
  const run = async () => steps.run(await coordinator(root, history, state, () => saveRun(root, state)),
    () => runWorkflow(lane, { name: 'test', krita: process.execPath, dir: runs, progress: line => progress.push(line) }, {
      steps: lane.steps.slice(0, 1), environment: loadWorkflowEnvironment({}, runs),
      preflight: async executable => ({ executable }),
      agent: async request => {
        const { unit, owner } = request.work!;
        const mock = await mockRaster(request, owner! + '-thread');
        calls.push(unit);
        if (request.threadId) assert.equal(request.threadId, owner + '-thread');
        if (unit === 'draw') await writeFile(document, 'initial');
        else if (request.role === 'review') {
          assert.ok(!request.tools?.some(tool => tool.name === 'submit_review'));
          if (control.block) await mock.call('report_blocker', { reason: '缺少拆件依据' });
          else if (--control.omit < 0) await mock.call('submit_review', Number(unit.slice(-1)) >= pass
            ? { verdict: 'pass', summary: '已核实' } : { verdict: 'revise', summary: '图层问题', issues: [{ id: unit, description: '调整遮挡' }] });
        } else {
          const report = await mock.call('read_review', {});
          assert.ok(JSON.stringify(report).includes(unit.replace('repair', 'review')));
          assert.ok(request.resumeContext?.includes(lane.steps[0].requiredFiles[0]));
          if (control.brokenRepair) await rm(document, { force: true });
          else await writeFile(document, unit);
        }
        if (control.interrupt === unit) {
          control.interrupt = '';
          throw new Error('interrupted');
        }
        return mock.finish('最后的解释');
      },
    }));
  stubHistoryReader(t);
  const recover = async (action: 'continue' | 'resume' | 'retry') => applyStepAction({name: 'test', dir: runs, section: lane.id, step: 'step01', action});
  const execution = () => readExecution(root, state.executions![step]);
  return { root, document, calls, progress, control, run, recover, execution, history };
}

for (const lane of [character, clothing]) {
  test(lane.id + ' 两个持久会话独立编号，第二轮仍不通过只再修一次', async t => {
    const f = await fixture(t, lane, 3);
    await f.run();
    await f.run();
    assert.deepEqual(f.calls, ['draw', 'review-01', 'repair-01', 'review-02', 'repair-02']);
    const assignments = [...(await AgentIndex.open(f.root)).entries()];
    assert.deepEqual(assignments.map(a => [a.work, a.agentNo]), [['painter', 1], ['reviewer', 2]]);
    const execution = await f.execution();
    assert.equal(execution.state, 'completed');
    assert.notEqual(execution.units[1].revision, execution.units[3].revision);
    const commit = await f.history.find(execution.executionId, execution.dir);
    assert.equal((await f.history.read(commit!, lane.steps[0].requiredFiles[0])).toString(), 'repair-02');
    assert.ok(f.progress.some(message => message.includes('未经再次审阅')));
  });
  test(lane.id + ' 正常文本不能通过审阅，漏交仅同会话返修两次', async t => {
    const f = await fixture(t, lane);
    f.control.omit = 3;
    await assert.rejects(f.run(), /最后的解释/);
    assert.equal((await f.execution()).state, 'failed');
    assert.deepEqual(f.calls, ['draw', 'review-01', 'review-01', 'review-01']);
    await f.recover('continue');
    await f.run();
    assert.equal(f.calls.length, 5);
    assert.equal((await f.execution()).state, 'completed');
  });
  test(lane.id + ' 修复中断后新画师只接手未完成工作，原意见与复审上下文保留', async t => {
    const f = await fixture(t, lane, 2);
    f.control.interrupt = 'repair-01';
    await assert.rejects(f.run(), /interrupted/);
    await f.recover('resume');
    await f.run();
    assert.deepEqual(f.calls, ['draw', 'review-01', 'repair-01', 'repair-01', 'review-02']);
    const execution = await f.execution();
    assert.notEqual(execution.units[0].assignment, execution.units[2].assignment);
    assert.equal(execution.units[1].assignment, execution.units[3].assignment);
    assert.equal(await readFile(f.document, 'utf8'), 'repair-01');
  });
  test(lane.id + ' 工具阻断不返修，继续后只重跑对应审阅', async t => {
    const f = await fixture(t, lane);
    f.control.block = true;
    await assert.rejects(f.run(), /缺少拆件依据/);
    assert.equal((await f.execution()).state, 'blocked');
    f.control.block = false;
    await f.recover('continue');
    await f.run();
    assert.deepEqual(f.calls, ['draw', 'review-01', 'review-01']);
  });
  test(lane.id + ' 修复后缺失工程不进入下一次质量审阅', async t => {
    const f = await fixture(t, lane, 2);
    f.control.brokenRepair = true;
    await assert.rejects(f.run(), /最后的解释/);
    assert.deepEqual(f.calls, ['draw', 'review-01', 'repair-01', 'repair-01', 'repair-01']);
    f.control.brokenRepair = false;
    await f.recover('continue');
    await f.run();
    assert.equal((await f.execution()).state, 'completed');
  });
  test(lane.id + ' 工具已提交后断线，已确认的结论只消费一次', async t => {
    const f = await fixture(t, lane, 2);
    f.control.interrupt = 'review-01';
    await assert.rejects(f.run(), /interrupted/);
    await f.recover('continue');
    await f.run();
    assert.deepEqual(f.calls, ['draw', 'review-01', 'repair-01', 'review-02']);
  });
}
