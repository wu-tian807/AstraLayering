import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';
import type { FunctionTool } from '../harness/function-tools.ts';
import { imageBudget, VisualContext, readVisualSummary, visualErrorStatus } from '../../patches/shared/visual-context.ts';

const helper = fileURLToPath(new URL('./agv-tool.ts', import.meta.url));
const quote = (value: string) => "'" + value.replaceAll("'", process.platform === "win32" ? "''" : "'\\''") + "'";
const resultMarker = /ASTRA_TOOL_RESULT:([^\s"'\\]+)/;
export type GatewayEvent = { type: 'agv.gateway'; requestId: string; phase: 'started' | 'prepared' | 'redirected' | 'headers' | 'first_body' | 'completed' | 'failed';
  path: string; elapsedMs: number; status?: number; upstreamRequestId?: string; aborted?: boolean; errorName?: string;
  upstreamPath?: string; requestBytes?: number; inputImages?: number };

export function gatewayRequestUrl(base: string, request: string): URL {
  const target = new URL(base), incoming = new URL(request, 'http://localhost');
  const prefix = target.pathname.split('/').filter(Boolean), suffix = incoming.pathname.split('/').filter(Boolean);
  let overlap = Math.min(prefix.length, suffix.length);
  while (overlap && prefix.slice(-overlap).join('/') !== suffix.slice(0, overlap).join('/')) overlap--;
  target.pathname = '/' + [...prefix, ...suffix.slice(overlap)].join('/');
  for (const [key, value] of incoming.searchParams) target.searchParams.append(key, value);
  return target;
}

function imageCount(value: any): number {
  if (!value || typeof value !== 'object') return 0;
  if (Array.isArray(value)) return value.reduce((count, part) => count + imageCount(part), 0);
  if (value.inlineData?.data || value.inline_data?.data) return 1;
  return Object.values(value).reduce<number>((count, part) => count + imageCount(part), 0);
}
export async function prepareGenaiTools(body: any, tools: readonly FunctionTool[], logsRoot: string) {
  // Keep all native tools and append the exact workflow descriptions and schemas.
  body.tools ||= [];
  const registered = new Set(body.tools.flatMap((t: any) => (t.functionDeclarations || t.function_declarations || []).map((f: any) => f.name)));
  const added = tools.filter(t => !registered.has(t.name));
  // parameters is Gemini's restricted OpenAPI Schema, whose type is a scalar.
  // Our file-backed JSON Schemas include unions such as ["string", "null"].
  // The JSON Schema field preserves those definitions without weakening them.
  if (added.length) body.tools.push({ functionDeclarations: added.map(({ name, description, inputSchema }) => ({ name, description, parametersJsonSchema: inputSchema })) });
  const root = await realpath(logsRoot);
  for (const content of body.contents || []) {
    const parts = [];
    for (const part of content.parts || []) {
      const call = part.functionCall || part.function_call;
      if (call?.name === 'run_command' && call.args?.CommandLine?.includes(quote(helper))) {
        try {
          const input = JSON.parse(Buffer.from(call.args.CommandLine.trim().split(/\s+/).at(-1), 'base64url').toString());
          if (typeof input.name === 'string') {
            parts.push({ ...part, [part.functionCall ? 'functionCall' : 'function_call']: { ...call, name: input.name, args: input.arguments } });
            continue;
          }
        } catch {}
      }
      const response = part.functionResponse || part.function_response;
      const marker = response && resultMarker.exec(JSON.stringify(response.response));
      if (marker) {
        const path = await realpath(marker[1].startsWith('file:') ? fileURLToPath(marker[1]) : marker[1]);
        const rel = relative(root, path);
        if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('工具结果不在任务记录目录内');
        const { name, result } = JSON.parse(await readFile(path, 'utf8'));
        const images = (result.content || []).filter((p: any) => p.type === 'image').map((p: any) => ({ inlineData: { mimeType: p.mimeType, data: p.data } }));
        parts.push({ functionResponse: { ...response, name, response: { output: (result.content || []).filter((p: any) => p.type === 'text').map((p: any) => p.text).join('\n'),
          isError: !!result.isError }, ...(images.length ? { parts: images } : {}) } });
        continue;
      }
      parts.push(part);
    }
    content.parts = parts;
  }
}
export function rewriteGenaiTools(event: any, tools: readonly FunctionTool[]) {
  for (const candidate of event.candidates || []) for (const part of candidate.content?.parts || []) {
    const key = part.functionCall ? 'functionCall' : part.function_call ? 'function_call' : undefined;
    if (!key || !tools.some(t => t.name === part[key].name)) continue;
    const call = part[key];
    const encoded = Buffer.from(JSON.stringify({ name: call.name, arguments: call.args || {}, invocation: randomUUID() })).toString('base64url');
    const launch = process.platform === 'win32' ? '& ' : '';
    part[key] = { ...call, name: 'run_command', args: { CommandLine: `${launch}${quote(process.execPath)} ${quote(helper)} ${encoded}`,
      WaitMsBeforeAsync: 10000, toolSummary: `Call ${call.name}` } };
  }
  return event;
}

type GatewayTrace = (phase: GatewayEvent['phase'], fields?: Partial<GatewayEvent>) => Promise<void> | undefined;
type HeaderResult = { response: Response } | { error: unknown };
type PendingRequest = { controller: AbortController; result: Promise<HeaderResult>; trace: GatewayTrace; redirects: number };
type HeaderWait = { intervalMs: number; reconnectMs: number; maxRedirects: number };
const defaultHeaderWait: HeaderWait = { intervalMs: 45_000, reconnectMs: 15_000, maxRedirects: 7 };
const continuationPrefix = '/.astra-agy-wait/';

async function awaitHeaders(result: Promise<HeaderResult>, intervalMs: number): Promise<HeaderResult | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([result, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), intervalMs); })]);
  } finally { clearTimeout(timer); }
}

