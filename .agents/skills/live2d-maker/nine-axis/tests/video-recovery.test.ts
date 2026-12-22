import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { generateVideo, produceLeftVideo, producePitchVideos, produceCornerVideos, type VideoJob, type VideoJobStore } from '../turn.ts';

const api = { provider: 'openai' as const, baseUrl: 'https://video.test/v1', apiKey: 'fixture-secret', model: 'fixture-model' };
const dnsFailure = () => new TypeError('fetch failed', { cause: Object.assign(new Error('DNS failed'), { code: 'ENOTFOUND' }) });
const options = { poll: 1, retryDelay: 1 };

test('a pending submission respects the video deadline and caller cancellation without replay', async t => {
  const controller = new AbortController();
  let submissions = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const signal = init.signal!;
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      if (++submissions === 2) controller.abort();
    });
  });
  // AbortSignal.timeout uses an unref'ed timer. Keep this fixture alive until it fires.
  const guard = setTimeout(() => controller.abort(), 2000);
  t.after(() => clearTimeout(guard));
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), { timeout: 20, signal: controller.signal }),
    { name: 'TimeoutError' });
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), { signal: controller.signal }),
    { name: 'AbortError' });
  assert.equal(submissions, 2);
});

for (const target of ['left', 'up', 'down', 'left-up', 'left-down']) test(`${target} resumes the persisted job after DNS retries exhaust, preserving completed siblings`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'video-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const front = join(root, 'nine-axis/step01_video'), corners = join(root, 'nine-axis/step02_angles/video');
  await mkdir(front, { recursive: true }); await mkdir(corners, { recursive: true });
  const colour = join(root, 'original.png'), face = join(root, 'face.svg');
  await sharp({ create: { width: 64, height: 64, channels: 3, background: '#edb' } }).png().toFile(colour);
  await writeFile(face, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect x="20" y="10" width="24" height="30"/></svg>');
  await writeFile(join(front, 'upper-body.png'), await readFile(colour));
  await writeFile(join(front, 'up.png'), 'up-first'); await writeFile(join(front, 'down.png'), 'down-first');
  let healthy = false;
  const posts = new Map<string, number>(), queries = new Map<string, number>();
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      const name = body.prompt;
      posts.set(name, (posts.get(name) ?? 0) + 1);
      return Response.json({ id: 'job-' + name, status: 'queued' });
    }
    const id = new URL(url).pathname.split('/')[3], name = id.slice(4);
    if (url.endsWith('/content')) return new Response('mp4:' + name);
    queries.set(name, (queries.get(name) ?? 0) + 1);
    if (name === target && !healthy) throw dnsFailure();
    return Response.json({ id, status: 'completed' });
  });
  const generate = (prompt: string, image: Buffer, value: any) => generateVideo(api, prompt, image, { ...value, ...options });
  const directory = target.startsWith('left-') ? corners : front;
  const names = target === 'left' ? ['left'] : target.startsWith('left-') ? ['left-up', 'left-down'] : ['up', 'down'];
  const run = () => target === 'left'
    ? produceLeftVideo(front, async () => ({ color: colour, source: { id: 'shadow', directory: root }, parts: [face] }), generate, 'left', { model: api.model })
    : target.startsWith('left-') ? produceCornerVideos(corners, front, generate, { up: 'left-up', down: 'left-down' }, { model: api.model })
      : producePitchVideos(front, front, generate, { up: 'up', down: 'down' }, { model: api.model });
  await assert.rejects(run(), Error);
  assert.equal(queries.get(target), 6, 'one query plus five network retries');
  const checkpoint = await readFile(join(directory, target + '.job.json'), 'utf8');
  assert.equal(JSON.parse(checkpoint).id, 'job-' + target);
  assert.ok(!checkpoint.includes(api.apiKey));
  const siblings = await Promise.all(names.filter(name => name !== target).map(async name => [name, await readFile(join(directory, name + '.mp4'))] as const));
  healthy = true; await run();
  const records = JSON.parse(await readFile(join(directory, 'videos.json'), 'utf8'));
  for (const name of names) {
    assert.equal(posts.get(name), 1, 'continue must not submit another paid job');
    assert.equal(records[name].videoId, 'job-' + name);
    assert.equal(await readFile(join(directory, name + '.mp4'), 'utf8'), 'mp4:' + name);
    await assert.rejects(access(join(directory, name + '.job.json')));
  }
  for (const [name, bytes] of siblings) assert.deepEqual(await readFile(join(directory, name + '.mp4')), bytes);
});

test('retryable query and download responses recover through the same bounded read policy', async t => {
  let posts = 0, queries = 0, downloads = 0, saved: VideoJob | undefined;
  const checkpoint: VideoJobStore = { read: async () => saved, write: async job => { saved = job; } };
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { posts++; return Response.json({ id: 'job', status: 'queued' }); }
    assert.equal(saved?.id, 'job', 'the ID is durable before the first query');
    if (url.endsWith('/content')) {
      downloads++;
      if (downloads === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
      return downloads === 2 ? new Response('', { status: 503 }) : new Response('mp4');
    }
    return ++queries === 1 ? new Response('', { status: 429 }) : Response.json({ status: 'completed' });
  });
  assert.equal((await generateVideo(api, 'turn', Buffer.from('png'), { ...options, checkpoint })).bytes.toString(), 'mp4');
  assert.equal(posts, 1); assert.equal(queries, 2); assert.equal(downloads, 3);
});

