import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createExpressionPlayer } from '../deformer/expression.js';
import { loadStepSnapshot, saveStepSnapshot, stepExpressionFiles } from '../deformer/snapshot.js';
import { defineSnapshotChain, openSnapshotStage, snapshotFiles } from '../deformer/snapshot-chain.ts';
import type { Expression3Document, ObjectSnapshot } from '../deformer/types.js';
import { validateExpression3Document, validateExpressionDocument } from '../deformer/validate.js';

const layer = (uuid: string) => ({
  uuid, name: uuid, nodeType: 'paintlayer', parentUuid: null, order: 0, visible: true, effectiveVisible: true,
  opacity: 1, effectiveOpacity: 1, blendMode: 'normal' as const, alphaInherit: false, alphaInheritedFrom: [], bbox: [0, 0, 32, 32] as [number, number, number, number],
});

function baseSnapshot(): ObjectSnapshot {
  return {
    canvas: [32, 32],
    layers: [layer('face')],
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {} },
    forms: new Map(),
    parameters: {
      version: 2, kind: 'parameters', objects: {},
      parameters: [
        { id: 'ParamEyeLOpen', kind: 'ordinary', min: 0, max: 1.25, default: 1 },
        { id: 'ParamBrowLForm', kind: 'ordinary', min: -1, max: 1, default: 0 },
        { id: 'ParamMouthForm', kind: 'ordinary', min: -1, max: 1, default: 0 },
        { id: 'ParamCheekPuff', kind: 'ordinary', min: 0, max: 1, default: 0 },
      ],
    },
  };
}

test('validateExpression3Document accepts standard Cubism exp3 including Add/Overwrite/Multiply and metadata', () => {
  const doc = validateExpression3Document({
    Type: 'Live2D Expression',
    FadeInTime: 0.25,
    FadeOutTime: 0.5,
    IsModelCustomizationExpression: false,
    Parameters: [
      { Id: 'ParamBrowLForm', Value: -0.8, Blend: 'Add' },
      { Id: 'ParamEyeLOpen', Value: 0.6, Blend: 'Multiply' },
      { Id: 'ParamMouthForm', Value: -1, Blend: 'Overwrite' },
      { Id: 'ParamCheekPuff', Value: 1 },
    ],
  }, baseSnapshot().parameters);
  assert.equal(doc.Parameters.length, 4);
  assert.equal(doc.IsModelCustomizationExpression, false);
  assert.throws(() => validateExpression3Document({ Type: 'Wrong', Parameters: [] }));
  assert.throws(() => validateExpression3Document({ Type: 'Live2D Expression', Parameters: [{ Id: 'Ghost', Value: 1 }] }, baseSnapshot().parameters));
  assert.throws(() => validateExpressionDocument({ version: 1, kind: 'expressions', expressions: [{ id: 'a', source: '../evil.exp3.json' }] }));
});

test('createExpressionPlayer supports Add, Multiply, Overwrite, multi-expression stacking and FadeIn/FadeOut', () => {
  const angry: Expression3Document = {
    Type: 'Live2D Expression',
    FadeInTime: 0.2,
    FadeOutTime: 0.4,
    Parameters: [
      { Id: 'ParamBrowLForm', Value: -0.8, Blend: 'Add' },
      { Id: 'ParamEyeLOpen', Value: 0.5, Blend: 'Multiply' },
    ],
  };
  const pout: Expression3Document = {
    Type: 'Live2D Expression',
    FadeInTime: 0.2,
    FadeOutTime: 0.2,
    Parameters: [
      { Id: 'ParamBrowLForm', Value: -0.2, Blend: 'Add' },
      { Id: 'ParamMouthForm', Value: -1, Blend: 'Overwrite' },
      { Id: 'ParamCheekPuff', Value: 1 },
    ],
  };
  const manifest = {
    version: 1 as const,
    kind: 'expressions' as const,
    expressions: [
      { id: 'angry', source: 'angry' },
      { id: 'pout', source: 'pout', defaultActive: true },
    ],
  };
  const player = createExpressionPlayer(manifest, new Map([['angry', angry], ['pout', pout]]));
  const defaults = { ParamEyeLOpen: 1, ParamBrowLForm: 0, ParamMouthForm: 0.2, ParamCheekPuff: 0 };

  // defaultActive starts immediately active at weight 1.
  assert.deepEqual(player.activeIds, ['pout']);
  assert.equal(player.fading, false);
  const initial = player.apply({ ...defaults }, defaults);
  assert.ok(Math.abs(initial.ParamBrowLForm - (-0.2)) < 1e-9);
  assert.ok(Math.abs(initial.ParamMouthForm - (-1)) < 1e-9);
  assert.ok(Math.abs(initial.ParamCheekPuff - 1) < 1e-9);

  // Toggle angry on -> fades in over 0.2s while stacking with pout.
  assert.equal(player.toggle('angry'), true);
  assert.equal(player.fading, true);
  player.step(0.1); // weight = 0.5
  const mid = player.apply({ ...defaults }, defaults);
  assert.ok(Math.abs(mid.ParamBrowLForm - (-0.4 - 0.2)) < 1e-9);
  assert.ok(Math.abs(mid.ParamEyeLOpen - 0.75) < 1e-9); // 1 * (1 + (0.5 - 1) * 0.5)

  player.step(0.1); // weight = 1.0
  assert.equal(player.fading, false);
  const full = player.apply({ ...defaults }, defaults);
  assert.ok(Math.abs(full.ParamBrowLForm - (-1.0)) < 1e-9);
  assert.ok(Math.abs(full.ParamEyeLOpen - 0.5) < 1e-9);

  // Toggle angry off -> fades out over 0.4s.
  assert.equal(player.toggle('angry'), false);
  assert.equal(player.fading, true);
  player.step(0.2); // weight = 0.5
  assert.equal(player.fading, true);
  player.step(0.2); // weight = 0
  assert.equal(player.fading, false);
  assert.deepEqual(player.activeIds, ['pout']);

  // Reset restores defaultActive states immediately.
  player.setActive(['angry'], true);
  assert.deepEqual(player.activeIds, ['angry']);
  player.reset();
  assert.deepEqual(player.activeIds, ['pout']);
});

