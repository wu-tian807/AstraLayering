import { staticPromptPrefix } from '../../shared/tests/prompt-prefix.ts';
import { seedUpstream } from '../../shared/tests/upstream-fixture.ts';
import { sectionDirectory } from '../../shared/paths.ts';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const runDirectory = (name: string) => sectionDirectory(name, 'raster-layering');
// Prompt paths are relative to the task root.
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { rasterAppServer } from '../../shared/tests/raster-app-server.ts';
import { runAgent, type AgentRequest, type StepResult } from '../../shared/raster/agent.ts';
import { AgentRuntime, retryDelays } from '../../shared/agents/runtime.ts';
import { checkKrita } from '../../shared/raster/krita.ts';
import { resolvePartInput } from '../../shared/raster/input.ts';
import { parseSectionArguments as parseRunArguments } from '../../shared/section-options.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { steps, type StepDefinition } from '../steps.ts';
import { runWorkflow } from '../run.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { checkDrawingLane } from '../../shared/tests/drawing-lane.ts';
import { section } from '../run.ts';
const mainPrompt = (step: { knowledge: { section: string; step: string } }) => stepKnowledge(step.knowledge.section, step.knowledge.step).files('main')[0];

const preflight = async (executable: string) => ({ executable });
const complete: StepResult = { status: 'completed', summary: 'Fixture delivery' };
const forbidden = async (): Promise<never> => { assert.fail('must not call agent/preflight'); };
async function absent(path: string) { await assert.rejects(readFile(path), { code: 'ENOENT' }); }
async function fixture(t: TestContext) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'raster-workflow-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const runsDirectory = join(directory, 'runs'), name = 'test';
  const input = await seedUpstream(name, 'part-layering', runsDirectory);
  await mkdir(join(input, 'parts'), { recursive: true });
  await mkdir(join(input, 'references'), { recursive: true });
  await writeFile(join(input, 'parts/face.svg'), 'source part');
  await writeFile(join(input, 'references/source.png'), 'source image');
  await writeFile(join(input, 'preview.svg'), 'preview');
  const definitions = steps.map((step: StepDefinition) => {
    const { review: _review, ...drawing } = step;
    return drawing;
  });
  return { directory, input, output: join(runsDirectory, name, 'raster-layering'), definitions,
    options: { name, krita: process.execPath }, resume: { name, krita: process.execPath }, deps: { environment: loadWorkflowEnvironment({}, directory), runsDirectory, preflight, steps: [definitions[0]] } };
}
test('任务名限制为单个目录；默认仓库 .run 任务目录与 cwd 无关，CLI 可只传 --name', () => {
  assert.equal(runDirectory('测试-01'), fileURLToPath(new URL('../../../../../.run/测试-01/raster-layering', import.meta.url)));
  const cwd = process.cwd();
  try {
    process.chdir(tmpdir());
    assert.equal(runDirectory('test'), fileURLToPath(new URL('../../../../../.run/test/raster-layering', import.meta.url)));
  } finally { process.chdir(cwd); }
  for (const name of ['', '.', '..', '../other', '/tmp/other', 'a/b', 'a\\b']) assert.throws(() => runDirectory(name), Error);
  assert.equal(parseRunArguments(['--name', 'test', '--knowledge', 'knowledge']).name, 'test');
  assert.throws(() => parseRunArguments(['--name', 'test', '--output', 'x']), Error);
});

test('Krita 只检查显式路径，失败不探索安装或创建任务', async t => {
  const f = await fixture(t);
  assert.deepEqual(await checkKrita(process.execPath, { DISPLAY: ':1' }), { executable: process.execPath });
  await assert.rejects(checkKrita(join(f.input, 'missing-krita')), Error);
  await assert.rejects(checkKrita(''), Error);
  await assert.rejects(runWorkflow(f.options, { ...f.deps, preflight: async () => { throw new Error('Krita unavailable'); }, agent: forbidden }), Error);
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
  await assert.rejects(runWorkflow({ name: 'test' }, f.deps), Error);
});

test('dry-run 按 name 定位上游，保留完整提示词，不写文件、不调用模型', async t => {
  const f = await fixture(t);
  const input = await resolvePartInput('test', 'part-layering', f.deps.runsDirectory);
  assert.equal(input.parts, join(f.deps.runsDirectory, 'test/parts/character'));
  const prompt = await runWorkflow({ ...f.options, dryRun: true }, { ...f.deps, agent: forbidden });
  assert.ok(prompt.startsWith(staticPromptPrefix(await readFile(mainPrompt(steps[0]), 'utf8'))));
  assert.ok(prompt.includes(join(f.deps.runsDirectory, 'test/parts/character')));
  assert.ok(prompt.includes(join(f.deps.runsDirectory, 'test/base-character.kra')));
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
});

test('缺少 parts 时在前置检查和模型调用前报错', async t => {
  const f = await fixture(t);
  await rm(join(f.deps.runsDirectory, 'test/parts/character'), { recursive: true });
  await assert.rejects(runWorkflow(f.options, { ...f.deps, preflight: forbidden, agent: forbidden }), Error);
  await assert.rejects(readdir(f.output), { code: 'ENOENT' });
});

test('raster 使用指定模型与 reasoning；临时 error 等待 CLI 终态，失败流不冒充成功', async t => {
  const server = await rasterAppServer(t, '原样的自然语言', { nativeReconnect: true });
  const received: string[] = [];
  const request: AgentRequest = { prompt: 'test', directory: server.directory, ...server.environment.stepModels.raster_step01, environment: server.environment,
    onEvent: async e => { received.push(e.type); } };
  assert.equal((await runAgent(request)).summary, '原样的自然语言');
  const protocol = await server.protocol();
  assert.equal(protocol.find(message => message.method === 'thread/start').params.model, 'gpt-6.3-astra');
  assert.equal(protocol.find(message => message.method === 'turn/start').params.effort, 'xhigh');
  assert.deepEqual(received, ['thread.started', 'item.completed']);
  const failed = await rasterAppServer(t, '', {}, 'failed');
  await assert.rejects(runAgent({ ...request, environment: failed.environment, threadId: 'thread-2' }), Error);
  assert.equal((await failed.protocol()).find(message => message.method === 'thread/resume').params.threadId, 'thread-2');
  const ended = await rasterAppServer(t, '', {}, 'eof');
  const waits: number[] = [];
  const runtime = new AgentRuntime(1, async ms => { waits.push(ms); });
  await assert.rejects(runAgent({ ...request, environment: ended.environment }, runtime), Error);
  assert.equal(waits.length, retryDelays.retries);
});
checkDrawingLane(section);
