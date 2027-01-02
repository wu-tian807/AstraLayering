import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import type { FunctionTool } from '../harness/function-tools.ts';
import { editPartition, pathMask } from '../part/layer-geometry.ts';
import { readRig } from '../tools/rig-context.ts';
import { createEditContourSvgTool, createTraceAlphaContourTool } from '../tools/rig.ts';
import { renderSvgAlpha } from '../tools/svg-render.ts';
import { contourBounds, contourComposite, contourKra, exportContourLayer } from './contour-fixture.ts';

const signal = new AbortController().signal;
const binary = (mask: Buffer) => Buffer.from(mask.map(value => value >= 128 ? 255 : 0));
const alpha = (png: Buffer | string) => sharp(png).ensureAlpha().extractChannel('alpha').raw().toBuffer();
const rect = (x: number, y: number, w: number, h: number) => ({ d: `M${x} ${y}h${w}v${h}h-${w}Z` });

async function fixture(t: TestContext) {
  const taskRoot = await mkdtemp(join(tmpdir(), 'astra-contours-')), stepDir = join(taskRoot, 'step');
  t.after(() => rm(taskRoot, { recursive: true, force: true }));
  await mkdir(stepDir);
  return { taskRoot, stepDir };
}

async function call(tool: FunctionTool, args: object) {
  const result = await tool.execute(args, signal);
  assert.equal(result.success, true);
  const [metadata, ...images] = result.contentItems;
  assert.equal(metadata.type, 'inputText');
  return { data: JSON.parse(metadata.text), images };
}

test('native KRA alpha traces preserve every binary pixel in canvas and cropped view space', async t => {
  const options = await fixture(t), kraPath = join(options.taskRoot, 'character.kra');
  await copyFile(contourKra, kraPath);
  const rigContext = { ...options, kraPath, exporter: exportContourLayer };
  const { layers: [layer] } = await readRig(rigContext);
  assert.deepEqual(layer.bbox, contourBounds);
  const layerUuid = '{' + layer.uuid.toUpperCase() + '}';
  const trace = createTraceAlphaContourTool({ ...options, rigContext, defaultCrop: [2, 3, 22, 16] });
  const { data } = await call(trace, { layerUuid, outputSvg: 'source.svg', simplifyPx: 4 });
  const raw = await contourComposite(kraPath);
  assert.deepEqual(data.bounds, contourBounds);
  assert.equal(data.path, join(options.stepDir, 'source.svg'));
  assert.deepEqual(data.size, [24, 20]);
  assert.equal(data.subpaths, 3);
  assert.deepEqual(binary(await renderSvgAlpha(join(options.stepDir, 'source.svg'), { width: 24, height: 20 })), binary(await alpha(raw)));
  const view = await call(trace, { layerUuid, space: 'view', outputSvg: 'step/view.svg' });
  const size = { width: 20, height: 13 };
  assert.deepEqual(view.data.size, [20, 13]);
  const crop = await sharp(raw).extract({ left: 2, top: 3, ...size }).png().toBuffer();
  assert.deepEqual(binary(await renderSvgAlpha(join(options.stepDir, 'view.svg'), size)), binary(await alpha(crop)));
  await sharp(crop).resize(40, 26, { kernel: 'nearest' }).png().toFile(join(options.taskRoot, 'view-ref.png'));
  const resized = await call(trace, { layerUuid, space: 'view', reference: 'view-ref.png' });
  assert.deepEqual(resized.data.size, [40, 26]);
  assert.deepEqual(resized.data.bounds, view.data.bounds.map((value: number) => value * 2));
  await assert.rejects(trace.execute({ layerUuid, image: 'any.png' }, signal), /exactly one/);
});

test('transparent PNG tracing honors step-relative alignment and optional simplification', async t => {
  const options = await fixture(t);
  const canvas = { width: 16, height: 14 };
  const mask = Buffer.alloc(8 * 8 * 4);
  for (let y = 1; y < 7; y++) for (let x = 1; x <= y; x++) mask[(y * 8 + x) * 4 + 3] = 255;
  await sharp(mask, { raw: { width: 8, height: 8, channels: 4 } }).png().toFile(join(options.stepDir, 'stair.png'));
  const trace = createTraceAlphaContourTool({ ...options, defaultCrop: [2, 3, 18, 17] });
  const args = { image: 'stair.png', space: 'view', alignment: { x: 3, y: 2, scale: 1 } };
  const exact = (await call(trace, { ...args, simplifyPx: 0, outputSvg: 'stair.svg' })).data;
  const simplified = (await call(trace, args)).data;
  assert.deepEqual(exact.bounds, [4, 3, 10, 9]);
  assert.ok(simplified.vertices < exact.vertices);
  assert.deepEqual(simplified.size, [canvas.width, canvas.height]);
  const traced = await renderSvgAlpha(join(options.stepDir, 'stair.svg'), canvas);
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const sourceX = x - 3, sourceY = y - 2;
    assert.equal(traced[y * canvas.width + x], sourceY >= 1 && sourceY < 7 && sourceX >= 1 && sourceX <= sourceY ? 255 : 0);
  }
  await sharp({ create: { width: 4, height: 4, channels: 4, background: 'red' } }).png().toFile(join(options.taskRoot, 'opaque.png'));
  await assert.rejects(trace.execute({ image: 'opaque.png' }, signal), /transparent background/);
});

