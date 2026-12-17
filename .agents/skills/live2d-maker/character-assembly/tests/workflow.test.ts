import { parseSectionArguments as parseRunArguments } from '../../shared/section-options.ts';
import { managedTask } from '../../shared/tests/managed-task.ts';
import { mockRaster } from '../../shared/tests/raster-delivery.ts';
import type { Agent } from '../../shared/raster/agent.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { runWorkflow } from '../run.ts';
import { resolveAssemblyInput, isAssemblyInput } from '../input.ts';
import { steps } from '../steps.ts';
import { formatAgentError } from '../../shared/harness/diagnostics.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { type AgentRequest } from '../../shared/raster/agent.ts';
import { dressupDecisionPath } from '../../shared/part/dressup.ts';
import { markBaseStep } from '../../shared/tests/dressup-fixture.ts';
import sharp from 'sharp';

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'character-assembly-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  const inputs = {
    characterKra: join(task, 'base-character.kra'),
    clothingKra: join(task, 'clothing.kra'),
    simplifiedCharacter: join(task, 'simplified-subject.png'),
  };
  for (const [kind, path] of Object.entries(inputs)) {
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, kind);
  }
  const output = join(task, 'character-assembly');
  const managed = await managedTask(task);
  const run = (agent: Agent) => managed.run(() => runWorkflow(options, { ...deps, agent }));
  const options = { name: 'case', dir: root, krita: process.execPath };
  const environment = loadWorkflowEnvironment({}, root);
  const deps = { environment, preflight: async (executable: string) => ({ executable }) };
  return { root, task, inputs, output, options, deps, managed, run };
}
async function deliver(request: AgentRequest) {
  const mock = await mockRaster(request, 'assembly-thread');
  for (const file of steps[0].requiredFiles) await writeFile(join(request.outputDirectory!, file), 'assembled');
  return mock.finish('已组装并重开核对');
}

const key = 'character-assembly/step01';
test('按 name 和 dir 定位两份 KRA 与实际扩展名的参考图，不需要 part SVG 或上游会话', async t => {
  const f = await fixture(t);
  assert.deepEqual(await resolveAssemblyInput('case', f.root), f.inputs);
  assert.equal(parseRunArguments(['--name', 'case', '--dir', f.root, '--knowledge', 'knowledge']).dir, f.root);
  assert.equal(isAssemblyInput(f.inputs), true);
  assert.equal(isAssemblyInput({ directory: f.task, parts: f.task }), false);
});

test('每个缺失上游明确给出具体文件和对应管线，不启动 agent', async t => {
  for (const [key, upstream] of [['characterKra', 'raster-layering'], ['clothingKra', 'clothing-raster-layering'],
    ['simplifiedCharacter', 'part-layering']] as const) {
    const f = await fixture(t); await rm(f.inputs[key]);
    await assert.rejects(runWorkflow(f.options, { ...f.deps,
      agent: async () => assert.fail('missing input must not call agent'),
    }), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(key === 'simplifiedCharacter'
        ? join(dirname(f.inputs[key]), 'simplified-subject.png') : f.inputs[key]));
      return true;
    });
    await assert.rejects(stat(f.output), { code: 'ENOENT' });
  }
});

test('dry-run 展开组装专用提示词与绝对路径，不混入拆层和深度写回协议', async t => {
  const f = await fixture(t);
  const prompt = await runWorkflow({ ...f.options, dryRun: true }, { ...f.deps,
    agent: async () => assert.fail('dry run must not call agent'),
  });
  // Agents are shown absolute task paths.
  for (const input of Object.values(f.inputs)) assert.ok(prompt.includes(input));
  assert.ok(prompt.includes(f.task));
  for (const file of steps[0].requiredFiles) assert.ok(prompt.includes(file));
  assert.ok(!prompt.includes('occlusion.json'));
  await assert.rejects(stat(f.output), { code: 'ENOENT' });
});

test('组装只调一次 agent；完整交付才完成，续跑复用结果', async t => {
  const f = await fixture(t); let calls = 0;
  const agent = async (request: AgentRequest) => {
    calls++;
    assert.equal(request.directory, f.output);
    assert.equal(request.model, 'gpt-6.3-astra'); assert.equal(request.effort, 'high');
    assert.equal(request.threadId, undefined);

    assert.equal((await f.managed.execution(key)).state, 'running');
    return deliver(request);
  };
  await f.run(agent);
  await f.run(agent);
  assert.equal(calls, 1);
  const execution = await f.managed.execution(key);
  assert.equal(execution.state, 'completed');
  assert.equal(execution.units.length, 1);
  assert.ok(execution.units[0].requestId);
  for (const [kind, file] of Object.entries(f.inputs)) assert.equal(await readFile(file, 'utf8'), kind);
});

