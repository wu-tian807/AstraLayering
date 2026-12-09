import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { test, type TestContext } from 'node:test';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { nineAxisArtifacts, headPhysicsStep, headRollStep } from '../../shared/nine-axis.ts';
import { lattice, rollEvaluatedPoints, type HeadDeformer, type HeadNineAxis } from '../../shared/nine-axis-model.js';
import type { PhysicsDocument, PhysicsGroup, PhysicsSwayPrimitive } from '../../shared/physics.js';
import { readStep } from '../../shared/step-chain.ts';
import { stepKnowledge, defaultKnowledgeDirectory, selectKnowledge } from '../../shared/knowledge.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { sections } from '../../workflow/sections.ts';
import { createEditHeadPhysicsTool, createViewHeadPhysicsTool } from '../head-physics-tool.ts';
import { emptyHeadPhysics, finishHeadPhysics, headPhysicsFile, seedHeadPhysics } from '../head-physics.ts';
import { KraMaterials } from '../kra-materials.ts';
import { runWorkflow } from '../run.ts';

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
const signal = new AbortController().signal;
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
  const natural = new KraMaterials(async (_kra, directory, rows) => Promise.all(rows.map(async row => {
    const bounds = row.bounds ?? [28, 28, 12, 17];
    await sharp({ create: { width: bounds[2], height: bounds[3], channels: 4,
      background: row.transparent ? '#00000000' : row.id === strand ? '#b54949' : row.id === pendant ? '#b69105' : row.raw ? '#776666' : '#ffeedd' } }).png().toFile(join(directory, row.texture));
    return { ...row, bounds };
  })));
  const resolve = (materials: KraMaterials, model = doc) => materials.resolve(task, upstream, { doc: model, textures: new Map() }, signal, 'studio');
  const options = { name: 'case', dir: root, step: headPhysicsStep };
  const markUpstream = () => writeFile(join(upstream, '.completed'), '');
  return { root, task, nine, upstream, output, doc, options, markUpstream, resolve, natural };
}

function info(result: Awaited<ReturnType<ReturnType<typeof createEditHeadPhysicsTool>['execute']>>) {
  const [item] = result.contentItems;
  assert.equal(item.type, 'inputText');
  return JSON.parse(item.text);
}

test('step13 binding inventory and group edits preserve existing files on validation failure', async t => {
  const f = await fixture(t), tool = createEditHeadPhysicsTool(f.task, f.output, f.doc);
  const edit = async (value: object) => info(await tool.execute(value, signal));
  const initial = await edit({ action: 'inspect' });
  assert.deepEqual(initial.document, emptyHeadPhysics());
  assert.equal(initial.headHeight, 45);
  assert.deepEqual(initial.parts.map((part: { partId: string }) => part.partId), ['face/face_base', strand, pendant]);
  assert.deepEqual(initial.parts[1].bbox, [20, 14, 30, 58]);
  assert.deepEqual(initial.parts[1].followShadows.map((layer: { id: string }) => layer.id), ['hair/cast', '__studio__/' + uuid(8)]);
  const replaced = await edit({ action: 'replace', document: physics });
  assert.deepEqual(replaced.groups[1].primitives, [{ type: 'rigid', partId: pendant, anchor: [54, 26], followShadows: [] }]);
  const updated = { ...hair, name: 'Adjusted' };
  await edit({ action: 'upsert_group', group: updated });
  await edit({ action: 'upsert_group', group: { ...bounce, id: 'extra' } });
  await edit({ action: 'remove_group', groupId: 'extra' });
  assert.deepEqual((await edit({ action: 'inspect' })).document.groups, [updated, accessory, bounce]);
  const saved = await readFile(headPhysicsFile(f.output));
  const invalid = [
    { ...hair, primitives: [{ ...sway, partId: 'body' }] },
    { ...hair, primitives: [{ ...sway, outputY: 'absent' }] },
    { ...hair, primitives: [{ ...sway, verticalAmplitude: 1000 }] },
  ];
  for (const [i, group] of invalid.entries()) {
    await assert.rejects(() => edit({ action: 'upsert_group', group }), [/不能绑定/, /无效/, /网格折叠/][i]);
    assert.deepEqual(await readFile(headPhysicsFile(f.output)), saved);
  }
});

