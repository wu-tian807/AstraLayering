import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import sharp from 'sharp';
import { kraLayers } from '../../shared/kra-catalog.ts';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import type { NodePoseForm, ParameterBinding, LegacySnapshot } from '../../shared/deformer/types.js';
import { lowerModelForMoc3V5 } from '../export-cubism.ts';
import { buildCubismIR } from '../ir-builder.ts';
import { prepareRigPoses } from '../rig-poses.ts';
import type { Diagnostic } from '../sources.ts';
import { runCubismWasm } from '../wasm-runner.ts';

function fixture() {
  const layer = randomUUID();
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${layer}}" name="Panel" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  const shift = (x: number): NodePoseForm => ({ cols: 1, rows: 1, points: [[x, 0], [64 + x, 0], [x, 64], [64 + x, 64]] });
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
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const textures = ir.model.assets.map(a => { a.bytes = png.length; return png; });
  for (const format of ['cmo3', 'moc3'] as const) {
    if (format === 'moc3') lowerModelForMoc3V5(ir.model);
    const result = await runCubismWasm({ operation: 'encode', format, name: 'surface', model: ir.model }, textures);
    assert.ok(result.bytes.length, JSON.stringify(result.diagnostics));
    const read = await runCubismWasm<{ blendConstraints: number; physicsGroups: { outputs: number }[] }>(
      { operation: 'roundtrip', format, name: '' }, [result.bytes]);
    assert.equal(read.blendConstraints, 2);
    if (format === 'cmo3') assert.equal(read.physicsGroups[0].outputs, 3);
  }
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
