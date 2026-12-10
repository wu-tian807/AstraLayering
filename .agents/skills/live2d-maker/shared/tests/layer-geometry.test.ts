import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { alignPartPngToCanvas } from '../part/layer-geometry.ts';

test('drifted reusable PNG is clipped and padded in a canvas-sized frame without resampling native pixels', async () => {
  const raw = { width: 5, height: 4, channels: 4 as const };
  const pixels = Buffer.alloc(raw.width * raw.height * raw.channels);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([i, 255 - i, 127, 255], i);
  const source = await sharp(pixels, { raw }).png().toBuffer();

  const aligned = await alignPartPngToCanvas(source, { width: 12, height: 8 }, { x: -2, y: 2, scale: 2 });
  const { data, info } = await sharp(aligned).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [6, 4, 4]);
  const expected = Buffer.alloc(data.length);
  for (let y = 0; y < 3; y++) {
    const start = (y * raw.width + 1) * 4;
    pixels.copy(expected, (y + 1) * info.width * 4, start, start + 4 * 4);
  }
  assert.deepEqual(data, expected);

  const fullFrame = await alignPartPngToCanvas(source, { width: 10, height: 8 }, { x: 0, y: 0, scale: 2 });
  assert.deepEqual(fullFrame, source);
});

test('a sub-unit registration scale downsamples the extraction before positioning it', async () => {
  const canvas = { width: 12, height: 8 };
  const source = await sharp({ create: { width: 8, height: 4, channels: 4, background: '#ff6600' } }).png().toBuffer();
  const aligned = await alignPartPngToCanvas(source, canvas, { x: 2, y: 1, scale: 0.5 });
  const { data, info } = await sharp(aligned).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [canvas.width, canvas.height]);
  const expected = Buffer.alloc(canvas.width * canvas.height);
  for (const y of [1, 2]) expected.fill(255, y * canvas.width + 2, y * canvas.width + 6);
  assert.deepEqual(data, expected);
});
