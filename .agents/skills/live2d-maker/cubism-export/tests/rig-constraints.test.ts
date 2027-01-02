import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { kraLayers } from '../../shared/kra-catalog.ts';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import type { NodePoseForm, ParameterBinding, LegacySnapshot } from '../../shared/deformer/types.js';
import { lowerModelForMoc3V5 } from '../export-cubism.ts';
import { buildCubismIR } from '../ir-builder.ts';
import { prepareRigPoses, type BakeTarget } from '../rig-poses.ts';
import type { Diagnostic } from '../sources.ts';
import { runCubismWasm } from '../wasm-runner.ts';

const shift = (x: number, y = 0): NodePoseForm => ({
  cols: 1, rows: 1, points: [[x, y], [64 + x, y], [x, 64 + y], [64 + x, 64 + y]],
});

const singleLayerXml = (id: string, name: string) => `<DOC><IMAGE width="64" height="64"><layers>
  <layer uuid="{${id}}" name="${name}" nodetype="paintlayer"/>
</layers></IMAGE></DOC>`;

const paramId = (plan: ReturnType<typeof prepareRigPoses>, name: string) =>
  plan.parameters.find(p => p.runtime_id === name)!.id;

function makeTarget(id: string, name: string, mesh?: BakeTarget['mesh']): BakeTarget {
  return {
    mesh: mesh ?? {
      id, runtimeId: 'ArtMesh_' + name, name, assetId: id, partId: '', parentId: '',
      drawOrder: 0, opacity: 1, blend: 'normal', clipBy: [], invertMask: false,
      vertices: [], uvs: [], triangles: [], axes: [], forms: [], morphs: [],
    },
    bounds: [0, 0, 64, 64],
    paintBounds: [0, 0, 64, 64],
    hidden: false, groupMask: false,
  };
}

async function roundtripBothFormats(
  name: string,
  model: Awaited<ReturnType<typeof buildCubismIR>>['model'],
  check: (format: 'cmo3' | 'moc3', read: { blendConstraints: number; physicsGroups: { outputs: number }[] }) => void,
) {
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const textures = model.assets.map(a => { a.bytes = png.length; return png; });
  for (const format of ['cmo3', 'moc3'] as const) {
    if (format === 'moc3') lowerModelForMoc3V5(model);
    const result = await runCubismWasm({ operation: 'encode', format, name, model }, textures);
    assert.ok(result.bytes.length, JSON.stringify(result.diagnostics));
    const read = await runCubismWasm<{ blendConstraints: number; physicsGroups: { outputs: number }[] }>(
      { operation: 'roundtrip', format, name: '' }, [result.bytes]);
    check(format, read);
  }
}

function fixture() {
  const layer = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${layer}}" name="Panel" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const signal = { parameterId: 'Signal', keys: [-1, 0, 1] };
  const correction = (id: string, parameterId: string): ParameterBinding => ({
    id, mode: 'blend', source: 'motion', axes: [signal], keyforms: { '0': 'rest', '1': 'rest', '2': 'offset' },
    constraints: [{ parameterId, keys: [0, 1], weights: [0, 1] }],
  });
  const range = { minimum: -10, default: 0, maximum: 10 };
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: ['Signal', 'Drive', 'Gate', 'ParamBlendLink1'].map(id => ({ id, min: id === 'Signal' ? -1 : 0, max: 1, default: 0 })),
      bindings: [
        correction('a', 'Drive'),
        { id: 'surface', mode: 'blend', source: 'motion', axes: [signal, { parameterId: 'Drive', keys: [0, 1] }],
          keyforms: { '0,0': 'rest', '1,0': 'rest', '2,0': 'rest', '0,1': 'rest', '1,1': 'rest', '2,1': 'move' },
          constraints: [{ parameterId: 'Signal', keys: [0, 0.25, 0.75], weights: [0, 0, 1] }] },
        correction('b', 'Gate'),
      ],
    },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion',
      poses: { move: { [layer]: shift(16) }, offset: { [layer]: shift(2) } } }]]),
    physics: { version: 2, kind: 'physics3', fps: 60, groups: [{
      id: 'spring', inputs: [{ param: 'Drive', type: 'x', weight: 100 }],
      outputs: [{ param: 'Signal', vertexIndex: 1, type: 'angle', scale: 2, weight: 80, reflect: true }],
      normalization: { position: range, angle: range },
      vertices: [
        { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
        { position: [0, 8], mobility: 0.9, delay: 1, acceleration: 1, radius: 8 },
      ],
    }] },
  };
  return { layer, xml, rig };
}

