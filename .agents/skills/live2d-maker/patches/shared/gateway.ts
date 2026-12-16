import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VisualContext, readVisualSummary, visualErrorStatus, VisualContextError } from './visual-context.ts';
import { repairFailedEvents } from './responses.ts';

export function gatewayRequestUrl(base: string, request: string): URL {
  const target = new URL(base), incoming = new URL(request, 'http://localhost');
  const prefix = target.pathname.split('/').filter(Boolean), suffix = incoming.pathname.split('/').filter(Boolean);
  let overlap = Math.min(prefix.length, suffix.length);
  while (overlap && prefix.slice(-overlap).join('/') !== suffix.slice(0, overlap).join('/')) overlap--;
  target.pathname = '/' + [...prefix, ...suffix.slice(overlap)].join('/');
  for (const [key, value] of incoming.searchParams) target.searchParams.append(key, value);
  return target;
}

type Handler = (req: IncomingMessage, res: ServerResponse, prefix: string) => Promise<void>;
export type GatewayRoute = { url: string; close(): Promise<void> };

// One loopback listener per workflow process. Each caller leases a private route,
// so concurrent sessions never share an upstream, credentials or visual history.
function createGateway() {
  const routes = new Map<string, Handler>();
  const server = createServer((req, res) => {
    const match = /^\/(\w[\w-]*)(\/.*)$/.exec(req.url ?? '');
    const handler = match && routes.get(match[1]);
    if (!match || !handler) { req.resume(); res.writeHead(404).end(); return; }
    req.url = match[2];
    void handler(req, res, '/' + match[1]).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
  });
  server.listen(0, '127.0.0.1');
  const ready = once(server, 'listening').then(() => (server.address() as { port: number }).port);
  return { server, routes, ready };
}
let shared: ReturnType<typeof createGateway> | undefined;

export async function registerGatewayRoute(signal: AbortSignal, handler: Handler, dispose: () => void): Promise<GatewayRoute> {
  signal.throwIfAborted();
  const gateway = shared ??= createGateway();
  const id = randomUUID();
  gateway.routes.set(id, handler);
  const close = async () => {
    if (!gateway.routes.delete(id)) return;
    signal.removeEventListener('abort', cancel);
    dispose();
    if (gateway.routes.size) return;
    shared = undefined;
    await new Promise<void>(done => {
      gateway.server.close(() => done());
      gateway.server.closeAllConnections();
    });
  };
  const cancel = () => { void close(); };
  try {
    const port = await gateway.ready;
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    return { url: `http://127.0.0.1:${port}/${id}`, close };
  } catch (error) { await close(); throw error; }
}

const transportHeaders = new Set(['host', 'connection', 'transfer-encoding', 'content-length', 'accept-encoding',
  'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'upgrade', 'trailer', 'te']);
export function upstreamHeaders(req: IncomingMessage) {
  return Object.fromEntries(Object.entries(req.headers).filter(([key, value]) =>
    !transportHeaders.has(key) && typeof value === 'string')) as Record<string, string>;
}

type ChatAdapter = { prepareChat(raw: Buffer, headers: Record<string, string>): Promise<string | undefined> };

export async function modelGateway(upstream: string, context: VisualContext | ChatAdapter, signal: AbortSignal,
  redact: (value: string) => string = value => value, repairSse = false): Promise<GatewayRoute> {
  const lifetime = new AbortController();
  const chat = 'prepareChat' in context;
  const responses = !chat && context.options.protocol === 'responses';
  const budget = !chat && context.options.budget;
  return registerGatewayRoute(signal, async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const requestSignal = AbortSignal.any([signal, lifetime.signal, controller.signal]);
    try {
      const target = gatewayRequestUrl(upstream, req.url!);
      const headers = upstreamHeaders(req);
      const send = (url: URL, method: string, body?: Uint8Array<ArrayBuffer> | string) =>
        fetch(url, { method, headers, body, redirect: 'manual', signal: requestSignal });
      const inference = responses ? /\/responses(?:\/compact)?$/.test(target.pathname)
        : /\/messages(?:\/count_tokens)?$/.test(target.pathname);
      let body: Uint8Array<ArrayBuffer> | string | undefined;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        body = raw;
        if (chat && req.method === 'POST' && /\/chat\/completions\/?$/.test(target.pathname)) {
          body = await context.prepareChat(raw, headers) ?? raw;
        } else if (!chat && inference && budget && (budget.images || budget.bytes || budget.deduplicate)) {
          if (headers['content-encoding'] && headers['content-encoding'] !== 'identity') {
            throw new VisualContextError('图片容量保护需要未压缩的 JSON 请求。');
          }
          const original = JSON.parse(raw.toString('utf8'));
          if (responses && (original.previous_response_id || original.conversation || !Array.isArray(original.input))) {
            throw new VisualContextError('Codex 图片容量保护需要完整的 Responses input 历史。');
          }
          const prepared = await context.prepare(original, async summary => {
            const url = new URL(target);
            url.pathname = url.pathname.replace(responses ? /\/compact$/ : /\/count_tokens$/, '');
            const summaryHeaders = { ...headers };
            // A summary is a separate request. Never reuse the parent request's idempotency key.
            for (const key of ['idempotency-key', 'x-client-request-id', 'x-codex-turn-state']) delete summaryHeaders[key];
            const response = await fetch(url, { method: 'POST', headers: summaryHeaders, body: JSON.stringify(summary),
              signal: requestSignal, redirect: 'manual' });
            return readVisualSummary(response, context.options.protocol);
          });
          body = JSON.stringify(prepared);
        }
      }
      const response = await send(target, req.method!, body);
      const responseHeaders = Object.fromEntries([...response.headers.entries()].filter(([key]) =>
        !transportHeaders.has(key) && key !== 'content-encoding' && key !== 'location'));
      res.writeHead(response.status, responseHeaders);
      res.flushHeaders();
      if (!response.body) { res.end(); return; }
      if (repairSse && responses && inference && response.ok && response.headers.get('content-type')?.includes('text/event-stream')) {
        await pipeline(Readable.from(repairFailedEvents(response.body)), res, { signal: requestSignal });
      } else await pipeline(Readable.from(response.body), res, { signal: requestSignal });
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const status = visualErrorStatus(error);
      const type = status === 413 ? 'request_too_large' : status < 500 ? 'invalid_request_error' : 'api_error';
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type, message: redact(String(error)) } }));
    }
  }, () => lifetime.abort());
}