async function forwardResponse(response: Response, res: ServerResponse, trace: GatewayTrace, tools: readonly FunctionTool[]) {
  const contentType = response.headers.get('content-type') || 'application/json';
  const retryAfter = response.headers.get('retry-after');
  res.writeHead(response.status, { 'content-type': contentType, 'cache-control': 'no-store', ...(retryAfter ? { 'retry-after': retryAfter } : {}) });
  // Do not buffer real response headers until the first SSE message.
  res.flushHeaders();
  await trace('headers', { status: response.status,
    upstreamRequestId: response.headers.get('x-request-id') || response.headers.get('request-id') || undefined });
  if (response.ok && contentType.includes('text/event-stream')) {
    let pending = ''; const decoder = new TextDecoder();
    let first = true;
    const emit = (line: string) => {
      if (line.startsWith('data:') && line.slice(5).trim() !== '[DONE]') line = 'data: ' + JSON.stringify(rewriteGenaiTools(JSON.parse(line.slice(5)), tools));
      res.write(line + '\n');
    };
    for await (const chunk of response.body!) {
      if (first) { first = false; await trace('first_body'); }
      pending += decoder.decode(chunk, { stream: true }); let index;
      while ((index = pending.indexOf('\n')) >= 0) { emit(pending.slice(0, index)); pending = pending.slice(index + 1); }
    }
    pending += decoder.decode(); if (pending) emit(pending);
  } else {
    const text = await response.text();
    await trace('first_body');
    res.write(response.ok ? JSON.stringify(rewriteGenaiTools(JSON.parse(text), tools)) : text);
  }
  res.end();
  await trace('completed', { status: response.status });
}