test('contours add first, fill holes and cut only the seeded side', async t => {
  const options = await fixture(t), canvas = { width: 20, height: 20 };
  const edit = createEditContourSvgTool({ ...options, canvas });
  const pixel = (x: number, y: number) => y * canvas.width + x;
  const path = 'hole.svg', file = join(options.stepDir, path);
  await call(edit, { path, add: [{ d: 'M3 3H17V17H3ZM6 6H14V14H6Z', fillRule: 'evenodd' }] });
  const base = await renderSvgAlpha(file, canvas);
  await call(edit, { path, add: [{ d: 'M10 4V16', seed: [8, 8] }] });
  const filled = await renderSvgAlpha(file, canvas);
  assert.equal(filled[pixel(8, 8)], 255);
  assert.equal(filled[pixel(12, 8)], 0);
  assert.equal(base[pixel(8, 8)], 0);
  await call(edit, {
    path: 'cut.svg', add: [rect(4, 4, 12, 12)],
    erase: [{ d: 'M10 2V18', seed: [12, 9] }, rect(5, 5, 2, 2)],
  });
  const cut = await renderSvgAlpha(join(options.stepDir, 'cut.svg'), canvas);
  assert.equal(cut[pixel(12, 9)], 0);
  assert.equal(cut[pixel(5, 5)], 0);
  assert.equal(cut[pixel(6, 9)], 255);
  await assert.rejects(edit.execute({ path, erase: [{ d: 'M6 2H8', seed: [1, 1] }] }, signal), /未与轮廓闭合/);
});

test('edit_contour_svg creates a draft, edits it, and returns edge and blend previews', async t => {
  const options = await fixture(t), canvas = { width: 20, height: 20 };
  const reference = join(options.taskRoot, 'ref.png');
  await sharp({ create: { ...canvas, channels: 3, background: 'white' } }).png().toFile(reference);
  const edit = createEditContourSvgTool({ ...options, canvas, reference });
  const edge = await call(edit, { path: 'draft.svg', add: [rect(3, 3, 14, 14)], simplifyPx: 0, preview: 'edge' });
  assert.equal(edge.images[0]?.type, 'inputImage');
  assert.equal(edge.data.preview.mode, 'edge');
  assert.deepEqual(edge.data.bounds, [3, 3, 17, 17]);
  const blend = await call(edit, { path: 'step/draft.svg', erase: [{ d: 'M10 1V19', seed: [5, 5] }],
    simplifyPx: 0, preview: 'blend', reference: 'ref.png' });
  assert.equal(blend.images[0]?.type, 'inputImage');
  assert.equal(blend.data.preview.mode, 'blend');
  const svg = join(options.stepDir, 'draft.svg');
  const before = await readFile(svg);
  await assert.rejects(edit.execute({ path: 'draft.svg', erase: [rect(1, 1, 18, 18)] }, signal), /no filled pixels/);
  assert.deepEqual(await readFile(svg), before);
  await mkdir(join(options.taskRoot, 'other'));
  await writeFile(join(options.taskRoot, 'other', 'old.svg'), before);
  await symlink(join(options.taskRoot, 'other'), join(options.stepDir, 'outside'), 'junction');
  await assert.rejects(edit.execute({ path: 'outside/old.svg', add: [rect(5, 5, 1, 1)] }, signal), /plain directory/);
});

test('trace_alpha_contour accepts registered native-saved transparent PNGs outside taskRoot and rejects unregistered ones', async t => {
  const options = await fixture(t);
  const external = await mkdtemp(join(tmpdir(), 'native-contour-'));
  t.after(() => rm(external, { recursive: true, force: true }));
  const nativePng = join(external, 'face.png');
  await sharp({ create: { width: 20, height: 20, channels: 4, background: '#0000' } })
    .composite([{ input: { create: { width: 8, height: 10, channels: 4, background: '#f0b8a0ff' } }, left: 6, top: 5 }])
    .png().toFile(nativePng);
  const nativeImages = new Set<string>();
  const trace = createTraceAlphaContourTool({ ...options, nativeImages });
  await assert.rejects(trace.execute({ image: nativePng }, signal), /路径|outside|task/);
  nativeImages.add(nativePng);
  const traced = await call(trace, { image: nativePng, simplifyPx: 0 });
  assert.deepEqual(traced.data.bounds, [6, 5, 14, 15]);
});

