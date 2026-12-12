import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { modelGateway } from '../../patches/shared/gateway.ts';
import { imageCount, VisualContext } from '../../patches/shared/visual-context.ts';
import { genaiGateway } from '../agents/agv-gateway.ts';

async function fixture(t: TestContext, handler: RequestListener) {
  const directory = await mkdtemp(join(tmpdir(), 'shared-gateway-'));
  const server = createServer(handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const signal = new AbortController();
  t.after(async () => {
    signal.abort();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  return { directory, base: 'http://127.0.0.1:' + address.port, signal: signal.signal };
}
const post = (url: string, body: object = {}, auth = 'Bearer fixture') => fetch(url, {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: auth },
  signal: AbortSignal.timeout(6000),
});

test('three harnesses share a listener with isolated routes, credentials and lifetimes', async t => {
  const seen: string[] = [];
  const { directory, base, signal } = await fixture(t, (req, res) => {
    seen.push(req.url + ' ' + req.headers.authorization);
    req.resume();
    res.setHeader('content-type', 'application/json'); res.end('{}');
  });
  const claudeSignal = new AbortController();
  const [codex, claude, agy] = await Promise.all([
    modelGateway(base + '/codex/v1', new VisualContext({ directory, protocol: 'responses', budget: {} }), signal),
    modelGateway(base + '/claude', new VisualContext({ directory, protocol: 'anthropic', budget: {} }), claudeSignal.signal),
    genaiGateway({ AGY_LLM_GATEWAY_URL: base + '/agy', AGY_LLM_GATEWAY_WIRE_PROTOCOL: 'genai' }, [], directory, signal),
  ]);
  t.after(() => claude.close());
  assert.ok(agy);
  const urls = [codex.url, claude.url, agy.url];
  assert.equal(new Set(urls.map(url => new URL(url).origin)).size, 1);
  assert.equal(new Set(urls).size, 3);
  for (const response of await Promise.all([post(codex.url + '/responses', {}, 'C'),
    post(claude.url + '/v1/messages', {}, 'A'), post(agy.url + '/v1/models/model:generateContent', {}, 'G')])) {
    assert.equal(response.status, 200); await response.text();
  }
  assert.deepEqual(seen.sort(), ['/agy/v1/models/model:generateContent G', '/claude/v1/messages A', '/codex/v1/responses C']);
  claudeSignal.abort();
  assert.equal((await post(claude.url + '/v1/messages')).status, 404);
  await agy.close();
  assert.equal((await post(codex.url + '/responses')).status, 200);
  await codex.close();
  await assert.rejects(post(codex.url + '/responses'));
});

const failed = 'event: response.failed\r\ndata: {"type":"response.failed","response":{"id":"a","error":null}}\r\n\r\n';
const error = { type: 'invalid_request_error', code: 'context_length_exceeded', message: '超过容量' };
const tail = 'data: ' + JSON.stringify({ type: 'error', error }) + '\n\n';

test('only malformed failures are joined, across UTF-8, comments and CRLF boundaries, with no repeat request', async t => {
  let count = 0;
  const { base, directory, signal } = await fixture(t, (req, res) => {
    count++; req.resume();
    if (req.url === '/limit') { res.writeHead(429, { 'retry-after': '30' }).end('limited'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/eof/responses') { res.end(failed); return; }
    if (req.url === '/stall/responses') { res.write(failed); return; }
    if (req.url === '/normal/responses') { res.end(failed.replace('null', JSON.stringify(error)) + tail); return; }
    res.write(failed.slice(0, -1));
    const rest = Buffer.from('\n: keepalive\n\n' + tail);
    res.write(rest.subarray(0,-7)); setTimeout(() => res.end(rest.subarray(-7)), 5);
  });
  const context = new VisualContext({ directory, protocol: 'responses', budget: {} });
  const raw = await modelGateway(base, context, signal);
  const fixed = await modelGateway(base, context, signal, undefined, true);
  assert.equal(await (await post(raw.url + '/responses')).text(), failed + ': keepalive\n\n' + tail);
  const result = await (await post(fixed.url + '/responses')).text();
  assert.deepEqual(JSON.parse(result.split('data: ')[1]).response, { id: 'a', error });
  assert.equal(await (await post(fixed.url + '/normal/responses')).text(), failed.replace('null', JSON.stringify(error)) + tail);
  for (const path of ['eof', 'stall']) assert.equal(await (await post(fixed.url + '/' + path + '/responses')).text(), failed);
  const limit = await post(fixed.url + '/limit');
  assert.equal(limit.status, 429); assert.equal(limit.headers.get('retry-after'), '30');
  assert.equal(count, 6);
});

test('Responses projection keeps tool pairs and fresh images, recovers checkpoints and leaves thread inputs intact', async t => {
  const received: any[] = [];
  let truncate = true;
  const { directory, base, signal } = await fixture(t, async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()); received.push(body);
    if (body.input[0].role === 'user') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"response.output_text.delta","delta":"visual evidence"}\n\n');
      res.end(truncate ? '' : 'data: {"type":"response.completed","response":{"id":"summary"}}\n\n');
    } else res.end('{}');
  });
  const input = [{ type: 'function_call', name: 'preview', call_id: 'pair' },
    { type: 'function_call_output', call_id: 'pair', output: Array.from({ length: 52 }, (_, i) =>
      ({ type: 'input_image', image_url: 'data:image/png;base64,' + Buffer.from('img-' + i).toString('base64') })) }];
  const original = { model: 'fixture', input, tools: [{ type: 'function', name: 'preview' }] };
  const open = () => modelGateway(base, new VisualContext({ directory, protocol: 'responses', budget: { images: 49 } }), signal);
  const first = await open();
  assert.equal((await post(first.url + '/responses', original)).status, 400);
  assert.equal(received.length, 1);
  assert.ok(!(await readdir(directory)).includes('state.json'));
  truncate = false;
  assert.equal((await post(first.url + '/responses', original)).status, 200); await first.close();
  const resumed = await open();
  assert.equal((await post(resumed.url + '/responses', original)).status, 200);
  assert.deepEqual(received.map(body => imageCount(body, 'responses')), [48, 48, 4, 4]);
  assert.equal(received[1].tools, undefined); assert.deepEqual(received[2].tools, original.tools);
  assert.deepEqual(received[2], received[3]);
  assert.equal(received[2].input[1].call_id, received[2].input[0].call_id);
  assert.deepEqual(received[2].input[1].output.slice(-4), input[1].output!.slice(-4));
  assert.equal(imageCount(original, 'responses'), 52);
  assert.ok(!(await readdir(directory)).includes('images'));
});