test('step13 anchor overlays and 60 Hz motion contact sheets use the shared read-only material cache', async t => {
  const f = await fixture(t);
  const cache = new KraMaterials();
  await assert.rejects(f.resolve(cache), /原生预览材质/);
  const { headRoll: _roll, ...corners } = f.doc;
  await f.resolve(f.natural, corners);
  const tool = createEditHeadPhysicsTool(f.task, f.output, f.doc);
  await tool.execute({ action: 'replace', document: physics }, signal);
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  t.after(() => browser.close());
  const view = createViewHeadPhysicsTool(f.task, f.output, () => f.resolve(cache), browser);
  const render = async (value: object) => {
    const result = await view.execute({ crop: [0, 0, 100, 80], ...value }, signal);
    const details = info(result);
    const image = result.contentItems[1];
    assert.equal(image.type, 'inputImage');
    assert.deepEqual(Buffer.from(image.imageUrl.split(',')[1], 'base64'), await readFile(details.savedPath));
    return details;
  };
  const anchors = await render({ mode: 'anchors', z: 10, scale: 2 });
  const [guide, rigid] = anchors.anchors;
  assert.equal(guide.type, 'sway');
  assert.equal(guide.fixed.length, 4);
  assert.equal(guide.direction.length, 4);
  assert.deepEqual(rigid.points, [...rollEvaluatedPoints(f.doc, f.doc.parts.find(p => p.id === pendant)!, new Float32Array([54, 26]), 10)]);
  const metadata = await sharp(anchors.savedPath).metadata();
  assert.deepEqual([metadata.width, metadata.height], [200, 160]);
  const { data, info: img } = await sharp(anchors.savedPath).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const index = 3 * (Math.round(guide.points[1] * 2) * img.width + Math.round(guide.points[0] * 2));
  assert.deepEqual([...data.subarray(index, index + 3)], [38, 36, 43]);
  assert.deepEqual((await render({ mode: 'anchors', groups: ['accessory'], partIds: [pendant] })).anchors.map((p: { partId: string }) => p.partId), [pendant]);
  for (const [axis, amp, channel] of [['x', 25, 'hair'], ['y', 20, 'bounce'], ['z', 15, 'hair']] as const) {
    const result = await render({ mode: 'motion', frames: 4, path: [
      { x: 0, y: 0, z: 0 }, { [axis]: -amp, durationMs: 250 }, { [axis]: amp, durationMs: 400 },
    ] });
    assert.equal(result.fps, 60);
    assert.equal(result.headHeight, 45);
    assert.equal(result.frames.length, 4);
    assert.ok(result.frames[0][axis] < 0 && result.frames[3][axis] === amp);
    assert.ok(Object.values(result.maxOutputPercent.find((g: {id: string}) => g.id === channel).outputs).some(n => Number(n) > 0));
    const png = result.savedPath;
    const { width, height } = await sharp(png).metadata();
    assert.deepEqual([width, height], [200, 216]);
    const pixels = (left: number, top: number) => sharp(png).extract({ left, top, width: 100, height: 80 }).raw().toBuffer();
    assert.notDeepEqual(await pixels(0, 28), await pixels(100, 136));
  }
  const rollSettled = await render({ mode: 'motion', frames: 2, path: [{ z: 0 }, { z: 15, durationMs: 250 }, { z: 15, durationMs: 4000 }] });
  assert.equal(rollSettled.frames[1].z, 15);
  assert.ok(rollSettled.frames[1].settled);
  const settledGroup = rollSettled.frames[1].groups.find((g: {id: string}) => g.id === 'hair');
  assert.equal(settledGroup.primitives[0].partId, strand);
  assert.ok(settledGroup.primitives[0].angles[0] < 0);
  const seq = await render({ mode: 'motion', path: [{ x: 0, y: 0 }, { x: 25, y: -15, durationMs: 250 }, { x: 25, y: -15, durationMs: 500 }], frames: 6 });
  assert.equal(seq.frames.length, 6);
  assert.equal(seq.frames[5].x, 25);
  assert.equal(seq.frames[5].y, -15);
  const seqMeta = await sharp(seq.savedPath).metadata();
  assert.deepEqual([seqMeta.width, seqMeta.height], [300, 216]);
});

