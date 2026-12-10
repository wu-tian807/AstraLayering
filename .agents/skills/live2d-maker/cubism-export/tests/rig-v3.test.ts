import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { parseRigCatalog } from '../../shared/deformer/kra-catalog.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { buildCubismIR } from '../ir-builder.ts';
import { prepareRigPoses } from '../rig-poses.ts';
import { readCubismSources } from '../sources.ts';
import { runCubismWasm } from '../wasm-runner.ts';

test('completed v3 KRA, group masking, native parameters and physics reach the Cubism encoder', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-rig-v3-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const step = 'nine-axis/step14_head-cubism-v3';
  const [group, hair, mask] = [randomUUID(), randomUUID(), randomUUID()];
  const xml = `<DOC><IMAGE width="64" height="64"><layers>
    <layer uuid="{${group}}" name="Group" nodetype="grouplayer"><layers>
      <layer uuid="{${mask}}" name="Group Mask" nodetype="transparencymask"/>
      <layer uuid="{${hair}}" name="Hair" nodetype="paintlayer"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  const shift = (x: number): NodePoseForm => ({ cols: 1, rows: 1, points: [[x, 0], [64 + x, 0], [x, 64], [64 + x, 64]] });
  const snapshot: StepSnapshot = {
    ...parseRigCatalog(xml),
    deformers: { version: 3, kind: 'deformer-tree',
      deformers: [{ id: 'head', kind: 'warp', bbox: [0, 0, 64, 64], parent: null }],
      parents: { [hair]: 'head' },
    },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: [
        { id: 'ParamAngleX', min: -30, max: 25, default: 0 },
        { id: 'ParamHairSway', min: -2, max: 6, default: 1 },
        { id: 'ParamHairLift', min: -2, max: 6, default: 0 },
      ],
      bindings: [
        { id: 'turn', mode: 'primary', source: 'motion', axes: [{ parameterId: 'ParamAngleX', keys: [0, 25] }],
          keyforms: { '0': 'rest', '1': 'turn' } },
        { id: 'sway', mode: 'blend', source: 'motion', axes: [{ parameterId: 'ParamHairSway', keys: [-2, 1, 3, 6] }],
          baseKeyIndex: 1, keyforms: { '0': 'left', '1': 'rest', '2': 'middle', '3': 'right' } },
        { id: 'lift', mode: 'blend', source: 'motion', axes: [{ parameterId: 'ParamHairLift', keys: [-2, 0, 3, 6] }],
          baseKeyIndex: 1, keyforms: { '0': 'left', '1': 'rest', '2': 'middle', '3': 'right' } },
      ],
    },
    forms: new Map([['motion', { version: 1, kind: 'form-group', id: 'motion',
      poses: { turn: { head: shift(4) }, left: { [hair]: shift(-3) }, middle: { [hair]: shift(2) }, right: { [hair]: shift(5) } },
    }]]),
    physics: {
      version: 2, kind: 'physics3', fps: 60,
      groups: [{
        id: 'fringe', normalization: {
          position: { minimum: -3, default: 0, maximum: 3 }, angle: { minimum: -20, default: 0, maximum: 20 },
        },
        inputs: [{ param: 'ParamAngleX', type: 'angle', weight: 60 }, { param: 'ParamAngleX', type: 'y', weight: 20 }],
        outputs: [{ param: 'ParamHairSway', vertexIndex: 1, type: 'angle', scale: 3, weight: 80 }],
        vertices: [
          { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
          { position: [0, 8], mobility: 0.8, delay: 1, acceleration: 0.7, radius: 8 },
        ],
      }],
    },
  };
  await mkdir(join(root, step), { recursive: true });
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#f8c3aa' } }).png().toBuffer();
  const document = join(root, step, 'character.kra');
  await writeFile(document, zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  await saveStepSnapshot(root, step, snapshot);
  const sources = await readCubismSources(root, {
    version: 1, from: 'part-layering', to: 'nine-axis', status: 'completed', standard: false, jobs: 1,
    createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'completed', updatedAt: '' } },
  });
  assert.equal(sources.document, document);
  assert.ok(sources.rig);
  const ir = await buildCubismIR(sources, 'hybrid', false);
  const hairMesh = ir.model.meshes.find(mesh => mesh.name === 'Hair')!;
  const maskMesh = ir.model.meshes.find(mesh => mesh.name === 'Group Mask')!;
  assert.equal(ir.model.offscreens[0].masks[0], maskMesh.id);
  const target = { bounds: [0, 0, 64, 64] as const, paintBounds: [0, 0, 64, 64] as const, hidden: false };
  // Use the material pass with known KRA bounds, independent of a local Krita install.
  const poses = prepareRigPoses(sources.rig, [], 'bake');
  ir.model.parameters = poses.parameters;
  ir.model.physics = poses.physics?.persistent;
  poses.bake(new Map([
    [hair, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: hairMesh, groupMask: false }],
    [mask, { ...target, bounds: [...target.bounds], paintBounds: [...target.paintBounds], mesh: maskMesh, groupMask: true, anchor: hair, hidden: true }],
  ]), true);
  const angleAxis = hairMesh.axes.findIndex(axis => axis.parameter === poses.parameters[0].id);
  const swayAxis = hairMesh.axes.findIndex(axis => axis.parameter === poses.parameters[1].id);
  assert.equal(poses.parameters[1].default_value, 1);
  assert.ok(swayAxis >= 0);
  const turned = (form: { keys: number[] }) => form.keys[angleAxis] === 25 && form.keys[swayAxis] === 1;
  const movedHair = hairMesh.forms.find(turned)!;
  const movedMask = maskMesh.forms.find(turned)!;
  assert.deepEqual(movedHair.positions[0], [-28, 32]);
  assert.deepEqual(movedMask.positions[0], movedHair.positions[0]);
  assert.deepEqual(hairMesh.morphs[0].keys, [-2, 0, 3, 6]);
  assert.equal(hairMesh.morphs[0].baseIndex, 1);
  assert.equal(poses.physics?.wire.PhysicsSettings[0].Input[1].Type, 'Y');
  for (const asset of ir.model.assets) asset.bytes = png.length;
  const textures = ir.model.assets.map(() => png);
  const request = { name: 'physics', model: ir.model, allowLoss: true };
  const cmo = await runCubismWasm({ ...request, format: 'cmo3', operation: 'encode' }, textures);
  assert.ok(cmo.diagnostics?.some(item => item.code === 'PHYSICS_Y'));
  const cmoRead = await runCubismWasm<{ physicsGroups: unknown; blendShapes: number }>(
    { operation: 'roundtrip', format: 'cmo3', name: '', allowLoss: false }, [cmo.bytes],
  );
  assert.deepEqual(cmoRead.physicsGroups, [{ id: 'fringe', inputs: 1, outputs: 1, vertices: 2 }]);
  assert.equal(cmoRead.blendShapes, 2);
  const moc = await runCubismWasm({ ...request, format: 'moc3', operation: 'encode' }, textures);
  assert.ok(moc.bytes.length);
});