test('changed requests submit a new job and authentication failures are not retried', async t => {
  let saved: VideoJob | undefined, posts = 0, queries = 0;
  const checkpoint: VideoJobStore = { read: async () => saved, write: async job => { saved = job; } };
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ id: 'job-' + ++posts, status: posts === 1 ? 'queued' : 'completed' });
    if (url.endsWith('/content')) return new Response('mp4');
    queries++; return new Response('bad fixture-secret', { status: 401 });
  });
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), { ...options, checkpoint }), error =>
    error instanceof Error && error.message.includes('401') && !error.message.includes(api.apiKey));
  assert.equal(queries, 1);
  const original = saved;
  for (const changed of [
    { api, prompt: 'changed', image: Buffer.from('png') },
    { api: { ...api, model: 'different' }, prompt: 'turn', image: Buffer.from('png') },
    { api: { ...api, baseUrl: 'https://other.test' }, prompt: 'turn', image: Buffer.from('png') },
    { api, prompt: 'turn', image: Buffer.from('other-image') },
  ]) {
    saved = original;
    const result = await generateVideo(changed.api, changed.prompt, changed.image, { ...options, checkpoint });
    assert.equal(result.id, 'job-' + posts);
    assert.equal(saved?.id, result.id);
  }
  assert.equal(posts, 5); assert.equal(queries, 1);
});

test('a paid submission can recover from five failures before transmission', async t => {
  const failures = [
    { code: 'ENOTFOUND' }, { code: 'ECONNREFUSED' }, { code: 'ETIMEDOUT', syscall: 'connect' },
    { code: 'UND_ERR_CONNECT_TIMEOUT' }, { code: 'UND_ERR_SOCKET', socket: { bytesWritten: 0 } },
  ];
  const requests: unknown[] = [], progress: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response('mp4');
    requests.push(init.body);
    if (failures.length) throw new TypeError('fetch failed', { cause: failures.shift() });
    return Response.json({ id: 'job', status: 'completed' });
  });
  const result = await generateVideo(api, 'turn', Buffer.from('png'), { ...options, progress: message => progress.push(message) });
  assert.equal(result.id, 'job');
  assert.equal(requests.length, 6);
  assert.equal(new Set(requests).size, 1);
  assert.equal(progress.length, 6);
  assert.ok(progress.every(message => !message.includes(api.apiKey)));
});

test('submission retries stop at five or immediately on cancellation during backoff', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => { throw dnsFailure(); });
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), options));
  assert.equal(calls.mock.callCount(), 6);
  const controller = new AbortController();
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), {
    ...options, signal: controller.signal, progress: () => controller.abort(),
  }), { name: 'AbortError' });
  assert.equal(calls.mock.callCount(), 7);
});

test('a lost MiniMax receipt or ambiguous disconnect never replays the paid POST', async t => {
  const mini = { ...api, provider: 'minimax' as const, model: 'MiniMax-H3' };
  const outcomes = [
    { code: 'UND_ERR_SOCKET' }, { code: 'UND_ERR_SOCKET', socket: { bytesWritten: 128 } },
    { code: 'ECONNRESET' }, { code: 'ETIMEDOUT' }, { code: 'UND_ERR_HEADERS_TIMEOUT' },
    new Response('{'), Response.json({}), new Response('', { status: 401 }), new Response('', { status: 503 }),
  ];
  let current: typeof outcomes[number];
  const calls = t.mock.method(globalThis, 'fetch', async () => {
    if (current instanceof Response) return current;
    throw new TypeError('fetch failed', { cause: current });
  });
  for (current of outcomes) {
    calls.mock.resetCalls();
    await assert.rejects(generateVideo(mini, 'turn', Buffer.from('png'), options));
    assert.equal(calls.mock.callCount(), 1);
  }
});

test('cancellation stops read retries', async t => {
  let requests = 0;
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ id: 'job', status: 'queued' });
    requests++; controller.abort(new Error('stop')); throw dnsFailure();
  });
  await assert.rejects(generateVideo(api, 'turn', Buffer.from('png'), { ...options, signal: controller.signal }));
  assert.equal(requests, 1, 'abort never starts another query');
});

for (const [caseName, record] of [
  ['missing ID', JSON.stringify({ version: 1, requestHash: '0'.repeat(64) })],
  ['invalid JSON', '{'],
]) test(`continue submits a fresh request for a video record with ${caseName}`, async t => {
  const root = await mkdtemp(join(tmpdir(), 'video-missing-id-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pending = join(root, 'up.job.json');
  await writeFile(join(root, 'upper-body.png'), 'first frame');
  await writeFile(join(root, 'down.mp4'), 'finished sibling');
  await writeFile(pending, record);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${new URL(url).pathname}`);
    if (init?.method === 'POST') {
      assert.equal(JSON.parse(String(init.body)).prompt, 'up');
      return Response.json({ id: 'new-up', status: 'completed' });
    }
    return new Response('fresh video');
  });
  await producePitchVideos(root, root, (prompt, image, context) => generateVideo(api, prompt, image, { ...context, ...options }),
    { up: 'up', down: 'down' }, { model: api.model });
  assert.deepEqual(calls, ['POST /v1/videos', 'GET /v1/videos/new-up/content']);
  assert.equal(await readFile(join(root, 'up.mp4'), 'utf8'), 'fresh video');
  assert.equal(await readFile(join(root, 'down.mp4'), 'utf8'), 'finished sibling');
  assert.equal(JSON.parse(await readFile(join(root, 'videos.json'), 'utf8')).up.videoId, 'new-up');
  await assert.rejects(access(pending), { code: 'ENOENT' });
});
