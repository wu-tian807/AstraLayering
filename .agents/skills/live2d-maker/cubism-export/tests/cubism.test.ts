import { createEditShadowsTool } from '../../shared/tools/edit_shadows/index.ts';
import { seedModel } from '../../shared/tests/managed-task.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { lattice, meshIndices, type HeadNineAxis, type Point } from '../../shared/nine-axis-model.js';
import type { PhysicsDocument } from '../../shared/physics.js';
import { buildCubismIR, resolveProjections, resolveTrimmedMasks } from '../ir-builder.ts';
import { createShadowVisibility } from '../../shared/deformer/shadow-visibility.js';
import { adaptMoc3V5 } from '../moc3-v5.ts';
import type { ObjectSnapshot } from '../../shared/deformer/types.js';
import { lowerShadowMasks } from '../shadow-masks.ts';
import { previewTextureLayout } from '../../shared/deformer/material-layout.ts';
import { loadRigMaterials, type RigLayerExporter } from '../../shared/deformer/materials.ts';
import { createPaintEvaluator } from '../../shared/deformer/evaluate.js';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import { lowerModelForMoc3V5 } from '../export-cubism.ts';
import { trimMesh } from '../mesh-trim.ts';
import { bakePhysics } from '../physics-bake.ts';
import { preparePoses } from '../poses.ts';
import { readCubismSources } from '../sources.ts';
import { packCubismTextures } from '../texture-atlas.ts';
import { runCubismWasm } from '../wasm-runner.ts';

type CubismIR = Parameters<typeof packCubismTextures>[0];

function atlasTestIr(
  assets: CubismIR['model']['assets'],
  meshes: Partial<CubismIR['model']['meshes'][number]>[],
  pngs: Map<string, Uint8Array>,
): CubismIR {
  return {
    model: {
      id: randomUUID(),
      width: 512,
      height: 512,
      parameters: [],
      parts: [],
      offscreens: [],
      deformers: [],
      assets,
      meshes: meshes.map((mesh, index) => ({
        id: randomUUID(),
        runtimeId: `ArtMesh${index}`,
        name: `M${index}`,
        partId: '',
        parentId: '',
        assetId: assets[0]?.id ?? '',
        vertices: [[0, 0], [10, 0], [0, 10]],
        uvs: [[0, 1], [1, 1], [0, 0]],
        triangles: [[0, 1, 2]],
        drawOrder: index,
        opacity: 1,
        blend: 'normal',
        clipBy: [],
        invertMask: false,
        axes: [],
        forms: [],
        morphs: [],
        ...mesh,
      })),
      physics: undefined,
    },
    pngs,
    diagnostics: [],
    physics: undefined,
    vtube: undefined,
  };
}

function projection(id: string, receiver: string[], caster: string[] | null = null) {
  return { id, receiver, caster, clipBase: null };
}

test('v5 keeps the aperture and gates shared projections by their isolated receivers only', () => {
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const part = randomUUID(), parameter = randomUUID();
  const { model, diagnostics } = atlasTestIr([], ids.map((id, i) =>
    ({ partId: i === 1 ? '' : part, runtimeId: 'ArtMesh_' + id.replaceAll('-', '') })), new Map());
  const [base, outside, shade, opening] = model.meshes;
  model.parameters.push({ id: parameter, runtime_id: 'Open', name: 'Open', minimum: 0, maximum: 1, default_value: 1 });
  base.axes = [{ parameter, keys: [0, 1] }];
  base.forms = [0, 1].map(k => ({ keys: [k], positions: base.vertices, opacity: k }));
  opening.opacity = 0;
  shade.rawBlend = 0x102;
  shade.clipBy = [base.id, outside.id];
  model.offscreens.push({ id: randomUUID(), runtime_id: 'Window', name: 'Window', part_id: part, enabled: true,
    blend_mode: 0, flags: 4, masks: [opening.id], part_keyform_indices: [0], keyforms: [{ opacity: 1 }] });
  const ordinary = structuredClone(model);
  const errors: typeof diagnostics = [];
  lowerModelForMoc3V5(ordinary, errors);
  assert.ok(errors.some(d => d.code === 'MOC3_MASK_INTERSECTION' && d.objectId === shade.runtimeId));
  const inverted = structuredClone(model);
  inverted.meshes[2].invertMask = true;
  const blocked: typeof diagnostics = [];
  lowerModelForMoc3V5(inverted, blocked);
  assert.ok(blocked.some(d => d.severity === 'loss' && d.objectId === shade.runtimeId));
  const inherited = new Map([[shade.id, [base.id]]]);
  lowerModelForMoc3V5(model, diagnostics, { inherited, projections: new Set([shade.id]) });
  lowerShadowMasks(model, resolveProjections(model, [projection(ids[2], ids.slice(0, 2))]), diagnostics, inherited);
  assert.deepEqual(shade.clipBy, [opening.id]);
  assert.equal(diagnostics.find(d => d.objectId === shade.runtimeId)?.severity, 'warning');
  const gate = model.deformers.find(d => d.id === shade.parentId)!;
  assert.deepEqual(gate.forms.map(f => f.opacity), [0, 1]);
  assert.equal(model.meshes.length, 4);
});

test('MOC3 uses one moving receiver mask across shared shadows without duplicating visible paint', async () => {
  const ids = Array.from({ length: 4 }, () => randomUUID());
  const png = await sharp({ create: { width: 10, height: 10, channels: 4, background: 'white' } }).png().toBuffer();
  const asset = { id: randomUUID(), name: 'tile', width: 10, height: 10, bytes: png.length };
  const ir = atlasTestIr([asset], ids.map(id => ({ runtimeId: 'ArtMesh_' + id.replaceAll('-', '') })), new Map([[asset.id, png]]));
  const { model } = ir;
  const [right, left, shade, other] = model.meshes;
  const parameter = randomUUID(), sway = randomUUID();
  model.parameters.push({ id: parameter, runtime_id: 'Pose', name: 'Pose', minimum: 0, maximum: 1, default_value: 0 },
    { id: sway, runtime_id: 'Sway', name: 'Sway', minimum: 0, maximum: 1, default_value: 0, kind: 'blend_shape' });
  right.axes = [{ parameter, keys: [0, 1] }];
  right.forms = [0, 1].map(k => ({ keys: [k], positions: right.vertices, opacity: 1 - k }));
  right.morphs = [{ parameter: sway, keys: [0, 1], baseIndex: 0,
    positions: [right.vertices.map(() => [0, 0]), right.vertices.map(() => [3, 4])] }];
  for (const m of [shade, other]) m.clipBy = [right.id, left.id];
  const original = structuredClone(right);
  lowerShadowMasks(model, resolveProjections(model, ids.slice(2).map(id => projection(id, ids.slice(0, 2)))), ir.diagnostics);
  assert.deepEqual(right, original);
  assert.equal(model.meshes.length, 5);
  const proxy = model.meshes[4];
  assert.deepEqual(shade.clipBy, [proxy.id, left.id]);
  assert.deepEqual(other.clipBy, shade.clipBy);
  assert.equal(proxy.assetId, right.assetId);
  assert.ok(proxy.forms.every(f => f.opacity === 0));
  assert.deepEqual(proxy.morphs[0].positions[1][0], [.3, -.4]);
  const warp = model.deformers[0];
  assert.ok(warp.kind === 'warp');
  assert.equal(proxy.parentId, warp.id);
  assert.deepEqual(warp.forms[0].positions, [[0, 10], [10, 10], [0, 0], [10, 0]]);
  assert.deepEqual(warp.forms.at(-1)!.positions, Array(4).fill([0, 10]));
  const result = await runCubismWasm({ operation: 'encode', format: 'moc3', name: 'shared', model }, [png]);
  assert.ok(result.bytes.includes(Buffer.from(proxy.runtimeId + '\0')));
});

