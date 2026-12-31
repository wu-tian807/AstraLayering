import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { paintHierarchy } from '../../shared/deformer/paint.js';
import { prepareGroupMask } from '../../shared/deformer/uv-grid.js';
import { createRigEvaluator } from '../../shared/deformer/evaluate.js';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import { validateSnapshot } from '../../shared/deformer/mutate.js';
import { validateParameters } from '../../shared/deformer/validate.js';
import { kraLayers } from '../../shared/kra-catalog.ts';
import { lowerModelForMoc3V5 } from '../export-cubism.ts';
import { assignDeformerParts, buildCubismIR, normalizeDrawOrders } from '../ir-builder.ts';
import { prepareRigPoses, type BakeTarget } from '../rig-poses.ts';
import type { Diagnostic } from '../sources.ts';
import { runCubismWasm } from '../wasm-runner.ts';

test('v2 extends the local anchor before parent deformation, independent of texture cropping and live visibility', async () => {
  const [group, anchor, mask, top] = Array.from({ length: 4 }, () => randomUUID());
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${group}}" name="Group" nodetype="grouplayer"><layers>
      <layer uuid="{${mask}}" name="Opening" nodetype="transparencymask"/>
      <layer uuid="{${top}}" name="Paint" nodetype="paintlayer"/>
      <layer uuid="{${anchor}}" name="Anchor" nodetype="paintlayer" visible="0"/>
    </layers></layer></layers></IMAGE></DOC>`;
  const catalog = parseRigCatalog(xml);
  const layer = (id: string) => catalog.layers.find(l => l.uuid === id)!;
  layer(anchor).bbox = [16, 16, 48, 48];
  layer(mask).bbox = [-16, -16, 80, 80];
  layer(mask).maskBounds = [0, 0, 64, 64];
  const rig = validateSnapshot({
    ...catalog,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { id: 'Bend', kind: 'warp', parent: null, bbox: [0, 0, 64, 64] },
    ], parents: { [anchor]: 'Bend', [top]: 'Bend' } },
    parameters: validateParameters({
      version: 2, kind: 'parameters', parameters: [{ id: 'Turn', min: 0, default: 0, max: 1, kind: 'ordinary' }],
      objects: { Bend: { grid: { source: 'poses', axes: [{ parameterId: 'Turn', keys: [0, 1] }], keyforms: { 0: 'rest', 1: 'bend' } } } },
    }),
    forms: new Map([['poses', { version: 1, kind: 'form-group', id: 'poses', poses: {
      bend: { Bend: { cols: 2, rows: 1, points: [0, 0, 32, 8, 64, 0, 0, 64, 32, 72, 64, 64] } },
    } }]]),
  });
  const evaluator = createRigEvaluator(rig);
  const posed = evaluator.evaluate({ Turn: 1 }).drawables.find(d => d.id === anchor)!;
  assert.equal(posed.visible, false);
  const geo = posed.groupMasks!.get(mask)!;
  assert.deepEqual([...geo.positions.slice(0, 2)], [0, 0]);
  assert.ok(Math.abs(geo.uvs[0] - 1 / 6) < 1e-6);
  assert.ok(geo.positions[3] > 0);
  const rest = evaluator.evaluate({ Turn: 0 }).drawables.find(d => d.id === anchor)!.groupMasks!.get(mask)!;
  assert.equal(rest.positions[3], 0);
  const crop = prepareGroupMask([0, 0, 64, 64], layer(anchor).bbox, posed.uvs);
  const local = evaluator.evaluate({ Turn: 0 }, { includeHiddenGeometry: true }).drawables.find(d => d.id === anchor)!;
  assert.deepEqual(crop(local.positions).positions, rest.positions);
  assert.equal(paintHierarchy(catalog.layers).groups.get(group)?.anchor?.uuid, anchor);
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  assert.equal(ir.model.meshes.find(m => m.name === 'Anchor')?.opacity, 0);
  assert.equal(ir.model.offscreens.length, 1);
  assert.deepEqual(ir.model.offscreens[0].masks, [ir.model.meshes.find(m => m.name === 'Opening')!.id]);
  assert.equal(ir.diagnostics.some(d => d.severity === 'loss'), false);
  layer(group).passThrough = true;
  assert.equal(paintHierarchy(catalog.layers).groups.size, 0);
});

test('v2 preserves distinct limits on a parent Warp and child mesh in preflight, CMO3 and MOC3', async () => {
  const uuid = randomUUID();
  const xml = '<DOC><IMAGE width="64" height="64"><layers><layer uuid="{' + uuid +
    '}" name="Sleeve" nodetype="paintlayer"/></layers></IMAGE></DOC>';
  const catalog = parseRigCatalog(xml);
  catalog.layers[0].bbox = [0, 0, 64, 64];
  const limit = (parameterId: string, weights: number[]) => ({ parameterId, keys: [0, 1], weights });
  const lift = 'Lift', fold = 'Fold', turn = 'Turn';
  const driver = (pose: string) => ({ source: 'poses', deltas: [{ value: 1, pose }] });
  const rig = validateSnapshot({
    ...catalog,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { id: 'Joint', kind: 'rotation', parent: null, pivot: [32, 32] },
      { id: 'Shoulder', kind: 'warp', parent: 'Joint', bbox: [0, 0, 64, 64] },
    ], parents: { [uuid]: 'Shoulder' } },
    parameters: validateParameters({
      version: 2, kind: 'parameters', parameters: [turn, lift, fold].map(id =>
        ({ id, min: 0, default: 0, max: 1, kind: id === turn ? 'ordinary' : 'blend_shape' })),
      objects: {
        Joint: { grid: { source: 'poses', axes: [{ parameterId: turn, keys: [0, 1] }], keyforms: { 0: 'rest', 1: 'joint' } } },
        Shoulder: { blendShapes: { [lift]: { ...driver('shoulder'), constraints: [limit(turn, [0, 1])] } } },
        [uuid]: { blendShapes: {
          [lift]: { ...driver('sleeve'), constraints: [limit(turn, [1, 0]), limit(fold, [1, 0])] },
          [fold]: { ...driver('crease'), constraints: [limit(lift, [1, 0])] },
        } },
      },
    }),
    forms: new Map([['poses', { version: 1, kind: 'form-group', id: 'poses', poses: {
      joint: { Joint: { rotation: { translate: [1, 0] } } },
      shoulder: { Shoulder: { cols: 1, rows: 1, points: [0, 4, 64, 4, 0, 68, 64, 68], opacity: 0.5 } },
      sleeve: { [uuid]: { cols: 1, rows: 1, points: [8, 0, 72, 0, 8, 64, 72, 64], drawOrder: 200 } },
      crease: { [uuid]: { multiplyColor: [0.5, 0.75, 1], screenColor: [0, 0.25, 0] } },
    } }]]),
  });
  const evaluator = createRigEvaluator(rig);
  const posed = evaluator.evaluate({ Turn: 0.5, Lift: 0.5, Fold: 0.75 }).drawables[0];
  // Lift on the sleeve uses min(0.5, 0.25), the shoulder uses 0.5.
  assert.deepEqual(Array.from(posed.positions.slice(0, 2)), [1.5, 1]);
  assert.equal(posed.opacity, 0.875);
  assert.deepEqual(posed.multiplyColor, [0.8125, 0.90625, 1]);
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  assert.deepEqual(ir.diagnostics.filter(d => d.severity !== 'info'), []);
  const plan = prepareRigPoses(rig, ir.diagnostics, 'hybrid');
  const model = ir.model, mesh = model.meshes[0];
  mesh.morphs = [];
  plan.bake(new Map([[uuid, { mesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false }]]), true);
  model.parameters = plan.parameters;
  model.deformers = plan.deformers;
  assignDeformerParts(model.parts, model.meshes, plan.deformers);
  assert.deepEqual(ir.diagnostics.filter(d => d.severity !== 'info'), []);
  const [joint, shoulder] = plan.deformers;
  assert.equal(shoulder.parentId, joint.id);
  assert.equal(mesh.parentId, shoulder.id);
  assert.deepEqual(shoulder.morphs![0].constraints![0].weights, [0, 1]);
  assert.deepEqual(shoulder.morphs![0].opacityDeltas, [0, -0.5]);
  assert.equal(mesh.morphs.length, 2);
  const sleeve = mesh.morphs.find(m => m.drawOrderDeltas)!;
  const crease = mesh.morphs.find(m => m.multiplyDeltas)!;
  assert.deepEqual(sleeve.constraints!.map(c => c.weights), [[1, 0], [1, 0]]);
  assert.deepEqual(sleeve.positions[1][0], [0.125, 0]);
  assert.deepEqual(crease.multiplyDeltas![1], [-0.5, -0.25, 0]);
  assert.deepEqual(crease.screenDeltas![1], [0, 0.25, 0]);
  assert.equal(crease.constraints![0].parameter, sleeve.parameter);
  const texture = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#fff' } }).png().toBuffer();
  const textures = model.assets.map(a => { a.bytes = texture.length; return texture; });
  for (const format of ['cmo3', 'moc3']) {
    if (format === 'moc3') lowerModelForMoc3V5(model);
    const encoded = await runCubismWasm({ format, operation: 'encode', name: 'typed', model }, textures);
    assert.ok(encoded.bytes.length > 0, JSON.stringify(encoded.diagnostics));
    const read = await runCubismWasm<{ blendConstraints: number }>({ format, operation: 'roundtrip', name: '' }, [encoded.bytes]);
    assert.equal(read.blendConstraints, 4);
  }
});

test('a dark ordinary default never clips exported opacity or color deltas on a mesh or its parent', async () => {
  const layer = randomUUID();
  const xml = '<DOC><IMAGE width="64" height="64"><layers><layer uuid="{' + layer +
    '}" name="Sleeve" nodetype="paintlayer"/></layers></IMAGE></DOC>';
  const catalog = parseRigCatalog(xml);
  catalog.layers[0].bbox = [0, 0, 64, 64];
  const appearance = (opacity: number, multiply: number, screen: number) => ({
    opacity, multiplyColor: [multiply, 1, 1] as [number, number, number], screenColor: [screen, 0, 0] as [number, number, number],
  });
  const dark = appearance(0.25, 0.25, 0.75), shade = appearance(0.5, 0.5, 0.5);
  const rig = validateSnapshot({
    ...catalog,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { id: 'Arm', kind: 'warp', parent: null, bbox: [0, 0, 64, 64] },
    ], parents: { [layer]: 'Arm' } },
    parameters: validateParameters({
      version: 2, kind: 'parameters', parameters: [
        { id: 'Light', min: 0, default: 0, max: 1, kind: 'ordinary' },
        { id: 'Shadow', min: 0, default: 0, max: 1, kind: 'blend_shape' },
      ],
      objects: Object.fromEntries(['Arm', layer].map(id => [id, {
        grid: { source: 'poses', axes: [{ parameterId: 'Light', keys: [0, 1] }], keyforms: { 0: 'dark', 1: 'rest' } },
        blendShapes: { Shadow: { source: 'poses', deltas: [{ value: 1, pose: 'shade' }] } },
      }])),
    }),
    forms: new Map([['poses', { version: 1, kind: 'form-group', id: 'poses', poses: {
      dark: { Arm: dark, [layer]: dark }, shade: { Arm: shade, [layer]: shade },
    } }]]),
  });
  const evaluator = createRigEvaluator(rig);
  assert.equal(evaluator.evaluate({ Light: 0, Shadow: 1 }).drawables[0].opacity, 0);
  assert.equal(evaluator.evaluate({ Light: 1, Shadow: 1 }).drawables[0].opacity, 0.25);
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  const plan = prepareRigPoses(rig, ir.diagnostics, 'hybrid');
  const mesh = ir.model.meshes[0];
  mesh.morphs = [];
  plan.bake(new Map([[layer, { mesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false }]]), true);
  for (const morph of [mesh.morphs[0], plan.deformers[0].morphs![0]]) {
    assert.deepEqual(morph.opacityDeltas, [0, -0.5]);
    assert.deepEqual(morph.multiplyDeltas![1], [-0.5, 0, 0]);
    assert.deepEqual(morph.screenDeltas![1], [0.5, 0, 0]);
  }
});

test('v2 keeps Warp → joint → joint in native coordinates, even with unkeyed pivots and a glued sibling', async () => {
  const [arm, seamA, seamB] = [randomUUID(), randomUUID(), randomUUID()];
  const xml = '<DOC><IMAGE width="64" height="64"><layers>' + [arm, seamA, seamB].map((id, i) =>
    '<layer uuid="{' + id + '}" name="Layer' + i + '" nodetype="paintlayer"/>').join('') + '</layers></IMAGE></DOC>';
  const catalog = parseRigCatalog(xml);
  for (const layer of catalog.layers) layer.bbox = [0, 0, 64, 64];
  const rig = validateSnapshot({
    ...catalog,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { id: 'Elbow', kind: 'rotation', parent: 'Shoulder', pivot: [18, 38] },
      { id: 'Shoulder', kind: 'rotation', parent: 'Back', pivot: [32, 32] },
      { id: 'Back', kind: 'warp', parent: null, bbox: [0, 0, 64, 64] },
    ], parents: { [arm]: 'Elbow', [seamA]: 'Back', [seamB]: 'Back' },
    glues: [{ id: 'seam', meshA: seamA, meshB: seamB, intensity: 1, pairs: [
      { id: 'pair', uvA: [0, 0], uvB: [0, 0], weightA: 0.5, weightB: 0.5 },
    ] }] },
    parameters: validateParameters({
      version: 2, kind: 'parameters', parameters: [
        { id: 'Turn', min: 0, default: 0, max: 1, kind: 'ordinary' },
        { id: 'Flex', min: 0, default: 0, max: 1, kind: 'blend_shape' },
      ],
      objects: {
        Back: { grid: { source: 'poses', axes: [{ parameterId: 'Turn', keys: [0, 1] }], keyforms: { 0: 'rest', 1: 'turn' } } },
        Elbow: { blendShapes: { Flex: { source: 'poses', deltas: [{ value: 1, pose: 'flex' }] } } },
      },
    }),
    forms: new Map([['poses', { version: 1, kind: 'form-group', id: 'poses', poses: {
      turn: { Back: { cols: 2, rows: 2, points: [0,0,32,0,64,0, 0,32,38,35,64,32, 0,64,32,64,64,64] } },
      flex: { Elbow: { rotation: { angle: 15, translate: [1, 3] } } },
    } }]]),
  });
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  const targets = new Map<string, BakeTarget>();
  for (const id of [arm, seamA, seamB]) {
    const mesh = { ...ir.model.meshes[0], morphs: [], axes: [], forms: [], parentId: '' };
    targets.set(id, { mesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false });
  }
  plan.bake(targets, true);
  const [back, shoulder, elbow] = plan.deformers;
  assert.ok(back.kind === 'warp' && shoulder.kind === 'rotation' && elbow.kind === 'rotation');
  assert.equal(shoulder.parentId, back.id);
  assert.deepEqual(shoulder.forms[0].origin, [0.5, 0.5]);
  assert.equal(elbow.parentId, shoulder.id);
  assert.deepEqual(elbow.forms[0].origin, [14, 6]);
  assert.deepEqual(elbow.morphs![0].deltas[1].origin, [-1, 3]);
  const mesh = targets.get(arm)!.mesh;
  assert.equal(mesh.parentId, elbow.id);
  assert.deepEqual(mesh.vertices[0], [18, -38]);
  assert.deepEqual(mesh.axes, []);
  assert.equal(targets.get(seamA)!.mesh.parentId, '');
  assert.equal(targets.get(seamA)!.mesh.forms.length, 2);
  assert.deepEqual(diagnostics.map(d => d.code), ['RIG_V2_BAKED_DEFORMERS']);
});

test('mesh draw order deltas follow the same normalization as regular keys', () => {
  const morph = { parameter: 'p', keys: [-1, 0, 1], baseIndex: 1, positions: [], drawOrderDeltas: [-2000, 0, 2000] };
  const mesh = { drawOrder: 2000, forms: [], morphs: [morph] };
  normalizeDrawOrders([{ draw_order: 3000 }], [mesh], []);
  assert.equal(mesh.drawOrder, 500);
  assert.deepEqual(morph.drawOrderDeltas, [-500, 0, 500]);
});

test('draw-order normalization accounts for simultaneous deltas on top of ordinary forms', () => {
  const morph = (parameter: string) => ({ parameter, keys: [0, 1], baseIndex: 0, positions: [], drawOrderDeltas: [0, 300] });
  const mesh = { drawOrder: 500, forms: [{ keys: [1], positions: [], drawOrder: 600 }], morphs: [morph('a'), morph('b')] };
  normalizeDrawOrders([{ draw_order: 0 }], [mesh], []);
  const stacked = mesh.morphs.reduce((order, m) => order + m.drawOrderDeltas[1], mesh.forms[0].drawOrder);
  assert.equal(stacked, 1000);
});
