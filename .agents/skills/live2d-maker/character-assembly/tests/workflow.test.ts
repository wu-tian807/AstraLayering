import { parseSectionArguments as parseRunArguments } from '../../shared/section-options.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { runWorkflow, section } from '../run.ts';
import { resolveAssemblyInput, isAssemblyInput } from '../input.ts';
import { steps } from '../steps.ts';
import { formatAgentError } from '../../shared/harness/diagnostics.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { type AgentRequest } from '../../shared/raster/agent.ts';
import { dressupDecisionPath } from '../../shared/part/dressup.ts';
import { markBaseStep } from '../../shared/tests/dressup-fixture.ts';
import sharp from 'sharp';
import { zipSync } from 'fflate';

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'character-assembly-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  const inputs = {
    characterKra: join(task, 'raster-layering/step03/character-dressup-base.kra'),
    clothingKra: join(task, 'clothing-raster-layering/step02/clothing-soft-edges.kra'),
    simplifiedCharacter: join(task, 'part-layering/references/simplified-subject.png'),
  };
  for (const [kind, path] of Object.entries(inputs)) {
    await mkdir(dirname(path), { recursive: true }); await writeFile(path, kind);
  }
  const output = join(task, 'character-assembly');
  const options = { name: 'case', dir: root, krita: process.execPath };
  const environment = loadWorkflowEnvironment({}, root);
  const deps = { environment, preflight: async (executable: string) => ({ executable }) };
  return { root, task, inputs, output, options, deps };
}
async function deliver(request: AgentRequest) {
  await request.onEvent({ type: 'thread.started', thread_id: request.threadId ?? 'assembly-thread' });
  for (const file of steps[0].requiredFiles) await writeFile(join(request.directory, 'step01', file), 'assembled');
  return { status: 'completed' as const, summary: '已组装并重开核对' };
}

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
        ? join(dirname(f.inputs[key]), 'simplified-subject.png') : join(dirname(f.inputs[key]), 'character.kra')));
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
  assert.ok(prompt.includes(join(f.output, 'step01')));
  for (const file of steps[0].requiredFiles) assert.ok(prompt.includes(file));
  assert.ok(!prompt.includes('occlusion.json'));
  await assert.rejects(stat(f.output), { code: 'ENOENT' });
});

test('组装只调一次 agent；完整交付才完成，续跑复用结果', async t => {
  const f = await fixture(t); let calls = 0;
  const agent = async (request: AgentRequest) => {
    calls++;
    assert.equal(request.directory, f.output);
    assert.equal(request.model, 'gpt-6.2-sol'); assert.equal(request.effort, 'high');
    assert.equal(request.threadId, undefined);

    await stat(join(f.output, 'step01/.running'));
    assert.deepEqual(await readFile(join(f.output, 'step01/character.kra')), await readFile(f.inputs.characterKra));
    return deliver(request);
  };
  assert.equal(section.steps.length, 1); assert.equal(section.steps[0].review, undefined);
  await runWorkflow(f.options, { ...f.deps, agent });
  await stat(join(f.output, 'step01/.completed'));
  await assert.rejects(stat(join(f.output, 'step01/.running')), { code: 'ENOENT' });
  await runWorkflow(f.options, { ...f.deps, agent });
  assert.equal(calls, 1);
  assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'assembly-thread');
  await assert.rejects(stat(join(f.output, 'run.json')), { code: 'ENOENT' });
  assert.ok(!(await readdir(join(f.output, 'step01'))).some(name => /review|repair/.test(name)));
  for (const [kind, file] of Object.entries(f.inputs)) assert.equal(await readFile(file, 'utf8'), kind);
});

test('组装补标记时保留会话、草稿和交付', async t => {
  const f = await fixture(t);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    await request.onEvent({ type: 'thread.started', thread_id: 'in-progress' });
    await writeFile(join(f.output, 'step01/work.kra'), 'progress');
    throw new Error('interrupted');
  } }), Error);
  await rm(join(f.output, 'step01/.running'));
  await runWorkflow({ name: 'case', dir: f.root, krita: f.options.krita }, { ...f.deps, agent: async request => {
    assert.equal(request.threadId, 'in-progress');
    assert.equal(await readFile(join(f.output, 'step01/work.kra'), 'utf8'), 'progress');
    return deliver(request);
  } });
  await rm(join(f.output, 'step01/.completed'));
  const output = await readFile(join(f.output, 'step01/character.kra'));
  await runWorkflow({ name: 'case', dir: f.root, krita: f.options.krita }, { ...f.deps, agent: async () => assert.fail('saved assembly must be reused') });
  await stat(join(f.output, 'step01/.completed'));
  assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'in-progress');
  assert.equal(await readFile(join(f.output, 'step01/work.kra'), 'utf8'), 'progress');
  assert.deepEqual(await readFile(join(f.output, 'step01/character.kra')), output);
  for (const [kind, file] of Object.entries(f.inputs)) assert.equal(await readFile(file, 'utf8'), kind);
});

test('medium 从环境配置读取，不使用 high 配置或上游绘制 thread', async t => {
  const f = await fixture(t);
  const environment = loadWorkflowEnvironment({
    medium_model: 'gpt-6.1-sol-high', high_model: 'gpt-6-astra-xhigh',
  }, f.root);
  await runWorkflow(f.options, { ...f.deps, environment, agent: async request => {
    assert.equal(request.model, 'gpt-6.1-sol'); assert.equal(request.effort, 'high');
    assert.equal(request.threadId, undefined);
    return deliver(request);
  } });
});

