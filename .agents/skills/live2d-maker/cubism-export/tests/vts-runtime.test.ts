import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runtimeVtube } from '../export-cubism.ts';
import { vtsExpression, vtsPhysicsFPS } from '../vts-runtime.ts';
import type { Diagnostic } from '../sources.ts';
import type { Expression3Document } from '../../shared/deformer/types.js';

const params = new Map([
  ['eye', { minimum: 0, maximum: 1.25, default_value: 1 }],
  ['open', { minimum: 0, maximum: 1, default_value: .6 }],
  ['form', { minimum: -1, maximum: 1, default_value: 1 }],
  ['brow', { minimum: -1, maximum: 1, default_value: 0 }],
]);

test('VTS reads fixed expressions relative to the model default and modifiers against live input', () => {
  const doc: Expression3Document = { Type: 'Live2D Expression', Parameters: [
    { Id: 'eye', Value: 0, Blend: 'Overwrite' }, { Id: 'open', Value: 0, Blend: 'Overwrite' },
    { Id: 'form', Value: -.04, Blend: 'Overwrite' }, { Id: 'brow', Value: -.1 },
  ] };
  const original = structuredClone(doc);
  const issues: Diagnostic[] = [];
  const wire = vtsExpression(doc, params, 'sleep', issues);
  assert.deepEqual(doc, original);
  assert.deepEqual(issues, []);
  for (const input of [0, .4, 1]) {
    for (const [index, p] of wire.Parameters.entries()) {
      const spec = params.get(p.Id)!;
      const result = p.Blend === 'VTS_Add' ? input + p.Value : spec.default_value + p.Value;
      const expected = index === 3 ? input - .1 : doc.Parameters[index].Value;
      assert.ok(Math.abs(result - expected) < 1e-6, p.Id);
    }
  }
  const modifiers: Expression3Document = { Type: doc.Type, Parameters: [
    { Id: 'open', Value: .18, Blend: 'Multiply' }, { Id: 'form', Value: -.5, Blend: 'Add' },
  ] };
  assert.deepEqual(vtsExpression(modifiers, params, 'mod', issues).Parameters,
    [{ Id: 'open', Value: .18, Blend: 'Multiply' }, { Id: 'form', Value: -.5, Blend: 'VTS_Add' }]);
  assert.throws(() => vtsExpression(doc, new Map(), 'missing', issues), /eye/);
});

test('VTS reports over-range live additions instead of silently clamping them to a different smile', () => {
  for (const value of [-2, -1.73]) {
    const issues: Diagnostic[] = [];
    const { Parameters: [p] } = vtsExpression({ Type: 'Live2D Expression',
      Parameters: [{ Id: 'form', Blend: 'Add', Value: value }] }, params, 'offset', issues);
    assert.equal(p.Blend, 'Overwrite');
    assert.equal(1 + p.Value, 1 + value);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].code, 'VTS_EXPRESSION_RANGE');
  }
});

test('VTS preserves custom hotkeys, zero fades, tracking and physics overrides', () => {
  const physics = { Live2DPhysicsFPS: 2, PhysicsStrength: 35 };
  const old = { File: 'Folder\\A.exp3.json', Action: 'ToggleExpression', FadeSecondsAmount: 0, IsActive: false };
  const a = runtimeVtube('sample', { ParameterSettings: [], PhysicsSettings: physics, Hotkeys: [
    old, { File: 'b.exp3.json', Action: 'ToggleExpression' },
    { Action: 'ChangeIdleAnimation', File: 'animations/IDLE.motion3.json' },
  ] }, true, { idle: 'animations/idle.motion3.json', triggers: [{ name: 'Wave', file: 'animations/wave.motion3.json', fade: .2 }] },
  ['a','b','c'].map(name => ({ name, file: 'expressions/' + name + '.exp3.json', fade: .25 })), 60);
  assert.deepEqual(a.Hotkeys[0], { ...old, File: 'a.exp3.json' });
  assert.equal(a.Hotkeys[1].FadeSecondsAmount, .25);
  assert.equal(a.Hotkeys[2].File, 'idle.motion3.json');
  assert.equal(a.Hotkeys[3].FadeSecondsAmount, .2);
  assert.equal(a.Hotkeys[4].FadeSecondsAmount, .25);
  assert.equal(a.PhysicsSettings.PhysicsStrength, 35);
  assert.equal(a.PhysicsSettings.Live2DPhysicsFPS, 2);
  assert.deepEqual([30, 60, 120, 0, 48].map(vtsPhysicsFPS), [0, 1, 2, 3, 3]);
});
