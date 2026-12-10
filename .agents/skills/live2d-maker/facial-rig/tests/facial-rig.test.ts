import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import type { KraLayerSnapshot, NodePoseForm, StepSnapshot, Vec2 } from '../../shared/deformer/types.js';
import {
  assertFacialContract, facialBindingPlans, facialParameterSpecs, seedFacialRig,
} from '../../shared/facial-rig.ts';
import { facialCandidates } from '../preparation.ts';
import { verifyFacialRig } from '../verify.ts';

/** 构造一个只包含原生图层的空快照。 */
function baseSnapshot(): StepSnapshot {
  const layer = (uuid: string, name: string, bbox: [number, number, number, number]): KraLayerSnapshot => ({
    uuid, name, nodeType: 'paintlayer', parentUuid: null, order: 0, visible: true, effectiveVisible: true,
    opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox,
  });
  return validateSnapshot({
    canvas: [200, 200],
    layers: [
      layer('eye-left', 'eye_left', [10, 10, 60, 60]),
      layer('eye-right', 'eye_right', [70, 10, 120, 60]),
      layer('mouth', 'mouth', [40, 80, 110, 120]),
      layer('brow-left', 'brow_left', [10, 0, 60, 9]),
      layer('brow-right', 'brow_right', [70, 0, 120, 9]),
    ],
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {}, layerOverrides: {} },
    parameters: { version: 1, kind: 'parameters', parameters: [], bindings: [] },
    forms: new Map(),
  });
}

/** 生成覆盖图层 bbox 的 1×1 网格；corner 偏移模拟拖点。 */
function mesh(bbox: [number, number, number, number], corner: Partial<Record<'tl' | 'tr' | 'bl' | 'br', Vec2>> = {}): NodePoseForm {
  const [left, top, right, bottom] = bbox;
  const points: Vec2[] = [[left, top], [right, top], [left, bottom], [right, bottom]];
  const offset = (index: number, key: 'tl' | 'tr' | 'bl' | 'br') => {
    const delta = corner[key];
    if (delta) {
      points[index][0] += delta[0];
      points[index][1] += delta[1];
    }
  };
  offset(0, 'tl'); offset(1, 'tr'); offset(2, 'bl'); offset(3, 'br');
  return { cols: 1, rows: 1, points: points.flat() };
}

/** 在指定 form group 的姿势上写入一个目标。 */
function author(snapshot: StepSnapshot, source: string, pose: string, target: string, form: NodePoseForm): StepSnapshot {
  const group = resolveGroup(snapshot.forms, source);
  const poses = { ...group.poses, [pose]: { ...(group.poses[pose] ?? {}), [target]: form } };
  const forms = new Map(snapshot.forms).set(source, { ...group, poses });
  return validateSnapshot({ ...snapshot, forms });
}

test('准备步骤写入 14 个参数与完整空绑定，重复执行保持幂等', () => {
  const seeded = seedFacialRig(baseSnapshot());
  assert.equal(seeded.parameters.parameters.length, facialParameterSpecs.length);
  assert.equal(seeded.parameters.bindings.length, facialBindingPlans.length);
  assert.equal(seeded.forms.size, 6);
  assert.deepEqual(seedFacialRig(seeded), seeded);
  assert.doesNotThrow(() => assertFacialContract(seeded));
  assert.deepEqual(verifyFacialRig(seeded, 'preparation').bindings, []);
});

test('未制作几何的绑定不能通过阶段验收', () => {
  const seeded = seedFacialRig(baseSnapshot());
  assert.throws(() => verifyFacialRig(seeded, 'eyes'), /缺少几何关键形/);
});

test('眼部四个绑定制作后通过验收并记录位移', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  snapshot = author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 12], tr: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-right', 'eye-r-closed', 'eye-right', mesh([70, 10, 120, 60], { tl: [0, 12], tr: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-left', 'eye-left', mesh([10, 10, 60, 60], { tl: [-3, 0], bl: [-3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-right', 'eye-left', mesh([10, 10, 60, 60], { tl: [3, 0], bl: [3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-down', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 2], tr: [0, 2] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-up', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, -2], tr: [0, -2] }));
  const report = verifyFacialRig(snapshot, 'eyes');
  assert.equal(report.bindings.length, 4);
  for (const binding of report.bindings) {
    assert.equal(binding.authored.length, binding.poses.length);
    for (const delta of Object.values(binding.effects)) assert.ok(delta > 1e-3, `${binding.id} 的位移过小`);
  }
});

test('静止关键形被判为无有效形变', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  snapshot = author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60]));
  snapshot = author(snapshot, 'facial-eye-right', 'eye-r-closed', 'eye-right', mesh([70, 10, 120, 60], { tl: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-left', 'eye-left', mesh([10, 10, 60, 60], { tl: [-3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-right', 'eye-left', mesh([10, 10, 60, 60], { tl: [3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-down', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 2] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-up', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, -2] }));
  assert.throws(() => verifyFacialRig(snapshot, 'eyes'), /没有可测量的形变/);
});

test('嘴部六形齐全时通过，并量化微笑张嘴的组合偏差', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  const bbox: [number, number, number, number] = [40, 80, 110, 120];
  snapshot = author(snapshot, 'facial-mouth', 'mouth-closed-frown', 'mouth', mesh(bbox, { tl: [-4, 0] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-closed-smile', 'mouth', mesh(bbox, { tr: [4, 0] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-natural', 'mouth', mesh(bbox, { bl: [0, -8], br: [0, -8] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-frown', 'mouth', mesh(bbox, { bl: [-4, -8], br: [0, -8] }));
  // 与非叠加预测故意不一致：微笑张嘴额外抬高下唇。
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-smile', 'mouth', mesh(bbox, { bl: [4, -14], br: [4, -8] }));
  const report = verifyFacialRig(snapshot, 'mouth');
  assert.equal(report.bindings.length, 1);
  assert.equal(report.bindings[0].authored.length, 5);
  assert.ok(report.diagnostics.some(item => item.code === 'FACIAL_MOUTH_COMBINATION'));
});

test('契约被改写时拒绝验收', () => {
  const seeded = structuredClone(seedFacialRig(baseSnapshot()));
  const spec = seeded.parameters.parameters.find(item => item.id === 'ParamEyeLOpen')!;
  spec.max = 2;
  assert.throws(() => assertFacialContract(seeded), /范围被改写/);
});

test('按图层路径归类五官候选', () => {
  const layers = [
    { uuid: 'a', name: 'upper_eyelash', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'b', name: 'brow_left', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'c', name: 'teeth', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'd', name: 'hair', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'e', name: 'eyebrow_right', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
  ] as KraLayerSnapshot[];
  const groups = facialCandidates(layers);
  assert.deepEqual(groups.eye.map(item => item.uuid), ['a']);
  assert.deepEqual(groups.brow.map(item => item.uuid), ['b', 'e'], 'eyebrow 必须归入眉部');
  assert.deepEqual(groups.mouth.map(item => item.uuid), ['c']);
});
