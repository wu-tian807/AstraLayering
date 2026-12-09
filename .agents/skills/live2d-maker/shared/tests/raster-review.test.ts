import { readStepSession } from '../agents/step-session.ts';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { splitStructure } from './structure-fixture.ts';
import { seedUpstream } from './upstream-fixture.ts';
import { temporaryKnowledge } from './knowledge-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import type { AgentRequest, StepResult } from '../raster/agent.ts';
import type { StepDefinition } from '../raster/steps.ts';
import { steps as rasterSteps } from '../../raster-layering/steps.ts';
import { steps as clothingSteps } from '../../clothing-raster-layering/steps.ts';
import { runWorkflow as runRaster } from '../../raster-layering/run.ts';
import { runWorkflow as runClothing } from '../../clothing-raster-layering/run.ts';

for (const [section, upstream, depth, reviewStep, steps, runWorkflow] of [
  ['raster-layering', 'part-layering', 'character-depth.kra', 'raster_step01_review', rasterSteps, runRaster],
  ['clothing-raster-layering', 'clothing-part-layering', 'clothing-depth.kra', 'clothing_raster_step01_review', clothingSteps, runClothing],
] as const) describe(section, () => {
  const completed: StepResult = { status: 'completed', summary: 'fixture completed' };
  const forbidden = async (): Promise<never> => assert.fail('unexpected model call');
  const preflight = async (executable: string) => ({ executable });
  async function absent(path: string) { await assert.rejects(readFile(path), { code: 'ENOENT' }); }
  const isReview = (request: AgentRequest) => request.step === reviewStep;
  function reportName(request: AgentRequest): string {
    const name = request.prompt.match(/step01[\\/]((?:review|repair)-\d{2}\.md\.tmp)/)?.[1];
    assert.ok(name, 'a single concrete output filename must be injected');
    return name;
  }
  async function report(request: AgentRequest, conclusion: string) {
    await writeFile(join(request.directory, 'step01', reportName(request)), `结论：${conclusion}\n\n逐项检查和处理证据。\n`);
    return completed;
  }
  async function fixture(t: TestContext) {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'raster-review-')));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const runsDirectory = join(directory, 'runs');
    const input = await seedUpstream('test', upstream, runsDirectory);
    await mkdir(join(input, 'parts'), { recursive: true });
    await writeFile(join(input, 'parts/part.svg'), 'fixture');
    const options = { name: 'test', krita: process.execPath };
    const deps = { environment: loadWorkflowEnvironment({}, directory), preflight, runsDirectory, steps: steps.slice(0, 1) };
    const drawingSteps = deps.steps.map((step: StepDefinition) => {
      const { review: _review, ...drawing } = step;
      return drawing;
    });
    let index = 0;
    await runWorkflow(options, { ...deps, steps: drawingSteps, agent: async request => {
      await request.onEvent({ type: 'thread.started', thread_id: 'drawing-thread' });
      for (const file of drawingSteps[index].requiredFiles) await writeFile(join(request.directory, drawingSteps[index].id, file), `initial ${file}`);
      index++;
      return completed;
    } });
    // The drawing is delivered but not yet reviewed: the step is still running.
    const output = join(runsDirectory, 'test', section);
    await rename(join(output, 'step01/character.kra'), join(output, 'step01', depth));
    await rename(join(output, 'step01/.completed'), join(output, 'step01/.running'));
    return { directory, output, options, resume: { name: 'test', krita: process.execPath }, deps };
  }

  test('旧第一步交付直接补 review；无问题时一次结束，reviewer ID 不覆盖或保存为主上下文', async t => {
    const f = await fixture(t);
    const original = await readFile(join(f.output, 'step01', depth));
    let calls = 0;
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      calls++;
      assert.ok(isReview(request));
      assert.equal(request.threadId, undefined);
      assert.equal(request.model, 'gpt-6.2-sol');
      assert.equal(request.effort, 'high');
      assert.ok(!/\{\w+\}/.test(request.prompt));
      await readFile(join(f.output, 'step01/.running'));
      await absent(join(f.output, 'step01/.completed'));
      await request.onEvent({ type: 'thread.started', thread_id: 'disposable-reviewer' });
      assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-thread');
      return report(request, '通过');
    } });
    assert.equal(calls, 1);
    assert.deepEqual(await readFile(join(f.output, 'step01', depth)), original);
    await readFile(join(f.output, 'step01/review-01.md'));
    await absent(join(f.output, 'step01/review-01.md.tmp'));
    await absent(join(f.output, 'step01/repair-01.md'));
    await absent(join(f.output, 'step01/review-02.md'));
    await readFile(join(f.output, 'step01/.completed'));
    assert.ok(!(await readFile(join(f.output, 'agents/steps/step01/events.jsonl'), 'utf8')).includes('disposable-reviewer'));
    await runWorkflow(f.resume, { ...f.deps, agent: forbidden });
  });

  test('每轮修复只调用一次，由下一次 review 判断；第二轮修复后直接结束而不追加 reviewer', async t => {
    const f = await fixture(t);
    const calls: string[] = [];
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      const name = reportName(request);
      calls.push(name);
      if (isReview(request)) {
        assert.equal(request.threadId, undefined);
        await request.onEvent({ type: 'thread.started', thread_id: `fresh-${calls.length}` });
        if (name === 'review-02.md.tmp') await readFile(join(f.output, 'step01/repair-01.md'));
        return report(request, '需要修复');
      }
      assert.equal(request.threadId, 'drawing-thread');
      await request.onEvent({ type: 'thread.started', thread_id: 'drawing-thread' });
      await absent(join(f.output, 'step01/.completed'));
      return report(request, '已修复');
    } });
    assert.deepEqual(calls, ['review-01.md.tmp', 'repair-01.md.tmp', 'review-02.md.tmp', 'repair-02.md.tmp']);
    assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-thread');
    await readFile(join(f.output, 'step01/repair-02.md'));
    await absent(join(f.output, 'step01/review-03.md'));
    await readFile(join(f.output, 'step01/.completed'));
    await runWorkflow(f.resume, { ...f.deps, agent: forbidden });
  });

  test('reviewer 中断不留下正式报告，再启动使用新上下文检查同一个环节', async t => {
    const f = await fixture(t);
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      assert.equal(request.threadId, undefined);
      await request.onEvent({ type: 'thread.started', thread_id: 'failed-reviewer' });
      await report(request, '通过');
      throw new Error('review stream interrupted');
    } }), Error);
    await absent(join(f.output, 'step01/review-01.md'));
    await readFile(join(f.output, 'step01/review-01.md.tmp'));
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      assert.equal(request.threadId, undefined);
      assert.equal(reportName(request), 'review-01.md.tmp');
      await absent(join(f.output, 'step01/review-01.md.tmp'));
      await request.onEvent({ type: 'thread.started', thread_id: 'new-reviewer' });
      return report(request, '通过');
    } });
    assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-thread');
  });

  test('正式报告已发布但总步骤标记尚未完成时，恢复只完成标记，不重复调用 agent', async t => {
    const f = await fixture(t);
    await runWorkflow(f.resume, { ...f.deps, agent: request => report(request, '通过') });
    await rename(join(f.output, 'step01/.completed'), join(f.output, 'step01/.running'));
    await runWorkflow(f.resume, { ...f.deps, agent: forbidden });
    await readFile(join(f.output, 'step01/.completed'));
    await absent(join(f.output, 'step01/.running'));
  });

  test('修复中断保留反馈与已画工程，续跑仍在原 thread 修完后才检查下一次', async t => {
    const f = await fixture(t);
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) return report(request, '需要修复');
      assert.equal(request.threadId, 'drawing-thread');
      await writeFile(join(f.output, 'step01', depth), 'unfinished repair work');
      await report(request, '已修复');
      throw new Error('repair interrupted');
    } }), Error);
    await readFile(join(f.output, 'step01/review-01.md'));
    await absent(join(f.output, 'step01/repair-01.md'));
    const calls: string[] = [];
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      calls.push(reportName(request));
      if (isReview(request)) {
        assert.equal(request.threadId, undefined);
        return report(request, '通过');
      }
      assert.equal(request.threadId, 'drawing-thread');
      assert.equal(await readFile(join(f.output, 'step01', depth), 'utf8'), 'unfinished repair work');
      return report(request, '已修复');
    } });
    assert.deepEqual(calls, ['repair-01.md.tmp', 'review-02.md.tmp']);
    await absent(join(f.output, 'step01/repair-02.md'));
  });

  test('第二次修复受阻不能按次数结束，下次只继续该次修复', async t => {
    const f = await fixture(t);
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) return report(request, '需要修复');
      if (reportName(request) === 'repair-02.md.tmp') return { status: 'blocked', summary: 'Krita unavailable' };
      return report(request, '已修复');
    } }), Error);
    await readFile(join(f.output, 'step01/review-02.md'));
    await absent(join(f.output, 'step01/repair-02.md'));
    await readFile(join(f.output, 'step01/.running'));
    await absent(join(f.output, 'step01/.completed'));
    let calls = 0;
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      calls++;
      assert.equal(reportName(request), 'repair-02.md.tmp');
      assert.equal(request.threadId, 'drawing-thread');
      return report(request, '已修复');
    } });
    assert.equal(calls, 1);
    await readFile(join(f.output, 'step01/.completed'));
  });

  if (section === 'raster-layering') test('同一轮返修的 then 中断时从待完成子轮继续，最后才发布报告', async t => {
    const f = await fixture(t), knowledge = await temporaryKnowledge(t);
    const directory = join(knowledge, 'raster-layering/step01'), path = join(directory, 'agent.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    const [repair] = config.review.repair.initial;
    await writeFile(join(directory, 'prompts/finish-repair.md'), (await readFile(join(directory, repair), 'utf8')) + '\nfixture final repair turn');
    config.review.repair.then = [{ id: 'finish', prompts: ['prompts/finish-repair.md'] }];
    await writeFile(path, JSON.stringify(config));
    const calls: string[] = [];
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) { calls.push('review'); return report(request, '需要修复'); }
      assert.equal(request.threadId, 'drawing-thread');
      if (request.prompt.includes('fixture final repair turn')) {
        calls.push('finish');
        throw new Error('finish interrupted');
      }
      calls.push('repair');
      return completed;
    } }), Error);
    assert.deepEqual(calls, ['review', 'repair', 'finish']);
    await absent(join(f.output, 'step01/repair-01.md'));
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) {
        assert.equal(reportName(request), 'review-02.md.tmp');
        return report(request, '通过');
      }
      assert.equal(request.threadId, 'drawing-thread');
      assert.ok(request.prompt.includes('fixture final repair turn'));
      calls.push('finish');
      return report(request, '已修复');
    } });
    assert.deepEqual(calls, ['review', 'repair', 'finish', 'finish']);
    await readFile(join(f.output, 'step01/repair-01.md'));
    await absent(join(f.output, 'step01/repair-01.continuation.json'));
  });

  test('修复交付缺失不发布 repair.md，恢复后能继续补齐文件', async t => {
    const f = await fixture(t);
    let programRepairs = 0;
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) return report(request, '需要修复');
      assert.equal(request.threadId, 'drawing-thread');
      if (request.prompt.includes('程序核对没有通过')) {
        programRepairs++;
        assert.ok(request.prompt.includes('character.kra'));
        await absent(join(f.output, 'step01/repair-01.md'));
        return completed; // Leave the file missing to exhaust the bounded repair budget.
      }
      await rm(join(f.output, 'step01', depth));
      return report(request, '已修复');
    } }), Error);
    assert.equal(programRepairs, 2, 'missing delivery gets two repairs in the producer thread');
    assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'drawing-thread');
    await readFile(join(f.output, 'step01/.running'));
    await absent(join(f.output, 'step01/.completed'));
    await absent(join(f.output, 'step01/repair-01.md'));
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) return report(request, '通过');
      assert.equal(request.threadId, 'drawing-thread');
      await writeFile(join(f.output, 'step01', depth), 'repaired composite');
      return report(request, '已修复');
    } });
    await readFile(join(f.output, 'step01/.completed'));
  });

  test('重新进入初次绘制时清除旧 review 结论，不把修改前的通过报告复用到新交付', async t => {
    const f = await fixture(t);
    await runWorkflow(f.resume, { ...f.deps, agent: request => report(request, '通过') });
    await rename(join(f.output, 'step01/.completed'), join(f.output, 'step01/.running'));
    await rm(join(f.output, 'step01/report.md'));
    let draws = 0, reviews = 0;
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) {
        reviews++;
        return report(request, '通过');
      }
      draws++;
      assert.equal(request.threadId, 'drawing-thread');
      await absent(join(f.output, 'step01/review-01.md'));
      await writeFile(join(f.output, 'step01/report.md.tmp'), 'updated initial delivery');
      return completed;
    } });
    assert.equal(draws, 1);
    assert.equal(reviews, 1);
  });

  test('缺失、不完整、无法检查的报告以及取消均不发布正式 review Markdown', async t => {
    for (const mode of ['missing', 'invalid', 'unavailable', 'abort'] as const) {
      await t.test(mode, async t => {
        const f = await fixture(t);
        const controller = new AbortController();
        await assert.rejects(runWorkflow({ ...f.resume, signal: controller.signal }, { ...f.deps, agent: async request => {
          if (mode === 'invalid') await writeFile(join(f.output, 'step01', reportName(request)), 'unfinished text');
          if (mode === 'unavailable') await report(request, '无法完成检查');
          if (mode === 'abort') {
            await report(request, '通过');
            controller.abort(new Error('aborted'));
          }
          return completed;
        } }));
        await absent(join(f.output, 'step01/review-01.md'));
        await absent(join(f.output, 'step01/.completed'));
        await readFile(join(f.output, 'step01/.running'));
      });
    }
  });

  test('step01 返修修改分层文件后中断，续跑保留结构且保留未改动的 KRA', async t => {
    const f = await fixture(t);
    const source = join(dirname(f.output), upstream);
    const baseline = await readFile(join(f.output, 'step01', depth));
    let changed: Record<string, string> = {};
    await assert.rejects(runWorkflow(f.resume, { ...f.deps, agent: async request => {
      if (isReview(request)) return report(request, '需要修复');
      assert.equal(request.threadId, 'drawing-thread');
      changed = await splitStructure(source);
      throw new Error('结构保存后中断');
    } }), Error);
    await absent(join(f.output, 'step01/repair-01.md'));
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      for (const [file, bytes] of Object.entries(changed)) assert.equal(await readFile(join(source, file), 'utf8'), bytes);
      assert.deepEqual(await readFile(join(f.output, 'step01', depth)), baseline);
      if (isReview(request)) return report(request, '通过');
      assert.equal(request.threadId, 'drawing-thread');
      return report(request, '已修复');
    } });
    await runWorkflow(f.resume, { ...f.deps, agent: forbidden });
  });

  for (const [name, content] of [['未完成', '结论：无法完成检查\n\n前一次检查中断。\n'], ['损坏', '无有效结论']]) test(`继续时重新执行${name}的评审报告`, async t => {
    const f = await fixture(t), reportPath = join(f.output, 'step01/review-01.md');
    await writeFile(reportPath, content);
    const artwork = join(f.output, 'step01', depth), before = await readFile(artwork);
    await runWorkflow(f.resume, { ...f.deps, agent: async request => {
      assert.ok(isReview(request));
      return report(request, '通过');
    } });
    await readFile(reportPath, 'utf8');
    assert.deepEqual(await readFile(artwork), before);
  });
});