test('step13 dispatch uses its tools and prompt inputs, checks upstream and supports continue, resume and retry', async t => {
  const f = await fixture(t), progress: string[] = [], sessions: (string | undefined)[] = [], drafts: number[] = [];
  const selection = { name: f.options.name, dir: f.options.dir, selection: { fromStep: headPhysicsStep, toStep: headPhysicsStep } };
  const recoveryOptions = { ...f.options, standalone: true, size: '1K' as const, krita: join(f.root, 'unavailable-krita.exe') };
  const deps = { environment: loadWorkflowEnvironment({}), prepareFFmpeg: async () => assert.fail('step13 does not need FFmpeg'),
    resolveInput: async () => assert.fail('step13 consumes no video or turn input'),
    physicsAgents: {
      async run() { assert.fail('the step requires its own saved session'); },
      createSession(threadId?: string) {
        sessions.push(threadId);
        return { async run(task: AgentTask) {
          assert.equal(task.step, 'nine_axis_head_physics');
          assert.deepEqual(task.tools?.map(tool => tool.name), ['view_bitmap', 'edit_head_physics', 'view_head_physics']);
          const edit = task.tools![1];
          drafts.push(info(await edit.execute({ action: 'inspect' }, signal)).document.groups.length);
          await edit.execute({ action: 'replace', document: physics }, signal);
          const thread = 'physics-' + sessions.length;
          if (sessions.length < 4) throw Object.assign(Error('interrupted for test'), { threadId: thread });
          await writeFile(join(f.output, 'notes.md'), 'anchor and motion checks');
          return { text: '{"error":null}', images: [], threadId: thread, harness: 'codex' as const };
        }, async close() {} };
      },
    },
  };

  const prompt = stepKnowledge('nine-axis', headPhysicsStep).render('main', {}, { taskRoot: f.task }).trim();
  const inputs = [nineAxisArtifacts.headRollDeformers, 'part-layering/groups.json', 'shadow/step01_mask/shadows.json',
    nineAxisArtifacts.headPhysics, nineAxisArtifacts.headPhysicsNotes];
  for (const path of inputs) assert.ok(prompt.includes(normalize(join(f.task, path))));
  await runWorkflow({ ...selection, dryRun: true, progress: message => progress.push(message) }, deps);
  assert.equal(progress[0], '预览：' + prompt);
  assert.equal((await readStep(f.output)).status, 'absent');
  assert.deepEqual(sessions, []);
  await assert.rejects(runWorkflow(selection, deps), new RegExp(headRollStep));
  assert.deepEqual(sessions, []);

  await f.markUpstream();
  await sections['nine-axis'].checkRecovery(recoveryOptions, 'continue');
  await assert.rejects(runWorkflow(selection, deps), /interrupted for test/);
  assert.equal((await readStep(f.output)).status, 'running');
  const action = (action: 'continue' | 'resume' | 'retry') => applyStepAction({ ...f.options, section: 'nine-axis', action });
  assert.equal((await readStepSession(f.nine, headPhysicsStep))?.threadId, 'physics-1');
  await action('continue');
  await assert.rejects(runWorkflow(f.options, deps), /interrupted for test/);
  await action('resume');
  assert.equal(await readStepSession(f.nine, headPhysicsStep), undefined);
  await assert.rejects(runWorkflow(selection, deps), /interrupted for test/);
  await action('retry');
  await assert.rejects(readFile(headPhysicsFile(f.output)), { code: 'ENOENT' });
  await runWorkflow(f.options, deps);
  assert.deepEqual(sessions, [undefined, 'physics-1', undefined, undefined]);
  assert.deepEqual(drafts, [0, 3, 3, 0]);
  assert.equal((await readStep(f.output)).status, 'completed');
  assert.equal((await readStep(f.upstream)).status, 'completed');
  await applyStepAction({ ...f.options, step: headRollStep, section: 'nine-axis', action: 'retry' });
  assert.equal((await readStep(f.output)).status, 'absent');
  assert.equal(await readStepSession(f.nine, headPhysicsStep), undefined);
});

