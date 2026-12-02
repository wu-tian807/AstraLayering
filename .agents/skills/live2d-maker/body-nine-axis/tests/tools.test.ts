import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { ToolCatalog } from '../../shared/codex/tool-config.ts';
import { validateBodyNineAxis, type BodyNineAxis } from '../../shared/body-nine-axis-model.js';
import type { HeadNineAxis } from '../../shared/nine-axis-model.js';
import { createBodyEditTool } from '../edit-tool.ts';
import { createBodyViewTool } from '../view-tool.ts';
import type { BodyBuilt } from '../kra-materials.ts';

const rectPoints = (box: number[]): [number, number][] => [
  [box[0], box[1]],
  [box[2], box[1]],
  [box[0], box[3]],
  [box[2], box[3]],
];

function sampleBodyDoc(): BodyNineAxis {
  const part = (id: string, bbox: number[], level: 'body' | 'clothing' = 'body', texture?: string, role?: 'head_mount') => ({
    id,
    level,
    ...(texture ? { texture } : { material: 'transparent' as const }),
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
    canvas: [120, 200],
    axis: 60,
    view: { x: 0, y: 0, width: 120, height: 200 },
    guides: {
      framing: 'full-body',
      axis: 60,
      headPivot: [60, 50],
      waistY: 110,
      bottomAnchorY: 190,
      bodyBounds: [20, 50, 100, 190],
    },
    headMount: { nodeId: 'head_mount', pivot: [60, 50] },
    levels: [
      { id: 'body', includes: ['body'] },
      { id: 'full', includes: ['body', 'clothing'] },
    ],
    parameters: [
      { id: 'ParamBodyAngleX', name: '身体旋转 X', min: -10, default: 0, max: 10, keys: [0], status: '未制作' },
      { id: 'ParamBodyAngleY', name: '身体旋转 Y', min: -10, default: 0, max: 10, keys: [0], status: '未制作' },
      { id: 'ParamBodyAngleZ', name: '身体旋转 Z', min: -10, default: 0, max: 10, keys: [0], status: '未制作' },
    ],
    deformers: [],
    parts: [
      part('body/torso', [35, 50, 85, 130], 'body', 'layers/torso.png'),
      part('arms/arm_left', [85, 55, 105, 125], 'body', 'layers/arm_left.png'),
      part('arms/arm_right', [15, 55, 35, 125], 'body', 'layers/arm_right.png'),
      part('dress', [30, 75, 90, 165], 'clothing', 'layers/dress.png'),
      part('head_mount', [45, 35, 75, 65], 'body', undefined, 'head_mount'),
    ],
  });
}

test('ToolCatalog registers edit_body_nine_axis and view_body_nine_axis with valid schemas and descriptions', () => {
  const catalog = new ToolCatalog();
  for (const name of ['edit_body_nine_axis', 'view_body_nine_axis']) {
    assert.ok(catalog.names().includes(name), `${name} must be registered`);
    const def = catalog.get(name);
    assert.ok(def.description.length > 20, `${name} must have a non-empty description`);
    assert.equal(def.inputSchema.type, 'object');
  }
});

test('edit_body_nine_axis creates group warps, edits X/Y/Z with rotate/shear/mirror, enforces revision, and persists compiled deformers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-edit-tool-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const upstreamDir = join(root, 'body-nine-axis/step01_preparation');
  const stepDir = join(root, 'body-nine-axis/step02_body-xyz');
  await mkdir(upstreamDir, { recursive: true });
  await writeFile(join(upstreamDir, 'deformers.json'), JSON.stringify(sampleBodyDoc(), null, 2));

  const tool = createBodyEditTool(stepDir, upstreamDir, { taskRoot: root, bindKra: false });
  const abort = new AbortController().signal;

  // 1. Inspect call returns nodes, guides, and initial revision.
  const inspectRes = await tool.execute({}, abort);
  assert.equal(inspectRes.contentItems[0].type, 'inputText');
  const initial = JSON.parse(inspectRes.contentItems[0].text);
  assert.equal(initial.axis, 60);
  assert.equal(initial.guides.waistY, 110);
  assert.equal(initial.nodes.length, 5);

  // 2. Group warp creation + Z rotate + X shear + Z mirror in one batch.
  const editRes = await tool.execute({
    revision: initial.revision,
    operations: [
      { action: 'create_warp', id: 'upper_body', targets: ['body/torso', 'arms/arm_left', 'arms/arm_right', 'head_mount'], cols: 2, rows: 2 },
      { action: 'transform', id: 'upper_body', z: -10, rotate: -7, origin: [60, 110] },
      { action: 'mirror', targets: ['upper_body'], axis: 'z' },
      { action: 'transform', id: 'upper_body', x: -10, translate: [-6, 0], shear: [0.04, 0], origin: [60, 90] },
      { action: 'mirror', targets: ['upper_body'], axis: 'x' },
      { action: 'transform', id: 'upper_body', y: 10, translate: [0, -8], scale: [1.01, 1.02], origin: [60, 110] },
      { action: 'transform', id: 'upper_body', y: -10, translate: [0, 8], scale: [0.99, 0.98], origin: [60, 110] },
    ],
    notes: '搭建 upper_body 组级 Warp 并完成 X/Y/Z',
  }, abort);
  assert.equal(editRes.contentItems[0].type, 'inputText');
  const edited = JSON.parse(editRes.contentItems[0].text);
  assert.notEqual(edited.revision, initial.revision);
  assert.ok(edited.nodes.some((n: any) => n.id === 'upper_body' && n.kind === 'warp'));
  assert.ok(edited.parameters.every((p: any) => !p.status), 'authored X/Y/Z parameters should clear 未制作 status');

  // 3. Stale revision is rejected without overwriting files.
  await assert.rejects(() => tool.execute({
    revision: initial.revision,
    operations: [{ action: 'transform', id: 'upper_body', x: -10, translate: [5, 0] }],
  }, abort), /revision/);

  // 4. Persisted deformers.json is valid BodyNineAxis.
  const saved = validateBodyNineAxis(JSON.parse(await readFile(join(stepDir, 'deformers.json'), 'utf8')));
  assert.equal(saved.deformers.length, 1);
  assert.equal(saved.deformers[0].id, 'upper_body');
  assert.ok(saved.deformers[0].keyformsZ?.['-10'] && saved.deformers[0].keyformsZ?.['10']);
});