test('expressions persist across stages and allow editing one clip without copying the other', async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), 'astra-exp3-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const chain = defineSnapshotChain('facial-rig', [
    { id: 'step01_base', writes: ['expressions'] },
    { id: 'step02_passthrough' },
    { id: 'step03_enhance', writes: ['expressions'] },
  ]);
  const s1 = chain.stage('step01_base');
  const s2 = chain.stage('step02_passthrough');
  const s3 = chain.stage('step03_enhance');

  const smileDoc: Expression3Document = { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: 0.8, Blend: 'Add' }] };
  const poutDoc: Expression3Document = { Type: 'Live2D Expression', Parameters: [{ Id: 'ParamMouthForm', Value: -0.7, Blend: 'Add' }] };
  const snap1: ObjectSnapshot = {
    ...baseSnapshot(),
    expressions: { version: 1, kind: 'expressions', expressions: [{ id: 'smile', source: 'smile' }, { id: 'pout', source: 'pout' }] },
    expressionDocs: new Map([['smile', smileDoc], ['pout', poutDoc]]),
  };
  const managed = await (await import('./managed-task.ts')).managedTask(root);
  await saveStepSnapshot(root, '.', snap1);
  await managed.seed('facial-rig', await stepExpressionFiles(root, '.'), 'step01_base');


  const opened2 = await openSnapshotStage(root, s2, snap1);
  await opened2.seed(opened2.base);
  const loaded2 = await loadStepSnapshot(root, '.', snap1.layers, { canvas: snap1.canvas });
  assert.deepEqual(loaded2.expressions?.expressions.map(r => r.source), [
    'smile', 'pout',
  ]);

  await rm(join(root, 'expressions.json'));
  await assert.rejects(snapshotFiles(root, s2, true), /expressions.json/);
  await opened2.seed(opened2.base);
  await managed.seed('facial-rig', await stepExpressionFiles(root, '.'), 'step02_passthrough');

  const opened3 = await openSnapshotStage(root, s3, snap1);
  const poutEnhanced: Expression3Document = {
    Type: 'Live2D Expression',
    Parameters: [{ Id: 'ParamMouthForm', Value: -0.7, Blend: 'Add' }, { Id: 'ParamCheekPuff', Value: 0.9, Blend: 'Add' }],
  };
  const next3: ObjectSnapshot = {
    ...opened3.base,
    expressions: {
      version: 1,
      kind: 'expressions',
      expressions: [
        opened3.base.expressions!.expressions[0],
        { id: 'pout', source: 'pout' },
      ],
    },
    expressionDocs: new Map([
      [opened3.base.expressions!.expressions[0].source, smileDoc],
      ['pout', poutEnhanced],
    ]),
  };
  await opened3.seed(next3);
  const files3 = await stepExpressionFiles(root, '.');
  assert.deepEqual(files3, [
    'expressions.json',
    'expressions/smile.exp3.json',
    'expressions/pout.exp3.json',
  ]);
  const required3 = await snapshotFiles(root, s3, true);
  assert.ok(required3.some(p => p.replaceAll('\\', '/').endsWith('expressions/pout.exp3.json')));

  // Saving a snapshot with no expressions never writes expressions.json unless requested.
  await mkdir(join(root, 'legacy'), { recursive: true });
  await saveStepSnapshot(root, 'legacy', baseSnapshot());
  assert.deepEqual(await stepExpressionFiles(root, 'legacy'), []);
  await saveStepSnapshot(root, 'legacy-empty', baseSnapshot(), { writeExpressions: true });
  assert.deepEqual(await stepExpressionFiles(root, 'legacy-empty'), ['legacy-empty/expressions.json']);
});
