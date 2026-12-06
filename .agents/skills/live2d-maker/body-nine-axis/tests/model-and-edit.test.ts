import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bodyCapabilities,
  evaluateBodyPoints,
  evaluateHeadMountPose,
  validateBodyNineAxis,
  type BodyNineAxis,
} from '../../shared/body-nine-axis-model.js';
import { editBodyNineAxis } from '../../shared/body-nine-axis-edit.js';

const rectPoints = (box: number[]): [number, number][] => [
  [box[0], box[1]],
  [box[2], box[1]],
  [box[0], box[3]],
  [box[2], box[3]],
];

function makeBaseDoc(): BodyNineAxis {
  const part = (id: string, bbox: number[], level: 'body' | 'clothing' = 'body', role?: 'head_mount') => ({
    id,
    level,
    material: 'transparent' as const,
    ...(role ? { role } : {}),
    bbox,
    textureBounds: [bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]],
    cols: 1,
    rows: 1,
    interpolation: 'smooth' as const,
    keyforms: { '0': rectPoints(bbox) },
  });
  return validateBodyNineAxis({
    version: 2,
    kind: 'body-nine-axis',
    canvas: [200, 400],
    axis: 100,
    headMount: { nodeId: 'head_mount', pivot: [100, 80] },
    levels: [
      { id: 'body', includes: ['body'] },
      { id: 'full', includes: ['body', 'clothing'] },
    ],
    parameters: [
      { id: 'ParamBodyAngleX', min: -10, default: 0, max: 10, keys: [-10, 0, 10] },
      { id: 'ParamBodyAngleY', min: -10, default: 0, max: 10, keys: [-10, 0, 10] },
      { id: 'ParamBodyAngleZ', min: -10, default: 0, max: 10, keys: [-10, 0, 10] },
    ],
    deformers: [],
    parts: [
      part('torso', [70, 80, 130, 200]),
      part('arm_left', [130, 90, 160, 190]),
      part('arm_right', [40, 90, 70, 190]),
      part('dress', [65, 110, 135, 260], 'clothing'),
      part('head_mount', [80, 60, 120, 100], 'body', 'head_mount'),
    ],
  });
}

test('group Warp deformers carry nested warps and parts across X, Y, Z and preserve canvas coordinates on reparent', () => {
  const base = makeBaseDoc();
  const grouped = editBodyNineAxis(base, [
    { action: 'create_warp', id: 'upper_body', targets: ['torso', 'arm_left', 'arm_right', 'head_mount'], cols: 2, rows: 2 },
    { action: 'create_warp', id: 'arm_left_group', targets: ['arm_left'], parent: 'upper_body', cols: 1, rows: 1 },
    // Translate upper_body on X=-10, stretch on Y=10, rotate around waist (100, 200) on Z=-10
    { action: 'transform', id: 'upper_body', x: -10, translate: [-10, 0] },
    { action: 'transform', id: 'upper_body', y: 10, translate: [0, -12] },
    { action: 'transform', id: 'upper_body', z: -10, rotate: -10, origin: [100, 200] },
    // Counter-rotate arm_left_group on Z=-10 around shoulder (130, 90)
    { action: 'transform', id: 'arm_left_group', z: -10, rotate: 6, origin: [130, 90] },
  ]);

  // Halfway X=-5 moves torso by -5 without editing torso directly.
  const torso = grouped.parts.find(p => p.id === 'torso')!;
  assert.deepEqual(Object.keys(torso.keyforms), ['0']);
  const torsoX5 = evaluateBodyPoints(grouped, torso, -5, 0, 0);
  assert.ok(Math.abs(torsoX5[0] - 65) < 0.05);

  // Combined X=-10, Y=10 composes single-axis offsets smoothly.
  const torsoXY = evaluateBodyPoints(grouped, torso, -10, 10, 0);
  assert.ok(Math.abs(torsoXY[0] - 60) < 0.05);
  assert.ok(Math.abs(torsoXY[1] - 68) < 0.05);

  // head_mount tracks upper_body Z=-10 rotation (~ -10 deg around waist (100, 200)).
  const mountPose = evaluateHeadMountPose(grouped, 0, 0, -10)!;
  assert.ok(mountPose);
  assert.ok(Math.abs(mountPose.rotationDeg - (-10)) < 0.5, `expected ~ -10 deg, got ${mountPose.rotationDeg}`);
  assert.ok(mountPose.target[0] < 100, 'tilting upper body counter-clockwise moves neck left');

  // Reparenting arm_left out of arm_left_group preserves its exact canvas position at Z=-10.
  const armLeft = grouped.parts.find(p => p.id === 'arm_left')!;
  const beforeZ = [...evaluateBodyPoints(grouped, armLeft, 0, 0, -10)];
  const reparented = editBodyNineAxis(grouped, [{ action: 'reparent', targets: ['arm_left'], parent: null }]);
  const afterZ = [...evaluateBodyPoints(reparented, reparented.parts.find(p => p.id === 'arm_left')!, 0, 0, -10)];
  for (let i = 0; i < beforeZ.length; i++) {
    assert.ok(Math.abs(afterZ[i] - beforeZ[i]) < 0.05, `point ${i} drifted after reparent: ${beforeZ[i]} vs ${afterZ[i]}`);
  }

  // Capabilities reflect X, Y, Z authored ranges.
  const caps = bodyCapabilities(grouped);
  assert.deepEqual([caps.x.min, caps.x.max], [-10, 10]);
  assert.deepEqual([caps.y.min, caps.y.max], [-10, 10]);
  assert.deepEqual([caps.z.min, caps.z.max], [-10, 10]);
});