test('self-weighted grid and independently gated morphs share a physical signal in both Cubism formats', async () => {
  const { layer, xml, rig } = fixture();
  const original = structuredClone(rig);
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  const [mesh] = ir.model.meshes;
  plan.bake(new Map([[layer, { mesh, bounds: [0, 0, 64, 64], paintBounds: [0, 0, 64, 64], hidden: false, groupMask: false }]]), true);
  assert.deepEqual([...ir.diagnostics, ...diagnostics], []);
  assert.deepEqual(rig, original);
  assert.deepEqual(ir.physics?.PhysicsSettings, plan.physics!.wire.PhysicsSettings);
  const [group] = plan.physics!.wire.PhysicsSettings;
  assert.equal(group.Input.length, 1);
  assert.deepEqual(group.Output.map(o => o.Destination.Id), ['Signal', 'ParamBlendLink2', 'ParamBlendLink3']);
  for (const out of group.Output) assert.deepEqual({ ...out, Destination: group.Output[0].Destination }, group.Output[0]);
  const id = (name: string) => plan.parameters.find(p => p.runtime_id === name)!.id;
  const axis = (name: string) => mesh.axes.findIndex(a => a.parameter === id(name));
  const x = (signal: number) => mesh.forms.find(f => f.keys[axis('Drive')] === 1 && f.keys[axis('Signal')] === signal)!.positions[0][0];
  assert.deepEqual([x(0.25), x(0.5), x(0.75), x(1)], [-32, -28, -20, -16]);
  assert.deepEqual(mesh.morphs.map(m => m.constraints![0].parameter), [id('Drive'), id('Gate')]);
  for (const m of mesh.morphs) assert.equal(m.positions[2][0][0], 2);
  ir.model.parameters = plan.parameters;
  ir.model.physics = plan.physics!.persistent;
  ir.model.deformers = plan.deformers;
  await roundtripBothFormats('surface', ir.model, (format, read) => {
    assert.equal(read.blendConstraints, 2);
    if (format === 'cmo3') assert.equal(read.physicsGroups[0].outputs, 3);
  });
});

test('mirrors reuse matching gates and preserve all weighted writes without rewiring the cascade', () => {
  const { rig } = fixture();
  rig.parameters.bindings.push({ ...rig.parameters.bindings[0], id: 'same' });
  const groups = rig.physics!.groups;
  groups.push({ ...groups[0], id: 'next', inputs: [{ param: 'Signal', type: 'angle', weight: 100 }],
    outputs: [{ param: 'Gate', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 }] });
  groups[0].outputs.push({ ...groups[0].outputs[0], weight: 25, scale: -1 });
  const [source, next] = prepareRigPoses(rig, [], 'bake').physics!.wire.PhysicsSettings;
  assert.equal(source.Output.length, 6);
  for (const channel of new Set(source.Output.map(o => o.Destination.Id))) {
    assert.deepEqual(source.Output.filter(o => o.Destination.Id === channel).map(o => [o.Weight, o.Scale]), [[80, 2], [25, -1]]);
  }
  assert.equal(next.Input[0].Source.Id, 'Signal');
  assert.equal(next.Output.length, 1);
});

test('constrained blend on a non-zero default or ordinary parameter samples into the ordinary grid in both formats', async () => {
  const layer = randomUUID();
  const xml = singleLayerXml(layer, 'Torso');
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree',
      deformers: [{ id: 'body_warp', kind: 'warp', bbox: [0, 0, 64, 64], parent: null }],
      parents: { [layer]: 'body_warp' },
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamBodyAngleX', min: -10, max: 10, default: 0 },
        { id: 'ParamBodyAngleY', min: -10, max: 10, default: 3 },
      ],
      bindings: [
        { id: 'body_y', mode: 'primary', source: 'body',
          axes: [{ parameterId: 'ParamBodyAngleY', keys: [-10, 3, 10] }],
          keyforms: { '0': 'down', '1': 'rest', '2': 'up' } },
        { id: 'body_xy_left_corners', mode: 'blend', source: 'body',
          axes: [{ parameterId: 'ParamBodyAngleY', keys: [-10, 3, 10] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'left_down', '1': 'rest', '2': 'left_up' },
          constraints: [{ parameterId: 'ParamBodyAngleX', keys: [-10, 0, 10], weights: [1, 0, 0] }] },
      ],
    },
    forms: new Map([['body', {
      version: 1, kind: 'form-group', id: 'body',
      poses: {
        down: { body_warp: shift(0, 6) },
        up: { body_warp: shift(0, -4) },
        left_down: { body_warp: shift(-5, 2) },
        left_up: { body_warp: shift(-8, -3) },
      },
    }]]),
  };
  const ir = await buildCubismIR({ document: '', width: 64, height: 64, layers: kraLayers(xml), shadows: [], diagnostics: [], rig }, 'hybrid', false);
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  const [mesh] = ir.model.meshes;
  plan.bake(new Map([[layer, makeTarget(layer, 'Torso', mesh)]]), true);
  assert.deepEqual([...ir.diagnostics, ...diagnostics], []);

  const xAxis = mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamBodyAngleX'));
  const yAxis = mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamBodyAngleY'));
  assert.ok(xAxis >= 0 && yAxis >= 0, 'both ordinary parameter and constraint axis must be in mesh grid');
  const vertex0 = (bx: number, by: number) =>
    mesh.forms.find(f => f.keys[xAxis] === bx && f.keys[yAxis] === by)!.positions[0];
  // Canvas 64x64 origin (32, 32), Y-up in Cubism: canvas (x, y) -> [x - 32, 32 - y].
  assert.deepEqual(vertex0(0, 3), [-32, 32]);
  assert.deepEqual(vertex0(0, 10), [-32, 36]);
  assert.deepEqual(vertex0(-10, 10), [-40, 39]);
  assert.deepEqual(vertex0(10, 10), [-32, 36]);
  assert.deepEqual(vertex0(-10, -10), [-37, 24]);

  ir.model.parameters = plan.parameters;
  ir.model.deformers = plan.deformers;
  await roundtripBothFormats('body-corners', ir.model, (_format, read) => {
    assert.equal(read.blendConstraints, 0);
  });
});

