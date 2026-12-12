// Real official CLI + simulated models/APIs. No account, key or paid generation.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { AgentDispatcher } from '../../shared/agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { textResult } from '../../shared/harness/function-tools.ts';
import { toolDefinition } from '../../shared/harness/tool-config.ts';
import { readDefaultConfiguration } from '../../shared/default-configuration.ts';

const { values } = parseArgs({ options: { codex: { type: 'string' }, case: { type: 'string' } } });
if (values.case && !['disabled', 'repair', 'openai', 'gemini', 'sse', 'budget'].includes(values.case)) throw new Error('--case 必须为 disabled、repair、openai、gemini、sse 或 budget');
const root = await mkdtemp(join(tmpdir(), 'layering-native-image-smoke-'));
const png = await sharp({ create: { width: 32, height: 48, channels: 4, background: '#d1479580' } }).png().toBuffer();
function nanoObservation(background: string) {
  return sharp({ create: { width: 32, height: 48, channels: 3, background } })
    .composite([{ input: Buffer.from('<svg width="32" height="48"><rect x="8" y="8" width="16" height="32" fill="#414141"/></svg>') }]).png().toBuffer();
}
const nanoPng = await nanoObservation('#00ff00');
const counterpartPng = await nanoObservation('#ffffff');
const picture = join(root, 'input.png'); await writeFile(picture, png);
let turn = 0, generation = 0, protocol = 'openai';
const imageCalls: string[] = [];
let repairDefinitions: unknown;
const server = createServer(async (req, res) => {
  try {
    let bytes = Buffer.alloc(0); for await (const chunk of req) bytes = Buffer.concat([bytes, chunk]);
    if (req.url === '/chat/v1/responses') {
      assert.equal(req.headers.authorization, 'Bearer chat-fixture');
      const body = JSON.parse(bytes.toString());
      const modelTools = [...body.tools ?? [], ...body.input?.flatMap((item: { type: string; tools?: unknown[] }) =>
        item.type === 'additional_tools' ? item.tools ?? [] : []) ?? []];
      if (protocol === 'sse') {
        turn++;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"type":"response.failed","response":{"status":"failed","error":null}}\n\n');
        res.end('data: {"type":"error","error":{"code":"content_policy_violation","type":"invalid_request_error","message":"Image processing blocked due to content policy violation. fixture-marker"}}\n\n');
        return;
      }
      if (protocol === 'budget') {
        const index = ++turn;
        const count = (JSON.stringify(body.input).match(/"type":"input_image"/g) ?? []).length;
        assert.equal(count, [0, 48, 4, 4][index - 1]);
        if (index === 2) assert.equal(body.tools, undefined);
        if (index >= 3) assert.ok(JSON.stringify(body.input).includes('summary-marker'));
        const item = index === 1
          ? { type: 'function_call', name: 'pictures', call_id: 'batch', arguments: '{}' }
          : { type: 'message', id: 'msg-' + index, role: 'assistant', content: [{ type: 'output_text', text: index === 2 ? 'summary-marker' : 'done' }] };
        const response = { id: 'resp-' + index, status: 'completed', output: [item] };
        const events = [{ type: 'response.created', response: { id: response.id } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response }];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')); return;
      }
      if (protocol === 'disabled' || protocol === 'repair') {
        if (protocol === 'disabled') assert.ok(!JSON.stringify(modelTools).includes('imagegen'), 'undeclared native image tool reached the model request');
        else {
          assert.ok(JSON.stringify(modelTools).includes('krita'), 'drawing tool missing on main or repair');
          repairDefinitions ??= modelTools;
          assert.deepEqual(modelTools, repairDefinitions, 'main and repairs must keep the same tool definitions');
        }
        turn++;
        const id = `${protocol}_${turn}`;
        const item = protocol === 'repair' && turn % 2 === 1
          ? { type: 'function_call', name: 'krita', call_id: `krita-${turn}`, arguments: '{}' }
          : { type: 'message', id: `msg_${id}`, role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
        res.setHeader('content-type', 'text/event-stream');
        res.end(`data: ${JSON.stringify({ type: 'response.created', response: { id } })}\n\ndata: ${JSON.stringify({ type: 'response.output_item.done', item })}\n\ndata: ${JSON.stringify({ type: 'response.completed', response: { id, usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } })}\n\n`);
        return;
      }
      // Namespace tool definitions may be rendered into system instructions by Codex.
      assert.equal(modelTools.flatMap(tool => tool.tools ?? [tool]).filter(tool => tool.name === 'imagegen').length, 1, JSON.stringify(modelTools.map(t => [t.type,t.name])));
      assert.ok(!modelTools.some(tool => tool.name === 'image_gen' || tool.type === 'image_generation'));
      const index = ++turn, id = `resp_${protocol}_${index}`;
      const item = index <= 2 ? { type: 'function_call', name: 'imagegen',
        call_id: `image-${protocol}-${index}`, arguments: JSON.stringify({ prompt: 'Original image prompt',
          background: 'transparent', input_images: index === 2 ? [picture] : [] }) }
        : { type: 'message', id: `msg-${protocol}-${index}`, role: 'assistant', content: [{ type: 'output_text', text: 'done' }] };
      const events = [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id, usage: { input_tokens: 30, output_tokens: 10, total_tokens: 40 } } }];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('')); return;
    }
    const model = protocol === 'openai' ? 'gpt-image-2.5-flare' : 'gemini-nano-banana-2.1';
    if (protocol === 'gemini') {
      assert.equal(req.url, '/images/v1beta/models/gemini-nano-banana-2.1:generateContent');
      assert.equal(req.headers['x-goog-api-key'], 'image-fixture');
      const parts = JSON.parse(bytes.toString()).contents[0].parts;
      const replacingBackground = generation % 2 === 1;
      const references = parts.slice(1).map((part: { inlineData: { data: string } }) => Buffer.from(part.inlineData.data, 'base64'));
      if (replacingBackground) {
        assert.deepEqual(references, [nanoPng]);
        assert.match(parts[0].text, /#FFFFFF/i);
      } else {
        assert.ok(parts[0].text.replaceAll('\r\n', '\n').startsWith('Original image prompt\n\n'));
        assert.match(parts[0].text, /#00FF00/i);
        assert.deepEqual(references, generation ? [png] : []);
      }
      const image = replacingBackground ? counterpartPng : nanoPng;
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: image.toString('base64') } }] } }] }));
    } else {
      assert.equal(req.headers.authorization, 'Bearer image-fixture');
      if (generation) {
        assert.equal(req.url, '/images/v1/images/edits');
        const form = await new Request('http://localhost', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: new Uint8Array(bytes) }).formData();
        assert.equal(form.get('model'), model); assert.equal(form.get('prompt'), 'Original image prompt');
        const input = form.get('image') || form.get('image[]');
        assert.deepEqual(Buffer.from(await (input as File).arrayBuffer()), png);
      } else {
        assert.equal(req.url, '/images/v1/images/generations');
        const body = JSON.parse(bytes.toString()); assert.equal(body.model, model); assert.equal(body.prompt, 'Original image prompt');
      }
      res.end(JSON.stringify({ created: 1, data: [{ b64_json: png.toString('base64') }] }));
    }
    generation++; imageCalls.push(req.url!);
  } catch (error) { console.error(error); res.writeHead(500).end(String(error)); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const configuration = readDefaultConfiguration();
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
try {
  for (protocol of values.case ? [values.case] : ['disabled', 'repair', 'openai', 'gemini', 'sse', 'budget']) {
    turn = 0; generation = 0; imageCalls.length = 0;
    const directory = join(root, protocol), home = join(directory, 'codex-home'); await mkdir(home, { recursive: true });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !Object.hasOwn(configuration, key) && !key.startsWith('layering_') && !key.startsWith('LAYERING_')));
    const settings = loadWorkflowEnvironment({ ...env, CODEX_HOME: home,
      codex_repair_sse: ['gemini', 'disabled', 'sse'].includes(protocol) ? 'true' : 'false',
      codex_image_compact_threshold: protocol === 'budget' ? '49' : '',
      custom_provider: 'true', provider_base_url: base + '/chat/v1', provider_api_key: 'chat-fixture',
      default_image_model: protocol === 'openai' ? 'gpt-image-2.5-flare' : 'gemini-nano-banana-2.1',
      [`${protocol === 'openai' ? 'openai' : 'google'}_image_base_url`]: base + (protocol === 'openai' ? '/images/v1' : '/images/v1beta'),
      [`${protocol === 'openai' ? 'openai' : 'google'}_image_api_key`]: 'image-fixture' }, directory);
    if (values.codex) settings.codex.codexPathOverride = resolve(values.codex);
    if (protocol === 'disabled') settings.codex.config = { ...settings.codex.config, 'features.image_generation': true };
    const session = new AgentDispatcher({ environment: settings, cwd: directory, logDirectory: join(directory, 'agents') }).createSession();
    try {
      if (protocol === 'repair') {
        let painted = 0;
        const knowledge = stepKnowledge('raster-layering', 'step01');
        const tools = [{ name: 'krita', description: 'Local drawing fixture.', inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          execute: async () => { painted++; return textResult('painted'); } },
          ...knowledge.toolNames('main').filter(name => name !== 'krita' && name !== 'imagegen').map(name => ({
            ...toolDefinition(name),
            execute: async () => assert.fail('unexpected tool invocation: ' + name),
          }))];
        const task = { name: 'drawing fixture', prompt: 'Use Krita, then finish.', timeoutMs: 30_000 };
        const first = await session.run({ ...task, step: 'raster_step01', tools: knowledge.tools('main', tools) });
        assert.ok(first.threadId);
        const repair = { ...task, step: 'raster_step01_repair' as const, tools: knowledge.tools('repair', tools) };
        const second = await session.run(repair);
        await session.close();
        const continuation = new AgentDispatcher({ environment: settings, cwd: directory, logDirectory: join(directory, 'agents') }).createSession(first.threadId);
        let third;
        try { third = await continuation.run(repair); } finally { await continuation.close(); }
        assert.equal(second.threadId, first.threadId); assert.equal(third.threadId, first.threadId);
        assert.equal(painted, 3); assert.equal(turn, 6); assert.equal(generation, 0);
        console.log(JSON.stringify({ protocol, passed: true, sameThread: true, sameTools: true, kritaCalls: painted }));
        continue;
      }
      if (protocol === 'sse') {
        await assert.rejects(session.run({ step: 'raster_step03', name: 'failed stream', prompt: 'Fixture.', timeoutMs: 15000 }),
          /fixture-marker/);
        assert.equal(turn, 1);
        console.log(JSON.stringify({ protocol, passed: true, turn }));
        continue;
      }
      if (protocol === 'budget') {
        const task = { step: 'raster_step03' as const, name: 'budget fixture', prompt: 'Inspect.', timeoutMs: 20000,
          tools: [{ name: 'pictures', description: 'fixture', inputSchema: { type: 'object' },
            execute: async () => ({ success: true, contentItems: Array.from({ length: 52 }, () => ({
              type: 'inputImage' as const, imageUrl: 'data:image/png;base64,' + png.toString('base64'),
            })) }) }] };
        const first = await session.run(task);
        await session.close();
        assert.ok(first.threadId);
        const next = new AgentDispatcher({ environment: settings, cwd: directory, logDirectory: join(directory, 'agents') }).createSession(first.threadId);
        try { assert.equal((await next.run(task)).threadId, first.threadId); } finally { await next.close(); }
        assert.equal(turn, 4);
        console.log(JSON.stringify({ protocol, passed: true, turn, resumed: true }));
        continue;
      }
      if (protocol === 'disabled') {
        const task = { step: 'raster_step03' as const, name: 'manual fixture', prompt: 'Return done.', imageGeneration: true, timeoutMs: 30_000 };
        const first = await session.run(task);
        assert.ok(first.threadId);
        await session.close();
        const continuation = new AgentDispatcher({ environment: settings, cwd: directory, logDirectory: join(directory, 'agents') }).createSession(first.threadId);
        let second;
        try { second = await continuation.run(task); } finally { await continuation.close(); }
        assert.equal(first.threadId, second.threadId);
        assert.equal(turn, 2); assert.equal(generation, 0);
        assert.deepEqual(first.images, []); assert.deepEqual(second.images, []);
        console.log(JSON.stringify({ protocol, passed: true, nativeToolAbsent: true, turns: turn }));
        continue;
      }
      const saved: string[] = [];
      const result = await session.run({ step: 'part_simplify', name: 'dynamic fixture', prompt: 'Run the simulated image fixture.',
        imageGeneration: true, timeoutMs: 90_000, onImageSaved: async image => { saved.push(image.savedPath); } });
      assert.deepEqual(saved, result.images.map(image => image.savedPath));
      assert.equal(generation, protocol === 'gemini' ? 4 : 2); assert.equal(result.images.length, 2);
      for (const image of result.images) {
        const output = relative(join(directory, 'step05_simplified/workspace/generated'), image.savedPath);
        assert.ok(output && !isAbsolute(output) && output.split(sep)[0] !== '..');
        assert.equal((await sharp(image.savedPath).metadata()).hasAlpha, true);
        if (protocol === 'openai') assert.deepEqual(await sharp(image.savedPath).raw().toBuffer(), await sharp(png).raw().toBuffer());
        else {
          const { data, info } = await sharp(image.savedPath).raw().toBuffer({ resolveWithObject: true });
          assert.equal(info.width, 32); assert.equal(info.height, 48); assert.equal(data[3], 0);
          assert.deepEqual([...data.subarray((24 * 32 + 16) * 4, (24 * 32 + 16) * 4 + 4)], [65, 65, 65, 255]);
        }
      }
      const resumed = await session.run({ step: 'part_simplify', name: 'resume fixture', prompt: 'Finish.' });
      assert.equal(resumed.threadId, result.threadId);
      assert.deepEqual(await readFile(picture), png);
      console.log(JSON.stringify({ protocol, passed: true, images: result.images.length, resumed: true, imageCalls }));
    } finally { await session.close(); }
  }
} finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
