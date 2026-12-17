import { withCodex } from './fake-codex.ts';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { loadWorkflowEnvironment } from '../harness/environment.ts';
import { AgentDispatcher } from '../agents/dispatcher.ts';
import { preflightAgentSteps } from '../agents/preflight.ts';
import { fakeAppServer } from '../../part-layering/tests/fake-app-server.ts';
import { nodeExecutables } from '../../part-layering/tests/node-executables.ts';
import { fakeDebug } from './fake-codex.ts';
import { imageGenerationTool } from '../agents/images.ts';
import { runAgent } from '../raster/agent.ts';
import { textResult } from '../harness/function-tools.ts';


for (const resumed of [false, true]) test(`Krita-only step03 disables native imagegen on thread/${resumed ? 'resume' : 'start'} despite old settings`, async t => {
  const { root } = await fixture(t);
  const server = await fakeAppServer(root, [{ tool: 'krita', arguments: {} }], 'completed', [],
    { finalText: '{"status":"completed","summary":"painted in Krita"}' });
  const environment = withCodex(loadWorkflowEnvironment({
    default_image_model: 'gpt-image-2.5-flare', raster_step03_image_model: 'codex-native',
    layering_raster_step03_image_model: 'gemini-nano-banana-2.1' }, root), server.executable);
  assert.equal(environment.stepImages.raster_step03, undefined);
  assert.equal(imageGenerationTool(environment, 'raster_step03', root), undefined);
  // Simulate user-level settings: the explicit per-thread false must win.
  environment.codex.config = { features: { image_generation: true }, 'features.image_generation': true };
  let painted = 0;
  const result = await runAgent({ directory: root, step: 'raster_step03', model: 'gpt-6.1-sol', effort: 'medium',
    prompt: 'Paint in Krita.', ...(resumed ? { threadId: 'native-thread' } : {}), environment, onEvent: async () => {},
    tools: [{ name: 'krita', description: 'fixture', inputSchema: { type: 'object' },
      execute: async () => { painted++; return textResult('painted'); } }] });
  assert.equal(result.status, 'completed'); assert.equal(painted, 1);
  const protocol = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  const thread = protocol.find(event => event.method === (resumed ? 'thread/resume' : 'thread/start'));
  assert.equal(thread.params.config['features.image_generation'], false);
  assert.equal(thread.params.config['features.unified_exec'], true);
  assert.deepEqual(thread.params.dynamicTools.map((tool: any) => tool.name), ['krita', 'report_blocker']);
});

test('native transport rejects an explicit imagegen opt-in for a manual workflow step', async t => {
  const { root } = await fixture(t);
  const server = await fakeAppServer(root, []);
  const environment = withCodex(loadWorkflowEnvironment({}, root), server.executable);
  const session = new AgentDispatcher({ environment, cwd: root }).createSession('native-thread');
  try {
    await session.run({ step: 'raster_step03', name: 'manual step', prompt: 'fixture', imageGeneration: true });
  } finally { await session.close(); }
  const protocol = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(protocol.find(event => event.method === 'thread/resume').params.config['features.image_generation'], false);
});