test('ordinary blend constrained by a blend_shape or missing controller still reports RIG_V3_BLEND_CONSTRAINT', () => {
  const layer = randomUUID();
  const xml = singleLayerXml(layer, 'Body');
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamBodyAngleY', min: -10, max: 10, default: 3 },
        { id: 'ParamPhys', min: -1, max: 1, default: 0 },
        { id: 'ParamNative', min: -1, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'phys_sway', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamPhys', keys: [-1, 0, 1] }],
          keyforms: { '0': 'rest', '1': 'rest', '2': 'sway' } },
        { id: 'body_by_phys', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamBodyAngleY', keys: [-10, 3, 10] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'shift' },
          constraints: [{ parameterId: 'ParamPhys', keys: [0, 1], weights: [0, 1] }] },
        { id: 'native_missing_ctrl', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamNative', keys: [-1, 0, 1] }],
          keyforms: { '0': 'rest', '1': 'rest', '2': 'sway' },
          constraints: [{ parameterId: 'NoSuchParam', keys: [0, 1], weights: [0, 1] }] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: { sway: { [layer]: shift(2) }, shift: { [layer]: shift(8) } },
    }]]),
  };
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  assert.equal(plan.parameters.find(p => p.runtime_id === 'ParamPhys')?.kind, 'blend_shape');
  assert.ok(diagnostics.some(d => d.severity === 'loss' && d.code === 'RIG_V3_BLEND_CONSTRAINT' && d.objectId === 'body_by_phys'));
  assert.ok(diagnostics.some(d => d.severity === 'loss' && d.code === 'RIG_V3_BLEND_CONSTRAINT' && d.objectId === 'native_missing_ctrl'));
  assert.throws(() => plan.bake(new Map([[layer, makeTarget(layer, 'Body')]]), true), /NoSuchParam/);
});