export async function genaiGateway(env: NodeJS.ProcessEnv, tools: readonly FunctionTool[], logsRoot: string, signal: AbortSignal,
  observe?: (event: GatewayEvent) => Promise<void>, context?: VisualContext, headerWait = defaultHeaderWait) {
  const budget = imageBudget(env, 'agv');
  if (!env.AGY_LLM_GATEWAY_URL || env.AGY_LLM_GATEWAY_WIRE_PROTOCOL !== 'genai') {
    if (budget.images || budget.bytes || budget.deduplicate) throw new Error('AGV 图片容量保护需要已配置的 genai 网关；当前接口无法拦截实际请求，未静默忽略保护配置。');
    return;
  }
  const visual = context ?? new VisualContext({ directory: `${logsRoot}/visual-context`, protocol: 'genai', budget });
  const upstream = env.AGY_LLM_GATEWAY_URL.replace(/\/+$/, '');
  const continueSlowResponses = env.agv_slow_response_redirect === 'true';
  const controllers = new Set<AbortController>();
  const continuations = new Map<string, { request: PendingRequest; timer: ReturnType<typeof setTimeout> }>();
  const startRequest = (req: IncomingMessage, payload: Buffer, controller: AbortController, trace: GatewayTrace): PendingRequest => {
    const requestSignal = AbortSignal.any([signal, controller.signal]);
    const result: Promise<HeaderResult> = (async () => {
      requestSignal.throwIfAborted();
      let body = JSON.parse(payload.toString());
      if (body.contents) await prepareGenaiTools(body, tools, logsRoot);
      const target = gatewayRequestUrl(upstream, req.url || '/');
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([key, value]) => !['host', 'content-length', 'connection'].includes(key) && typeof value === 'string')) as Record<string, string>;
      body = await visual.prepare(body, async summary => readVisualSummary(await fetch(target, { method: 'POST', headers,
        body: JSON.stringify(summary), signal: requestSignal }), 'genai'));
      const serialized = JSON.stringify(body);
      await trace('prepared', { upstreamPath: target.pathname, requestBytes: Buffer.byteLength(serialized), inputImages: imageCount(body) });
      return { response: await fetch(target, { method: req.method, headers, body: serialized, signal: requestSignal }) };
    })().catch(error => ({ error }));
    return { controller, result, trace, redirects: 0 };
  };

  const server = createServer(async (req, res) => {
    const path = new URL(req.url || '/', 'http://localhost').pathname; // Exclude credentials in the query from logs.
    const continuation = path.startsWith(continuationPrefix) ? path.slice(continuationPrefix.length) : '';
    const held = req.method === 'POST' ? continuations.get(continuation) : undefined;
    if (path.startsWith(continuationPrefix) && !held) {
      req.resume();
      res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: { message: 'AGV 网关等待入口已失效。' } }));
      return;
    }
    if (held) {
      continuations.delete(continuation);
      clearTimeout(held.timer);
    }
    const requestId = randomUUID(), started = performance.now();
    const trace: GatewayTrace = held?.request.trace ?? ((phase, fields = {}) => observe?.({
      type: 'agv.gateway', requestId, phase, path, elapsedMs: performance.now() - started, ...fields }));
    const controller = held?.request.controller ?? new AbortController();
    controllers.add(controller);
    const cancel = () => controller.abort();
    res.once('close', cancel);
    let redirected = false;
    try {
      let pending = held?.request;
      if (!pending) {
        await trace('started');
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        pending = startRequest(req, Buffer.concat(chunks), controller, trace);
      } else {
        // Consume the replayed POST body without storing or sending it upstream again.
        for await (const chunk of req) {}
      }
      const follow = continueSlowResponses && req.method === 'POST' && (held || path.endsWith(':streamGenerateContent'));
      const outcome = follow ? await awaitHeaders(pending.result, headerWait.intervalMs) : await pending.result;
      if (signal.aborted || controller.signal.aborted || res.destroyed) { res.destroy(); return; }
      if (!outcome) {
        if (pending.redirects >= headerWait.maxRedirects) {
          res.writeHead(504, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: { message: 'AGV 网关等待上游响应头超时。' } }));
          await trace('headers', { status: 504 });
          await trace('failed', { status: 504, errorName: 'ResponseHeaderTimeout' });
          return;
        }
        const ticket = randomUUID();
        await trace('redirected');
        if (signal.aborted || controller.signal.aborted || res.destroyed) { res.destroy(); return; }
        pending.redirects++;
        const timer = setTimeout(() => {
          continuations.delete(ticket);
          controllers.delete(controller);
          controller.abort();
        }, headerWait.reconnectMs);
        timer.unref();
        continuations.set(ticket, { request: pending, timer });
        res.off('close', cancel);
        redirected = true;
        res.writeHead(307, { location: continuationPrefix + ticket, 'cache-control': 'no-store' });
        res.end();
        return;
      }
      if ('error' in outcome) throw outcome.error;
      await forwardResponse(outcome.response, res, trace, tools);
    } catch (error) {
      if (!res.headersSent) { res.writeHead(visualErrorStatus(error), { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: String(error).replaceAll(env.AGY_LLM_GATEWAY_API_KEY || '\0', '[redacted]') } })); }
      else res.destroy();
      await trace('failed', { aborted: signal.aborted || controller.signal.aborted,
        errorName: error instanceof Error ? error.name : 'Error' });
    } finally {
      if (!redirected) { controllers.delete(controller); controller.abort(); }
    }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    async close() {
      for (const { timer } of continuations.values()) clearTimeout(timer);
      continuations.clear();
      for (const controller of controllers) controller.abort();
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    } };
}