test('KRA bases survive pass-through, and an empty isolated scope stays empty in v5', async () => {
  const [bottom, pass, shade, isolated, orphan] = Array.from({ length: 5 }, () => randomUUID());
  const xml = `<DOC><IMAGE width="16" height="16"><layers>
    <layer uuid="{${isolated}}" nodetype="grouplayer"><layers>
      <layer uuid="{${orphan}}" name="orphan" nodetype="paintlayer" alphainherit="1"/>
    </layers></layer>
    <layer uuid="{${pass}}" nodetype="grouplayer" passthrough="1"><layers>
      <layer uuid="{${shade}}" name="shade" nodetype="paintlayer" alphainherit="1"/>
    </layers></layer>
    <layer uuid="{${bottom}}" name="bottom" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const catalog = parseRigCatalog(xml);
  const rig: ObjectSnapshot = { ...catalog, deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: { version: 2, kind: 'parameters', parameters: [], objects: {} }, forms: new Map() };
  const ir = await buildCubismIR({ document: '', width: 16, height: 16, layers: catalog.raw,
    shadows: [], diagnostics: [], rig }, 'hybrid', false);
  await adaptMoc3V5(ir);
  const mesh = (name: string) => ir.model.meshes.find(m => m.name === name)!;
  assert.deepEqual(mesh('shade').clipBy, [mesh('bottom').id]);
  assert.equal(mesh('orphan').opacity, 0);
});

test('v5 can approximate an inherited eyelid projection but preserves the loss for the same explicit clip', async () => {
  const catalog = parseRigCatalog(`<DOC><IMAGE width="16" height="16"><layers>
    <layer uuid="{lid}" nodetype="paintlayer"/>
    <layer uuid="{eye}" nodetype="grouplayer"><layers>
      <layer uuid="{opening}" nodetype="transparencymask"/>
      <layer uuid="{shade}" nodetype="paintlayer" alphainherit="1"/>
      <layer uuid="{inside}" nodetype="grouplayer"><layers>
        <layer uuid="{glint}" nodetype="paintlayer" alphainherit="1"/>
        <layer uuid="{iris}" nodetype="paintlayer" alphainherit="1"/>
        <layer uuid="{white}" nodetype="paintlayer"/>
      </layers></layer>
    </layers></layer>
  </layers></IMAGE></DOC>`);
  const by = ['white', 'iris'];
  const shadows = [{ shadowLayerUuid: 'shade', casterLayerUuids: ['lid'], receiverLayerUuids: by }];
  for (const explicit of [false, true]) {
    const rig: ObjectSnapshot = { ...catalog, forms: new Map(),
      parameters: { version: 2, kind: 'parameters', parameters: [], objects: {} },
      deformers: { version: 3, kind: 'deformer-tree', deformers: [],
        layerOverrides: explicit ? { shade: { clip: { by } } } : {} } };
    const ir = await buildCubismIR({ document: '', width: 16, height: 16, layers: catalog.raw,
      shadows, diagnostics: [], rig }, 'hybrid', false);
    const mesh = (name: string) => ir.model.meshes.find(m => m.name === name)!;
    const shade = mesh('shade');
    assert.deepEqual(shade.clipBy, by.map(id => mesh(id).id));
    assert.deepEqual(ir.paintPlan?.inherited.get(shade.id), [mesh('white').id]);
    await adaptMoc3V5(ir);
    assert.deepEqual(shade.clipBy, [mesh('opening').id]);
    assert.deepEqual(ir.diagnostics.filter(d => d.objectId === shade.runtimeId).map(d => [d.severity, d.code]),
      explicit ? [['loss', 'MOC3_MASK_INTERSECTION']] : [['warning', 'MOC3_APERTURE_APPROXIMATION']]);
  }
});

test('an empty positive clip hides the mesh, an inverse clip reveals it and a union keeps the surviving source', () => {
  const { model, diagnostics } = atlasTestIr([], [
    { id: 'source', opacity: 0 },
    { clipBy: ['trimmed'] },
    { clipBy: ['trimmed'], invertMask: true },
    { clipBy: ['trimmed', 'source'] },
  ], new Map());
  resolveTrimmedMasks(model.meshes, model.offscreens, diagnostics);
  assert.deepEqual(model.meshes.slice(1).map(m => [m.opacity, m.invertMask, m.clipBy]),
    [[0, false, []], [1, false, []], [1, false, ['source']]]);
  assert.deepEqual(diagnostics.map(d => d.objectId), model.meshes.slice(1, 3).map(m => m.id));
});

test('v5 retains zero coverage of an isolated group after removing its empty aperture', () => {
  const [outer, inner, outside] = [randomUUID(), randomUUID(), randomUUID()];
  const { model, diagnostics } = atlasTestIr([], [
    { partId: outer },
    { partId: inner, forms: [{ keys: [1], positions: [], opacity: 1 }],
      morphs: [{ parameter: 'reveal', keys: [0, 1], baseIndex: 0, opacityDeltas: [0, 1], positions: [[], []] }] },
    { partId: outside },
  ], new Map());
  model.parts = [outer, inner, outside].map((id, i) => ({
    id, parent_id: id === inner ? outer : '', runtime_id: 'P' + i, name: 'P', enabled: true, draw_order: i,
  }));
  model.offscreens.push({ id: randomUUID(), runtime_id: 'Opening', name: 'Opening', part_id: outer, enabled: true,
    blend_mode: 0, flags: 4, masks: ['trimmed'], part_keyform_indices: [0], keyforms: [{ opacity: 1 }] });
  resolveTrimmedMasks(model.meshes, model.offscreens, diagnostics);
  assert.equal(model.offscreens[0].keyforms[0].opacity, 0);
  lowerModelForMoc3V5(model, diagnostics);
  assert.deepEqual(model.meshes.map(m => m.opacity), [0, 0, 1]);
  assert.equal(model.meshes[1].forms[0].opacity, 0);
  assert.equal(model.meshes[1].morphs[0].opacityDeltas, undefined);
  assert.equal(model.offscreens.length, 0);
  assert.deepEqual(diagnostics.map(d => d.code), ['EMPTY_CLIPPING_SOURCE']);
});

test('all exports drop empty groups from projection endpoints without erasing the editable paint', () => {
  const { model } = atlasTestIr([], ['ink', 'live', 'cast', 'receive', 'shared'].map(id => ({
    id, runtimeId: 'ArtMesh_' + id, partId: id === 'ink' ? 'inside' : '',
  })), new Map());
  const [ink, , cast, receive, shared] = model.meshes;
  model.offscreens.push({ id: randomUUID(), runtime_id: 'Opening', name: 'Opening', part_id: 'inside', enabled: true,
    blend_mode: 0, flags: 4, masks: [], part_keyform_indices: [0], keyforms: [{ opacity: 0 }] });
  shared.clipBy = ['ink', 'live'];
  const projections = resolveProjections(model, [
    projection('cast', ['live'], ['ink']), projection('receive', ['ink']), projection('shared', ['ink', 'live']),
  ]);
  assert.equal(ink.opacity, 1);
  assert.deepEqual([cast.opacity, receive.opacity, shared.opacity], [0, 0, 1]);
  assert.deepEqual(shared.clipBy, ['live']);
  assert.deepEqual(projections.map(p => p.shadow.id), ['shared']);
});

test('inherited alpha includes replacement paint that becomes visible by form or opacity morph', () => {
  const partId = randomUUID();
  const { model } = atlasTestIr([], [
    { partId, opacity: 0, forms: [{ keys: [1], positions: [], opacity: 1 }] },
    { partId, opacity: 0, morphs: [{ parameter: 'show', keys: [0, 1], baseIndex: 0,
      opacityDeltas: [0, 1], positions: [[], []] }] },
    { partId, opacity: 0 },
    { partId, rawBlend: 0x102 },
  ], new Map());
  lowerModelForMoc3V5(model);
  assert.deepEqual(model.meshes[3].clipBy, model.meshes.slice(0, 2).map(m => m.id));
});

test('receiver gates respect positive-only and negative-only parameter domains through MOC3 encoding', async () => {
  const ids = ['a', 'b', 'shade'];
  const png = await sharp({ create: { width: 10, height: 10, channels: 4, background: 'white' } }).png().toBuffer();
  const asset = { id: randomUUID(), name: 'tile', width: 10, height: 10, bytes: png.length };
  for (const minimum of [2, -4]) {
    const ir = atlasTestIr([asset], ids.map(id => ({ runtimeId: 'ArtMesh_' + id })), new Map([[asset.id, png]]));
    const { model } = ir;
    const [a, b, shade] = model.meshes;
    const parameter = randomUUID(), keys = [minimum, minimum + 2];
    model.parameters.push({ id: parameter, runtime_id: 'Pose', name: 'Pose', minimum,
      maximum: minimum + 2, default_value: minimum + 1 });
    a.axes = [{ parameter, keys }];
    a.forms = keys.map((k, i) => ({ keys: [k], positions: a.vertices, opacity: i }));
    shade.clipBy = [a.id, b.id];
    lowerShadowMasks(model, resolveProjections(model, [projection('shade', ['a', 'b'])]), ir.diagnostics);
    const axis = model.deformers[0].axes[0];
    assert.ok(axis.keys.includes(minimum + 1));
    assert.ok(axis.keys.every(v => v >= minimum && v <= minimum + 2));
    const result = await runCubismWasm({ operation: 'encode', format: 'moc3', name: 'range', model }, [png]);
    assert.equal(result.bytes.subarray(0, 4).toString(), 'MOC3');
    assert.deepEqual(ir.diagnostics, []);
  }
});

test('a shadow switch preserves interior knots of its curved parent', () => {
  const ids = ['caster', 'receiver', 'shadow'];
  const { model, diagnostics } = atlasTestIr([], ids.map(id => ({ runtimeId: 'ArtMesh_' + id })), new Map());
  const [caster, receiver, shade] = model.meshes;
  const parameter = randomUUID();
  model.parameters.push({ id: parameter, runtime_id: 'switch', name: 'switch', minimum: 0, maximum: 1, default_value: 0 });
  caster.axes = [{ parameter, keys: [0, 1] }];
  caster.forms = [0, 1].map(k => ({ keys: [k], positions: caster.vertices, opacity: 1 - k }));
  const surface = randomUUID();
  model.deformers.push({ id: surface, runtimeId: 'Warp_surface', name: 'Surface', partId: '', parentId: '',
    kind: 'warp', columns: 2, rows: 2, quad: true, axes: [],
    forms: [{ keys: [], positions: [[0, 0], [5, 0], [10, 0], [0, 5], [7, 4], [10, 5], [0, 10], [5, 10], [10, 10]] }] });
  shade.parentId = surface;
  shade.vertices = [[.2, .1], [.8, .1], [.5, .5]];
  const before = structuredClone(shade.vertices);
  shade.clipBy = [receiver.id];
  lowerShadowMasks(model, resolveProjections(model, [projection('shadow', ['receiver'], ['caster'])]), diagnostics);
  const gate = model.deformers.find(d => d.id === shade.parentId);
  assert.ok(gate?.kind === 'warp' && gate.parentId === surface);
  assert.deepEqual([gate.columns, gate.rows], [2, 2]);
  assert.deepEqual(gate.forms.map(f => f.opacity), [1, 0]);
  for (const form of gate.forms) assert.deepEqual(form.positions[4], [.5, .5]);
  assert.deepEqual(shade.vertices, before);
});

test('an authored shadow fade is not multiplied again by the same caster and receiver switch', () => {
  const ids = ['caster', 'receiver', 'shadow'];
  const ir = atlasTestIr([], ids.map(id => ({ runtimeId: 'ArtMesh_' + id })), new Map());
  const { model } = ir;
  const parameter = randomUUID();
  model.parameters.push({ id: parameter, runtime_id: 'switch', name: 'switch', minimum: 0, maximum: 1, default_value: 0 });
  const [, receiver, shade] = model.meshes;
  shade.clipBy = [receiver.id];
  shade.opacity = .6;
  for (const mesh of model.meshes) {
    mesh.morphs = [{ parameter, keys: [0, 1], baseIndex: 0, opacityDeltas: [0, -mesh.opacity],
      positions: [0, 1].map(() => mesh.vertices.map(() => [0, 0])) }];
  }
  lowerShadowMasks(model, resolveProjections(model, [projection('shadow', ['receiver'], ['caster'])]), ir.diagnostics);
  assert.equal(model.deformers.length, 0);
  assert.deepEqual(shade.morphs[0].opacityDeltas, [0, -.6]);
  assert.deepEqual(ir.diagnostics, []);
});

test('a projection survives either active caster and disappears when both switches turn off', () => {
  const ids = ['a', 'b', 'target', 'shadow'];
  const ir = atlasTestIr([], ids.map(id => ({ runtimeId: 'ArtMesh_' + id })), new Map());
  const { model } = ir;
  for (const mesh of model.meshes.slice(0, 2)) {
    const parameter = randomUUID();
    model.parameters.push({ id: parameter, runtime_id: mesh.name, name: mesh.name, minimum: 0, maximum: 1, default_value: 0 });
    mesh.axes = [{ parameter, keys: [0, 1] }];
    mesh.forms = [0, 1].map(k => ({ keys: [k], positions: mesh.vertices, opacity: 1 - k }));
  }
  model.meshes[3].clipBy = [model.meshes[2].id];
  lowerShadowMasks(model, resolveProjections(model, [projection('shadow', ['target'], ['a', 'b'])]), ir.diagnostics);
  const joint = model.deformers[0];
  assert.ok(joint.kind === 'warp');
  assert.equal(joint.axes.length, 2);
  assert.equal(model.meshes[3].parentId, joint.id);
  for (const form of joint.forms) {
    const area = Math.abs((form.positions[1][0] - form.positions[0][0]) * (form.positions[2][1] - form.positions[0][1]));
    assert.equal(area, 100);
    assert.equal(form.opacity, form.keys.every(k => k === 1) ? 0 : 1);
  }
  assert.deepEqual(ir.diagnostics, []);
});

function gridPoints(bbox: [number, number, number, number], cols = 2, rows = 2): Point[] {
  const raw = lattice({ id: '', level: 'face', keyforms: {}, bbox, cols, rows });
  return Array.from({ length: raw.length / 2 }, (_, i) => [raw[i * 2], raw[i * 2 + 1]]);
}

function syntheticHeadFixture() {
  const partUuid = randomUUID();
  const bbox: [number, number, number, number] = [20, 20, 80, 100];
  const rest = gridPoints(bbox, 2, 2);
  const shift = (dx: number, dy: number) => rest.map(([x, y]): Point => [x + dx, y + dy]);
  const head: HeadNineAxis = {
    version: 2,
    kind: 'head-nine-axis',
    canvas: [128, 128],
    axis: 64,
    levels: [{ id: 'face', includes: ['face'] }],
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0, keys: [-30, 0, 30] },
      { id: 'ParamAngleY', name: '角度 Y', min: -25, max: 25, default: 0, keys: [-25, 0, 25] },
      { id: 'ParamAngleZ', name: '角度 Z', min: -15, max: 15, default: 0, keys: [-15, 0, 15] },
    ],
    headRoll: { pivot: [64, 90], parts: ['hair/bangs'] },
    deformers: [{
      id: 'warp/hair',
      level: 'face',
      bbox: [10, 10, 90, 110],
      cols: 2,
      rows: 2,
      interpolation: 'linear',
      keyforms: { '-30': gridPoints([10, 10, 90, 110], 2, 2).map(([x, y]): Point => [x - 4, y]), '0': gridPoints([10, 10, 90, 110], 2, 2), '30': gridPoints([10, 10, 90, 110], 2, 2).map(([x, y]): Point => [x + 4, y]) },
    }],
    parts: [{
      id: 'hair/bangs',
      level: 'face',
      parent: 'warp/hair',
      uuid: partUuid,
      bbox,
      textureBounds: [20, 20, 60, 80],
      cols: 2,
      rows: 2,
      interpolation: 'linear',
      keyforms: { '-30': shift(-2, 0), '0': rest, '30': shift(2, 0) },
      keyformsY: { '-25': shift(0, 2), '25': shift(0, -2) },
    }],
  };
  const physics: PhysicsDocument = {
    version: 1,
    kind: 'physics',
    fps: 60,
    gravity: [0, 1],
    wind: [0, 0],
    groups: [{
      id: 'bangs',
      name: 'Bangs',
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 0.8 }],
      pendulum: [{ length: 7.2, mobility: 0.76, delay: 0.68, acceleration: 1.3 }],
      outputs: [],
      primitives: [{
        partId: 'hair/bangs',
        type: 'sway',
        anchor: [50, 20],
        direction: [0, 1],
        fixedRatio: 0.3,
        segments: 1,
        maxAngle: 14,
      }],
    }],
  };
  return { partUuid, head, physics };
}

test('transparent triangles are removed without changing the UVs of surviving vertices', () => {
  const rgba = new Uint8Array(32 * 32 * 4);
  rgba[(4 * 32 + 4) * 4 + 3] = 255;
  const mesh = trimMesh(Float32Array.of(0, 0, 32, 0, 0, 32, 32, 32), meshIndices(1, 1), [0, 0, 32, 32], rgba);
  assert.deepEqual(mesh.triangles, [[0, 1, 2]]);
  assert.deepEqual(mesh.uvs, [[0, 1], [0, 0], [1, 1]]);
});

test('the shipped WASM encodes and reads both formats with editable mesh and BlendShape keys', async () => {
  const png = await sharp({ create: { width: 24, height: 24, channels: 4, background: '#0ca5b9ff' } }).png().toBuffer();
  const id = randomUUID(), assetId = randomUUID(), parameter = randomUUID(), morph = randomUUID();
  const vertices = [[-12, 12], [-12, -12], [12, 12]];
  const translated = vertices.map(([x, y]) => [x + 2, y]);
  const model = {
    id: randomUUID(), width: 24, height: 24,
    parameters: [
      { id: parameter, runtime_id: 'ParamAngleX', name: '角度 X', minimum: -30, maximum: 30, default_value: 0 },
      { id: morph, runtime_id: 'ParamLift', name: '起伏', minimum: -1, maximum: 1, default_value: 0, kind: 'blend_shape' },
    ],
    assets: [{ id: assetId, name: 'Paint', width: 24, height: 24, bytes: png.length }],
    parts: [], offscreens: [], deformers: [],
    meshes: [{ id, runtimeId: 'ArtMeshPaint', name: 'Paint', partId: '', parentId: '', assetId, vertices,
      uvs: [[0, 1], [0, 0], [1, 1]], triangles: [[0, 1, 2]], drawOrder: 0, opacity: 1, blend: 'normal',
      clipBy: [], invertMask: false, axes: [{ parameter, keys: [0, 30] }],
      forms: [{ keys: [0], positions: vertices }, { keys: [30], positions: translated }],
      morphs: [{ parameter: morph, keys: [-1, 0, 1], baseIndex: 1,
        positions: [-1, 0, 1].map(value => vertices.map(() => [0, value])) }],
    }],
  };
  for (const format of ['cmo3', 'moc3'] as const) {
    const packed = await runCubismWasm({ operation: 'encode', name: 'case', format, model }, [png]);
    assert.equal(packed.bytes.toString('ascii', 0, 4), format === 'cmo3' ? 'CAFF' : 'MOC3');
    if (format === 'moc3') {
      // The second section offset after the 64-byte header points to CanvasInfo.
      const canvas = packed.bytes.readUInt32LE(68);
      assert.equal(packed.bytes.readFloatLE(canvas), model.width);
      assert.equal(packed.bytes.readFloatLE(canvas + 12), model.width);
      assert.equal(packed.bytes.readFloatLE(canvas + 16), model.height);
    }
    const decoded = await runCubismWasm<{ meshes: number; parameters: number; blendShapes?: number }>(
      { operation: 'roundtrip', name: '', format }, [packed.bytes]);
    assert.equal(decoded.meshes, 1);
    assert.equal(decoded.parameters, 2);
    if (format === 'cmo3') assert.equal(decoded.blendShapes, 1);
  }
});

test('physics export converts gravity to Y-up, derives radian-normalized scale, and passes WASM inspection', async () => {
  const { partUuid, head, physics } = syntheticHeadFixture();
  const params = [
    { id: randomUUID(), runtime_id: 'ParamAngleX', name: '角度 X', minimum: -30, maximum: 30, default_value: 0 },
  ];
  const baked = bakePhysics(head, physics, params)!;
  assert.ok(baked?.wire && baked.persistent);
  assert.deepEqual(baked.wire.Meta.EffectiveForces.Gravity, { X: 0, Y: -1 });
  assert.deepEqual(baked.wire.Meta.EffectiveForces.Wind, { X: 0, Y: 0 });
  const expectedScale = 1 / (14 * Math.PI / 180);
  assert.ok(Math.abs(baked.wire.PhysicsSettings[0].Output[0].Scale - expectedScale) < 1e-6);
  const inspected = await runCubismWasm({
    operation: 'inspect',
    format: 'cmo3',
    name: 'physics-check',
    model: {
      id: randomUUID(),
      width: 128,
      height: 128,
      parameters: params,
      assets: [{ id: partUuid, name: 'bangs', width: 64, height: 64, bytes: 0 }],
      parts: [],
      offscreens: [],
      deformers: [],
      meshes: [{
        id: randomUUID(), runtimeId: 'ArtMeshBangs', name: 'bangs', partId: '', parentId: '', assetId: partUuid,
        vertices: [[-10, 10], [-10, -10], [10, 10]], uvs: [[0, 1], [0, 0], [1, 1]], triangles: [[0, 1, 2]],
        drawOrder: 0, opacity: 1, blend: 'normal', clipBy: [], invertMask: false, axes: [], forms: [], morphs: [],
      }],
      physics: baked.persistent,
    },
  });
  assert.equal(inspected.diagnostics?.some(item => item.code === 'PHYSICS_FORCES'), false);
});

test('selective Offscreen creation only targets groups needing isolation, masks, opacity, or blend', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-cubism-offscreen-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ids = {
    plainGroup: randomUUID(), plainPaint: randomUUID(),
    opGroup: randomUUID(), opPaint: randomUUID(),
    maskGroup: randomUUID(), maskPaint: randomUUID(), maskLayer: randomUUID(),
    inhGroup: randomUUID(), inhBase: randomUUID(), inhPaint: randomUUID(),
    passGroup: randomUUID(), passPaint: randomUUID(), passMask: randomUUID(),
    clippedGroup: randomUUID(), clippedBase: randomUUID(), clippedShadow: randomUUID(),
  };
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${ids.plainGroup}}" name="PlainGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${ids.plainPaint}}" name="PlainPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
    </layers></layer>
    <layer uuid="{${ids.opGroup}}" name="OpacityGroup" nodetype="grouplayer" visible="1" opacity="128" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${ids.opPaint}}" name="OpacityPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
    </layers></layer>
    <layer uuid="{${ids.maskGroup}}" name="MaskGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${ids.maskPaint}}" name="MaskPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
      <layer uuid="{${ids.maskLayer}}" name="GroupMask" nodetype="transparencymask" visible="1" opacity="255"/>
    </layers></layer>
    <layer uuid="{${ids.inhGroup}}" name="InheritGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${ids.inhBase}}" name="InhBase" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
      <layer uuid="{${ids.inhPaint}}" name="InhPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" alphainherit="1"/>
    </layers></layer>
    <layer uuid="{${ids.passGroup}}" name="PassGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="1"><layers>
      <layer uuid="{${ids.passPaint}}" name="PassPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
      <layer uuid="{${ids.passMask}}" name="IgnoredPassMask" nodetype="transparencymask" visible="1" opacity="255"/>
    </layers></layer>
    <layer uuid="{${ids.clippedGroup}}" name="ClippedShadowGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${ids.clippedShadow}}" name="ClippedShadow" nodetype="paintlayer" visible="1" opacity="255" compositeop="multiply" alphainherit="1"/>
      <layer uuid="{${ids.clippedBase}}" name="ClippedBase" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  await writeFile(join(root, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml) }));
  await createEditShadowsTool(root).execute({ operations: [
    { op: 'create_shadow', shadow: 'ClippedShadow', casters: [ids.plainPaint], receivers: ['ClippedBase'] },
  ] }, new AbortController().signal);
  const sources = await readCubismSources(root, (await seedModel(t, root, 'shadow', 'step01_mask')).state);
  const ir = await buildCubismIR(sources, 'hybrid', false);
  const shadow = ir.model.meshes.find(m => m.name === 'ClippedShadow')!;
  assert.deepEqual(shadow.clipBy, [ir.model.meshes.find(m => m.name === 'ClippedBase')!.id]);
  assert.equal(shadow.blend, 'multiplicative');
  assert.deepEqual(ir.model.parts.map(p => p.name).sort(),
    ['ClippedShadowGroup', 'InheritGroup', 'MaskGroup', 'OpacityGroup', 'PassGroup', 'PlainGroup']);
  assert.deepEqual(ir.model.offscreens.map(o => o.name).sort(), ['InheritGroup', 'MaskGroup', 'OpacityGroup']);
  assert.equal(ir.model.meshes.some(m => m.name === 'IgnoredPassMask'), false);
  assert.equal(ir.diagnostics.some(d => d.objectId === ids.passMask), false);
});

test('physics export retains enabled-by-default groups without an enabled field', () => {
  const { head, physics } = syntheticHeadFixture();
  delete physics.groups[0].enabled;
  const parameters = [{ id: randomUUID(), runtime_id: 'ParamAngleX', name: 'X', minimum: -30, maximum: 30, default_value: 0 }];
  const result = bakePhysics(head, physics, parameters);
  assert.ok(result?.wire?.PhysicsSettings.length);
});

test('deformer modes (bake vs fit) and parameter range options encode and roundtrip through WASM', async () => {
  const { partUuid, head } = syntheticHeadFixture();
  const sources = {
    document: '',
    width: 128,
    height: 128,
    layers: new Map([[partUuid, { uuid: partUuid, name: 'bangs', nodetype: 'paintlayer', visible: '1', opacity: '255', compositeop: 'normal', parent: '' }]]),
    head,
    physics: undefined,
    shadows: [],
    diagnostics: [],
  };

  const standard = preparePoses(sources, 'fit', false);
  const native = preparePoses(sources, 'fit', true);
  const stdY = standard.params.find(p => p.runtime_id === 'ParamAngleY')!;
  const stdZ = standard.params.find(p => p.runtime_id === 'ParamAngleZ')!;
  const natY = native.params.find(p => p.runtime_id === 'ParamAngleY')!;
  const natZ = native.params.find(p => p.runtime_id === 'ParamAngleZ')!;
  assert.deepEqual([stdY.minimum, stdY.maximum, stdZ.minimum, stdZ.maximum], [-30, 30, -30, 30]);
  assert.deepEqual([natY.minimum, natY.maximum, natZ.minimum, natZ.maximum], [-25, 25, -15, 15]);

  const part = head.parts[0];
  const samples = lattice(part);
  const uvs = Array.from({ length: samples.length / 2 }, (_, i) => [
    (samples[i * 2] - 20) / 60,
    1 - (samples[i * 2 + 1] - 20) / 80,
  ] as Point);
  const idx = meshIndices(part.cols, part.rows);
  const triangles = Array.from({ length: idx.length / 3 }, (_, i) => [idx[i * 3], idx[i * 3 + 1], idx[i * 3 + 2]] as [number, number, number]);
  const png = await sharp({ create: { width: 60, height: 80, channels: 4, background: '#e06480ff' } }).png().toBuffer();

  const fitGeo = standard.geometry({ kind: 'head', node: part }, samples, '', false, part.id);
  const bakeGeo = preparePoses(sources, 'bake', false).geometry({ kind: 'head', node: part }, samples, '', false, part.id);
  assert.equal(standard.deformers.some(d => d.kind === 'warp'), true);
  assert.ok(fitGeo.parentId && fitGeo.axes.length === 0);
  assert.ok(bakeGeo.axes.length > 0 && bakeGeo.forms.length > 0);

  const assetId = randomUUID();
  const model = {
    id: randomUUID(),
    width: 128,
    height: 128,
    parameters: standard.params,
    assets: [{ id: assetId, name: 'bangs', width: 60, height: 80, bytes: png.length }],
    parts: [],
    offscreens: [],
    deformers: standard.deformers,
    meshes: [{
      id: randomUUID(),
      runtimeId: 'ArtMeshBangs',
      name: 'bangs',
      partId: '',
      assetId,
      ...fitGeo,
      uvs,
      triangles,
      drawOrder: 0,
      opacity: 1,
      blend: 'normal',
      clipBy: [],
      invertMask: false,
      morphs: [],
    }],
  };

  for (const format of ['cmo3', 'moc3'] as const) {
    const packed = await runCubismWasm({ operation: 'encode', name: 'fit-case', format, model }, [png]);
    const stats = await runCubismWasm<{ deformers: number; warps?: number; meshes: number }>(
      { operation: 'roundtrip', name: '', format }, [packed.bytes]);
    assert.equal(stats.meshes, 1);
    assert.ok(stats.deformers >= 2);
    if (format === 'moc3') assert.ok((stats.warps ?? 0) >= 1);
  }
});

test('MOC3 v5 keeps shared visible receivers for explicit clips and inherited shadows', async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const asset = { id: randomUUID(), name: 'paint', width: 64, height: 64, bytes: png.length };
  const [face, legs, left, right, skin, legL, legR] = Array.from({ length: 7 }, () => randomUUID());
  const [window, contents, opening, base, slider] = Array.from({ length: 5 }, () => randomUUID());
  const shadow = { blend: 'multiplicative', rawBlend: 0x102 };
  const { model } = atlasTestIr([asset], [
    { partId: face, id: skin, runtimeId: 'Skin' },
    { partId: face, runtimeId: 'Cheek', clipBy: [skin], ...shadow },
    { partId: face, runtimeId: 'BangsShadow', ...shadow },
    { partId: left, id: legL, runtimeId: 'LegL' },
    { partId: left, runtimeId: 'CrouchL', clipBy: [legL], ...shadow },
    { partId: right, id: legR, runtimeId: 'LegR' },
    { partId: right, runtimeId: 'CrouchR', clipBy: [legR], ...shadow },
    { partId: legs, runtimeId: 'SkirtShadow', ...shadow },
    { partId: window, id: opening, runtimeId: 'Opening', opacity: 0 },
    { partId: contents, id: base, runtimeId: 'Base' },
    { partId: contents, id: slider, runtimeId: 'Slider', rawBlend: 0x100 },
    { partId: window, runtimeId: 'InteriorShade', clipBy: [base, slider], ...shadow },
    { partId: face, runtimeId: 'Outline', clipBy: [opening], invertMask: true },
  ], new Map([[asset.id, png]]));
  model.parts = [face, legs, left, right, window, contents].map((id, index) => ({
    id, parent_id: id === left || id === right ? legs : id === contents ? window : '', runtime_id: 'Part' + index,
    name: 'Part' + index, enabled: true, draw_order: index,
  }));
  model.offscreens.push({
    id: randomUUID(), runtime_id: 'Window', name: 'Window', part_id: window, enabled: true,
    blend_mode: 0, flags: 4, masks: [opening], part_keyform_indices: [0], keyforms: [{ opacity: 1 }],
  });
  const messages: CubismIR['diagnostics'] = [];
  const interior = model.meshes.find(m => m.runtimeId === 'InteriorShade')!;
  lowerModelForMoc3V5(model, messages, { projections: new Set([interior.id]) });
  assert.equal(messages.some(d => d.severity === 'loss'), false);
  assert.equal(model.meshes.find(m => m.runtimeId === 'Outline')!.invertMask, true);
  const { bytes } = await runCubismWasm({ operation: 'encode', format: 'moc3', name: 'shared-clips', model }, [png]);
  assert.equal(bytes.toString('ascii', 0, 4), 'MOC3');
  assert.equal(bytes[4], 5);
  // Read the encoded v5 ArtMesh IDs, mask spans and source indices, independent of mesh order.
  const section = (slot: number) => bytes.readUInt32LE(64 + slot * 4);
  const value = (slot: number, index: number) => bytes.readUInt32LE(section(slot) + index * 4);
  const ids = Array.from({ length: value(0, 4) }, (_, i) => {
    const start = section(33) + i * 64;
    return bytes.toString('ascii', start, start + 64).split('\0')[0];
  });
  function masks(id: string) {
    const index = ids.indexOf(id);
    assert.ok(index >= 0, id);
    const first = value(47, index);
    return Array.from({ length: value(48, index) }, (_, i) => ids[value(80, first + i)]).sort();
  }
  assert.deepEqual(masks('Cheek'), ['Skin']);
  assert.deepEqual(masks('BangsShadow'), ['Skin']);
  assert.deepEqual(masks('CrouchL'), ['LegL']);
  assert.deepEqual(masks('CrouchR'), ['LegR']);
  assert.deepEqual(masks('SkirtShadow'), ['LegL', 'LegR']);
  assert.deepEqual(masks('Opening'), []);
  assert.deepEqual(masks('Base'), ['Opening']);
  assert.deepEqual(masks('Slider'), ['Opening']);
  assert.deepEqual(masks('InteriorShade'), ['Opening']);
  assert.deepEqual(masks('Outline'), ['Opening']);
});

test('a paint layer fully suppressed by its own mask occupies no atlas tile or shadow receiver', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-masked-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const xml = `<DOC><IMAGE width="8" height="8"><layers>
    <layer uuid="{shade}" nodetype="paintlayer"/>
    <layer uuid="{ink}" nodetype="paintlayer"><masks>
      <mask uuid="{cut}" nodetype="transparencymask"/>
    </masks></layer>
  </layers></IMAGE></DOC>`;
  await writeFile(join(root, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml) }));
  const exporter: RigLayerExporter = async (_, directory) => Promise.all(['ink', 'shade'].map(async uuid => {
    const file = join(directory, uuid + '.png');
    await sharp({ create: { width: 8, height: 8, channels: 4, background: uuid === 'ink' ? '#00000000' : '#fff' } }).png().toFile(file);
    return { uuid, file, bbox: [0, 0, 8, 8] as [number, number, number, number] };
  }));
  const { canvas, layers, textures } = await loadRigMaterials(root, '.', { exporter });
  const rig: ObjectSnapshot = { canvas, layers, forms: new Map(),
    parameters: { version: 2, kind: 'parameters', parameters: [], objects: {} },
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] } };
  const layout = previewTextureLayout(rig, textures);
  assert.deepEqual(Object.keys(layout), ['shade']);
  assert.equal(layout.shade.x, 8);
  const visibility = createShadowVisibility(layers, { shadows: [{ shadowLayerUuid: 'shade', receiverLayerUuids: ['ink'] }] });
  assert.ok(visibility.hidden().has('shade'));
  assert.equal(visibility.apply(createPaintEvaluator(rig).evaluate()).drawables.find(d => d.id === 'shade')?.visible, false);
});

test('preview sampling matches packed UVs for an animated replacement, a hidden clip and a cropped group mask', async () => {
  const catalog = parseRigCatalog(`<DOC><IMAGE width="110" height="76"><layers>
    <layer uuid="{group}" nodetype="grouplayer"><layers>
      <layer uuid="{opening}" nodetype="transparencymask"/>
      <layer uuid="{off}" nodetype="transparencymask" visible="0"/>
      <layer uuid="{new}" nodetype="paintlayer" visible="0"/>
      <layer uuid="{unused}" nodetype="paintlayer" visible="0"/>
      <layer uuid="{base}" nodetype="paintlayer"/>
    </layers></layer>
    <layer uuid="{raw}" nodetype="paintlayer" visible="0"/>
  </layers></IMAGE></DOC>`);
  const snapshot: ObjectSnapshot = {
    ...catalog, deformers: { version: 3, kind: 'deformer-tree', deformers: [],
      layerOverrides: { base: { clip: { by: ['raw'] } } } },
    parameters: { version: 2, kind: 'parameters', parameters: [{ id: 'Swap', kind: 'ordinary', min: 0, default: 0, max: 1 }],
      objects: { new: { grid: { source: 'poses', axes: [{ parameterId: 'Swap', keys: [0,1] }], keyforms: { 0: 'rest', 1: 'show' } } } } },
    forms: new Map([['poses', { version: 1, kind: 'form-group', id: 'poses', poses: { show: { new: { visible: true } } } }]]),
  };
  const opening = catalog.layers.find(l => l.uuid === 'opening')!;
  const crop = [37, 19, 72, 60] as const;
  opening.maskBounds = [...crop];
  const textures = new Map(catalog.layers.map(l => [l.uuid, l.uuid]));
  const tiles = previewTextureLayout(snapshot, textures);
  assert.deepEqual(Object.keys(tiles), ['raw', 'base', 'new', 'opening']);
  const assets = await Promise.all(Object.keys(tiles).map(async id => {
    const [x, y, right, bottom] = id === 'opening' ? crop : [0, 0, 110, 76];
    const width = right - x + 8, height = bottom - y + 8;
    const png = await sharp({ create: { width, height, channels: 4, background: '#fff' } }).png().toBuffer();
    return { id, name: id, width, height, png, bytes: png.length };
  }));
  const ir = atlasTestIr(assets, assets.map(({ id }) => ({ name: id, assetId: id })), new Map(assets.map(a => [a.id, a.png])));
  await packCubismTextures(ir);
  for (const mesh of ir.model.meshes) {
    const { width, height } = ir.model.assets.find(a => a.id === mesh.assetId)!;
    const [u, v] = mesh.uvs[0], tile = tiles[mesh.name];
    const [x, y] = mesh.name === 'opening' ? crop : [0, 0];
    assert.equal(tile.width % 16 + tile.height % 16, 0);
    assert.equal((tile.x + x) % 16, (u * width + 4) % 16);
    assert.equal((tile.y + y) % 16, ((1 - v) * height + 4) % 16);
  }
  opening.maskBounds = null;
  assert.equal(previewTextureLayout(snapshot, textures).opening, undefined);
  snapshot.forms.clear();
  assert.equal(previewTextureLayout(snapshot, textures).new, undefined);
});

test('packCubismTextures packs multiple textures into power-of-two atlas pages with valid UVs', async () => {
  const a1 = randomUUID(), a2 = randomUUID(), a3 = randomUUID();
  const png1 = await sharp({ create: { width: 100, height: 80, channels: 4, background: '#ff0000ff' } }).png().toBuffer();
  const png2 = await sharp({ create: { width: 150, height: 120, channels: 4, background: '#00ff00ff' } }).png().toBuffer();
  const png3 = await sharp({ create: { width: 90, height: 60, channels: 4, background: '#0000ffff' } }).png().toBuffer();
  const ir = atlasTestIr(
    [
      { id: a1, name: 'A1', width: 100, height: 80, bytes: png1.length },
      { id: a2, name: 'A2', width: 150, height: 120, bytes: png2.length },
      { id: a3, name: 'A3', width: 90, height: 60, bytes: png3.length },
    ],
    [a1, a2, a3].map(assetId => ({ assetId })),
    new Map<string, Uint8Array>([[a1, png1], [a2, png2], [a3, png3]]),
  );

  await packCubismTextures(ir);
  assert.equal(ir.model.assets.length, 1);
  const page = ir.model.assets[0];
  assert.ok(page.width <= 4096 && page.height <= 4096);
  assert.equal(page.width & (page.width - 1), 0);
  assert.equal(page.height & (page.height - 1), 0);
  assert.equal(ir.pngs.size, 1);
  for (const mesh of ir.model.meshes) {
    assert.equal(mesh.assetId, page.id);
    for (const [u, v] of mesh.uvs) {
      assert.ok(Number.isFinite(u) && u >= 0 && u <= 1);
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 1);
    }
  }
});

test('packed and standalone PNGs preserve paint and extend hidden RGB without borrowing a neighbour', async () => {
  // An interior cut has no connection to the rectangular atlas gutter.
  const colors = [[235, 193, 147], [0, 80, 183], [21, 42, 13]];
  const assets = [], pngs = new Map<string, Uint8Array>();
  for (const [i, color] of colors.entries()) {
    const id = randomUUID(), width = i === 2 ? 4096 : 12, height = 5;
    const rgba = Buffer.alloc(width * height * 4);
    for (const row of [1, 3]) for (let x = 1; x < width - 1; x++) {
      rgba.set([...color, row === 1 ? 255 : 87], 4 * (row * width + x));
    }
    const png = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
    pngs.set(id, png);
    assets.push({ id, width, height, name: id, bytes: png.length });
  }
  const ir = atlasTestIr(assets, assets.map(({ id: assetId }) => ({ assetId, uvs: [[0, 1]] })), pngs);
  await packCubismTextures(ir);
  assert.equal(ir.model.assets.length, 2);
  for (const [i, mesh] of ir.model.meshes.entries()) {
    const png = ir.pngs.get(mesh.assetId)!;
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const [[u, v]] = mesh.uvs;
    const origin = Math.round(u * info.width) + Math.round((1 - v) * info.height) * info.width;
    const pixel = (x: number, y: number) => {
      const start = (origin + x + y * info.width) * 4;
      return [...data.subarray(start, start + 4)];
    };
    for (const [row, alpha] of [0, 255, 0, 87, 0].entries()) {
      assert.deepEqual(pixel(4, row), [...colors[i], alpha]);
    }
    assert.deepEqual(pixel(0, 2), [...colors[i], 0]);
    if (i < 2) assert.deepEqual(pixel(assets[i].width + 3, 2), [...colors[i], 0]);
    // A bilinear sample halfway into the transparent cut retains the paint
    // colour, so it can be composited over matching paint without a seam.
    for (const [c, value] of colors[i].entries()) {
      assert.equal((pixel(4, 1)[c] + pixel(4, 2)[c]) / 2, value);
    }
  }
});

test('4K atlas with 60 2-axis meshes and BlendShape morphs encodes cleanly in WASM without OOM', async () => {
  const atlas = await sharp({ create: { width: 4096, height: 4096, channels: 4, background: '#359c90ff' } }).png().toBuffer();
  const assetId = randomUUID(), paramX = randomUUID(), paramY = randomUUID(), morphId = randomUUID();
  const xKeys = [-30, 0, 30], yKeys = [-30, 0, 30];
  const baseVertices: Point[] = [];
  for (let r = 0; r <= 3; r++) {
    for (let c = 0; c <= 3; c++) baseVertices.push([-100 + c * 60, -100 + r * 60]);
  }
  const idx = meshIndices(3, 3);
  const triangles = Array.from({ length: idx.length / 3 }, (_, i) => [idx[i * 3], idx[i * 3 + 1], idx[i * 3 + 2]] as [number, number, number]);
  const uvs = baseVertices.map(([x, y]): Point => [(x + 100) / 256, 1 - (y + 100) / 256]);
  const forms = xKeys.flatMap(kx => yKeys.map(ky => ({
    keys: [kx, ky],
    positions: baseVertices.map(([x, y]): Point => [x + kx * 0.1, y + ky * 0.1]),
  })));
  const meshes = Array.from({ length: 60 }, (_, i) => ({
    id: randomUUID(),
    runtimeId: `ArtMeshStress_${i}`,
    name: `Stress_${i}`,
    partId: '',
    parentId: '',
    assetId,
    vertices: baseVertices,
    uvs,
    triangles,
    drawOrder: i,
    opacity: 1,
    blend: 'normal',
    clipBy: [],
    invertMask: false,
    axes: [{ parameter: paramX, keys: xKeys }, { parameter: paramY, keys: yKeys }],
    forms,
    morphs: [{
      parameter: morphId,
      keys: [-1, 0, 1],
      baseIndex: 1,
      positions: [-2, 0, 2].map(value => baseVertices.map((): Point => [0, value])),
    }],
  }));
  const model = {
    id: randomUUID(),
    width: 4096,
    height: 4096,
    parameters: [
      { id: paramX, runtime_id: 'ParamAngleX', name: 'X', minimum: -30, maximum: 30, default_value: 0 },
      { id: paramY, runtime_id: 'ParamAngleY', name: 'Y', minimum: -30, maximum: 30, default_value: 0 },
      { id: morphId, runtime_id: 'ParamSway', name: 'Sway', minimum: -1, maximum: 1, default_value: 0, kind: 'blend_shape' },
    ],
    assets: [{ id: assetId, name: 'Atlas4K', width: 4096, height: 4096, bytes: atlas.length }],
    parts: [],
    offscreens: [],
    deformers: [],
    meshes,
  };
  for (const format of ['cmo3', 'moc3'] as const) {
    const encoded = await runCubismWasm({ operation: 'encode', name: 'stress-4k', format, model }, [atlas]);
    const stats = await runCubismWasm<{ meshes: number; parameters: number; blendShapes?: number }>(
      { operation: 'roundtrip', name: '', format }, [encoded.bytes]);
    assert.equal(stats.meshes, 60);
    assert.equal(stats.parameters, 3);
    if (format === 'cmo3') assert.equal(stats.blendShapes, 60);
  }
});

test('shadows with hidden receivers or casters are hidden without spurious Offscreen isolation', async () => {
  const [groupId, receiverId, casterId, shadowHiddenRecId, shadowHiddenCastId] = Array.from({ length: 5 }, () => randomUUID());
  const row = (name: string, nodetype: string, visible: string, parent = '', extra: Record<string, string> = {}) => ({
    name, nodetype, visible, opacity: '255', compositeop: 'normal', parent, ...extra,
  });
  const sources = {
    document: '',
    width: 64,
    height: 64,
    diagnostics: [],
    head: undefined,
    physics: undefined,
    shadows: [
      { id: 's-hidden-rec', shadowLayerUuid: shadowHiddenRecId, casterLayerUuids: [casterId], receiverLayerUuids: [receiverId] },
      { id: 's-hidden-cast', shadowLayerUuid: shadowHiddenCastId, casterLayerUuids: [receiverId], receiverLayerUuids: [casterId] },
    ],
    layers: new Map([
      [receiverId, row('hiddenReceiver', 'paintlayer', '0')],
      [casterId, row('visibleCaster', 'paintlayer', '1')],
      [groupId, row('group', 'grouplayer', '1', '', { passthrough: '0' })],
      [shadowHiddenRecId, row('shadowHiddenRec', 'paintlayer', '1', groupId, { alphainherit: '1', compositeop: 'multiply' })],
      [shadowHiddenCastId, row('shadowHiddenCast', 'paintlayer', '1', '', { alphainherit: '1', compositeop: 'multiply' })],
    ]),
  };
  const ir = await buildCubismIR(sources, 'bake', false);
  const meshRec = ir.model.meshes.find(m => m.name === 'shadowHiddenRec')!;
  const meshCast = ir.model.meshes.find(m => m.name === 'shadowHiddenCast')!;
  assert.equal(meshRec.opacity, 0);
  assert.deepEqual(meshRec.clipBy, []);
  assert.equal(meshRec.rawBlend, undefined);
  assert.equal(meshCast.opacity, 0);
  assert.deepEqual(meshCast.clipBy, []);
  assert.equal(ir.model.offscreens.length, 0);
  assert.equal(ir.diagnostics.filter(d => d.code === 'EMPTY_CLIPPING_SOURCE').length, 2);
});

test('mask-only groups drop both their Part and orphan group mask without blocking inspection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-cubism-mask-only-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [outerId, emptyGroupId, hiddenPaintId, maskId] = Array.from({ length: 4 }, () => randomUUID());
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${outerId}}" name="OuterPaint" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>
    <layer uuid="{${emptyGroupId}}" name="MaskOnlyGroup" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" passthrough="0"><layers>
      <layer uuid="{${hiddenPaintId}}" name="HiddenPaint" nodetype="paintlayer" visible="0" opacity="255" compositeop="normal"/>
      <layer uuid="{${maskId}}" name="OrphanMask" nodetype="transparencymask" visible="1" opacity="255"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  await writeFile(join(root, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml) }));
  await writeFile(join(root, 'shadows.json'), JSON.stringify({ version: 2, shadows: [] }));
  const sources = await readCubismSources(root, (await seedModel(t, root, 'shadow', 'step01_mask')).state);
  assert.equal(sources.diagnostics.some(d => d.code === 'KRA_GROUP_MASK_SAMPLED'), false);
  const ir = await buildCubismIR(sources, 'bake', false);
  assert.equal(ir.model.parts.length, 0);
  assert.equal(ir.model.offscreens.length, 0);
  assert.deepEqual(ir.model.meshes.map(m => m.name), ['OuterPaint']);
  const inspected = await runCubismWasm({
    operation: 'inspect', format: 'cmo3', name: 'mask-only-check', model: ir.model,
  });
  assert.equal(inspected.diagnostics?.some(d => d.severity === 'blocker'), false);
});

test('boundary-crossing triangles clip exactly in trimMesh and preserve UVs/morphs in packCubismTextures', async () => {
  const trimmed = trimMesh(
    Float32Array.of(-16, 16, 48, -16, 48, 48),
    Uint32Array.of(0, 1, 2),
    [0, 0, 32, 32],
  );
  assert.ok(trimmed.triangles.length >= 1);
  for (let i = 0; i < trimmed.uvs.length; i++) {
    const px = trimmed.samples[i * 2], py = trimmed.samples[i * 2 + 1];
    const [u, v] = trimmed.uvs[i];
    assert.ok(px >= 0 && px <= 32 && py >= 0 && py <= 32);
    assert.ok(Math.abs(u - px / 32) < 1e-12 && Math.abs(v - (1 - py / 32)) < 1e-12);
  }

  const a1 = randomUUID();
  const png1 = await sharp({ create: { width: 100, height: 100, channels: 4, background: '#1188aaff' } }).png().toBuffer();
  const ir = atlasTestIr(
    [{ id: a1, name: 'Box', width: 100, height: 100, bytes: png1.length }],
    [{
      runtimeId: 'ArtMeshClip',
      name: 'Clip',
      assetId: a1,
      vertices: [[0, 0], [100, 0], [100, 100]],
      uvs: [[-0.5, 0.5], [0.5, 0.5], [0.5, 1]],
      triangles: [[0, 1, 2]],
      forms: [{ keys: [0], positions: [[0, 10], [100, 10], [100, 110]] }],
      morphs: [{ parameter: 'm1', keys: [-1, 0, 1], baseIndex: 1,
        positions: [[[0, -2], [0, -2], [0, -2]], [[0, 0], [0, 0], [0, 0]], [[0, 2], [4, 2], [4, 6]]] }],
    }],
    new Map<string, Uint8Array>([[a1, png1]]),
  );
  await packCubismTextures(ir);
  const mesh = ir.model.meshes[0];
  const page = ir.model.assets[0];
  assert.equal(page.width, 128);
  assert.equal(mesh.forms[0].positions.length, mesh.vertices.length);
  assert.equal(mesh.morphs[0].positions[2].length, mesh.vertices.length);
  const edgeIndex = mesh.vertices.findIndex(([px, py]: Point) => Math.abs(px - 50) < 1e-5 && Math.abs(py) < 1e-5);
  assert.ok(edgeIndex >= 0);
  assert.ok(Math.abs(mesh.uvs[edgeIndex][0] - 4 / page.width) < 1e-9);
  assert.ok(Math.abs(mesh.morphs[0].positions[2][edgeIndex][0] - 2) < 1e-9);
});