test('mirror supports both X and Z axes across paired and centered nodes including group warps', () => {
  const base = makeBaseDoc();
  const authored = editBodyNineAxis(base, [
    { action: 'create_warp', id: 'upper_body', targets: ['torso', 'arm_left', 'arm_right', 'head_mount'] },
    { action: 'transform', id: 'upper_body', x: -10, translate: [-8, 0], shear: [0.05, 0], origin: [100, 140] },
    { action: 'transform', id: 'arm_left', x: -10, translate: [-4, 2] },
    { action: 'transform', id: 'upper_body', z: -10, rotate: -8, origin: [100, 200] },
    { action: 'mirror', targets: ['upper_body', 'arm_right'], axis: 'x' },
    { action: 'mirror', targets: ['upper_body'], axis: 'z' },
  ]);

  // Centered upper_body X=+10 mirrors X=-10 symmetrically across axis=100.
  const torso = authored.parts.find(p => p.id === 'torso')!;
  const leftPose = evaluateBodyPoints(authored, torso, -10, 0, 0);
  const rightPose = evaluateBodyPoints(authored, torso, 10, 0, 0);
  // Top-left corner at X=-10 mirrors to top-right corner at X=+10.
  assert.ok(Math.abs((leftPose[0] + rightPose[2]) / 2 - 100) < 0.1);
  assert.ok(Math.abs(leftPose[1] - rightPose[3]) < 0.1);

  // Paired arm_right at X=+10 mirrors arm_left at X=-10.
  const armLeftX = evaluateBodyPoints(authored, authored.parts.find(p => p.id === 'arm_left')!, -10, 0, 0);
  const armRightX = evaluateBodyPoints(authored, authored.parts.find(p => p.id === 'arm_right')!, 10, 0, 0);
  assert.ok(Math.abs((armLeftX[0] + armRightX[2]) / 2 - 100) < 0.1);
  assert.ok(Math.abs(armLeftX[1] - armRightX[3]) < 0.1);

  // Z=+10 mirrors Z=-10 tilt (~ +8 deg).
  const mountPosZ = evaluateHeadMountPose(authored, 0, 0, 10)!;
  assert.ok(Math.abs(mountPosZ.rotationDeg - 8) < 0.5, `expected ~ +8 deg, got ${mountPosZ.rotationDeg}`);
});

test('reparent preserves pure XY, XZ and YZ combination shapes and their neutral single axes', () => {
  for (const [x, y, z] of [[-10, 10, 0], [-10, 0, 10], [0, -10, 10]]) {
    const base = makeBaseDoc();
    const grouped = editBodyNineAxis(base, [
      { action: 'create_warp', id: 'parent', targets: ['torso'] },
      { action: 'transform', id: 'parent', x, y, z, translate: [-6, 4] },
    ]);
    const torso = grouped.parts.find(p => p.id === 'torso')!;
    const rest = [...evaluateBodyPoints(grouped, torso, 0, 0, 0)];
    const before = [...evaluateBodyPoints(grouped, torso, x, y, z)];
    assert.deepEqual(before.slice(0, 2), [rest[0] - 6, rest[1] + 4]);
    const reparented = editBodyNineAxis(grouped, [{ action: 'reparent', targets: ['torso'], parent: null }]);
    const detached = reparented.parts.find(p => p.id === 'torso')!;
    assert.equal(detached.parent, undefined);
    assert.deepEqual([...evaluateBodyPoints(reparented, detached, x, y, z)], before);
    for (const [a, b, c] of [[x, 0, 0], [0, y, 0], [0, 0, z]]) {
      assert.deepEqual([...evaluateBodyPoints(reparented, detached, a, b, c)], rest);
    }
  }
});

