import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import { ToolCatalog, toolsDirectory } from '../../shared/harness/tool-config.ts';
import { defaultKnowledgeDirectory, stepKnowledge } from '../../shared/knowledge.ts';
import { validateBodyNineAxis, type BodyNineAxis } from '../../shared/body-nine-axis-model.js';
import { solveBodyY } from '../solver/index.js';
import type { HeadNineAxis } from '../../shared/nine-axis-model.js';
import { createBodyEditTool } from '../edit-tool.ts';
import { createBodyViewTool } from '../view-tool.ts';
import type { BodyBuilt } from '../kra-materials.ts';
import { flatPaintStack } from '../../shared/tests/paint-stack-fixture.ts';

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

test('body-only tools live under body-nine-axis/tools and knowledge/body-nine-axis/tools without polluting shared', async () => {
  const ownTools = fileURLToPath(new URL('../tools/', import.meta.url));
  const shared = new ToolCatalog();
  const body = new ToolCatalog(toolsDirectory, ownTools);
  const knowledge = stepKnowledge('body-nine-axis', 'step02_body-y');
  for (const name of ['edit_body_nine_axis', 'view_body_nine_axis', 'solve_body_rig', 'solve_body_y', 'solve_body_x', 'solve_body_z']) {
    assert.ok(!shared.names().includes(name), `${name} must not pollute shared ToolCatalog`);
    assert.ok(body.names().includes(name), `${name} must be registered in body ToolCatalog`);
    const def = body.get(name);
    assert.equal(def.inputSchema.type, 'object');
    const descriptionPath = name === 'solve_body_y'
      ? join(defaultKnowledgeDirectory, 'body-nine-axis/step02_body-y/tools', name, 'description.md')
      : join(defaultKnowledgeDirectory, 'body-nine-axis/tools', name, 'description.md');
    const description = await readFile(descriptionPath, 'utf8');
    assert.ok(description.trim().length > 20, `${name} must have a non-empty description`);
    await assert.rejects(readFile(join(defaultKnowledgeDirectory, 'shared/tools', name, 'description.md')), { code: 'ENOENT' });
  }
  const resolved = knowledge.tools('main', [
    { ...shared.get('view_bitmap'), execute: async () => ({ success: true, contentItems: [] }) },
    { ...body.get('solve_body_rig'), execute: async () => ({ success: true, contentItems: [] }) },
    { ...body.get('solve_body_y'), execute: async () => ({ success: true, contentItems: [] }) },
    { ...body.get('view_body_nine_axis'), execute: async () => ({ success: true, contentItems: [] }) },
  ]);
  for (const tool of resolved) assert.ok(tool.description.length > 20);
});

test('static KRA head paint follows head_mount without a head model, and showRig changes the overlay only', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-static-head-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const step = join(root, 'body-nine-axis', 'step02_body-y');
  await mkdir(step, { recursive: true });
  const texture = join(root, 'head.png');
  await sharp({ create: { width: 30, height: 14, channels: 4, background: '#fd297d' } }).png().toFile(texture);
  const { doc, rig, poses, diagnostics } = solveBodyY(sampleBodyDoc(), {
    framing: 'bust', pelvis: [60, 110], chest: [60, 78], neckBase: [60, 58], headPivot: [60, 50],
    assignments: { dress: { region: 'skirt' } },
  }, { down: { pelvisDrop: 11 } });
  await writeFile(join(step, 'rig.json'), JSON.stringify({ version: 1, ...rig, solveY: poses, diagnostics }));
  const layer = { uuid: 'head-detail', texture: 'head.png', bounds: [40, 13, 30, 14] as [number, number, number, number], headMounted: true };
  const view = createBodyViewTool(step, join(step, 'observations'), async () => ({
    doc, textures: new Map([[layer.texture, texture]]), studioLayers: [layer],
    paintStack: [{ id: layer.uuid, name: 'unbound head detail', parent: '', visible: true, opacity: 1,
      blend: 'normal', inheritAlpha: false, parts: ['__studio__/' + layer.uuid] }],
  }));
  const render = async (args: object) => {
    const [text, image] = (await view.execute(args, t.signal)).contentItems;
    assert.equal(text.type, 'inputText');
    assert.equal(image.type, 'inputImage');
    return { info: JSON.parse(text.text), png: Buffer.from(image.imageUrl.split(',')[1], 'base64') };
  };
  const pixel = async (png: Buffer, left: number, top: number) => [...await sharp(png)
    .extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
  const neutral = await render({});
  const moved = await render({ y: -10 });
  const hidden = await render({ y: -10, showHead: false });
  const overlay = await render({ y: -10, showRig: true });
  assert.equal(neutral.info.showHead, true);
  const color = await pixel(neutral.png, 50, 17);
  assert.ok(color[0] > 200 && color[1] < 80);
  assert.deepEqual(await pixel(moved.png, 50, 28), color);
  assert.notDeepEqual(await pixel(moved.png, 50, 17), color);
  assert.notDeepEqual(await pixel(hidden.png, 50, 28), color);
  assert.deepEqual(overlay.info.rig.headPivot, [60, 61]);
  assert.equal(moved.info.rig, undefined);
  assert.notDeepEqual(await pixel(overlay.png, 60, 61), await pixel(moved.png, 60, 61));
});