test('view_body_nine_axis renders body, grid overlay, coupled head via head_mount, and multi-frame contact sheet', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-view-tool-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stepDir = join(root, 'body-nine-axis/step02_body-xyz');
  const layerDir = join(stepDir, 'layers');
  await mkdir(layerDir, { recursive: true });

  const makePng = async (name: string, w: number, h: number, color: string) => {
    const file = join(layerDir, name);
    await sharp({ create: { width: w, height: h, channels: 4, background: color } }).png().toFile(file);
    return file;
  };
  const textures = new Map<string, string>([
    ['layers/torso.png', await makePng('torso.png', 50, 80, '#ff6644ff')],
    ['layers/arm_left.png', await makePng('arm_left.png', 20, 70, '#44aaeeff')],
    ['layers/arm_right.png', await makePng('arm_right.png', 20, 70, '#44aaeeff')],
    ['layers/dress.png', await makePng('dress.png', 60, 90, '#ee88ccff')],
  ]);
  const headTexFile = await makePng('head_face.png', 40, 40, '#ffe0ccff');
  const headDoc: HeadNineAxis = {
    version: 2,
    kind: 'head-nine-axis',
    canvas: [120, 200],
    axis: 60,
    view: { x: 20, y: 0, width: 80, height: 80 },
    levels: [{ id: 'face', includes: ['face'] }],
    parameters: [{ id: 'ParamAngleX', min: -30, default: 0, max: 30, keys: [-30, 0, 30] }],
    deformers: [],
    parts: [{
      id: 'face/face_base',
      level: 'face',
      texture: 'layers/head_face.png',
      textureBounds: [40, 10, 40, 40],
      bbox: [40, 10, 80, 50],
      cols: 1,
      rows: 1,
      keyforms: { '0': rectPoints([40, 10, 80, 50]), '-30': rectPoints([36, 10, 76, 50]), '30': rectPoints([44, 10, 84, 50]) },
    }],
  };

  const doc = sampleBodyDoc();
  const built: BodyBuilt = {
    doc,
    textures,
    headDoc,
    headTextures: new Map([['layers/head_face.png', headTexFile]]),
  };

  const viewTool = createBodyViewTool(stepDir, join(stepDir, 'observations'), async () => built);
  const abort = new AbortController().signal;

  // Single frame with grid overlay & coupled head pose.
  const single = await viewTool.execute({
    x: 0,
    y: 0,
    z: 0,
    head: { x: -15, y: 0, z: 0 },
    grid: ['body/torso'],
    scale: 1,
  }, abort);
  assert.equal(single.contentItems.length, 2);
  assert.equal(single.contentItems[0].type, 'inputText');
  assert.equal(single.contentItems[1].type, 'inputImage');
  const singleMeta = JSON.parse(single.contentItems[0].text);
  assert.equal(singleMeta.showHead, true);
  assert.equal(singleMeta.grid.length, 1);
  assert.equal(singleMeta.grid[0].id, 'body/torso');
  assert.deepEqual(singleMeta.grid[0].points[0], [35, 50]);

  // Multi-frame contact sheet.
  const sheet = await viewTool.execute({
    frames: [
      { x: -10, y: 0, z: 0, head: { x: -20 } },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0, head: { x: 20 } },
    ],
    scale: 1,
  }, abort);
  assert.equal(sheet.contentItems.length, 2);
  assert.equal(sheet.contentItems[0].type, 'inputText');
  assert.equal(sheet.contentItems[1].type, 'inputImage');
  const sheetMeta = JSON.parse(sheet.contentItems[0].text);
  assert.equal(sheetMeta.frames.length, 3);
});