test('points and drag invert parent warps and reject folded grids or 3-way simultaneous edits', () => {
  const base = makeBaseDoc();
  const edited = editBodyNineAxis(base, [
    { action: 'create_warp', id: 'upper_body', targets: ['torso'] },
    { action: 'transform', id: 'upper_body', x: -10, translate: [-10, 5] },
    { action: 'points', id: 'torso', x: -10, points: [{ row: 0, col: 0, to: [55, 82] }] },
    { action: 'drag', id: 'torso', z: -10, row: 0, col: 1, delta: [3, -2], radius: 40 },
  ]);
  const torso = edited.parts.find(p => p.id === 'torso')!;
  const atX = evaluateBodyPoints(edited, torso, -10, 0, 0);
  assert.ok(Math.abs(atX[0] - 55) < 0.05 && Math.abs(atX[1] - 82) < 0.05);

  assert.throws(
    () => editBodyNineAxis(edited, [{ action: 'transform', id: 'torso', x: -10, y: 10, z: -10, translate: [1, 1] }]),
    /三轴同时非零/,
  );
  assert.throws(
    () => editBodyNineAxis(edited, [{ action: 'points', id: 'torso', x: -10, points: [{ row: 0, col: 0, to: [150, 220] }] }]),
    /网格折叠/,
  );
});

test('keyformsLean composes additively with X/Y/Z, scales head_mount uniformly, and supports mirror and reparent', () => {
  const base = makeBaseDoc();
  const edited = editBodyNineAxis(base, [
    { action: 'create_warp', id: 'upper_body', targets: ['torso', 'head_mount'] },
    { action: 'transform', id: 'upper_body', z: 10, rotate: 6, origin: [100, 140] },
    { action: 'transform', id: 'upper_body', lean: 10, scale: [1.12, 1.12], translate: [0, 14], origin: [100, 80] },
    { action: 'transform', id: 'arm_left', lean: 10, translate: [8, 4] },
    { action: 'mirror', targets: ['arm_right'], axis: 'lean', lean: 10 },
  ]);

  const restMount = evaluateHeadMountPose(edited, 0, 0, 0, 0)!;
  assert.ok(Math.abs(restMount.scale - 1) < 1e-5);
  const zOnlyMount = evaluateHeadMountPose(edited, 0, 0, 10, 0)!;
  assert.ok(Math.abs(zOnlyMount.scale - 1) < 1e-3);
  assert.ok(Math.abs(zOnlyMount.rotationDeg - 6) < 0.2);

  const leanMount = evaluateHeadMountPose(edited, 0, 0, 0, 10)!;
  assert.ok(Math.abs(leanMount.scale - 1.12) < 1e-3, `expected scale 1.12, got ${leanMount.scale}`);
  assert.ok(Math.abs(leanMount.offset[1] - 14) < 1e-3);
  const headPoint = leanMount.transformPoint(110, 60);
  assert.ok(Math.abs(headPoint[0] - (100 + 10 * 1.12)) < 0.05);
  assert.ok(Math.abs(headPoint[1] - (94 - 20 * 1.12)) < 0.05);

  const combinedMount = evaluateHeadMountPose(edited, 0, 0, 10, 10)!;
  assert.ok(combinedMount.scale > 1.08 && combinedMount.rotationDeg > 4);

  const leftArm = evaluateBodyPoints(edited, edited.parts.find(p => p.id === 'arm_left')!, 0, 0, 0, 1, 10);
  const rightArm = evaluateBodyPoints(edited, edited.parts.find(p => p.id === 'arm_right')!, 0, 0, 0, 1, 10);
  assert.ok(Math.abs(leftArm[0] + rightArm[2] - 200) < 0.05);

  const torsoBefore = [...evaluateBodyPoints(edited, edited.parts.find(p => p.id === 'torso')!, 0, 0, 0, 1, 10)];
  const reparented = editBodyNineAxis(edited, [{ action: 'reparent', targets: ['torso'], parent: null }]);
  const torsoAfter = [...evaluateBodyPoints(reparented, reparented.parts.find(p => p.id === 'torso')!, 0, 0, 0, 1, 10)];
  for (let i = 0; i < torsoBefore.length; i++) assert.ok(Math.abs(torsoAfter[i] - torsoBefore[i]) < 0.05);

  assert.throws(
    () => editBodyNineAxis(edited, [{ action: 'transform', id: 'torso', x: 5, lean: 10, translate: [1, 1] }]),
    /不支持与 X、Y、Z 组合/,
  );
});