test('constraint sampling preserves off-quarter crossings, weight caps above 1, and cross-axis Math.min creases', () => {
  const layer = randomUUID();
  const xml = singleLayerXml(layer, 'Panel');
  // Off-quarter crossing at x = 4/9 (weights x and 0.8 * (1 - x)) caps ParamX's combined weight at 4/9,
  // so w(z) = 2z flattens at z = 2/9 (and a ramp peaking at 0.6 flattens at z = 20/27).
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamX', min: 0, max: 1, default: 0 },
        { id: 'ParamY', min: 0, max: 1, default: 0.5 },
        { id: 'ParamZ', min: 0, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'cross_and_cap', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamY', keys: [0, 0.5, 1] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'push' },
          constraints: [
            { parameterId: 'ParamX', keys: [0, 1], weights: [0, 1] },
            { parameterId: 'ParamX', keys: [0, 1], weights: [0.8, 0] },
            { parameterId: 'ParamZ', keys: [0, 1], weights: [0, 2] },
          ] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: { push: { [layer]: shift(-18) } },
    }]]),
  };
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  const target = makeTarget(layer, 'Panel');
  plan.bake(new Map([[layer, target]]), true);
  assert.deepEqual(diagnostics, []);
  const xAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamX'));
  const yAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamY'));
  const zAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamZ'));
  const xCross = target.mesh.axes[xAxis].keys.find(k => Math.abs(k - 4 / 9) < 1e-9);
  assert.ok(xCross !== undefined, `expected exact 4/9 crossing in ${JSON.stringify(target.mesh.axes[xAxis].keys)}`);
  // ParamX's sibling constraints peak together at 4/9, so w(z) = 2z flattens at z = 2/9 (not 0.4 or 0.5).
  const zCap = target.mesh.axes[zAxis].keys.find(k => Math.abs(k - 2 / 9) < 1e-9);
  assert.ok(zCap !== undefined, `expected exact z=2/9 ceiling kink in ${JSON.stringify(target.mesh.axes[zAxis].keys)}`);
  const xAt = (x: number, z: number) =>
    target.mesh.forms.find(f => f.keys[xAxis] === x && f.keys[yAxis] === 1 && Math.abs(f.keys[zAxis] - z) < 1e-9)!.positions[0][0];
  // At (x=4/9, z=2/9), min(4/9, 4/9, 4/9) = 4/9 -> shift -18 * 4/9 = -8 from rest -32 -> -40.
  assert.ok(Math.abs(xAt(xCross, zCap) - (-40)) < 1e-6);
  // At (x=4/9, z=1/9), w(z)=2/9 < 4/9 -> shift -18 * 2/9 = -4 from rest -32 -> -36.
  assert.ok(Math.abs(xAt(xCross, 1 / 9) - (-36)) < 1e-4);

  // Even when ParamZ peaks at 0.6 (below 0.8), it still hits ParamX's combined 4/9 cap at z = 20/27.
  const midCapRig = structuredClone(rig);
  midCapRig.parameters.bindings[0].constraints![2] = { parameterId: 'ParamZ', keys: [0, 1], weights: [0, 0.6] };
  const midCapDiag: Diagnostic[] = [];
  const midCapPlan = prepareRigPoses(midCapRig, midCapDiag, 'hybrid');
  const midCapTarget = makeTarget(layer, 'Panel');
  midCapPlan.bake(new Map([[layer, midCapTarget]]), true);
  assert.deepEqual(midCapDiag, []);
  const midCapZ = midCapTarget.mesh.axes.find(a => a.parameter === paramId(midCapPlan, 'ParamZ'))!;
  assert.ok(midCapZ.keys.some(k => Math.abs(k - 20 / 27) < 1e-9), `expected z=20/27 ceiling kink in ${JSON.stringify(midCapZ.keys)}`);

  // Single constraint exceeding 1 (w = 2z on [0, 1]) still inserts the exact w = 1 cap kink at z = 0.5.
  const capRig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamY', min: 0, max: 1, default: 0.5 },
        { id: 'ParamZ', min: 0, max: 1, default: 0 },
      ],
      bindings: [{
        id: 'cap_only', mode: 'blend', source: 'motion',
        axes: [{ parameterId: 'ParamY', keys: [0, 0.5, 1] }],
        baseKeyIndex: 1,
        keyforms: { '0': 'rest', '1': 'rest', '2': 'push' },
        constraints: [{ parameterId: 'ParamZ', keys: [0, 1], weights: [0, 2] }],
      }],
    },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion', poses: { push: { [layer]: shift(-16) } } }]]),
  };
  const capDiag: Diagnostic[] = [];
  const capPlan = prepareRigPoses(capRig, capDiag, 'hybrid');
  const capTarget = makeTarget(layer, 'Panel');
  capPlan.bake(new Map([[layer, capTarget]]), true);
  assert.deepEqual(capDiag, []);
  const capZ = capTarget.mesh.axes.find(a => a.parameter === paramId(capPlan, 'ParamZ'))!;
  assert.deepEqual(capZ.keys, [0, 0.5, 1]);

  // Narrow interval [0, 1e-9] preserves both authored knots and the exact off-quarter crossing at 4/9 * 1e-9,
  // and a constant second controller caps the ramp at its exact breakpoint (x = 0.25).
  const narrowRig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamX', min: 0, max: 1e-9, default: 0 },
        { id: 'ParamY', min: 0, max: 1, default: 0.5 },
        { id: 'ParamConst', min: 0, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'narrow_and_const', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamY', keys: [0, 0.5, 1] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'push' },
          constraints: [
            { parameterId: 'ParamX', keys: [0, 1e-9], weights: [0, 1] },
            { parameterId: 'ParamX', keys: [0, 1e-9], weights: [0.8, 0] },
            { parameterId: 'ParamConst', keys: [0, 1], weights: [0.25, 0.25] },
          ] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: { push: { [layer]: shift(-16) } },
    }]]),
  };
  const narrowDiag: Diagnostic[] = [];
  const narrowPlan = prepareRigPoses(narrowRig, narrowDiag, 'hybrid');
  const narrowTarget = makeTarget(layer, 'Panel');
  narrowPlan.bake(new Map([[layer, narrowTarget]]), true);
  assert.deepEqual(narrowDiag, []);
  const nxKeys = narrowTarget.mesh.axes.find(a => a.parameter === paramId(narrowPlan, 'ParamX'))!.keys;
  assert.ok(nxKeys.includes(0) && nxKeys.includes(1e-9), `narrow authored knots dropped: ${JSON.stringify(nxKeys)}`);
  assert.ok(nxKeys.some(k => Math.abs(k - (4 / 9) * 1e-9) < 1e-18), `narrow crossing dropped: ${JSON.stringify(nxKeys)}`);
  assert.ok(nxKeys.some(k => Math.abs(k - 0.25e-9) < 1e-18), `constant-controller cap kink at 0.25e-9 missing: ${JSON.stringify(nxKeys)}`);
});