test('local contour edits keep cubic extrema, repeat exactly and preserve untouched detail', async t => {
  const options = await fixture(t), canvas = { width: 120, height: 100 };
  const edit = createEditContourSvgTool({ ...options, canvas });
  const path = 'face.svg', file = join(options.stepDir, path);
  const { data } = await call(edit, { path, add: [{ d: 'M10 70C10 10 90 10 90 70V90H10Z' }] });
  assert.deepEqual(data.bounds, [10, 25, 90, 90]);
  assert.equal(data.subpaths, 1);
  assert.equal(data.vertices, 4);
  const initial = await renderSvgAlpha(file, canvas);
  const cut = { path, erase: [rect(40, 78, 20, 20)] };
  const first = await call(edit, cut);
  assert.match(first.data.d, /[Cc]/);
  assert.equal(first.data.d, (await readFile(file, 'utf8')).match(/ d="([^"]+)"/)?.[1]);
  const after = await renderSvgAlpha(file, canvas);
  assert.equal(after[85 * canvas.width + 50], 0);
  assert.deepEqual(initial.subarray(0, 70 * canvas.width), after.subarray(0, 70 * canvas.width));
  for (let i = 0; i < 4; i++) await call(edit, cut);
  assert.deepEqual(await renderSvgAlpha(file, canvas), after);
});

test('existing polygon detail survives default edits, explicit simplification and canvas limits still apply', async t => {
  const options = await fixture(t), canvas = { width: 32, height: 32 };
  const edit = createEditContourSvgTool({ ...options, canvas });
  const path = 'hair.svg';
  const add = [{ d: 'M2 2H6L7 2.5L8 2H22V24H2Z' }];
  const raw = await call(edit, { path, add, simplifyPx: 0 });
  assert.equal(raw.data.vertices, 7);
  const local = await call(edit, { path, add: [rect(20, 10, 16, 8)] });
  assert.deepEqual(local.data.bounds, [2, 2, 32, 24]);
  const reduced = await call(edit, { path, simplifyPx: 1 });
  assert.ok(reduced.data.vertices < local.data.vertices);
  await assert.rejects(edit.execute({ path: 'empty.svg', add: [rect(40, 5, 2, 2)] }, signal), /no filled pixels/);
});

test('legacy transforms are respected when importing the visible silhouette', async t => {
  const options = await fixture(t), canvas = { width: 24, height: 24 };
  const edit = createEditContourSvgTool({ ...options, canvas });
  const path = 'legacy.svg';
  await writeFile(join(options.stepDir, path), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<g transform="translate(6,8)"><path d="M0 0H10V10H0Z"/></g></svg>');
  const edited = await call(edit, { path, erase: [rect(14, 6, 6, 14)] });
  assert.deepEqual(edited.data.bounds, [6, 8, 14, 18]);
});

for (const fillRule of [undefined, 'nonzero', 'evenodd'] as const) {
  test(`self-crossing paths retain ${fillRule ?? 'default'} fill in partitions and head contours`, async t => {
    const options = await fixture(t), canvas = { width: 100, height: 100 };
    // A single pentagram winds twice around the center.
    const d = 'M50 5L76 86L7 36L93 36L24 86Z';
    const paths = [fillRule ? { d, fillRule } : { d }];
    const expected = await pathMask(paths, canvas);
    const partition = await editPartition('star', canvas, undefined, { preserve: paths });
    const edit = createEditContourSvgTool({ ...options, canvas });
    const { data } = await call(edit, { path: 'star.svg', add: paths });
    for (const svg of [Buffer.from(partition), await readFile(data.path)]) {
      const actual = await alpha(svg);
      assert.equal(actual[50 * canvas.width + 50], fillRule === 'evenodd' ? 0 : 255);
      assert.ok(actual.every((value, i) => Math.abs(value - expected[i]) < 128));
    }
  });
}

test('inherited inline fill rules preserve holes and cubic paths in part and contour edits', async t => {
  const options = await fixture(t), canvas = { width: 100, height: 100 };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">' +
    '<g transform="translate(5 5)" fill-rule="nonzero" style="fill-rule: evenodd;">' +
    '<path d="M10 35C10 15 70 15 70 35V80H10ZM30 40H45V60H30Z"/></g></svg>';
  const file = join(options.stepDir, 'part.svg'), erase = [rect(1, 1, 2, 2)];
  await writeFile(file, svg);
  const expected = await renderSvgAlpha(file, canvas);
  assert.equal(expected[55 * canvas.width + 40], 0);
  await call(createEditContourSvgTool({ ...options, canvas }), { path: 'part.svg', erase });
  const part = await editPartition('part', canvas, svg.replace('<path ', '<path data-region="preserve" '), { erase });
  for (const text of [part, await readFile(file, 'utf8')]) {
    assert.deepEqual(await alpha(Buffer.from(text)), expected);
    assert.match(text, /[Cc]\d/);
  }
});