test('step13 completion checks source provenance and nonempty notes', async t => {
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

test('step13 tools support jelly primitives and built-in vertical spring motion telemetry', async t => {
  const f = await fixture(t);
  const cache = new KraMaterials();
  const { headRoll: _roll, ...corners } = f.doc;
  await f.resolve(f.natural, corners);
  const jellyDoc: PhysicsDocument = {
    ...emptyHeadPhysics(),
    groups: [{
      id: 'bow', name: 'Bow',
      inputs: [
        { param: 'ParamAngleX', type: 'x', weight: 1, scale: 3 },
        { param: 'ParamAngleY', type: 'y', weight: .7 },
        { param: 'ParamAngleZ', type: 'angle', weight: .15 },
      ],
      pendulum: [{ length: 6, mobility: .88, delay: .75, acceleration: 1.3 }],
      outputs: [],
      primitives: [{
        type: 'jelly', partId: pendant, anchor: [54, 36], fixedRatio: .2,
        maxAngle: 12, squash: .12, verticalAmplitude: 4, followShadows: false,
      }],
    }],
  };
  const edit = createEditHeadPhysicsTool(f.task, f.output, f.doc);
  const saved = info(await edit.execute({ action: 'replace', document: jellyDoc }, signal));
  assert.equal(saved.groups[0].primitives[0].type, 'jelly');
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  t.after(() => browser.close());
  const view = createViewHeadPhysicsTool(f.task, f.output, () => f.resolve(cache), browser);
  const anchors = info(await view.execute({ mode: 'anchors', crop: [0, 0, 100, 80], z: 10 }, signal));
  assert.equal(anchors.anchors[0].type, 'jelly');
  assert.ok(anchors.anchors[0].radius > 5 && anchors.anchors[0].fixedRadius > 1);
  const pitch = info(await view.execute({ mode: 'motion', crop: [0, 0, 100, 80], frames: 4,
    path: [{ y: 0 }, { y: -20, durationMs: 250 }, { y: 0, durationMs: 250 }] }, signal));
  const prims = pitch.frames.map((frame: { groups: { primitives: { lift: number; squash: number }[] }[] }) => frame.groups[0].primitives[0]);
  assert.ok(Math.max(...prims.map((p: { lift: number }) => Math.abs(p.lift))) > 0.5, 'expected active pitch lift > 0.5 px');
  assert.ok(Math.max(...prims.map((p: { squash: number }) => Math.abs(p.squash))) > 0.01, 'expected active pitch jelly squash > 0.01');
  const settled = info(await view.execute({ mode: 'motion', crop: [0, 0, 100, 80], frames: 2,
    path: [{ y: 0 }, { y: -20, durationMs: 250 }, { y: 0, durationMs: 250 }, { y: 0, durationMs: 4000 }, { y: 0, durationMs: 3000 }] }, signal));
  assert.equal(settled.frames.at(-1).settled, true);
  assert.equal(settled.frames.at(-1).groups[0].primitives[0].squash, 0);
});