test('constrained ordinary appearance track keeps its constraint axis on the mesh in preflight and warp split', () => {
  const layer = randomUUID();
  const xml = singleLayerXml(layer, 'EyeAccent');
  const keys9 = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -4, max: 4, default: 0 },
        { id: 'ParamAngleY', min: -4, max: 4, default: 0 },
        { id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 },
        { id: 'ParamEyeLSmile', min: 0, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'head_xy', mode: 'primary', source: 'motion',
          axes: [{ parameterId: 'ParamAngleX', keys: keys9 }, { parameterId: 'ParamAngleY', keys: keys9 }],
          keyforms: Object.fromEntries(keys9.flatMap((_, i) => keys9.map((__, j) => [`${i},${j}`, i === 4 && j === 4 ? 'rest' : 'turn']))) },
        { id: 'eye_grid', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamEyeLOpen', keys: [0, 1] }, { parameterId: 'ParamEyeLSmile', keys: [0, 1] }],
          keyforms: { '0,0': 'rest', '1,0': 'rest', '0,1': 'rest', '1,1': 'smile_geo' } },
        { id: 'smile_fade', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'ParamEyeLSmile', keys: [0, 1] }],
          keyforms: { '0': 'rest', '1': 'fade' },
          constraints: [{ parameterId: 'ParamEyeLOpen', keys: [0, 0.5, 1], weights: [0, 0, 1] }] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: {
        turn: { [layer]: shift(2) },
        smile_geo: { [layer]: shift(4) },
        fade: { [layer]: { opacity: 0 } },
      },
    }]]),
  };
  const assertConstrainedOpacity = (materialized: boolean) => {
    const diag: Diagnostic[] = [];
    const plan = prepareRigPoses(rig, diag, 'hybrid');
    const target = makeTarget(layer, 'EyeAccent');
    plan.bake(new Map([[layer, target]]), materialized);
    assert.deepEqual(diag, []);
    if (materialized) {
      assert.equal(plan.deformers.length, 1);
      assert.equal(target.mesh.parentId, plan.deformers[0].id);
    }
    const openAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamEyeLOpen'));
    const smileAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'ParamEyeLSmile'));
    assert.ok(openAxis >= 0 && smileAxis >= 0);
    const opacityAt = (open: number, smile: number) =>
      target.mesh.forms.find(f => f.keys[openAxis] === open && f.keys[smileAxis] === smile)!.opacity;
    assert.deepEqual([opacityAt(1, 1), opacityAt(0.5, 1), opacityAt(0, 1)], [0, 1, 1]);
  };
  assertConstrainedOpacity(false);
  assertConstrainedOpacity(true);
});