test('head eye mask and static projection follow the same head and body pose as their eye paint', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-head-mask-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'observations');
  const make = async (name: string, bytes: Buffer) => {
    const path = join(root, name);
    await sharp(bytes).png().toFile(path);
    return path;
  };
  const png = (width: number, height: number, background: string) =>
    sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();
  const face = await make('face.png', await png(40, 24, '#f04038'));
  const shade = await make('shade.png', await png(5, 6, '#203cc9'));
  const mask = await make('mask.png', await sharp({ create: { width: 40, height: 24, channels: 4, background: '#00000000' } })
    .composite([{ input: await png(12, 10, '#ffffffff'), left: 8, top: 4 }]).png().toBuffer());
  const { doc } = solveBodyY(sampleBodyDoc(), {
    framing: 'bust', pelvis: [60, 110], chest: [60, 78], neckBase: [60, 58], headPivot: [60, 50],
    assignments: { dress: { region: 'skirt' } },
  }, { down: { pelvisDrop: 11 } });
  const headDoc: HeadNineAxis = {
    version: 2, kind: 'head-nine-axis', canvas: doc.canvas, deformers: [], levels: [{ id: 'face', includes: ['face'] }],
    parts: [{ id: 'eye', uuid: 'eye-paint', level: 'face', texture: 'layers/eye.png', bbox: [40, 12, 80, 36],
      textureBounds: [40, 12, 40, 24], cols: 1, rows: 1, keyforms: {
        0: rectPoints([40, 12, 80, 36]), 30: rectPoints([52, 12, 92, 36]),
      }, keyformsY: { 30: rectPoints([40, 19, 80, 43]) } }],
  };
  const group = { visible: true, opacity: 1, blend: 'normal', inheritAlpha: false };
  const built: BodyBuilt = {
    doc, headDoc, headTextures: new Map([['layers/eye.png', face]]), textures: new Map([['mask.png', mask], ['shade.png', shade]]),
    studioLayers: [
      { uuid: 'mask', texture: 'mask.png', bounds: [40, 12, 40, 24], groupMask: true, headMounted: true },
      { uuid: 'shade', texture: 'shade.png', bounds: [53, 17, 5, 6], headMounted: true,
        projection: { casters: ['eye-paint'], receivers: ['eye-paint'] } },
    ],
    paintStack: [{ ...group, id: 'eyes', parent: '', name: 'Eyes', passThrough: false, maskAnchor: '__head__/eye', masks: ['__studio__/mask'], children: [
      { ...group, id: 'eye-paint', parent: 'eyes', name: 'Eye', parts: ['__head__/eye'] },
      { ...group, id: 'shade', parent: 'eyes', name: 'Shading', parts: ['__studio__/shade'] },
    ] }],
  };
  const view = createBodyViewTool(root, output, async () => built);
  const capture = async (args: object) => {
    const image = (await view.execute(args, t.signal)).contentItems[1];
    assert.equal(image.type, 'inputImage');
    return Buffer.from(image.imageUrl.split(',')[1], 'base64');
  };
  const pixel = (image: Buffer, left: number, top: number) =>
    sharp(image).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  const neutral = await capture({});
  const posed = await capture({ y: -10, head: { x: 30, y: 30 } });
  const eye = await pixel(neutral, 50, 19), projected = await pixel(neutral, 55, 19);
  assert.ok(eye[0] > 180 && projected[2] > 150);
  assert.deepEqual(await pixel(posed, 62, 37), eye);
  assert.deepEqual(await pixel(posed, 67, 37), projected);
  assert.notDeepEqual(await pixel(posed, 50, 30), eye);
});

