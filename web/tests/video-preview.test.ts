import { recordStep } from './execution-fixture.ts';
import assert from 'node:assert/strict';
import type { ReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { openPage } from './browser-page.ts';
import { startWorkbench } from './workbench-server.ts';

// A 12-second, 96px H.264/yuv420p moving test pattern; no external codec or
// video service is needed to exercise cover decoding and actual playback.
const fixtureVideo = fileURLToPath(new URL('./fixtures/video-preview.mp4', import.meta.url));
function assertPattern(pixels: number[]) {
  const colours = new Set<string>();
  for (let i = 0; i < pixels.length; i += 4) {
    assert.equal(pixels[i + 3], 255);
    colours.add(pixels.slice(i, i + 3).map(value => Math.floor(value / 32)).join(','));
  }
  assert.ok(colours.size > 8, `decoded frame has only ${colours.size} quantized colours, expected more than 8`);
}

test('video covers decode real frames, and unscaled output playback survives zoom and progress polling', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'video-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  const files = ['left', 'up', 'down'].map(name => 'videos/' + name + '.mp4');
  await mkdir(join(task, 'videos'), { recursive: true });
  for (const file of files) await copyFile(fixtureVideo, join(task, file));
  await recordStep(task, 'nine-axis/step01_video', 'completed', { outputs: files });
  const { url: origin } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t, { viewport: { width: 1400, height: 1000 } });
  if (!page) return;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { nineAxis: { available: false } } }));
  await page.goto(`${origin}/?name=case&page=preview&stage=6`);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll<HTMLImageElement>('[data-video-cover]')];
    return images.length === 3 && images.every(image => image.complete && image.naturalWidth > 0);
  });
  assert.equal(await page.locator('.flow-world video').count(), 0);
  const covers = page.locator('[data-node="6:step01_video"] img[data-video-cover]');
  const frames = await covers.evaluateAll(async images => Promise.all(images.map(async node => {
    const image = node as HTMLImageElement;
    await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0, 8, 8);
    return { jpeg: image.currentSrc, pixels: [...context.getImageData(0, 0, 8, 8).data] };
  })));
  assert.equal(frames.length, files.length);
  for (const [index, frame] of frames.entries()) {
    try {
      assertPattern(frame.pixels);
    } catch (error) {
      t.diagnostic(`Cover ${index}: 8×8 RGBA ${Buffer.from(frame.pixels).toString('hex')}`);
      // Keep the actual generated JPEG, independent of the browser's 8×8 readback.
      const temp = process.env.RUNNER_TEMP;
      if (temp && frame.jpeg.startsWith('data:image/jpeg;base64,')) {
        await writeFile(join(temp, 'video-preview-failure.jpg'), Buffer.from(frame.jpeg.split(',')[1], 'base64'));
      }
      throw error;
    }
  }
  await page.locator('.video-cover[data-asset$="videos/left.mp4"]').click();
  const player = page.locator('.output-inspector video');
  await player.evaluate(async video => {
    const media = video as HTMLVideoElement & { playbackToken: string };
    media.playbackToken = 'same-player'; media.muted = true; await media.play();
  });
  await page.waitForFunction(() => (document.querySelector('.output-inspector video') as HTMLVideoElement)?.currentTime > .2);
  const before = await player.evaluate(video => (video as HTMLVideoElement).currentTime);
  await page.locator('[data-action="zoom-out"]').click();
  const workspace = join(root, 'case/workspace/nine-axis/step01_video/001');
  await mkdir(workspace, { recursive: true }); await writeFile(join(workspace, 'poll.md'), 'Saved progress');
  await page.locator('[data-details="process:6:step01_video"] [data-asset$="/poll.md"]').waitFor({ state: 'attached' });
  const playback = await player.evaluate(video => {
    const media = video as HTMLVideoElement & { playbackToken: string };
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
    const context = canvas.getContext('2d')!; context.drawImage(media, 0, 0, 8, 8);
    return { token: media.playbackToken, time: media.currentTime, paused: media.paused, error: media.error?.message,
      pixels: [...context.getImageData(0, 0, 8, 8).data] };
  });
  assert.equal(playback.token, 'same-player'); assert.equal(playback.paused, false);
  assert.ok(playback.time > before + 1); assert.equal(playback.error, undefined);
  assertPattern(playback.pixels);
  assert.deepEqual(errors, []);
});

