import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POSE_AXES } from '../../shared/deformer/parameter-catalog.js';
import type { Bbox, KraLayerSnapshot, ObjectSnapshot } from '../../shared/deformer/types.js';
import { readCrop } from '../../shared/tools/rig-preview.ts';
import { withHeadRoll } from '../roll-step.ts';

const uuid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function layer(
  order: number,
  id: string,
  name: string,
  nodeType: 'paintlayer' | 'grouplayer',
  parentUuid: string | null,
  bbox: Bbox,
): KraLayerSnapshot {
  return {
    uuid: id,
    name,
    nodeType,
    parentUuid,
    order,
    visible: true,
    effectiveVisible: true,
    opacity: 1,
    effectiveOpacity: 1,
    blendMode: 'normal',
    alphaInherit: false,
    alphaInheritedFrom: [],
    bbox,
  };
}

function baseSnapshot(layers: KraLayerSnapshot[], overrides: Partial<ObjectSnapshot> = {}): ObjectSnapshot {
  return {
    canvas: [1000, 1000],
    layers,
    deformers: { version: 3, kind: 'deformer-tree', axis: 500, deformers: [], parents: {}, layerOverrides: {} },
    parameters: {
      version: 2,
      kind: 'parameters',
      parameters: [
        { id: POSE_AXES.head.X.id, kind: 'ordinary', min: -30, max: 30, default: 0 },
        { id: POSE_AXES.head.Y.id, kind: 'ordinary', min: -25, max: 25, default: 0 },
      ],
      objects: {},
    },
    forms: new Map(),
    ...overrides,
  };
}

test('withHeadRoll resolves depth-prefixed, shadow-wrapped, and bullet-suffixed layers', () => {
  const shadowGroup = uuid(1), neckGroup = uuid(2), neck = uuid(3), faceGroup = uuid(4), faceBase = uuid(5);
  const faceShadow = uuid(6), headBack = uuid(7), ahoge = uuid(8), earcup = uuid(9), body = uuid(10), clothNeck = uuid(11);
  const layers: KraLayerSnapshot[] = [
    layer(0, shadowGroup, '受影 · hood · 前帽沿 等', 'grouplayer', null, [0, 0, 1000, 1000]),
    layer(1, neckGroup, '联合底层 · 颏下', 'grouplayer', shadowGroup, [0, 0, 1000, 1000]),
    layer(2, neck, '09 neck', 'paintlayer', neckGroup, [440, 620, 560, 740]),
    layer(3, faceGroup, '受影 · face_base', 'grouplayer', null, [0, 0, 1000, 1000]),
    layer(4, faceBase, '21 face/face_base', 'paintlayer', faceGroup, [300, 200, 700, 630]),
    layer(5, faceShadow, '影 · 眉斑左', 'paintlayer', faceGroup, [420, 300, 480, 340]),
    layer(6, headBack, '10.5 face/head_back', 'paintlayer', null, [280, 180, 720, 620]),
    layer(7, ahoge, '70 hair/ahoge', 'paintlayer', null, [460, 100, 540, 220]),
    layer(8, earcup, '19.05 head_accessories/earcup_left • 火焰', 'paintlayer', null, [680, 360, 760, 520]),
    layer(9, body, '05 body/torso', 'paintlayer', null, [300, 700, 700, 980]),
    layer(10, clothNeck, '衣服 | 001 | neck', 'paintlayer', null, [400, 650, 600, 780]),
  ];
  const snapshot = baseSnapshot(layers, {
    deformers: {
      version: 3,
      kind: 'deformer-tree',
      axis: 500,
      deformers: [
        { id: 'FacePlane', parent: null, kind: 'warp', divisions: [1, 1], bbox: [280, 180, 720, 640] },
        { id: 'HeadBack', parent: null, kind: 'warp', divisions: [1, 1], bbox: [270, 170, 730, 630] },
        { id: 'PhonesCupL', parent: null, kind: 'warp', divisions: [1, 1], bbox: [670, 350, 770, 530] },
      ],
      parents: { [faceBase]: 'FacePlane', [faceShadow]: 'FacePlane', [headBack]: 'HeadBack', [earcup]: 'PhonesCupL' },
      layerOverrides: {},
    },
  });

  const rolled = withHeadRoll(snapshot);
  const headRoll = rolled.deformers.deformers.find(d => d.id === 'HeadRoll');
  assert.ok(headRoll && headRoll.kind === 'rotation');
  assert.deepEqual(headRoll.pivot, [500, 620]);
  for (const id of ['FacePlane', 'HeadBack', 'PhonesCupL']) {
    assert.equal(rolled.deformers.deformers.find(d => d.id === id)?.parent, 'HeadRoll');
  }
  assert.equal(rolled.deformers.parents?.[ahoge], 'HeadRoll');
  assert.equal(rolled.deformers.parents?.[neck], undefined);
  assert.equal(rolled.deformers.parents?.[body], undefined);
  assert.equal(rolled.deformers.parents?.[clothNeck], undefined);
  assert.deepEqual(readCrop(rolled, 'head'), [268, 168, 732, 642]);
});