test('shared zero-default warp extracts natively unless a primary axis disables descendants out of range', () => {
  const torso = randomUUID(), shirt = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${torso}}" name="Torso" nodetype="paintlayer"/>
    <layer uuid="{${shirt}}" name="Shirt" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const makeRig = (yKeys: number[], outOfRange?: 'clamp' | 'disable'): LegacySnapshot => ({
    ...parseRigCatalog(xml),
    deformers: {
      version: 3, kind: 'deformer-tree',
      deformers: [{ id: 'body_warp', kind: 'warp', bbox: [0, 0, 64, 64], parent: null }],
      parents: { [torso]: 'body_warp', [shirt]: 'body_warp' },
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamBodyAngleX', min: -10, max: 10, default: 0 },
        { id: 'ParamBodyAngleY', min: -10, max: 10, default: 0 },
      ],
      bindings: [
        { id: 'body_y', mode: 'primary', source: 'body',
          axes: [{ parameterId: 'ParamBodyAngleY', keys: yKeys, ...(outOfRange ? { outOfRange } : {}) }],
          keyforms: Object.fromEntries(yKeys.map((k, i) => [String(i), k < 0 ? 'down' : k > 0 ? 'up' : 'rest'])) },
        { id: 'body_xy_left_corners', mode: 'blend', source: 'body',
          axes: [{ parameterId: 'ParamBodyAngleY', keys: [-10, 0, 10] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'left_down', '1': 'rest', '2': 'left_up' },
          constraints: [{ parameterId: 'ParamBodyAngleX', keys: [-10, 0, 10], weights: [1, 0, 0] }] },
      ],
    },
    forms: new Map([['body', {
      version: 1, kind: 'form-group', id: 'body',
      poses: {
        down: { body_warp: shift(0, 6) },
        up: { body_warp: shift(0, -4) },
        left_down: { body_warp: shift(-5, 2) },
        left_up: { body_warp: shift(-8, -3) },
      },
    }]]),
  });

  // Full-range primary track extracts body_warp as a native hybrid Warp deformer.
  const fullDiag: Diagnostic[] = [];
  const fullPlan = prepareRigPoses(makeRig([-10, 0, 10], 'disable'), fullDiag, 'hybrid');
  const fullTorso = makeTarget(torso, 'Torso'), fullShirt = makeTarget(shirt, 'Shirt');
  fullPlan.bake(new Map([[torso, fullTorso], [shirt, fullShirt]]), true);
  assert.deepEqual(fullDiag, []);
  assert.equal(fullPlan.deformers.length, 1);
  const [warp] = fullPlan.deformers;
  assert.equal(warp.kind, 'warp');
  assert.equal(fullTorso.mesh.parentId, warp.id);
  assert.equal(fullShirt.mesh.parentId, warp.id);
  const xAxis = warp.axes.findIndex(a => a.parameter === paramId(fullPlan, 'ParamBodyAngleX'));
  const yAxis = warp.axes.findIndex(a => a.parameter === paramId(fullPlan, 'ParamBodyAngleY'));
  const at = (bx: number, by: number) =>
    warp.forms.find(f => f.keys[xAxis] === bx && f.keys[yAxis] === by)!.positions[0];
  assert.deepEqual([at(0, 10), at(-10, 10), at(10, 10), at(-10, -10)], [[-32, 36], [-40, 39], [-32, 36], [-37, 24]]);

  // Partial-range outOfRange='disable' (explicit or omitted default) hides descendants outside [0, 10],
  // so it must stay on the mesh in native extraction, preflight, and warp splitting with a dense child grid.
  const denseKeys = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
  for (const outOfRange of ['disable', undefined] as const) {
    const partialRig = makeRig([0, 10], outOfRange);
    partialRig.parameters.parameters.push(
      { id: 'ChildA', min: -4, max: 4, default: 0 },
      { id: 'ChildB', min: -4, max: 4, default: 0 },
    );
    partialRig.parameters.bindings.push({
      id: 'child_dense', mode: 'primary', source: 'body',
      axes: [{ parameterId: 'ChildA', keys: denseKeys }, { parameterId: 'ChildB', keys: denseKeys }],
      keyforms: Object.fromEntries(denseKeys.flatMap((_, i) => denseKeys.map((__, j) => [`${i},${j}`, i === 4 && j === 4 ? 'rest' : 'child_shift']))),
    });
    partialRig.forms.get('body')!.poses.child_shift = { [torso]: shift(1, 0) };
    for (const materialized of [false, true]) {
      const partialDiag: Diagnostic[] = [];
      const partialPlan = prepareRigPoses(partialRig, partialDiag, 'hybrid');
      const partialTorso = makeTarget(torso, 'Torso'), partialShirt = makeTarget(shirt, 'Shirt');
      partialPlan.bake(new Map([[torso, partialTorso], [shirt, partialShirt]]), materialized);
      assert.deepEqual(partialDiag, []);
      const pyAxis = partialTorso.mesh.axes.findIndex(a => a.parameter === paramId(partialPlan, 'ParamBodyAngleY'));
      const pxAxis = partialTorso.mesh.axes.findIndex(a => a.parameter === paramId(partialPlan, 'ParamBodyAngleX'));
      assert.ok(pyAxis >= 0, `expected disable parent axis on mesh (outOfRange=${outOfRange}, materialized=${materialized})`);
      const hiddenForm = partialTorso.mesh.forms.find(f => f.keys[pyAxis] === -10 && (pxAxis < 0 || f.keys[pxAxis] === 0))!;
      const visibleForm = partialTorso.mesh.forms.find(f => f.keys[pyAxis] === 10 && (pxAxis < 0 || f.keys[pxAxis] === 0))!;
      assert.equal(hiddenForm.opacity, 0);
      assert.equal(visibleForm.opacity, 1);
    }
  }

  // Same protection when the partial-range primary lives on the parent warp and the sampled
  // constrained blend lives on the child mesh (separate nodes in the same hierarchy).
  const splitNodeRig = makeRig([0, 10], undefined);
  splitNodeRig.parameters.parameters.push(
    { id: 'ChildA', min: -4, max: 4, default: 0 },
    { id: 'ChildB', min: -4, max: 4, default: 0 },
  );
  splitNodeRig.parameters.bindings.push({
    id: 'child_dense', mode: 'primary', source: 'body',
    axes: [{ parameterId: 'ChildA', keys: denseKeys }, { parameterId: 'ChildB', keys: denseKeys }],
    keyforms: Object.fromEntries(denseKeys.flatMap((_, i) => denseKeys.map((__, j) => [`${i},${j}`, i === 4 && j === 4 ? 'rest' : 'child_shift']))),
  });
  const bodyPoses = splitNodeRig.forms.get('body')!.poses;
  bodyPoses.left_down = { [torso]: shift(-5, 2) };
  bodyPoses.left_up = { [torso]: shift(-8, -3) };
  bodyPoses.child_shift = { [torso]: shift(1, 0) };
  for (const materialized of [false, true]) {
    const splitDiag: Diagnostic[] = [];
    const splitPlan = prepareRigPoses(splitNodeRig, splitDiag, 'hybrid');
    const splitTorso = makeTarget(torso, 'Torso'), splitShirt = makeTarget(shirt, 'Shirt');
    splitPlan.bake(new Map([[torso, splitTorso], [shirt, splitShirt]]), materialized);
    assert.deepEqual(splitDiag, []);
    const pyAxis = splitTorso.mesh.axes.findIndex(a => a.parameter === paramId(splitPlan, 'ParamBodyAngleY'));
    const pxAxis = splitTorso.mesh.axes.findIndex(a => a.parameter === paramId(splitPlan, 'ParamBodyAngleX'));
    assert.ok(pyAxis >= 0, `expected parent disable axis on child mesh (materialized=${materialized})`);
    const hiddenForm = splitTorso.mesh.forms.find(f => f.keys[pyAxis] === -10 && (pxAxis < 0 || f.keys[pxAxis] === 0))!;
    const visibleForm = splitTorso.mesh.forms.find(f => f.keys[pyAxis] === 10 && (pxAxis < 0 || f.keys[pxAxis] === 0))!;
    assert.equal(hiddenForm.opacity, 0);
    assert.equal(visibleForm.opacity, 1);
  }
});

