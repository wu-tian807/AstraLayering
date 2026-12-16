import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { ensureFFmpeg } from '../ffmpeg.ts';
import { createVideoViewTool } from '../tools/video_view/index.ts';

test('video_view pages actual frames at user cadence, preserving source times and leaving no files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'video-view-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const context = { root, workspace: join(root, 'workspace'), directory: root, outputDirectory: root };
  const path = 'local clip.mp4';
  await promisify(execFile)(await ensureFFmpeg({ signal: t.signal }), [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=160x96:rate=24:duration=2',
    '-c:v', 'mpeg4', '-pix_fmt', 'yuv420p', join(root, path),
  ], { signal: t.signal });
  const tool = createVideoViewTool();
  async function page(options: { start?: number; end?: number; fps?: number }) {
    const { contentItems } = await tool.execute({ path, ...options }, t.signal, context);
    const [text, image] = contentItems;
    assert.ok(text.type === 'inputText' && image.type === 'inputImage');
    const { timestamps, nextStart } = JSON.parse(text.text);
    const columns = Math.ceil(Math.sqrt(timestamps.length));
    const { width, height } = await sharp(Buffer.from(image.imageUrl.split(',')[1], 'base64')).metadata();
    assert.equal(width, 160 * columns);
    assert.equal(height, (96 + 24) * Math.ceil(timestamps.length / columns));
    return { timestamps, nextStart };
  }
  assert.deepEqual((await page({})).timestamps, Array.from({ length: 8 }, (_, i) => i / 4));
  // Oversampling a slower original should return each frame exactly once.
  const first = await page({ start: 1, fps: 60 });
  const last = await page({ start: first.nextStart, fps: 60 });
  assert.deepEqual([...first.timestamps, ...last.timestamps], Array.from({ length: 24 }, (_, i) => (24 + i) / 24));
  assert.equal(last.nextStart, undefined);
  const uneven = await page({ fps: 13, end: 1.5 });
  const next = await page({ fps: 13, start: uneven.nextStart, end: 1.5 });
  assert.deepEqual([...uneven.timestamps, ...next.timestamps], Array.from({ length: 19 }, (_, i) => Math.ceil(i * 24 / 13) / 24));
  assert.deepEqual((await page({ start: 1.01, end: 1.125, fps: 24 })).timestamps, [25 / 24, 26 / 24]);
  assert.deepEqual((await page({ start: 1, end: 1.001, fps: 60 })).timestamps, [1]);
  await assert.rejects(page({ start: 2.1 }), /没有视频帧/);
  await assert.rejects(page({ start: 1, end: 1 }), /时间范围/);
  await assert.rejects(page({ fps: 0 }), /fps/);
  await assert.rejects(tool.execute({ path }, AbortSignal.abort(), context), { name: 'AbortError' });
  assert.deepEqual(await readdir(root), [path]);
});