test('withHeadRoll supports neckless characters and custom non-standard head layer names driven by ParamAngleX/Y', () => {
  const snout = uuid(1), antenna = uuid(2), torso = uuid(3);
  const layers: KraLayerSnapshot[] = [
    layer(0, snout, '12 dragon_snout', 'paintlayer', null, [320, 240, 680, 580]),
    layer(1, antenna, '15 visor_antenna', 'paintlayer', null, [440, 120, 560, 260]),
    layer(2, torso, '04 shell_body', 'paintlayer', null, [260, 540, 740, 920]),
  ];
  const snapshot = baseSnapshot(layers, {
    deformers: {
      version: 3,
      kind: 'deformer-tree',
      axis: 495,
      deformers: [
        { id: 'SnoutWarp', parent: null, kind: 'warp', divisions: [1, 1], bbox: [300, 220, 700, 600] },
        { id: 'AntennaWarp', parent: 'SnoutWarp', kind: 'warp', divisions: [1, 1], bbox: [420, 100, 580, 280] },
      ],
      parents: { [snout]: 'SnoutWarp', [antenna]: 'AntennaWarp' },
      layerOverrides: {},
    },
    parameters: {
      version: 2,
      kind: 'parameters',
      parameters: [
        { id: POSE_AXES.head.X.id, kind: 'ordinary', min: -30, max: 30, default: 0 },
        { id: POSE_AXES.head.Y.id, kind: 'ordinary', min: -25, max: 25, default: 0 },
      ],
      objects: { SnoutWarp: { grid: {
        source: 'HeadAngles',
        axes: [{ parameterId: POSE_AXES.head.X.id, keys: [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp' }],
        keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
      } } },
    },
    forms: new Map([['HeadAngles', {
      version: 1,
      kind: 'form-group',
      id: 'HeadAngles',
      poses: {
        left: { SnoutWarp: { points: [[290, 220], [690, 220], [290, 600], [690, 600]] } },
        right: { SnoutWarp: { points: [[310, 220], [710, 220], [310, 600], [710, 600]] } },
      },
    }]]),
  });

  const rolled = withHeadRoll(snapshot);
  const headRoll = rolled.deformers.deformers.find(d => d.id === 'HeadRoll');
  assert.ok(headRoll && headRoll.kind === 'rotation');
  assert.deepEqual(headRoll.pivot, [495, 580]);
  assert.equal(rolled.deformers.deformers.find(d => d.id === 'SnoutWarp')?.parent, 'HeadRoll');
  assert.equal(rolled.deformers.deformers.find(d => d.id === 'AntennaWarp')?.parent, 'SnoutWarp');
  assert.equal(rolled.deformers.parents?.[torso], undefined);
  assert.deepEqual(readCrop(snapshot, 'head'), [308, 108, 692, 592]);
  assert.deepEqual(readCrop(rolled, 'head'), [308, 108, 692, 592]);
});

test('withHeadRoll prefers neck_base top-center pivot and keeps neck accessories off HeadRoll', () => {
  const neckBase = uuid(1), necklace = uuid(2), face = uuid(3);
  const layers: KraLayerSnapshot[] = [
    layer(0, neckBase, '08 neck/neck_base', 'paintlayer', null, [460, 600, 540, 720]),
    layer(1, necklace, '09 neck/necklace', 'paintlayer', null, [430, 640, 570, 800]),
    layer(2, face, '21 face/face_base', 'paintlayer', null, [300, 200, 700, 600]),
  ];
  const rolled = withHeadRoll(baseSnapshot(layers));
  const headRoll = rolled.deformers.deformers.find(d => d.id === 'HeadRoll');
  assert.ok(headRoll && headRoll.kind === 'rotation');
  assert.deepEqual(headRoll.pivot, [500, 600]);
  assert.equal(rolled.deformers.parents?.[face], 'HeadRoll');
  assert.equal(rolled.deformers.parents?.[neckBase], undefined);
  assert.equal(rolled.deformers.parents?.[necklace], undefined);
});

test('withHeadRoll throws when no rotatable head layers exist', () => {
  const body = uuid(1);
  const layers: KraLayerSnapshot[] = [
    layer(0, body, '05 body/torso', 'paintlayer', null, [300, 500, 700, 900]),
  ];
  assert.throws(() => withHeadRoll(baseSnapshot(layers)), /头部 Z 轴缺少可旋转的头部图层/);
});
