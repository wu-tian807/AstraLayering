import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import { headPhysicsStep, headRollStep } from '../../shared/nine-axis.ts';
import { lattice, type HeadDeformer, type HeadNineAxis } from '../../shared/nine-axis-model.js';
import type { PhysicsDocument, PhysicsGroup, PhysicsSwayPrimitive } from '../../shared/physics.js';
import { defaultKnowledgeDirectory, selectKnowledge } from '../../shared/knowledge.ts';
import { emptyHeadPhysics, finishHeadPhysics, headPhysicsFile, seedHeadPhysics } from '../head-physics.ts';

const strand = 'hair/strand', pendant = 'head_accessories/pendant';
const sway: PhysicsSwayPrimitive = { type: 'sway', partId: strand, anchor: [[20, 14], [30, 14]],
  direction: [0, 1], fixedRatio: .25, segments: 1, maxAngle: 18, outputX: 'swing', outputY: 'bounce/lift', verticalAmplitude: 2 };
const hair: PhysicsGroup = { id: 'hair', name: 'Hair', inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 },
  { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
  pendulum: [{ length: 12, delay: 1, mobility: .8, acceleration: 1 }],
  outputs: [{ id: 'swing', vertex: 1, scale: 1, weight: 1 }], primitives: [sway] };
const accessory: PhysicsGroup = { ...hair, id: 'accessory', name: 'Pendant',
  primitives: [{ type: 'rigid', partId: pendant, anchor: [54, 26], maxAngle: 15, outputX: 'swing', followShadows: false }] };
const bounce: PhysicsGroup = { ...hair, id: 'bounce', name: 'Bounce', gravity: [1, 0],
  inputs: [{ param: 'ParamAngleY', type: 'y', weight: 1, reflect: true }],
  outputs: [{ id: 'lift', vertex: 1, scale: 2, weight: 1 }], primitives: [] };
const physics: PhysicsDocument = { ...emptyHeadPhysics(), groups: [hair, accessory, bounce] };
const uuid = (index: number) => `11111111-1111-1111-1111-${String(index).padStart(12, '0')}`;

function part(id: string, level: HeadDeformer['level'], bounds: number[], index: number): HeadDeformer {
  const [x, y, w, h] = bounds;
  const node: HeadDeformer = { id, level, uuid: uuid(index), cols: 2, rows: 3, textureBounds: bounds,
    bbox: [x, y, x + w, y + h], keyforms: {} };
  const points = lattice(node);
  const flat = (dx: number, dy: number) => Array.from({ length: points.length / 2 }, (_, i) => [points[i * 2] + dx, points[i * 2 + 1] + dy]);
  node.keyforms = { '-30': flat(-3, 0), '0': flat(0, 0), 30: flat(3, 0) };
  node.keyformsY = { '-25': flat(0, 2), 25: flat(0, -2) };
  return node;
}

async function fixture(t: TestContext) {
  selectKnowledge(defaultKnowledgeDirectory);
  const root = await mkdtemp(join(tmpdir(), 'step13-')), task = join(root, 'case'), nine = join(task, 'nine-axis');
  t.after(() => rm(root, { recursive: true, force: true }));
  const upstream = join(nine, headRollStep), output = join(nine, headPhysicsStep);
  const source = 'shadow/step01_mask/character-shadowed.kra';
  const face = part('face/face_base', 'face', [14, 16, 54, 45], 3);
  const shadow = { ...part('hair/cast', 'hair', [22, 22, 17, 36], 4), clip: { by: [face.id] },
    shadow: { casters: [strand], receivers: [face.id], blendMode: 'multiply' as const } };
  const mask = { ...part('hair/mask', 'hair', [18, 12, 14, 50], 5), role: 'mask' as const };
  const neck = { ...part('neck', 'face', [34, 56, 15, 12], 6), material: 'transparent' as const, uuid: undefined };
  neck.keyforms = { 0: neck.keyforms['0'] };
  delete neck.keyformsY;
  const body = { ...part('body', 'face', [14, 56, 54, 20], 7), context: true };
  const parts = [body, neck, face, shadow, part(strand, 'hair', [20, 14, 10, 44], 1), part(pendant, 'accessory', [49, 26, 10, 20], 2), mask];
  const parameters = ([['ParamAngleX', 30], ['ParamAngleY', 25], ['ParamAngleZ', 15]] as const).map(([id, max]) => ({ id, min: -Number(max), max, keys: [-max, 0, max] }));
  const doc: HeadNineAxis = { version: 2, kind: 'head-nine-axis', levels: [{ id: 'accessory', includes: ['face', 'hair', 'accessory'] }],
    canvas: [100, 80], source: { document: source }, headRoll: { pivot: [42, 58], parts: parts.filter(part => part.id !== 'neck' && !part.context).map(part => part.id) }, deformers: [], parts, parameters };
  await mkdir(upstream, { recursive: true });
  const document = join(task, source);
  await mkdir(dirname(document), { recursive: true });
  const layers = [...parts.filter(p => p.uuid), { id: 'native projection', uuid: uuid(8) }].toReversed();
  const xml = `<DOC><IMAGE><layers>${layers.map(p => `<layer uuid="{${p.uuid}}" name="${p.id}" nodetype="paintlayer" compositeop="normal" visible="1" opacity="255"/>`).join('')}</layers></IMAGE></DOC>`;
  const paint = await sharp({ create: { width: 100, height: 80, channels: 4, background: '#ffeedd' } }).png().toBuffer();
  await writeFile(document, zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': paint }));
  await writeFile(join(dirname(document), 'shadows.json'), JSON.stringify({ shadows: [{ id: 'native', casterPartId: 'character:' + strand,
    casterLayerUuids: [uuid(1)], receiverPartIds: ['character:face/face_base'], receiverLayerUuids: [uuid(3)], shadowLayerUuid: uuid(8) }] }));
  await writeFile(join(upstream, 'deformers.json'), JSON.stringify(doc));
  return { task, upstream, output };
}

test('saved head physics completion checks source provenance and nonempty notes', async t => {
  const f = await fixture(t);
  await seedHeadPhysics(f.output, f.upstream, f.task);
  await writeFile(headPhysicsFile(f.output), JSON.stringify(physics));
  const notes = join(f.output, 'notes.md');
  await writeFile(notes, '  ');
  await assert.rejects(finishHeadPhysics(f.output, f.upstream, f.task), /notes\.md/);
  await writeFile(notes, 'done');
  await finishHeadPhysics(f.output, f.upstream, f.task);
  await writeFile(headPhysicsFile(f.output), JSON.stringify({ ...physics, fps: 30 }));
  await assert.rejects(finishHeadPhysics(f.output, f.upstream, f.task), /fps/);
  await writeFile(headPhysicsFile(f.output), JSON.stringify(physics));
  await writeFile(join(f.output, 'source.json'), '{}');
  await assert.rejects(finishHeadPhysics(f.output, f.upstream, f.task), /source\.json/);
});