test('edit_body_nine_axis creates group warps, edits X/Y/Z with rotate/shear/mirror, enforces revision, and persists compiled deformers', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-edit-tool-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const upstreamDir = join(root, 'body-nine-axis/step01_preparation');
  const stepDir = join(root, 'body-nine-axis/step02_body-y');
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
  const stepDir = join(root, 'body-nine-axis/step02_body-y');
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
    paintStack: flatPaintStack([...doc.parts.map(part => part.id), '__head__/face/face_base']),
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

test('body and mapped head projections disappear when the receiving neck is hidden', async t => {
  const root = await mkdtemp(join(tmpdir(), 'body-hidden-receiver-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const doc = sampleBodyDoc();
  const backdrop = doc.parts.find(p => p.id === 'body/torso')!;
  const neck = { ...backdrop, id: 'neck', uuid: '00000000-0000-4000-8000-000000000101' };
  const paint = (id: string, bbox: number[]) => ({
    id,
    bbox,
    cols: 1,
    rows: 1,
    texture: 'layers/' + id + '.png',
    textureBounds: [bbox[0], bbox[1], bbox[2] - bbox[0], bbox[3] - bbox[1]],
    keyforms: { '0': rectPoints(bbox) },
  });
  const bodyShadow = {
    ...paint('body-shadow', [40, 60, 50, 70]),
    level: 'body' as const,
    shadow: { casters: [backdrop.id], receivers: [neck.id] },
    clip: { by: [neck.id] },
  };
  doc.parts = [backdrop, neck, bodyShadow, doc.parts.find(p => p.role === 'head_mount')!];
  const headNeck = { ...paint('neck/source', neck.bbox), uuid: neck.uuid, level: 'face' as const };
  const chin = { ...paint('chin', [60, 50, 70, 60]), level: 'face' as const };
  const chinShadow = {
    ...paint('chin-shadow', [60, 60, 70, 70]),
    level: 'face' as const,
    shadow: { casters: ['chin'], receivers: [headNeck.id] },
    clip: { by: [headNeck.id] },
  };
  const headDoc: HeadNineAxis = {
    version: 2, kind: 'head-nine-axis', canvas: doc.canvas, deformers: [],
    levels: [{ id: 'face', includes: ['face'] }],
    parts: [headNeck, chin, chinShadow],
  };
  const makeTexture = async (name: string, color: string) => {
    const file = join(root, name);
    await sharp({ create: { width: 10, height: 10, channels: 4, background: color } }).png().toFile(file);
    return file;
  };
  const textures = new Map([
    [backdrop.texture!, await makeTexture('neck.png', '#cccccc')],
    [bodyShadow.texture, await makeTexture('body-shadow.png', '#ff3300')],
  ]);
  const headTextures = new Map([
    [chin.texture, await makeTexture('chin.png', '#dddddd')],
    [chinShadow.texture, await makeTexture('chin-shadow.png', '#0033ff')],
  ]);
  const paintStack = flatPaintStack([backdrop.id, neck.id, bodyShadow.id, '__head__/chin', '__head__/chin-shadow']);
  const view = createBodyViewTool(root, join(root, 'observations'), async () => ({ doc, textures, headDoc, headTextures, paintStack }));
  const render = async (hidden: string[]) => {
    const result = await view.execute({ hidden }, new AbortController().signal);
    const image = result.contentItems[1];
    assert.equal(image.type, 'inputImage');
    return Buffer.from(image.imageUrl.split(',')[1], 'base64');
  };
  const active = await render([]);
  const hidden = await render([neck.id]);
  for (const [left, shadow] of [[45, [255, 51, 0]], [65, [0, 51, 255]]] as const) {
    const pixel = (image: Buffer) => sharp(image).extract({ left, top: 65, width: 1, height: 1 }).raw().toBuffer();
    assert.deepEqual([...await pixel(active)], shadow, `projection at x=${left} is present when the neck is visible`);
    assert.deepEqual([...await pixel(hidden)], [204, 204, 204], `projection at x=${left} must disappear without the neck`);
  }
});

test('solve_body_lean stays scoped to step06_body-lean and legacy view/edit tools exclude lean', async () => {
  const ownTools = fileURLToPath(new URL('../tools/', import.meta.url));
  const shared = new ToolCatalog();
  const body = new ToolCatalog(toolsDirectory, ownTools);
  assert.ok(!shared.names().includes('solve_body_lean'));
  assert.ok(body.names().includes('solve_body_lean'));
  await assert.rejects(readFile(join(defaultKnowledgeDirectory, 'shared/tools/solve_body_lean/description.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(defaultKnowledgeDirectory, 'body-nine-axis/tools/solve_body_lean/description.md')), { code: 'ENOENT' });
  const stepDesc = await readFile(join(defaultKnowledgeDirectory, 'body-nine-axis/step06_body-lean/tools/solve_body_lean/description.md'), 'utf8');
  assert.ok(stepDesc.trim().length > 20);
  await assert.rejects(readFile(join(defaultKnowledgeDirectory, 'body-nine-axis/step06_body-lean/tools/view_body_nine_axis/description.md')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(defaultKnowledgeDirectory, 'body-nine-axis/step06_body-lean/tools/edit_body_nine_axis/description.md')), { code: 'ENOENT' });

  const zKnowledge = stepKnowledge('body-nine-axis', 'step05_body-z');
  const leanKnowledge = stepKnowledge('body-nine-axis', 'step06_body-lean');
  assert.ok(!zKnowledge.toolNames('main').includes('solve_body_lean'));
  assert.deepEqual(leanKnowledge.toolNames('main'), ['solve_body_lean', 'view_bitmap']);

  const noop = async () => ({ success: true, contentItems: [] });
  const zView = createBodyViewTool('/tmp/demo/step05_body-z', '/tmp/obs', async () => ({ doc: sampleBodyDoc(), textures: new Map(), paintStack: [] }));
  const leanView = createBodyViewTool('/tmp/demo/step06_body-lean', '/tmp/obs', async () => ({ doc: sampleBodyDoc(), textures: new Map(), paintStack: [] }));
  assert.equal((zView.inputSchema.properties as Record<string, unknown>).lean, undefined);
  assert.equal((zView.inputSchema.properties as Record<string, any>).frames.items.properties.lean, undefined);
  assert.equal((leanView.inputSchema.properties as Record<string, unknown>).lean, undefined);
  assert.equal((leanView.inputSchema.properties as Record<string, any>).frames.items.properties.lean, undefined);
  await assert.rejects(() => zView.execute({ lean: 5 }, new AbortController().signal), /不支持 lean/);
  await assert.rejects(() => leanView.execute({ lean: 5 }, new AbortController().signal), /不支持 lean/);

  const zEdit = createBodyEditTool('/tmp/demo/step05_body-z', '/tmp/demo/step04_body-x');
  const leanEdit = createBodyEditTool('/tmp/demo/step06_body-lean', '/tmp/demo/step05_body-z');
  const zOpProps = (zEdit.inputSchema.properties as Record<string, any>).operations.items.properties;
  const leanOpProps = (leanEdit.inputSchema.properties as Record<string, any>).operations.items.properties;
  assert.equal(zOpProps.lean, undefined);
  assert.deepEqual(zOpProps.axis.enum, ['x', 'z']);
  assert.equal(leanOpProps.lean, undefined);
  assert.deepEqual(leanOpProps.axis.enum, ['x', 'z']);

  const resolved = leanKnowledge.tools('main', [
    { ...body.get('solve_body_lean'), execute: noop },
    { ...shared.get('view_bitmap'), execute: noop },
  ]);
  assert.deepEqual(resolved.map(t => t.name), ['solve_body_lean', 'view_bitmap']);
  assert.equal(resolved[0].description, stepDesc.trim());
});