test('正常退出但缺 PNG 时显示最后消息，保留 running 和 thread', async t => {
  const f = await fixture(t);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, agent: async request => {
    await request.onEvent({ type: 'thread.started', thread_id: 'missing-output' });
    await writeFile(join(f.output, 'step01/character.kra'), 'draft');
    return { status: 'completed', summary: 'PNG 导出失败' };
  } }), error => {
    assert.ok(formatAgentError(error).includes('character-assembled.png'));
    return true;
  });
  await stat(join(f.output, 'step01/.running'));
  await assert.rejects(stat(join(f.output, 'step01/.completed')), { code: 'ENOENT' });
  await readFile(join(f.output, 'agents/steps/step01/error.txt'), 'utf8');
  assert.equal((await readStepSession(f.output, 'step01'))?.threadId, 'missing-output');
});

test('素体未换装时不需要衣服 KRA，不调用 agent，直接复制人物结果作为组装交付', async t => {
  const f = await fixture(t);
  await markBaseStep(f.task, false);
  await rm(dirname(dirname(f.inputs.clothingKra)), { recursive: true });
  const characterPng = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#8040c0' } }).png().toBuffer();
  await writeFile(f.inputs.characterKra.replace(/\.kra$/, '.png'), characterPng);
  const agent = async () => assert.fail('no clothing: assembly must not call agent');
  await runWorkflow(f.options, { ...f.deps, agent });
  assert.equal(await readFile(join(f.output, 'step01/character.kra'), 'utf8'), 'characterKra');
  assert.deepEqual(await readFile(join(f.output, 'step01/character-assembled.png')), characterPng);
  await readFile(join(f.output, 'step01/report.md'), 'utf8');
  await stat(join(f.output, 'step01/.completed'));
  await runWorkflow(f.options, { ...f.deps, agent });
});

test('旧任务未换装但已画出衣服 KRA 时继续按原输入组装，不改变已完成的输入', async t => {
  const f = await fixture(t);
  await markBaseStep(f.task, false);
  assert.deepEqual(await resolveAssemblyInput('case', f.root), f.inputs);
  await markBaseStep(f.task, true);
  await rm(f.inputs.clothingKra);
  await assert.rejects(resolveAssemblyInput('case', f.root), Error);
});

for (const mode of ['off', 'auto'] as const) test(`${mode} skips assembly generation and copies the character with an older clothing KRA present`, async t => {
  const f = await fixture(t);
  await writeFile(join(f.task, 'run.json'), JSON.stringify({ clothingMode: mode }));
  await markBaseStep(f.task, true);
  if (mode === 'auto') {
    await writeFile(dressupDecisionPath(f.task), JSON.stringify({ version: 1, dressed: false, reason: '仅露出脸和头发', source: 'agent' }));
  }
  const color = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#8040c0' } }).png().toBuffer();
  await writeFile(f.inputs.characterKra.replace(/\.kra$/, '.png'), color);
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('must copy both character deliverables') });
  assert.equal(await readFile(join(f.output, 'step01/character.kra'), 'utf8'), 'characterKra');
  assert.deepEqual(await readFile(join(f.output, 'step01/character-assembled.png')), color);
  assert.equal(await readFile(f.inputs.clothingKra, 'utf8'), 'clothingKra');
});

test('an interrupted assembly resumes its existing legacy document in place', async t => {
  const f = await fixture(t), step = join(f.output, 'step01');
  const legacy = join(step, 'character-assembled.kra');
  await mkdir(step, { recursive: true });
  await writeFile(join(step, '.running'), '');
  await writeFile(legacy, 'already assembled layers');
  await runWorkflow(f.options, { ...f.deps, agent: async request => {
    await request.onEvent({ type: 'thread.started', thread_id: 'legacy-assembly' });
    assert.ok(request.prompt.includes(legacy));
    assert.equal(await readFile(legacy, 'utf8'), 'already assembled layers');
    await writeFile(join(step, 'character-assembled.png'), 'preview');
    await writeFile(join(step, 'report.md'), 'completed');
    return { status: 'completed', summary: 'delivered' };
  } });
  await stat(join(step, '.completed'));
  await assert.rejects(stat(join(step, 'character.kra')), { code: 'ENOENT' });
});

test('no-clothing assembly recovers its preview from the saved local KRA', async t => {
  const f = await fixture(t), step = join(f.output, 'step01');
  await rm(f.inputs.clothingKra);
  await markBaseStep(f.task, false);
  await mkdir(step, { recursive: true });
  const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#234567' } }).png().toBuffer();
  const local = zipSync({ 'maindoc.xml': Buffer.from('<DOC/>'), 'mergedimage.png': png });
  await writeFile(join(step, 'character-assembled.kra'), local);
  await runWorkflow(f.options, { ...f.deps, agent: async () => assert.fail('copy path') });
  assert.deepEqual(await readFile(join(step, 'character-assembled.png')), png);
  assert.deepEqual(await readFile(join(step, 'character-assembled.kra')), Buffer.from(local));
  await assert.rejects(stat(join(step, 'character.kra')), { code: 'ENOENT' });
});