test('提交前断开后恢复只补交付，不重新调用画师', async t => {
  const f = await fixture(t);
  const commit = f.managed.history.commit;
  f.managed.history.commit = async () => { throw new Error('disk full'); };
  await assert.rejects(f.run(deliver), /disk full/);
  assert.equal((await f.managed.execution(key)).state, 'saving');
  f.managed.history.commit = commit;
  await f.run(async () => assert.fail('already drawn'));
  assert.equal((await f.managed.execution(key)).state, 'completed');
  assert.equal(await readFile(join(f.task, 'character.kra'), 'utf8'), 'assembled');
});

test('medium 从环境配置读取，不使用 high 配置或上游绘制 thread', async t => {
  const f = await fixture(t);
  const environment = loadWorkflowEnvironment({
    medium_model: 'gpt-6.1-sol-high', high_model: 'gpt-6-astra-xhigh',
  }, f.root);
  await f.managed.run(() => runWorkflow(f.options, { ...f.deps, environment, agent: async request => {
    assert.equal(request.model, 'gpt-6.1-sol'); assert.equal(request.effort, 'high');
    assert.equal(request.threadId, undefined);
    return deliver(request);
  } }));
});

test('正常退出但缺 PNG 时显示最后消息，保留检查原因与会话', async t => {
  const f = await fixture(t);
  let calls = 0;
  await assert.rejects(f.run(async request => {
    calls++;
    const mock = await mockRaster(request, 'missing-output');
    await writeFile(join(f.task, 'character.kra'), 'draft');
    return mock.finish('PNG 导出失败');
  }), error => {
    assert.match(formatAgentError(error), /PNG 导出失败/);
    assert.match(JSON.stringify((error as any).details), /character.png/);
    return true;
  });
  assert.equal(calls, 3);
  const execution = await f.managed.execution(key);
  assert.equal(execution.state, 'failed');
  assert.equal(execution.units[0].repairsUsed, 2);
});

test('素体未换装时不需要衣服 KRA，不调用 agent，直接复制人物结果作为组装交付', async t => {
  const f = await fixture(t);
  await markBaseStep(f.task, false, f.managed);
  await rm(f.inputs.clothingKra);
  const characterPng = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#8040c0' } }).png().toBuffer();
  await writeFile(f.inputs.characterKra.replace(/\.kra$/, '.png'), characterPng);
  const agent = async () => assert.fail('no clothing: assembly must not call agent');
  await f.run(agent);
  assert.equal(await readFile(join(f.task, 'character.kra'), 'utf8'), 'characterKra');
  assert.deepEqual(await readFile(join(f.task, 'character.png')), characterPng);
  assert.equal((await f.managed.execution(key)).state, 'completed');
  assert.equal((await f.managed.execution(key)).units.length, 0);
  await f.run(agent);
});

test('只有开启换装的分支要求衣服 KRA', async t => {
  const f = await fixture(t);
  await markBaseStep(f.task, true, f.managed);
  await rm(f.inputs.clothingKra);
  await assert.rejects(resolveAssemblyInput('case', f.root), Error);
});

for (const mode of ['off', 'auto'] as const) test(`${mode} skips assembly generation and copies the character with an older clothing KRA present`, async t => {
  const f = await fixture(t);
  f.managed.state.clothingMode = mode;
  await f.managed.persist();
  await markBaseStep(f.task, true, f.managed);
  if (mode === 'auto') {
    await writeFile(dressupDecisionPath(f.task), JSON.stringify({ version: 1, dressed: false, reason: '仅露出脸和头发', source: 'agent' }));
  }
  const color = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#8040c0' } }).png().toBuffer();
  await writeFile(f.inputs.characterKra.replace(/\.kra$/, '.png'), color);
  await f.run(async () => assert.fail('must copy both character deliverables'));
  assert.equal(await readFile(join(f.task, 'character.kra'), 'utf8'), 'characterKra');
  assert.deepEqual(await readFile(join(f.task, 'character.png')), color);
  assert.equal(await readFile(f.inputs.clothingKra, 'utf8'), 'clothingKra');
});
