import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import type { DeformerTreeDocument, KraLayerSnapshot, NodePoseForm, StepSnapshot, Vec2 } from '../../shared/deformer/types.js';
import {
  facialBindingsForStage, seedFacialBrows, seedFacialEyes, seedFacialMouth,
} from '../../shared/facial-rig.ts';
import { facialCandidates } from '../preparation.ts';
import { inheritSnapshot } from '../run.ts';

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

test('嘴部 4×4 十六格按中性开合铺设且幂等', () => {
  const closedRest = seedFacialMouth(baseSnapshot(), 0);
  const [mouth0] = facialBindingsForStage('mouth', 0);
  assert.equal(mouth0.poses.length, 15);
  assert.equal(mouth0.keyforms['0,2'], 'rest');
  assert.deepEqual(seedFacialMouth(closedRest), closedRest);
  assert.deepEqual(closedRest.parameters.parameters.map(spec => spec.id), ['ParamMouthOpenY', 'ParamMouthForm']);

  const partedRest = seedFacialMouth(baseSnapshot(), 0.25);
  const [mouthParted] = facialBindingsForStage('mouth', 0.25);
  assert.equal(mouthParted.keyforms['1,2'], 'rest');
  assert.equal(mouthParted.keyforms['0,2'], 'mouth-closed-neutral');
  assert.deepEqual(seedFacialMouth(partedRest), partedRest);
  assert.equal(partedRest.parameters.parameters.find(spec => spec.id === 'ParamMouthOpenY')?.default, 0.25);
});

test('眉毛六轴与眼部六参种子函数幂等且互不干扰', () => {
  const withMouth = seedFacialMouth(baseSnapshot(), 0);
  const withBrows = seedFacialBrows(withMouth);
  assert.deepEqual(seedFacialBrows(withBrows), withBrows);
  assert.equal(withBrows.parameters.parameters.filter(spec => spec.id.startsWith('ParamBrow')).length, 6);
  assert.equal(withBrows.parameters.bindings.some(binding => binding.id === 'mouth-shape'), true);
  assert.equal(withBrows.forms.has('facial-brow-left'), true);
  assert.equal(withBrows.forms.has('facial-brow-right'), true);

  const withEyes = seedFacialEyes(withBrows);
  assert.deepEqual(seedFacialEyes(withEyes), withEyes);
  for (const id of ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallX', 'ParamEyeBallY']) {
    assert.ok(withEyes.parameters.parameters.some(spec => spec.id === id), id);
  }
  assert.equal(withEyes.forms.has('facial-eye-left'), true);
  assert.equal(withEyes.forms.has('facial-eye-right'), true);
  assert.equal(withEyes.forms.has('facial-eye-ball'), true);
});

test('按图层路径归类五官候选', () => {
  const layers = [
    { uuid: 'a', name: 'upper_eyelash', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'b', name: 'brow_left', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'c', name: 'teeth', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'd', name: 'hair', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'e', name: 'eyebrow_right', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'f', name: '投影 / 中央细发 → 眉心', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'g', name: '投影 / 上眼睑 → 眼白与虹膜 left', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'h', name: 'eyeWhite', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'i', name: 'MouthInterior', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
  ] as KraLayerSnapshot[];
  const groups = facialCandidates(layers);
  assert.deepEqual(groups.eye.map(item => item.uuid), ['a', 'h']);
  assert.deepEqual(groups.brow.map(item => item.uuid), ['b', 'e'], 'eyebrow 必须归入眉部');
  assert.deepEqual(groups.mouth.map(item => item.uuid), ['c', 'i']);
});

test('候选清单带出包围盒、父级变形器、裁切来源与网格密度', () => {
  const layers = [
    {
      uuid: 'eye-1', name: 'eye_left', parentUuid: null, nodeType: 'paintlayer', bbox: [1, 2, 30, 40],
      alphaInheritedFrom: ['mask-fallback'],
    },
  ] as KraLayerSnapshot[];
  const tree = {
    version: 3, kind: 'deformer-tree', deformers: [],
    parents: { 'eye-1': 'warp-eye-left' },
    layerOverrides: { 'eye-1': { mesh: [4, 6], clip: { by: ['mask-1'] } } },
  } as DeformerTreeDocument;
  const [candidate] = facialCandidates(layers, tree).eye;
  assert.deepEqual(candidate.bbox, [1, 2, 30, 40]);
  assert.equal(candidate.parentDeformer, 'warp-eye-left');
  assert.deepEqual(candidate.clipBy, ['mask-1']);
  assert.deepEqual(candidate.mesh, [4, 6]);
});

test('上游步骤重跑后，下游继承快照会刷新', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-inherit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(task, upstream), { recursive: true });
  await copyFile(contourKra, join(task, upstream, 'character.kra'));
  const { canvas, layers } = parseKraCatalog(await readFile(join(task, upstream, 'character.kra')));
  const base = initialAngleSnapshot(canvas, layers);
  await saveStepSnapshot(task, upstream, base);

  await mkdir(join(task, 'facial-rig/step01_artwork'), { recursive: true });
  await writeFile(join(task, 'facial-rig/step01_artwork/source.json'), JSON.stringify({
    version: 1, step: upstream, document: `${upstream}/character.kra`, canvas, preparedAt: '',
  }));
  const seeded = seedFacialMouth(base);
  await saveStepSnapshot(task, 'facial-rig/step03_mouth', seeded);
  await saveStepSnapshot(task, 'facial-rig/step04_brows', seeded);

  // 上游（step03_mouth）在本步继承之后重跑：追加一个嘴部姿势。
  const target = layers.find(layer => layer.nodeType === 'paintlayer')!.uuid;
  const group = resolveGroup(seeded.forms, 'facial-mouth');
  const poses = { ...group.poses, 'mouth-closed-smile': { [target]: mesh([0, 0, 10, 10], { tl: [1, 0] }) } };
  const updated = validateSnapshot({ ...seeded, forms: new Map(seeded.forms).set('facial-mouth', { ...group, poses }) });
  await saveStepSnapshot(task, 'facial-rig/step03_mouth', updated);

  const merged = await inheritSnapshot(task, 'facial-rig/step04_brows', 'facial-rig/step03_mouth');
  assert.ok(merged, '应继承上游累计快照');
  assert.ok(merged.forms.get('facial-mouth')?.poses['mouth-closed-smile'], '下游应刷新为最新上游内容');
});
