import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { alignPartPngToCanvas, blankPartition, editPartition, readPartition, tracePartImage, tracePartition } from '../part/layer-geometry.ts';
import { checkParentBounds, renderSvgAlpha } from '../tools/svg-render.ts';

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

test('tracePartImage fits smooth cubic Beziers hugging the outer anti-aliased border without gap or clipping', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'layer-geometry-'));
  try {
    const low = 256, canvas = { width: 512, height: 512 };
    const circle = await sharp(Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${low}" height="${low}"><circle cx="128" cy="128" r="60" fill="#222"/></svg>`
    )).png().toBuffer();
    const svg = await tracePartImage(circle, 'badge', canvas);
    const dMatch = svg.match(/\bd="([^"]+)"/);
    assert.ok(dMatch);
    const d = dMatch[1];
    const cubics = (d.match(/C/g) ?? []).length;
    assert.ok(cubics >= 4 && cubics < 40, `expected compact cubic Bezier circle, got ${cubics} C segments`);
    assert.ok(!/L/.test(d), 'smooth circle should emit cubic Beziers rather than staircase polylines');

    const svgPath = join(dir, 'traced.svg');
    await writeFile(svgPath, svg);
    const { preserve } = await readPartition(svgPath, canvas);
    // Radius is 120px centered at (256, 256): tight (112) hugs the outer rim closely without wide outer gap.
    assert.ok(preserve[256 * canvas.width + 375] >= 128, 'inner rim pixel should be enclosed');
    assert.ok(preserve[256 * canvas.width + 379] < 128, 'contour should not leave a wide outer gap');

    // Looser presets expand monotonically to enclose softer outer anti-aliased fringes.
    const counts = new Map<string, number>();
    for (const fit of ['tight', 'normal', 'loose'] as const) {
      const fitPath = join(dir, `fit-${fit}.svg`);
      await writeFile(fitPath, await tracePartImage(circle, 'badge', canvas, undefined, fit));
      const { preserve: mask } = await readPartition(fitPath, canvas);
      counts.set(fit, mask.reduce((sum, v) => sum + (v >= 128 ? 1 : 0), 0));
    }
    assert.ok(counts.get('tight')! <= counts.get('normal')! && counts.get('normal')! < counts.get('loose')!,
      `expected tight <= normal < loose pixel counts, got ${JSON.stringify([...counts])}`);

    // Pure erase round-trip through tracePartition stays within 1px of the traced mask for reuseExtraction=true.
    const edited = await editPartition({ preserve: Buffer.from(preserve), regenerate: Buffer.alloc(preserve.length) },
      { erase: [{ d: 'M 256 256 L 400 256 L 400 400 L 256 400 Z' }] }, canvas);
    const editedPath = join(dir, 'edited.svg');
    await writeFile(editedPath, tracePartition('badge', canvas, edited));
    const reRead = await readPartition(editedPath, canvas);
    let extendsBeyond1px = 0;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const i = y * canvas.width + x;
        if (reRead.preserve[i] < 128 || preserve[i] >= 128) continue;
        const near = (x > 0 && preserve[i - 1] >= 128) || (x + 1 < canvas.width && preserve[i + 1] >= 128) ||
          (y > 0 && preserve[i - canvas.width] >= 128) || (y + 1 < canvas.height && preserve[i + canvas.width] >= 128);
        if (!near) extendsBeyond1px++;
      }
    }
    assert.equal(extendsBeyond1px, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('tracePartition traps preserve/regenerate seams watertightly and respects strict 4x parent bounds', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'layer-partition-'));
  try {
    const canvas = { width: 512, height: 512 };
    const circle = await sharp(Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><circle cx="128" cy="128" r="80" fill="#222"/></svg>`
    )).png().toBuffer();
    const parentSvg = await tracePartImage(circle, 'parent', canvas);
    const parentPath = join(dir, 'parent.svg');
    await writeFile(parentPath, parentSvg);

    const parentMask = (await readPartition(parentPath, canvas)).preserve;
    const preserve = Buffer.from(parentMask);
    const regenerate = Buffer.alloc(parentMask.length);
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const i = y * canvas.width + x;
        if (x >= 256) { preserve[i] = 0; continue; }
        if (preserve[i] >= 128 && y < 0.6 * x + 110) { regenerate[i] = preserve[i]; preserve[i] = 0; }
      }
    }
    const childSvg = tracePartition('parent/left', canvas, { preserve, regenerate });
    assert.ok(childSvg.includes('C'), 'partition output should use cubic Bezier curves');
    const childPath = join(dir, 'child.svg');
    await writeFile(childPath, childSvg);

    // 1. Strict 4x checkParentBounds must pass for a sliced child on <=1536 canvas.
    const bounds = await checkParentBounds(childPath, parentPath, canvas);
    assert.equal(bounds.status, 'pass', JSON.stringify(bounds));

    // 2. Combined SVG render and union mask must have zero interior seam cracks.
    const [combined, reRead] = await Promise.all([renderSvgAlpha(childPath, canvas), readPartition(childPath, canvas)]);
    let interiorGaps = 0;
    for (let y = 1; y < canvas.height - 1; y++) {
      for (let x = 1; x < 255; x++) {
        const i = y * canvas.width + x;
        if (parentMask[i] >= 128 && parentMask[i - 1] >= 128 && parentMask[i + 1] >= 128 &&
            parentMask[i - canvas.width] >= 128 && parentMask[i + canvas.width] >= 128) {
          if (combined[i] < 128 || Math.max(reRead.preserve[i], reRead.regenerate[i]) < 128) interiorGaps++;
        }
      }
    }
    assert.equal(interiorGaps, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('multi-round soft editPartition + tracePartition preserves smooth contours without ripple bloat or 4K erosion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'layer-multi-edit-'));
  try {
    const canvas = { width: 2752, height: 4096 };
    const low = await sharp(Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="688" height="1024"><circle cx="344" cy="512" r="120" fill="#222"/></svg>'
    )).png().toBuffer();
    const initialSvg = await tracePartImage(low, 'face', canvas);
    let curPath = join(dir, 'round0.svg');
    await writeFile(curPath, initialSvg);
    const initialMask = (await readPartition(curPath, canvas)).preserve;

    // Run 5 consecutive edits on the upper half while leaving the lower arc untouched.
    for (let round = 1; round <= 5; round++) {
      const base = await readPartition(curPath, canvas);
      const edits = round === 1
        ? { regenerate: [{ d: 'M 800 1500 H 1950 V 1950 H 800 Z' }] }
        : { erase: [{ d: `M 1100 ${1500 + round * 10} H 1650 V ${1525 + round * 10} H 1100 Z` }] };
      const edited = await editPartition(base, edits, canvas);
      curPath = join(dir, `round${round}.svg`);
      await writeFile(curPath, tracePartition('face', canvas, edited));
    }
    const finalSvg = await (await import('node:fs/promises')).readFile(curPath, 'utf8');
    const finalCubics = (finalSvg.match(/C/g) ?? []).length;
    assert.ok(finalCubics < 240, `expected smooth Bezier contour after 5 edits, got ${finalCubics} C segments`);

    // Untouched lower arc (y >= 2200) must not suffer cumulative inward erosion on 4K canvas.
    const finalMask = (await readPartition(curPath, canvas)).preserve;
    let initLower = 0, finalLower = 0;
    for (let y = 2200; y < 2600; y++) {
      for (let x = 800; x < 1950; x++) {
        const i = y * canvas.width + x;
        if (initialMask[i] >= 128) initLower++;
        if (finalMask[i] >= 128) finalLower++;
      }
    }
    assert.ok(Math.abs(finalLower - initLower) / initLower < 0.002,
      `expected <0.2% area drift on untouched 4K arc after 5 edits, got init=${initLower} final=${finalLower}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('open-selection diagonal preserve/regenerate split stays compact without staircase bloat or seam cracks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'layer-diagonal-seam-'));
  try {
    const canvas = { width: 4096, height: 4096 };
    // Start with a large skirt-like trapezoid in preserve, then split it diagonally with an open curve + seed.
    const round1 = await editPartition(blankPartition(canvas), {
      preserve: [{ d: 'M 1400 1800 L 2700 1800 L 3100 3500 L 1000 3500 Z' }],
    }, canvas);
    const round1Path = join(dir, 'round1.svg');
    const round1Svg = tracePartition('coat_back_skirt', canvas, round1);
    await writeFile(round1Path, round1Svg);

    const round2Base = await readPartition(round1Path, canvas);
    const round2 = await editPartition(round2Base, {
      regenerate: [{ d: 'M 900 3400 Q 1700 2600 2800 1700', seed: [1600, 2100] }],
    }, canvas);
    const round2Svg = tracePartition('coat_back_skirt', canvas, round2);
    const cubics = (round2Svg.match(/C/g) ?? []).length;
    assert.ok(cubics < 180, `expected smooth diagonal preserve/regenerate seam (<180 C), got ${cubics} C`);

    // Verify 0 interior seam cracks along the diagonal boundary when rasterized.
    const { data: before } = await sharp(Buffer.from(round1Svg)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    const { data: after } = await sharp(Buffer.from(round2Svg)).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let deepGaps = 0;
    for (let y = 1810; y < 3490; y++) {
      for (let x = 1010; x < 3090; x++) {
        const i = y * canvas.width + x;
        if (before[i] === 255 && before[i - 4] === 255 && before[i + 4] === 255 &&
            before[i - 4 * canvas.width] === 255 && before[i + 4 * canvas.width] === 255 &&
            after[i] < 128) {
          deepGaps++;
        }
      }
    }
    assert.equal(deepGaps, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
