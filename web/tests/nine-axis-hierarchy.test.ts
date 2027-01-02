import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePoints, keyformAt, validateHeadNineAxis, inverseWarpPoint, warpPoint } from '../../.agents/skills/live2d-maker/shared/nine-axis-model.js';

const rest = [[0, 0], [10, 0], [0, 10], [10, 10]];
const part = (id: string): any => ({ id, level: 'face', group: 'test', texture: 'layers/a.png', textureBounds: [0, 0, 10, 10], bbox: [0, 0, 10, 10], cols: 1, rows: 1,
  keyforms: { '-30': structuredClone(rest), '0': structuredClone(rest), '30': structuredClone(rest) } });
const fixture = (): any => ({ version: 2, kind: 'head-nine-axis', levels: [{ id: 'face', includes: ['face'] }],
  parameters: [{ id: 'ParamAngleX', keys: [-30, 0, 30] }], deformers: [], parts: [part('a'), part('b')] });

test('inverse backtracking resolves the real mirrored face boundary cycle without changing the warp or tolerance', () => {
  // run1 linear.json e49dffcbb07d: the mirrored face-silhouette's last row,
  // translated by [546, 298.375]. Fourteen controls retain the failing edge;
  // the original undamped Newton loop fails on this reduced reproduction.
  const grid: any = { id: 'face-silhouette-boundary', bbox: [0, 0, 163, 22.625], cols: 6, rows: 1, interpolation: 'smooth' };
  const points = [
    62.2908935546875, 20.851104736328125, 63.03900146484375, 6.421905517578125,
    74.8980712890625, -2.75390625, 102.59100341796875, -5.313812255859375,
    134.0574951171875, -6.000701904296875, 150.9976806640625, 0.5166015625, 161.9932861328125, 9.94189453125,
    81.6990966796875, 54.04541015625, 79.43792724609375, 37.610107421875,
    97.51251220703125, 29.603607177734375, 112.08538818359375, 22.423187255859375,
    125.6165771484375, 28.0321044921875, 150.0477294921875, 16.594390869140625, 159.56048583984375, 21.402496337890625,
  ];
  const before = [...points], target: [number, number] = [80.92315397492484, 50.5309130427313];
  const local = inverseWarpPoint(grid, points, ...target), actual = warpPoint(grid, points, ...local);
  assert.ok(Math.hypot(actual[0] - target[0], actual[1] - target[1]) < 1e-5, 'inverse must satisfy the unchanged canvas-pixel tolerance');
  assert.ok(Math.hypot(local[0] - 30.925464887942663, local[1] - 37.093315384646026) < 1e-4);
  assert.deepEqual(points, before, 'the solution never modifies authored controls');
});

test('inverse retains successful affine results and rejects folded, singular and invalid solutions', () => {
  const grid = part('inverse-test'), affine = [4, 2, 19, 2, 4, 9, 19, 9];
  const target = warpPoint(grid, affine, 3, 6), local = inverseWarpPoint(grid, affine, ...target);
  assert.ok(Math.hypot(local[0] - 3, local[1] - 6) < 1e-5);
  assert.deepEqual(inverseWarpPoint(grid, rest.flat(), 3, 6), [3, 6]);
  assert.throws(() => inverseWarpPoint(grid, [10, 0, 0, 0, 10, 10, 0, 10], 3, 6), Error, 'an exact root on an inverted warp cannot be accepted');
  assert.throws(() => inverseWarpPoint(grid, [0, 0, 0, 0, 0, 10, 0, 10], 0, 6), Error, 'an exact root on a collapsed warp cannot be accepted');
  assert.throws(() => inverseWarpPoint(grid, affine, NaN, 6), Error);
});

test('legacy preview composes nested transforms within each branch and rejects cycles', () => {
  const doc = fixture(), outer = part('outer'), inner = part('inner');
  doc.deformers.push(outer, inner);
  doc.parts[0].parent = inner.id;
  doc.parts[1].parent = inner.parent = outer.id;
  outer.keyforms['-30'] = rest.map(([x, y]) => [x + 4, y + 2]);
  inner.keyforms['-30'] = rest.map(([x, y]) => [x + 3, y]);
  doc.parts[0].keyforms['-30'][0] = [1, 1];
  validateHeadNineAxis(doc);
  assert.deepEqual([...evaluatePoints(doc, doc.parts[0], -30)].slice(0, 2), [8, 3]);
  assert.deepEqual([...evaluatePoints(doc, doc.parts[1], -30)].slice(0, 2), [4, 2]);
  outer.parent = inner.id;
  assert.throws(() => validateHeadNineAxis(doc), Error);
});

test('ellipse passes through all three keyed poses and follows a curved path', () => {
  const doc = fixture(), p = doc.parts[0];
  p.keyforms['-30'] = rest.map(([x, y]) => [x - 5, y - 2]); p.keyforms['30'] = rest.map(([x, y]) => [x + 5, y - 2]);
  p.parameterInterpolation = { x: 'ellipse' };
  for (const x of [-30, 0, 30]) assert.deepEqual([...keyformAt(p, x)], p.keyforms[String(x)].flat());
  const halfway = [...keyformAt(p, -15)];
  assert.ok(halfway[1] > -1, 'curved path avoids the straight chord');
  assert.throws(() => validateHeadNineAxis({ ...fixture(), version: 1 }), Error);
});

test('Validation accepts mask parts and clips that name other parts', () => {
  const doc = (...parts: any[]) => ({ ...fixture(), parts });
  const mask = { ...part('mask'), role: 'mask' };
  assert.doesNotThrow(() => validateHeadNineAxis(doc(mask, { ...part('image'), clip: { by: ['mask'], invert: true } })));
  assert.throws(() => validateHeadNineAxis(doc(mask, { ...part('image'), clip: { by: ['missing'] } })), Error);
  assert.throws(() => validateHeadNineAxis(doc({ ...part('image'), role: 'shadow' })), Error);
});
