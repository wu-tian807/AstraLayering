import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headPreviewAngles, headPointerPosition, pointerAngles, projectNineAxisAngles } from '../head-motion.js';

test('pointer coordinates reach neutral, cardinal and corner poses', () => {
  assert.deepEqual(headPointerPosition(720, 525, 1440, 1050), { x: 0, y: 0 });
  for (const x of [1, 1439]) for (const y of [1, 1049]) {
    assert.deepEqual(headPointerPosition(x, y, 1440, 1050), { x: x === 1 ? -1 : 1, y: y === 1 ? 1 : -1 });
  }
});

test('full horizontal travel is independent of pitch on a combined XY plane', () => {
  const axes = { x: { min: -30, max: 30 }, y: { min: -25, max: 25 }, plane: true };
  for (const x of [-1, 1]) for (const y of [-1, -.5, 0, .5, 1]) {
    const expected = { x: x * 30, y: y * 25 };
    assert.deepEqual(pointerAngles({ x, y }, axes), expected);
    assert.deepEqual(projectNineAxisAngles(axes, x * 40, y * 25), expected);
  }
});

test('motion only uses axes present in the latest intermediate model', () => {
  const x = { min: -30, max: 30 }, y = { min: -25, max: 25 };
  assert.deepEqual(headPreviewAngles({ x: 1, y: 1 }, { x, y, plane: true }), { x: 30, y: 25 });
  assert.deepEqual(headPreviewAngles({ x: .5, y: .8 }, { x, y, plane: false }), { x: 0, y: 20 });
  assert.deepEqual(headPreviewAngles({ x: -.8, y: .5 }, { x, y: { min: 0, max: 0 }, plane: false }), { x: -24, y: 0 });
  assert.deepEqual(headPreviewAngles({ x: -.8, y: .5 }, { x: { min: 0, max: 0 }, y: { min: 0, max: 0 }, plane: false }), { x: 0, y: 0 });
});