test('raster 自定义框选工具与两种生图兼容，保留配置与会话', async t => {
  const { root } = await fixture(t);
  const server = await fakeAppServer(root, [{ tool: 'annotate_review_regions', arguments: {} }]);
  let source = await readFile(server.executable, 'utf8');
  source = source.replace('#!/usr/bin/env node', `#!${process.execPath}`)
    .replace('const calls =', `${fakeDebug()}\nconst calls =`)
    .replace('文件已保存，不返回 JSON。', '{"status":"completed","summary":"inspected"}');
  await writeFile(server.executable, source);
  const environment = withCodex(loadWorkflowEnvironment({
    raster_step01_image_model: 'gpt-image-2.5-flare',
    openai_image_base_url: 'https://image.example/v1', openai_image_api_key: 'fixture' }, root), server.executable);
  let called = 0;
  const result = await runAgent({ directory: root, step: 'raster_step01', model: 'gpt-6-astra', effort: 'xhigh',
    prompt: 'inspect', threadId: 'native-thread', environment, onEvent: async () => {},
    tools: [{ name: 'annotate_review_regions', description: 'fixture', inputSchema: { type: 'object' },
      execute: async () => { called++; return textResult('located'); } }] });
  assert.equal(result.status, 'completed'); assert.equal(called, 1);
  const protocol = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(protocol.some(event => event.method === 'thread/resume'));
  const resume = protocol.find(event => event.method === 'thread/resume').params;
  assert.equal(resume.config['features.image_generation'], false);
  assert.equal(resume.dynamicTools.filter((t: any) => t.name === 'imagegen').length, 1);
  const native = await runAgent({ directory: root, step: 'raster_step01', model: 'gpt-6-astra', effort: 'xhigh',
    prompt: 'native inspect', environment: withCodex(loadWorkflowEnvironment({}, root), server.executable), onEvent: async () => {},
    tools: [{ name: 'annotate_review_regions', description: 'fixture', inputSchema: { type: 'object' }, execute: async () => textResult('located') }] });
  assert.equal(native.status, 'completed');
  const latest = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(latest.findLast(event => event.method === 'thread/start').params.config['features.image_generation'], true);
  // The catalog's tool_mode would hide these tools behind code mode's script; every model calls them directly.
  const argv: string[] = JSON.parse(await readFile(server.argv, 'utf8'));
  for (const config of ['features.code_mode=false', 'features.code_mode_only=false']) assert.ok(argv.includes(config), config);
  const catalog = argv.findLast(value => value.startsWith('model_catalog_json='))!;
  const models = JSON.parse(await readFile(JSON.parse(catalog.slice('model_catalog_json='.length)), 'utf8')).models;
  assert.deepEqual(models.map((model: { tool_mode: unknown }) => model.tool_mode), [null]);
});
async function fixture(t: TestContext) {
  nodeExecutables(t);
  const root = await mkdtemp(join(tmpdir(), 'codex-native-images-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executable = join(root, 'codex.mjs');
  await writeFile(executable, `#!${process.execPath}\n${fakeDebug()}\n`, { mode: 0o700 });
  return { root, executable };
}
test('normal/depth use opaque data transport in imagegen generation and editing without matting', async t => {
  const { root, executable } = await fixture(t);
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#8080ff' } }).png().toBuffer();
  const input = join(root, 'input.png'); await writeFile(input, png);
  let calls = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const args = req.headers['content-type']?.startsWith('multipart')
      ? Object.fromEntries(await new Request('http://localhost', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: new Uint8Array(bytes) }).formData())
      : JSON.parse(bytes.toString());
    assert.equal(args.background, 'opaque'); assert.equal(args.prompt, 'normal data'); calls++;
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const settings = withCodex(loadWorkflowEnvironment({
    shadow_maps_image_model: 'gemini-nano-banana-2.1',
    google_image_base_url: `http://127.0.0.1:${(server.address() as any).port}/v1`,
    google_image_api_key: 'fixture', google_image_protocol: 'openai' }, root), executable);
  const tool = imageGenerationTool(settings, 'shadow_maps', join(root, 'output'))!;
  const result = await tool.execute({ prompt: 'normal data', input_images: [input] }, new AbortController().signal);
  const saved = JSON.parse((result.contentItems[0] as { text: string }).text).savedPath;
  assert.deepEqual(await readFile(saved), png); // absolute for the agent
  assert.equal(result.savedImagePath, saved);
  await tool.execute({ prompt: 'normal data', input_images: [] }, new AbortController().signal);
  assert.equal(calls, 2);
});

test('dynamic image tools share OpenAI/Gemini transports, preserve image bytes/alpha and isolate concurrent models', async t => {
  const { root, executable } = await fixture(t);
  const png = await sharp({ create: { width: 8, height: 12, channels: 4, background: '#d03e7780' } }).png().toBuffer();
  const calls: { url: string; prompt: string; model: string; refs: number }[] = [];
  const server = createServer(async (req, res) => {
    let bytes = Buffer.alloc(0); for await (const chunk of req) bytes = Buffer.concat([bytes, chunk]);
    let args: any, inputs: Buffer[];
    if (req.url?.includes(':generateContent')) {
      assert.equal(req.headers['x-goog-api-key'], 'google-secret');
      const body = JSON.parse(bytes.toString());
      args = { prompt: body.contents[0].parts[0].text, model: 'gemini-nano-banana-2.1' };
      inputs = body.contents[0].parts.slice(1).map((p: any) => Buffer.from(p.inlineData.data, 'base64'));
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: png.toString('base64') } }] } }] }));
    } else {
      assert.equal(req.headers.authorization, 'Bearer openai-secret');
      if (req.url?.endsWith('/edits')) {
        const form = await new Request('http://localhost', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: new Uint8Array(bytes) }).formData();
        args = Object.fromEntries(form); inputs = [];
        for (const [key, value] of form) if (key.startsWith('image')) inputs.push(Buffer.from(await (value as File).arrayBuffer()));
      } else { args = JSON.parse(bytes.toString()); inputs = []; }
      res.end(JSON.stringify({ created: 1, data: [{ b64_json: png.toString('base64') }] }));
    }
    for (const input of inputs) assert.deepEqual(input, png);
    calls.push({ url: req.url!, prompt: args.prompt, model: args.model, refs: inputs.length });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise<void>(done => server.close(() => done())); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const settings = withCodex(loadWorkflowEnvironment({
    PATH: process.env.PATH,
    part_simplify_image_model: 'gpt-image-2.5-flare', part_base_subject_image_model: 'gemini-nano-banana-2.1',
    openai_image_base_url: base + '/v1', openai_image_api_key: 'openai-secret',
    google_image_base_url: base + '/v1beta', google_image_api_key: 'google-secret' }, root), executable);
  const openai = imageGenerationTool(settings, 'part_simplify', join(root, 'openai'))!;
  const google = imageGenerationTool(settings, 'part_base_subject', join(root, 'google'), { runsRoot: root })!;
  const input = join(root, 'image.png'); await writeFile(input, png);
  const invoke = async (tool: typeof openai, count: number) => {
    const result = await tool.execute({ prompt: '不改写的原始提示词', input_images: Array(count).fill(input),
      background: 'transparent' }, new AbortController().signal);
    const output = await readFile(result.savedImagePath!);
    assert.equal((await sharp(output).metadata()).hasAlpha, true);
    assert.deepEqual(await sharp(output).raw().toBuffer(), await sharp(png).raw().toBuffer());
  };
  for (const n of [0, 2]) await Promise.all([invoke(openai, n), invoke(google, n)]);
  assert.deepEqual(calls.map(c => c.refs).sort(), [0,0,2,2]);
  assert.ok(calls.filter(c => c.model === 'gpt-image-2.5-flare').every(c => c.prompt === '不改写的原始提示词'));
  for (const call of calls.filter(c => c.model === 'gemini-nano-banana-2.1')) {
    assert.ok(call.prompt.replaceAll('\r\n', '\n').startsWith('不改写的原始提示词\n\n'));
  }
});

