import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createExpressionPlayer } from '../deformer/expression.js';
import type { Expression3Document, VTubeDocument } from '../deformer/types.js';

const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

function fixture(vtube?: VTubeDocument) {
  const docs = new Map<string, Expression3Document>();
  const add = (id: string, parameters: Expression3Document['Parameters']) => {
    docs.set('source_' + id, {
      Type: 'Live2D Expression', FadeInTime: 0.2, FadeOutTime: 0.4, Parameters: parameters,
    });
  };
  // Deliberately list the modifiers and the later selection first.
  add('offset', [{ Id: 'X', Value: 1 }]);
  add('scale', [{ Id: 'X', Value: 0.5, Blend: 'Multiply' }]);
  add('scale2', [{ Id: 'X', Value: 0.25, Blend: 'Multiply' }]);
  add('second', [{ Id: 'X', Value: 0, Blend: 'Overwrite' }, { Id: 'Y', Value: 1, Blend: 'Overwrite' }]);
  add('first', [{ Id: 'X', Value: 1, Blend: 'Overwrite' }, { Id: 'Y', Value: 0, Blend: 'Overwrite' },
    { Id: 'Z', Value: 2, Blend: 'Overwrite' }]);
  return createExpressionPlayer({
    version: 1, kind: 'expressions',
    expressions: [...docs.keys()].map(source => ({ id: source.slice(7), source })),
  }, docs, vtube);
}

test('shared overrides crossfade directly through reversals while unshared values return to live tracking', () => {
  const player = fixture();
  player.setActive(['first'], true);
  const sample = () => {
    const { X, Y, Z } = player.apply({ X: 5, Y: 10, Z: 0 });
    near(X + Y, 1);
    assert.ok(X >= -1e-9 && Y >= -1e-9);
    near(player.weights('X').reduce((s, e) => s + e.weight, 0), 1);
    return { X, Y, Z };
  };
  // The single-selection UI clears then activates the selected expression in one tick.
  player.setActive([]);
  player.toggle('second');
  player.step(0.1);
  const mid = sample();
  near(mid.X, 0.5);
  near(mid.Y, 0.5);
  near(mid.Z, 1 + Math.SQRT1_2);
  for (const id of ['first', 'second', 'first', 'second']) {
    const before = sample();
    player.setActive([id]);
    player.step(0);
    assert.deepEqual(sample(), before);
    for (let i = 0; i < 4; i++) {
      player.step(1 / 60);
      sample();
    }
  }
  player.step(0.5);
  assert.deepEqual(sample(), { X: 0, Y: 1, Z: 0 });
  assert.deepEqual(player.weights(), [{ id: 'second', weight: 1 }]);
  player.setActive([]);
  player.step(0.2);
  near(player.apply({ Y: 3 }).Y, 2);
  near(player.apply({ Y: 5 }).Y, 3);
  player.step(0.2);
  assert.equal(player.active, false);
  assert.deepEqual(player.apply({}), {});
});

test('last activated overwrite wins per channel, releasing it reveals the previous one under all multipliers and offsets', () => {
  const player = fixture();
  player.setActive(['first', 'offset', 'scale', 'scale2'], true);
  near(player.apply({ X: 6 }).X, 1.125);
  player.toggle('second');
  player.step(0.2);
  const sources: [string, string, number, number][] = [];
  near(player.apply({ X: 6 }, {}, (id, source, result, entry, weight, blend) => {
    assert.equal(source, 'expression');
    if (id === 'X') sources.push([entry, blend, result, weight]);
  }).X, 1);
  assert.deepEqual(sources, [
    ['second', 'Overwrite', 0, 1],
    ['scale', 'Multiply', 0, 1],
    ['scale2', 'Multiply', 0, 1],
    ['offset', 'Add', 1, 1],
  ]);
  assert.deepEqual(player.weights('Y'), [{ id: 'second', weight: 1 }]);
  assert.deepEqual(player.weights('Z'), [{ id: 'first', weight: 1 }]);
  player.toggle('second', false);
  player.step(0.2);
  near(player.apply({ X: 6 }).X, 1.0625);
  player.step(0.2);
  near(player.apply({ X: 6 }).X, 1.125);
  player.toggle('second');
  player.step(0.2);
  player.toggle('first', false);
  player.toggle('first', true);
  player.step(0.2);
  near(player.apply({ X: 6 }).X, 1.125);
  assert.deepEqual(player.weights('Y'), [{ id: 'first', weight: 1 }]);
});

test('expression hotkeys resolve the exported ID, skip disabled keys and support explicit zero and fallback', () => {
  const key = { Action: 'ToggleExpression', File: 'expressions\\FiRst.exp3.JSON ' };
  const player = fixture({ ParameterSettings: [], Hotkeys: [
    { ...key, IsActive: false, FadeSecondsAmount: 0 },
    { ...key, Action: 'TriggerAnimation', FadeSecondsAmount: 0 },
    { ...key, File: 'source_first.exp3.json', FadeSecondsAmount: 0 },
    { ...key, FadeSecondsAmount: 0.8 },
    { ...key, File: 'expressions/second.exp3.json', FadeSecondsAmount: 0 },
    { ...key, File: 'scale.exp3.json', FadeSecondsAmount: -1 },
  ] });
  assert.deepEqual(player.fadeFor('first'), { fadeIn: 0.8, fadeOut: 0.8 });
  assert.deepEqual(player.fadeFor('scale'), { fadeIn: 0.2, fadeOut: 0.4 });
  player.toggle('first');
  player.step(0.4);
  near(player.apply({ X: 0 }).X, 0.5);
  player.toggle('first', false);
  player.step(0.4);
  near(player.apply({ X: 0 }).X, 0.25);
  player.setActive(['second']);
  player.step(0);
  near(player.apply({ Y: 0 }).Y, 1);
  player.reset();
  assert.deepEqual(player.weights(), []);
  assert.equal(player.fading, false);
  assert.throws(() => player.setActive(['second', 'missing']));
  assert.deepEqual(player.activeIds, []);
});
