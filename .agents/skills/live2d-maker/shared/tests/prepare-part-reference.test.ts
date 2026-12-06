import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { artifactPath } from '../part/artifact-facts.ts';
import { writeAtomic } from '../part/groups.ts';
import { createPartReferenceTool } from '../tools/prepare_part_reference/index.ts';

const signal = new AbortController().signal;
const svg = (rectWidth: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100" viewBox="0 0 120 100">
<rect x="0" y="12" width="${rectWidth}" height="60" fill="#fff"/></svg>`;

test('prepares an aligned pair from the reduced visible SVG and the completed SVG', async t => {
  const root = await mkdtemp(join(tmpdir(), 'part-reference-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'part-layering'), parts = join(directory, 'parts');
  const source = join(root, 'source.png'), id = 'hair/back';
  await Promise.all([
    writeAtomic(join(directory, 'groups.json'), JSON.stringify({ groups: [{
      id: 'hair', groups: [{ id }, { id: 'hair/hidden', hiddenInReference: true }, { id: 'hair/tiny', hiddenInReference: true }],
    }] })),
    writeAtomic(artifactPath(directory, id, 'outline'), svg(35)),
    writeAtomic(artifactPath(directory, id, 'reduction'), svg(20)),
    writeAtomic(artifactPath(directory, id, 'completion'), svg(80)),
    writeAtomic(artifactPath(directory, 'hair/hidden', 'completion'), svg(80)),
    writeAtomic(artifactPath(directory, 'hair/tiny', 'completion'), svg(80).replace(/width="80" height="60"/, 'width="3" height="1"')),
    sharp({ create: { width: 120, height: 100, channels: 3, background: '#3c5ab4' } }).png().toFile(source),
  ]);
  const tool = createPartReferenceTool({ directory, parts }, source);
  const prepare = async (part_id: string, output_dir: string) => {
    const result = await tool.execute({ part_id, output_dir }, signal);
    const item = result.contentItems[0];
    assert.equal(item.type, 'inputText');
    return JSON.parse(item.text) as { referencePath: string; controlPath: string; canvas: number[]; crop: number[]; placement: number[] };
  };
  async function sample(path: string, canvas: [number, number], points: [number, number][], channels: 3 | 4 = 3) {
    const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [...canvas, channels]);
    return points.map(([x, y]) => {
      const i = (y * info.width + x) * info.channels;
      return [...data.subarray(i, i + channels)];
    });
  }
  const canvas: [number, number] = [1024, 768];
  const points: [number, number][] = [[60, 100], [140, 100], [423, 100]];
  const visibleDirectory = join(root, 'workspace', 'back');
  const result = await prepare(id, visibleDirectory);
  assert.equal(result.referencePath, join(visibleDirectory, 'reference.png'));
  assert.equal(result.controlPath, join(visibleDirectory, 'control.png'));
  assert.deepEqual(result.canvas, canvas);
  assert.deepEqual(result.crop, [0, 12, 80, 60]);
  assert.deepEqual(result.placement, [77, 57, 870, 653]);
  assert.deepEqual(await sample(result.controlPath, canvas, points, 3), [[0, 255, 0], [255, 0, 0], [255, 255, 0]]);
  assert.deepEqual(await sample(result.referencePath, canvas, points, 4), [[0, 0, 0, 0], [60, 90, 180, 255], [128, 128, 128, 255]]);

  const custom = join(root, 'workspace', 'hidden');
  const hidden = await prepare('hair/hidden', custom);
  assert.equal(hidden.referencePath, join(custom, 'reference.png'));
  assert.equal(hidden.controlPath, join(custom, 'control.png'));
  assert.deepEqual(await sample(hidden.controlPath, canvas, points, 3), [[0, 255, 0], [255, 255, 0], [255, 255, 0]]);
  assert.deepEqual(await sample(hidden.referencePath, canvas, points, 4), [[0, 0, 0, 0], [128, 128, 128, 255], [128, 128, 128, 255]]);
  const tiny = await prepare('hair/tiny', join(root, 'workspace', 'tiny'));
  assert.deepEqual(tiny.crop, [0, 12, 3, 1]);
  assert.deepEqual(tiny.canvas, [1024, 341]);
  assert.deepEqual(tiny.placement, [77, 25, 870, 290]);
  assert.deepEqual(await sample(tiny.controlPath, [1024, 341], [[77, 25], [946, 314], [76, 25], [77, 24]], 3),
    [[255, 255, 0], [255, 255, 0], [0, 255, 0], [0, 255, 0]]);
  assert.deepEqual(await sample(tiny.referencePath, [1024, 341], [[77, 25], [946, 314], [76, 25], [77, 24]], 4),
    [[128, 128, 128, 255], [128, 128, 128, 255], [0, 0, 0, 0], [0, 0, 0, 0]]);

  // Translucent visible pixels keep their real RGB and alpha instead of blending into gray.
  await sharp({ create: { width: 120, height: 100, channels: 4, background: { r: 60, g: 90, b: 180, alpha: 0.5 } } }).png().toFile(source);
  const translucent = await prepare(id, join(root, 'workspace', 'translucent'));
  const [outside, sheer, occluded] = await sample(translucent.referencePath, canvas, points, 4);
  assert.deepEqual(outside, [0, 0, 0, 0]);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(sheer[c] - [60, 90, 180][c]) <= 1, `channel ${c}: ${sheer[c]}`);
  assert.ok(Math.abs(sheer[3] - 128) <= 1, `expected translucent alpha ~128, got ${sheer[3]}`);
  assert.deepEqual(occluded, [128, 128, 128, 255]);

  // Curved unoccluded outer edge must not pick up a fake 1px yellow/gray halo;
  // interior occlusion seam trims the immediate occluder fringe while keeping outer edge intact.
  const circleSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100" viewBox="0 0 120 100"><circle cx="60" cy="50" r="35" fill="#fff"/></svg>';
  await Promise.all([
    sharp({ create: { width: 120, height: 100, channels: 3, background: '#3c5ab4' } }).png().toFile(source),
    writeAtomic(join(directory, 'groups.json'), JSON.stringify({ groups: [{ id: 'hair', groups: [{ id }, { id: 'hair/clean' }] }] })),
    writeAtomic(artifactPath(directory, 'hair/clean', 'outline'), circleSvg),
    writeAtomic(artifactPath(directory, 'hair/clean', 'completion'), circleSvg),
  ]);
  const clean = await prepare('hair/clean', join(root, 'workspace', 'clean'));
  const cleanCtrl = await sharp(clean.controlPath).raw().toBuffer();
  let fakeYellow = 0;
  for (let i = 0; i < cleanCtrl.length; i += 3) {
    if (cleanCtrl[i] > 200 && cleanCtrl[i + 1] > 200 && cleanCtrl[i + 2] < 50) fakeYellow++;
  }
  assert.equal(fakeYellow, 0, `unoccluded curved part should have 0 yellow halo pixels, got ${fakeYellow}`);
  // Interior red-yellow boundary on `hair/back` (visible ends at x = 77 + round(20/80 * 870) = 295):
  // interior visible pixels within seamExpand (3px: x = 292..294) are trimmed to gray/yellow,
  // while the outer left edge (x = 78), the intact outer contour next to the seam (y = 57..58, x = 294),
  // and pixels beyond seamExpand (x = 291) stay red, and originally occluded outer edge (y = 57, x = 295) stays yellow.
  const seamCheck = await prepare(id, join(root, 'workspace', 'seam'));
  assert.deepEqual(
    await sample(seamCheck.controlPath, canvas, [[78, 300], [291, 300], [292, 300], [294, 57], [294, 58], [295, 57]], 3),
    [[255, 0, 0], [255, 0, 0], [255, 255, 0], [255, 0, 0], [255, 0, 0], [255, 255, 0]],
  );
  assert.deepEqual(
    await sample(seamCheck.referencePath, canvas, [[78, 300], [291, 300], [292, 300], [294, 57], [295, 57]], 4),
    [[60, 90, 180, 255], [60, 90, 180, 255], [128, 128, 128, 255], [60, 90, 180, 255], [128, 128, 128, 255]],
  );

  // When antialiased outer fringe trims bounds (< placement), post-mask framing must keep reference
  // and control strictly pixel-aligned with zero alpha bleed into green outside or gray ringing into red.
  const haloFull = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100" viewBox="0 0 120 100"><circle cx="60" cy="50" r="35" fill="#fff"/><rect x="20" y="10" width="80" height="80" fill="#fff" fill-opacity="0.2"/></svg>';
  const haloVisible = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="100" viewBox="0 0 120 100"><defs><clipPath id="h"><rect x="0" y="0" width="60" height="100"/></clipPath></defs><circle cx="60" cy="50" r="35" fill="#fff" clip-path="url(#h)"/></svg>';
  await Promise.all([
    writeAtomic(join(directory, 'groups.json'), JSON.stringify({ groups: [{ id: 'hair', groups: [{ id }, { id: 'hair/aligned' }] }] })),
    writeAtomic(artifactPath(directory, 'hair/aligned', 'outline'), haloVisible),
    writeAtomic(artifactPath(directory, 'hair/aligned', 'completion'), haloFull),
  ]);
  const aligned = await prepare('hair/aligned', join(root, 'workspace', 'aligned'));
  const [alignedRef, alignedCtrl] = await Promise.all([
    sharp(aligned.referencePath).raw().toBuffer({ resolveWithObject: true }),
    sharp(aligned.controlPath).raw().toBuffer({ resolveWithObject: true }),
  ]);
  let outsideBleed = 0, grayRingIntoRed = 0;
  for (let i = 0; i < alignedRef.info.width * alignedRef.info.height; i++) {
    const r = alignedCtrl.data[i * 3], g = alignedCtrl.data[i * 3 + 1], b = alignedCtrl.data[i * 3 + 2];
    const isGreen = r === 0 && g === 255 && b === 0;
    const isRed = r === 255 && g === 0 && b === 0;
    if (isGreen && alignedRef.data[i * 4 + 3] > 0) outsideBleed++;
    if (isRed && Math.abs(alignedRef.data[i * 4] - 60) > 2) grayRingIntoRed++;
  }
  assert.equal(outsideBleed, 0, `expected 0 alpha pixels bleeding into green outside, got ${outsideBleed}`);
  assert.equal(grayRingIntoRed, 0, `expected 0 gray ringing pixels inside red visible region, got ${grayRingIntoRed}`);
  await assert.rejects(tool.execute({ part_id: 'hair', output_dir: custom }, signal), Error);
  await assert.rejects(tool.execute({ part_id: id }, signal), Error);
  await assert.rejects(tool.execute({ part_id: id, output_dir: 'refs/back' }, signal), Error);
});