test('aborting full, range and image responses closes the backing files', { timeout: 15_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stream-abort-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  await mkdir(join(task, 'videos'), { recursive: true });
  const { server, url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const streams: ReadStream[] = [];
  server.prependListener('request', (_req, response) => {
    response.on('pipe', (source: ReadStream) => streams.push(source));
  });
  for (const [path, range] of [['videos/left.mp4', 'bytes=256-'], ['videos/left.mp4', ''], ['character.png', '']]) {
    await writeFile(join(task, path), '');
    await truncate(join(task, path), 16 * 1024 * 1024);
    const result = await fetch(url + '/artifact?' + new URLSearchParams({ dir: root, name: 'case', path }),
      { headers: range ? { Range: range } : {} });
    assert.equal(result.status, range ? 206 : 200);
    const reader = result.body!.getReader();
    assert.ok((await reader.read()).value?.length);
    const source = streams.at(-1)!;
    assert.ok(source && !source.closed);
    const closed = new Promise<void>(resolve => source.once('close', resolve));
    await reader.cancel();
    await closed;
    assert.ok(source.destroyed && source.closed);
  }
  assert.equal(streams.length, 3);
});

test('folded process videos decode on demand, failed revisions stay cached and changed videos recover', { timeout: 25_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'cover-refresh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case');
  const work = await recordStep(task, 'nine-axis/step03_hair', 'running', { name: 'hair', unit: 'front' });
  const file = join(task, work.workspace, 'clip.mp4');
  await mkdir(join(task, work.workspace), { recursive: true });
  await writeFile(file, 'unreadable video');
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  // Exercise the loadeddata path on browsers without video frame callbacks.
  await page.addInitScript(() => { Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback'); });
  page.setDefaultTimeout(8000);
  await page.route('**/api/version', route => route.fulfill({ json: { label: 'test' } }));
  await page.route('**/api/studio/project?*', route => route.fulfill({ json: { rigSteps: [] } }));
  const requests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).searchParams.get('path')?.endsWith('clip.mp4')) requests.push(request.url());
  });
  await page.goto(url + '/?name=case&page=preview&stage=6');
  const files = page.locator('[data-details="process:6:step03_hair"]');
  const cover = files.locator('img[data-video-cover]');
  await cover.waitFor({ state: 'attached' });
  await files.locator(':scope > summary').click();
  assert.deepEqual(requests, []);
  const folder = files.locator('.process-group > summary');
  const failed = page.waitForEvent('requestfinished', r => r.url().includes('clip.mp4'));
  await folder.click();
  await failed;
  const count = requests.length;
  assert.ok(count > 0);
  for (let i = 0; i < 3; i++) {
    await folder.click();
    await folder.click();
  }
  const fold = page.locator('[data-step-toggle="6:step03_hair"]');
  await fold.click();
  await fold.click();
  await cover.waitFor({ state: 'attached' });
  assert.equal(requests.length, count);
  await copyFile(fixtureVideo, file);
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.process-group img[data-video-cover]')?.naturalWidth);
  assert.ok(requests.length > count);
  assert.ok(requests.slice(count).every(next => next !== requests[0]));
});

test('Studio read errors include server details and preserve retry status for non-JSON responses', async t => {
  const root = await mkdtemp(join(tmpdir(), 'artifact-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { url } = await startWorkbench(t, { defaultDir: root, settingsPath: join(root, 'settings.json') });
  const page = await openPage(t);
  if (!page) return;
  await page.goto(url + '/styles.css');
  await page.route('**/studio-artifact?*', route => route.request().url().includes('version=old')
    ? route.fulfill({ status: 409, body: '<html>obsolete</html>' })
    : route.fulfill({ status: 400, json: { error: 'EMFILE: too many open files' } }));
  const result = await page.evaluate(async () => {
    const module = '/studio/project-discovery.js';
    const { artifactResponse, consistentRead } = await import(module);
    try {
      await consistentRead((retry: boolean) => artifactResponse('case', { path: 'shadows.json', version: retry ? 'new' : 'old' }));
    } catch (err) {
      const error = err as Error & { status: number };
      return { message: error.message, status: error.status };
    }
  });
  assert.equal(result?.status, 400);
  assert.match(result!.message, /shadows.json.*400.*EMFILE: too many open files/);
});