test('constraint-only physics gates on a shared view stay on one joint grid instead of multiplying nested warps', () => {
  const layer = randomUUID();
  const xml = singleLayerXml(layer, 'Surface');
  const scaleX = (factor: number): NodePoseForm => ({
    cols: 1, rows: 1, points: [[0, 0], [64 * factor, 0], [0, 64], [64 * factor, 64]],
  });
  const viewKeys = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
  const range = { minimum: -10, default: 0, maximum: 10 };
  const rig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'View', min: -4, max: 4, default: 0 },
        { id: 'Gate1', min: 0, max: 1, default: 0.5 },
        { id: 'Gate2', min: 0, max: 1, default: 0.5 },
        { id: 'AuxPhys', min: 0, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'view_base', mode: 'primary', source: 'motion',
          axes: [{ parameterId: 'View', keys: viewKeys }],
          keyforms: Object.fromEntries(viewKeys.map((k, i) => [String(i), k === 0 ? 'rest' : 'base'])) },
        // Multi-axis physics blend activates hasMultiAxisDriven so the corrections loop runs directly.
        { id: 'aux_view', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'AuxPhys', keys: [0, 1] }, { parameterId: 'View', keys: [-4, 0, 4] }],
          keyforms: { '0,0': 'rest', '0,1': 'rest', '0,2': 'rest', '1,0': 'rest', '1,1': 'rest', '1,2': 'base' } },
        { id: 'gate1_stretch', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'View', keys: [-4, 0, 4] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'stretch' },
          constraints: [{ parameterId: 'Gate1', keys: [0, 0.5, 1], weights: [0, 0, 1] }] },
        { id: 'gate2_stretch', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'View', keys: [-4, 0, 4] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'stretch' },
          constraints: [{ parameterId: 'Gate2', keys: [0, 0.5, 1], weights: [0, 0, 1] }] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: { base: { [layer]: scaleX(1) }, stretch: { [layer]: scaleX(1.2) } },
    }]]),
    physics: {
      version: 2, kind: 'physics3', fps: 60,
      groups: [{
        id: 'gates', inputs: [{ param: 'View', type: 'x', weight: 100 }],
        outputs: [
          { param: 'Gate1', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 },
          { param: 'Gate2', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 },
          { param: 'AuxPhys', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 },
        ],
        normalization: { position: range, angle: range },
        vertices: [
          { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
          { position: [0, 8], mobility: 0.9, delay: 1, acceleration: 1, radius: 8 },
        ],
      }],
    },
  };
  const diagnostics: Diagnostic[] = [];
  const plan = prepareRigPoses(rig, diagnostics, 'hybrid');
  const target = makeTarget(layer, 'Surface');
  plan.bake(new Map([[layer, target]]), true);
  assert.deepEqual(diagnostics, []);
  // Even inside the corrections branch (>64 forms + hasMultiAxisDriven), constraint-only physics gates
  // must stay on the joint mesh grid (additive 1.4x, not multiplicative 1.44x from nested warps).
  assert.equal(plan.deformers.length, 0);
  const vAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'View'));
  const g1Axis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'Gate1'));
  const g2Axis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'Gate2'));
  const auxAxis = target.mesh.axes.findIndex(a => a.parameter === paramId(plan, 'AuxPhys'));
  const full = target.mesh.forms.find(f => f.keys[vAxis] === 4 && f.keys[g1Axis] === 1 && f.keys[g2Axis] === 1 && f.keys[auxAxis] === 0)!;
  const width = full.positions[1][0] - full.positions[0][0];
  assert.ok(Math.abs(width - 64 * 1.4) < 1e-4, `expected additive width ${64 * 1.4}, got ${width}`);

  // A physics output that drives (PhysA, View) AND gates a sampled blend on Other must not be split
  // into a (PhysA, View) correction warp that detaches PhysA from Other.
  const coupledRig: LegacySnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree', deformers: [] },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'View', min: -4, max: 4, default: 0 },
        { id: 'Other', min: 0, max: 1, default: 0.5 },
        { id: 'PhysA', min: 0, max: 1, default: 0 },
        { id: 'PhysB', min: 0, max: 1, default: 0 },
      ],
      bindings: [
        { id: 'view_base', mode: 'primary', source: 'motion',
          axes: [{ parameterId: 'View', keys: viewKeys }],
          keyforms: Object.fromEntries(viewKeys.map((k, i) => [String(i), k === 0 ? 'rest' : 'base'])) },
        { id: 'a_view', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'PhysA', keys: [0, 1] }, { parameterId: 'View', keys: [-4, 0, 4] }],
          keyforms: { '0,0': 'rest', '0,1': 'rest', '0,2': 'rest', '1,0': 'rest', '1,1': 'rest', '1,2': 'shiftA' } },
        { id: 'b_view', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'PhysB', keys: [0, 1] }, { parameterId: 'View', keys: [-4, 0, 4] }],
          keyforms: { '0,0': 'rest', '0,1': 'rest', '0,2': 'rest', '1,0': 'rest', '1,1': 'rest', '1,2': 'shiftB' } },
        { id: 'other_by_a', mode: 'blend', source: 'motion',
          axes: [{ parameterId: 'Other', keys: [0, 0.5, 1] }],
          baseKeyIndex: 1,
          keyforms: { '0': 'rest', '1': 'rest', '2': 'shiftOther' },
          constraints: [{ parameterId: 'PhysA', keys: [0, 1], weights: [0, 1] }] },
      ],
    },
    forms: new Map([['motion', {
      version: 1, kind: 'form-group', id: 'motion',
      poses: {
        base: { [layer]: shift(0) },
        shiftA: { [layer]: shift(10) },
        shiftB: { [layer]: shift(0, 10) },
        shiftOther: { [layer]: shift(20) },
      },
    }]]),
    physics: {
      version: 2, kind: 'physics3', fps: 60,
      groups: [{
        id: 'coupled', inputs: [{ param: 'View', type: 'x', weight: 100 }],
        outputs: [
          { param: 'PhysA', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 },
          { param: 'PhysB', vertexIndex: 1, type: 'angle', scale: 1, weight: 100 },
        ],
        normalization: { position: range, angle: range },
        vertices: [
          { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
          { position: [0, 8], mobility: 0.9, delay: 1, acceleration: 1, radius: 8 },
        ],
      }],
    },
  };
  const coupledDiag: Diagnostic[] = [];
  const coupledPlan = prepareRigPoses(coupledRig, coupledDiag, 'hybrid');
  const coupledTarget = makeTarget(layer, 'Surface');
  coupledPlan.bake(new Map([[layer, coupledTarget]]), true);
  assert.deepEqual(coupledDiag, []);
  assert.equal(coupledPlan.deformers.length, 0);
  const cView = coupledTarget.mesh.axes.findIndex(a => a.parameter === paramId(coupledPlan, 'View'));
  const cOther = coupledTarget.mesh.axes.findIndex(a => a.parameter === paramId(coupledPlan, 'Other'));
  const cPhysA = coupledTarget.mesh.axes.findIndex(a => a.parameter === paramId(coupledPlan, 'PhysA'));
  const cPhysB = coupledTarget.mesh.axes.findIndex(a => a.parameter === paramId(coupledPlan, 'PhysB'));
  assert.ok(cPhysA >= 0 && cOther >= 0, 'PhysA and Other must stay on the same mesh grid');
  const combined = coupledTarget.mesh.forms.find(
    f => f.keys[cView] === 4 && f.keys[cOther] === 1 && f.keys[cPhysA] === 1 && f.keys[cPhysB] === 0)!;
  // Rest vertex0 x is -32; shiftA (+10) + shiftOther (+20) => -2.
  assert.ok(Math.abs(combined.positions[0][0] - (-2)) < 1e-4, `expected x=-2, got ${combined.positions[0][0]}`);
});