test('Codex switches from native generation to dynamic imagegen on resume and keeps products', async t => {
  const { root } = await fixture(t);
  const savedPath = join(root, 'existing.png'); await writeFile(savedPath, 'keep');
  const server = await fakeAppServer(root, [], 'completed', [{ type: 'imageGeneration', status: 'completed', savedPath }]);
  let source = await readFile(server.executable, 'utf8');
  source = source.replace('#!/usr/bin/env node', `#!${process.execPath}`);
  source = source.replace('const calls =', `${fakeDebug()}\nconst calls =`);
  await writeFile(server.executable, source);
  const settings = withCodex(loadWorkflowEnvironment({
    raster_step01_image_model: 'codex-native',
    openai_image_base_url: 'https://image.example/v1', openai_image_api_key: 'fixture' }, root), server.executable);
  const session = new AgentDispatcher({ environment: settings, cwd: root, logDirectory: join(root, 'logs') }).createSession();
  try {
    const a = await session.run({ step: 'raster_step01', name: 'complete', prompt: '原绘制任务' });
    settings.stepImages.raster_step01 = 'gpt-image-2.5-sunburst';
    const b = await session.run({ step: 'raster_step01', name: 'continue', prompt: '继续绘制任务' });
    assert.equal(a.threadId, b.threadId); assert.deepEqual(a.images, [{ savedPath }]);
    assert.deepEqual(b.images, []); // A stale native event cannot deliver a custom tool result.
    assert.equal(await readFile(savedPath, 'utf8'), 'keep');
    const records = (await readFile(server.capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const starts = records.filter(r => ['thread/start', 'thread/resume'].includes(r.method));
    assert.deepEqual(starts.map(r => r.method), ['thread/start', 'thread/resume']);
    assert.deepEqual(starts.map(r => r.params.config['features.image_generation']), [true, false]);
    assert.deepEqual(starts.map(r => r.params.dynamicTools.filter((tool: any) => tool.name === 'imagegen').length), [0, 1]);
  } finally { await session.close(); }
});

test('构造会话后才解析的 CLI 路径传给实际 App Server，不沿用构造时的入口快照', async t => {
  const {root} = await fixture(t), server = await fakeAppServer(root, []);
  const source = (await readFile(server.executable,'utf8')).replace('#!/usr/bin/env node', `#!${process.execPath}`)
    .replace('const calls =', `${fakeDebug()}\nconst calls =`);
  await writeFile(server.executable,source);
  const environment = loadWorkflowEnvironment({},root);
  const session = new AgentDispatcher({environment,cwd:root,logDirectory:join(root,'logs')}).createSession();
  environment.codex.codexPathOverride = server.executable;
  try {
    await session.run({name:'late-patch',prompt:'fixture',tools:[]},AbortSignal.timeout(5000));
    const protocol=(await readFile(server.capture,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(protocol.some(event=>event.method==='thread/start'));
  } finally {await session.close();}
});

test('workflow startup checks Codex account type without starting a thread or turn', async t => {
  for (const accountType of ['chatgpt', 'apiKey', null]) {
    const { root } = await fixture(t);
    const server = await fakeAppServer(root, [], 'completed', [], { accountType });
    const settings = withCodex(loadWorkflowEnvironment({ CODEX_HOME: join(root, 'profile') }, root), server.executable);
    const startup = preflightAgentSteps(settings, ['part_outline', 'clothing_outline']);
    if (accountType === 'chatgpt') await startup;
    else await assert.rejects(startup, /ChatGPT 账号登录/);
    const calls = (await readFile(server.capture, 'utf8')).trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(calls.map(item => item.method), ['initialize', 'initialized', 'account/read']);
  }
});

test('saved API login and a custom profile stop native image preflight before launching the CLI', async t => {
  const { root } = await fixture(t);
  const settings = withCodex(loadWorkflowEnvironment({ CODEX_HOME: root }, root), join(root, 'absent'));
  await writeFile(join(root, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'fixture' }));
  await assert.rejects(preflightAgentSteps(settings, ['part_outline']), /订阅路线/);
  await writeFile(join(root, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fixture' } }));
  await writeFile(join(root, 'config.toml'), 'model_provider = "other"\n');
  await assert.rejects(preflightAgentSteps(settings, ['part_outline']), /订阅路线/);
});

test('Codex native image starts only after the effective app server confirms ChatGPT account auth', async t => {
  for (const [accountType, allowed] of [['chatgpt', true], ['apiKey', false], [null, false]] as const) {
    const { root } = await fixture(t);
    const server = await fakeAppServer(root, [], 'completed', [], { accountType });
    const environment = loadWorkflowEnvironment({ CODEX_HOME: join(root, 'host-codex'), part_outline_image_model: 'codex-native' }, root);
    const agent = new AgentDispatcher({ environment, codexPathOverride: server.executable, cwd: root });
    const session = agent.createSession();
    try {
      const run = session.run({ step: 'clothing_preparation', name: 'image routed fixture', prompt: '工具：{image_generation_tool_name}' });
      if (allowed) await run;
      else await assert.rejects(run, /ChatGPT 账号登录/);
    } finally { await session.close(); }
    const calls = (await readFile(server.capture, 'utf8')).trim().split('\n').map(s => JSON.parse(s));
    assert.ok(calls.some(call => call.method === 'account/read'));
    const turn = calls.find(call => call.method === 'turn/start');
    assert.equal(!!turn, allowed);
    if (turn) {
      assert.match(turn.params.input[0].text, /image_gen\.imagegen/);
      assert.doesNotMatch(turn.params.input[0].text, /\{image_generation_tool_name\}/);
    }
  }
});

test('Codex native blocks a provider inherited from the host even when a ChatGPT login exists', async t => {
  const { root } = await fixture(t);
  const home = join(root, 'host-codex');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'config.toml'), 'model_provider = "bedrock"\n');
  const server = await fakeAppServer(root, [], 'completed', [], { accountType: 'chatgpt' });
  const environment = loadWorkflowEnvironment({ CODEX_HOME: home, part_outline_image_model: 'codex-native' }, root);
  const agent = new AgentDispatcher({ environment, codexPathOverride: server.executable, cwd: root });
  const session = agent.createSession();
  try { await assert.rejects(session.run({ step: 'part_outline', name: 'provider fixture', prompt: 'fixture' }), /订阅路线/); }
  finally { await session.close(); }
  await assert.rejects(readFile(server.capture), { code: 'ENOENT' });
});
