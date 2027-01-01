import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { chromium } from 'playwright';
import sharp from 'sharp';
import {
createEditParameterTool, createEditMotionTool, createEditExpressionTool, createEditVTubeTool, createEditDeformerTool, createEditFormTool, createFitFormTool, createInspectParametersTool, createInspectPhysicsTool, createInspectRigTool, createInspectVTubeTool, createViewRigTool,
type RigToolContext
} from '../tools/rig.ts';
import { prepareRigPoses, type BakeTarget } from '../../cubism-export/rig-poses.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { finishBodyPose, seedBodyPose } from '../../body-nine-axis/body-poses.ts';
import { stepKnowledge } from '../knowledge.ts';
import { headHairStep, headJawStep } from '../nine-axis.ts';
import { bodyTurnStep, bodyVerticalStep, bodyTiltStep, bodyXposStep, bodyZposStep } from '../body-nine-axis.ts';
import { fixtureTracking } from './tracking-fixture.ts';
import { readRig } from '../tools/rig-context.ts';
import { createPhysicsRuntime } from '../deformer/physics.js';
import { createPositionMovementMapper, applyPositionMovementRect } from '../deformer/vtube.js';
import { createEditPhysicsTool } from '../tools/edit_physics/index.ts';
import { ensureFFmpeg } from '../ffmpeg.ts';
import { createVideoViewTool } from '../tools/video_view/index.ts';
import { planPreview, fps } from '../tools/view_rig/motion.ts';
import { outputMeter, summarizePhysics } from '../tools/view_rig/observations.ts';
import { authorPhysics } from './physics-fixture.ts';
import { type PhysicsContext as RigPhysicsContext } from '../tools/edit_physics/author.ts';
import { defineSnapshotChain, openSnapshotStage, snapshotFiles } from '../deformer/snapshot-chain.ts';
import { fitFormToTraces } from '../deformer/fit.js';
import { loadRigMaterials } from '../deformer/materials.ts';
import { loadStepSnapshot, saveStepSnapshot, stepFormFiles } from '../deformer/snapshot.js';
import { createFormGroup, resolveGroup, rigGeometry, updateParameterRange } from '../deformer/mutate.js';
import { createPaintEvaluator, evaluateRig } from '../deformer/evaluate.js';
import { createShadowVisibility } from '../deformer/shadow-visibility.js';
import { paintBounds, previewFraming } from '../deformer/preview-frame.js';
import { buildRestLattice } from '../deformer/uv-grid.js';
import { traceInput } from '../tools/fit_form/trace.ts';
import { ToolCatalog, toolsDirectory } from '../harness/tool-config.ts';
import type { FunctionTool } from '../harness/function-tools.ts';
import type { Bbox, KeyformGrid, StepSnapshot, Vec2 } from '../deformer/types.js';
type PhysicsContext = RigPhysicsContext & { angleRange: number };

const signal = new AbortController().signal;

async function call(tool: FunctionTool, args: object) {
  const result = await tool.execute(args, signal);
  if (!result.success) assert.fail(JSON.stringify(result.contentItems[0]).slice(0, 240));
  if (tool.name === 'view_rig' && (args as { frames: { time?: number }[] }).frames[0].time === undefined) {
    const attachment = result.contentItems[1];
    assert.ok(attachment.type === 'inputImage' && attachment.imageUrl.startsWith('data:image/png;base64,'));
  } else assert.equal(result.contentItems.length, 1);
  const item = result.contentItems[0];
  assert.equal(item.type, 'inputText');
  return JSON.parse(item.text);
}

const boxes: Record<string, Bbox> = {
  left: [24, 24, 48, 48], right: [80, 24, 104, 48], mask: [30, 30, 39, 39], body: [24, 80, 100, 116],
  changed: [75, 18, 107, 44],
};
const colors: Record<string, string> = { left: '#f42540', right: '#10db65', mask: '#ffffff', body: '#504cff', changed: '#10db65' };

async function writeKra(path: string, right = 'right') {
  const layer = (id: string, visible = true) =>
    `<layer uuid="{${id}}" name="${id}" nodetype="paintlayer" x="${boxes[id][0]}" y="${boxes[id][1]}" visible="${Number(visible)}"/>`;
  const xml = `<DOC><IMAGE width="128" height="128"><layers><layer uuid="{face}" name="face" nodetype="grouplayer" passthrough="1">
    <layers><layer uuid="{eyes}" name="eyes" nodetype="grouplayer"><layers>${layer('mask', false)}${layer(right)}${layer('left')}</layers></layer></layers>
    </layer>${layer('body')}</layers></IMAGE></DOC>`;
  await writeFile(path, zipSync({ 'maindoc.xml': strToU8(xml) }));
}

async function fixture(t: TestContext) {
  const taskRoot = await realpath(await mkdtemp(join(tmpdir(), 'cubism-tools-')));
  t.after(() => rm(taskRoot, { recursive: true, force: true }));
  const stepDir = '.', step = join(taskRoot, stepDir);
  await mkdir(step, { recursive: true });
  const kra = join(step, 'character.kra');
  await writeKra(kra);
  const exports: string[][] = [];
  const context: RigToolContext = {
    taskRoot, stepDir,
    async exporter(_path, cache, layers) {
      const ids = layers.filter(layer => layer.nodeType === 'paintlayer').map(layer => layer.uuid);
      exports.push(ids);
      return Promise.all(ids.map(async uuid => {
        const bbox = boxes[uuid], [x0, y0, x1, y1] = bbox;
        const file = join(cache, uuid + '.png');
        await sharp({ create: { width: x1 - x0, height: y1 - y0, channels: 4, background: colors[uuid] } }).png().toFile(file);
        return { uuid, file, bbox };
      }));
    },
  };
  return { taskRoot, step, kra, context, exports };
}

async function readSnapshot(context: RigToolContext) {
  const { layers, canvas } = await loadRigMaterials(context.taskRoot, context.stepDir, context);
  return loadStepSnapshot(context.taskRoot, context.stepDir, layers, { canvas, includeLocalForms: true, allowEmpty: true });
}

const pose = 'middle', source = 'head-xy';
const x = { ParamAngleX: 15, ParamAngleY: 0 };
const axis = (parameterId: string, keys: number[]) => ({ parameterId, keys, interpolation: 'linear' as const, outOfRange: 'clamp' as const });
const param = (id: string) => ({ id, min: -30, default: 0, max: 30 });

test('parameter registry is visible before use and custom IDs require explicit creation in order', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context);
  const first = await call(inspect, {});
  assert.ok(first.standard.head.includes('ParamAngleY'));
  assert.equal(first.head, undefined);
  assert.deepEqual((await call(inspect, { include: ['parameters'] })).standard, first.standard);
  assert.deepEqual((await readSnapshot(context)).parameters.parameters, []);
  assert.equal(first.suggestions, undefined);
  assert.equal(first.vtube, undefined);
  const custom = 'ParamFringe', create = { op: 'create_parameter', parameter: { ...param(custom), description: 'fringe offset' } };
  const bind = (id: string) => ({ op: 'set_grid', targetIds: [id === custom ? 'right' : 'left'], grid: { source,
    axes: [axis(id, [-10, 0, 10])], keyforms: { 0: id + 'Left', 1: 'rest', 2: id + 'Right' } } });
  const rejected = async (revision: string, ...operations: object[]) => {
    const result = await edit.execute({ revision, operations }, signal);
    assert.equal(result.success, false);
    assert.equal((await readRig(context)).revision, revision);
  };
  await rejected(first.revision, { op: 'set_parameter', parameter: param(custom) });
  await rejected(first.revision, { op: 'create_parameter', parameter: param('ParamAngleX') });
  await rejected(first.revision, bind(custom), create);
  await rejected(first.revision, create, bind('ParamTypo'));
  const saved = await call(edit, { revision: first.revision, operations: [
    bind('ParamAngleY'), create, bind(custom), { op: 'set_parameter', parameter: { ...param(custom), max: 45 } },
  ] });
  await rejected(saved.revision, create);
  const again = await call(await createInspectParametersTool(context), {});
  assert.deepEqual(again.standard, first.standard);
  assert.deepEqual(again.head.map((p: { id: string }) => p.id), ['ParamAngleY']);
  assert.deepEqual(again.other[0].range, [-30, 45]);
  assert.equal(again.other[0].description, 'fringe offset');
  assert.deepEqual(again.other[0].keys, [-10, 0, 10]);
  assert.equal((await readSnapshot(context)).parameters.parameters.length, 2);
  const restricted = await createEditParameterTool({ ...context, assertEdit() { throw Error('locked'); } });
  assert.equal((await restricted.execute({ revision: saved.revision, operations: [
    { op: 'create_parameter', parameter: param('ParamOther') },
  ] }, signal)).success, false);
  assert.equal((await readRig(context)).revision, saved.revision);
});

test('an existing unversioned or unknown parameter table never registers either editing API', async t => {
  const { context, step } = await fixture(t);
  for (const table of [{ bindings: [] }, { version: 3, objects: {} }]) {
    await writeFile(join(step, 'parameters.json'), JSON.stringify(table));
    for (const make of [createEditFormTool, createEditParameterTool, createInspectParametersTool]) {
      await assert.rejects(make(context), /parameters\.json/);
    }
  }
});

test('hair, jaw and body register the project-specific edit vocabulary and v1 round-trips its own weighted keys', async t => {
  const next = await fixture(t), old = await legacyFixture(t);
  const v2 = await createEditParameterTool(next.context), v1 = await createEditParameterTool(old.context);
  for (const [section, id] of [['nine-axis', headHairStep], ['nine-axis', headJawStep], ['body-nine-axis', bodyVerticalStep]]) {
    const step = stepKnowledge(section, id);
    for (const editor of [v2, v1]) {
      const context = editor === v1 ? old.context : next.context;
      const form = await createEditFormTool(context), inspect = await createInspectParametersTool(context);
      const registered = step.tools('main', step.toolNames('main').map(name =>
        [editor, form, inspect].find(tool => tool.name === name) ?? { ...form, name }));
      const formInputs = registered.find(t => t.name === form.name)!.inputSchema.properties as object;
      assert.equal('bindingId' in formInputs, false);
      const defs = form.inputSchema.$defs as { resample: { properties: object } };
      assert.equal('scope' in defs.resample.properties, editor === v2);
      for (const tool of [editor, inspect]) {
        assert.equal(registered.find(t => t.name === tool.name)!.descriptionFile, editor === v1 ? 'description.v1.md' : undefined);
      }
      const schema = registered.find(t => t.name === editor.name)!.inputSchema as {
        properties: { operations: { items: { oneOf: { properties: Record<string, { const?: string; properties?: object }> }[] } } };
      };
      const ops = new Map(schema.properties.operations.items.oneOf.map(o => [o.properties.op.const, o.properties]));
      assert.equal(ops.has('set_binding'), editor === v1);
      assert.equal(ops.has('set_grid'), editor === v2);
      assert.equal(ops.has('set_blend_shape'), editor === v2);
      if (editor === v2) {
        assert.ok(ops.get('set_grid')!.targetIds && ops.get('set_blend_shape')!.targetIds);
        assert.ok(!ops.has('remove_binding'));
        assert.deepEqual(Object.keys(ops.get('set_grid')!.grid.properties!).sort(), ['axes', 'keyforms', 'source']);
        assert.deepEqual(Object.keys(ops.get('set_blend_shape')!.blendShape.properties!).sort(),
          ['constraints', 'deltas', 'parameterId', 'source']);
      }
    }
  }
  const id = 'ParamBodyAngleY', x = 'ParamBodyAngleX';
  const driver = { id, min: -10, default: 3, max: 10 };
  const binding = { id: 'body-y', source, mode: 'blend', axes: [axis(id, [-10, 3, 10])], baseKeyIndex: 1,
    keyforms: { 0: 'down', 1: 'rest', 2: 'up' }, constraints: [{ parameterId: x, keys: [-10, 0, 10], weights: [1, 0, 0] }] };
  const operations = [{ op: 'set_parameter', parameter: driver }, { op: 'set_binding', binding }];
  const saved = await call(v1, { revision: (await readRig(old.context)).revision, operations });
  const resumed = await createEditParameterTool(old.context);
  await call(resumed, { revision: saved.revision, operations: [{ op: 'move_key', id: binding.id, parameterId: id, value: 10, to: 9 }] });
  const raw = JSON.parse(await readFile(join(old.step, 'parameters.json'), 'utf8'));
  assert.equal(raw.version, 1);
  assert.equal(raw.grids, undefined);
  assert.equal(raw.parameters[0].kind, undefined);
  assert.deepEqual(raw.bindings[0], { ...binding, axes: [axis(id, [-10, 3, 9])] });
  const revision = (await readRig(next.context)).revision;
  assert.equal((await v2.execute({ revision, operations }, signal)).success, false);
  assert.equal((await readRig(next.context)).revision, revision);
  assert.equal((await resumed.execute({ revision: (await readRig(old.context)).revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: { source, axes: binding.axes, keyforms: binding.keyforms } },
  ] }, signal)).success, false);
});

test('v2 discloses implicit definitions and draft poses and never destroys a shape on reassignment', async t => {
  const { context, taskRoot, step } = await fixture(t);
  const edit = await createEditParameterTool(context);
  const revision = (await readRig(context)).revision;
  const grid = { source, axes: [axis('ParamBodyAngleY', [-10, 0, 10])], keyforms: { 0: 'down', 1: 'rest', 2: 'up' } };
  const args = { revision, operations: [{ op: 'set_grid', targetIds: ['left'], grid }] };
  const preview = await call(edit, { ...args, dryRun: true });
  assert.equal((await readRig(context)).revision, revision);
  const made = await call(edit, args);
  assert.deepEqual(made.addedParameters, preview.addedParameters);
  assert.equal(made.addedParameters[0].kind, 'ordinary');
  assert.deepEqual(made.poseChanges, preview.poseChanges);
  assert.deepEqual(made.poseChanges, [{ source, created: ['down', 'up'], removed: [] }]);
  const draft = await readSnapshot(context);
  assert.equal(draft.parameters.version, 2);
  assert.ok(draft.parameters.objects.left.grid);
  assert.equal(finishBodyPose(draft, bodyVerticalStep), draft);
  const drawn = await call(await createEditFormTool(context), { revision: made.revision, source, pose: 'up',
    operations: [{ op: 'transform', targetId: 'left', translate: [3, 1] }] });
  const pathAlias = await call(edit, { revision: drawn.revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: { ...grid, source: 'forms/' + source + '.json' } },
  ] });
  assert.equal(pathAlias.poseChanges, undefined);
  const reassigned = await call(edit, { revision: pathAlias.revision, operations: [
    { op: 'remove_grid', targetIds: ['left'] }, { op: 'set_grid', targetIds: ['left'], grid },
  ] });
  assert.equal(reassigned.poseChanges, undefined);
  assert.deepEqual(rigGeometry(await readSnapshot(context), { ParamBodyAngleY: 10 }).point('left', [32, 32]), [35, 33]);
  assert.deepEqual(await stepFormFiles(taskRoot, '.'), ['forms/' + source + '.json']);
  await call(edit, { revision: reassigned.revision, operations: [{ op: 'remove_grid', targetIds: ['left'] }] });
  assert.ok((await readSnapshot(context)).forms.get(source)?.poses.up.left);
  assert.deepEqual(await stepFormFiles(taskRoot, '.'), []);
  assert.deepEqual(JSON.parse(await readFile(join(step, 'parameters.json'), 'utf8')).objects, {});
});

test('v2 shared poses keep drafts out of preview and export, and edits affect only the selected keys', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context);
  const sculpt = await createEditFormTool(context);
  const x = 'ParamAngleX', y = 'ParamAngleY';
  const left = { source, axes: [axis(x, [-10, 0, 10])], keyforms: { 0: 'off', 1: 'rest', 2: 'on' } };
  const bound = await call(edit, { revision: (await readRig(context)).revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: left },
  ] });
  const move = (targetId: string, dx: number) => ({ op: 'transform', targetId, translate: [dx, 0] });
  const draft = await call(sculpt, { revision: bound.revision, source, poses: [
    { pose: 'on', operations: [move('left', 3), move('right', 7)] },
    { pose: 'off', operations: [move('left', -1)] },
  ] });
  const detail = await call(inspect, { targetIds: ['right'] });
  assert.deepEqual(detail.objects, {});
  assert.deepEqual(detail.parameters, []);
  assert.deepEqual(detail.forms[0].authored.on, ['right']);
  assert.deepEqual((await call(inspect, { parameterIds: [x] })).objects, { left: { grid: left } });
  const snapshot = await readSnapshot(context);
  const geometry = rigGeometry(snapshot, { [x]: 10 });
  const frame = evaluateRig(snapshot, { [x]: 10 });
  const exportPlan = prepareRigPoses(snapshot, [], 'hybrid');
  for (const [id, dx] of [['left', 3], ['right', 0]] as const) {
    const [x0, y0] = boxes[id];
    assert.deepEqual(geometry.point(id, [x0, y0]), [x0 + dx, y0]);
    assert.equal(frame.drawables.find(d => d.id === id)!.positions[0], x0 + dx);
    const mesh = { name: id, axes: [], forms: [], morphs: [] } as unknown as BakeTarget['mesh'];
    exportPlan.bake(new Map([[id, { mesh, bounds: [x0, y0, 24, 24], paintBounds: [x0, y0, 24, 24],
      hidden: false, groupMask: false }]]), true);
    assert.equal(mesh.axes.length, id === 'left' ? 1 : 0);
    assert.deepEqual(mesh.morphs, []);
  }
  const both = await call(edit, { revision: draft.revision, operations: [
    { op: 'set_grid', targetIds: ['right'], grid: { source, axes: [axis(y, [0, 10])], keyforms: { 0: 'rest', 1: 'on' } } },
  ] });
  const batch = { revision: both.revision, source, params: { [x]: 10, [y]: 10 }, operations: [move('left', 1), move('right', 2)] };
  await assert.rejects(sculpt.execute({ ...batch, params: { [x]: 10, [y]: 5 } }, signal), /ParamAngleY/);
  await assert.rejects(sculpt.execute({ ...batch, bindingId: 'old' }, signal));
  assert.equal((await readRig(context)).revision, both.revision);
  const corrected = await call(sculpt, batch);
  assert.deepEqual(corrected.nodes.map((n: {slot: string}) => n.slot), ['2', '1']);
  const pose = rigGeometry(await readSnapshot(context), batch.params);
  assert.deepEqual(pose.point('left', [32, 32]), [36, 32]);
  assert.deepEqual(pose.point('right', [88, 32]), [97, 32]);
  await call(edit, { revision: corrected.revision, operations: [
    { op: 'remove_key', targetIds: ['left'], parameterId: x, value: 10 },
    { op: 'remove_grid', targetIds: ['left'] },
  ] });
  const { poses } = resolveGroup((await readSnapshot(context)).forms, source);
  assert.deepEqual(Object.keys(poses.on), ['right']);
  assert.ok(poses.off.left);
});

test('v2 body X to Y isolates one target, synthesizes all off-axis keys and protects hand edits across reloads', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context), sculpt = await createEditFormTool(context);
  const first = await call(inspect, {});
  assert.equal(first.parameterVersion, 2);
  const x = 'ParamBodyAngleX', y = 'ParamBodyAngleY';
  const base = await call(edit, { revision: first.revision, operations: [
    { op: 'set_parameter', parameter: { id: y, min: -10, max: 10, default: 3 } },
    { op: 'set_grid', targetIds: ['left', 'right'], grid: { source, axes: [axis(x, [-10, -4, 0, 10])],
      keyforms: { 0: 'left', 1: 'slight', 2: 'rest', 3: 'right' } } },
  ] });
  const transform = (id: string, dx: number, dy: number) => ({ op: 'transform', targetId: id, translate: [dx, dy] });
  const turn = await call(sculpt, { revision: base.revision, source, poses: ['left', 'slight', 'right'].map((pose, i) =>
    ({ pose, operations: [transform('left', [-6, -2, 5][i], 0), transform('right', 1, 0)] })) });
  const operations = [{ op: 'expand_axis', axis: axis(y, [-10, 3, 10]), targetIds: ['left'] }];
  const estimate = await call(edit, { revision: turn.revision, operations, dryRun: true });
  assert.equal(estimate.revision, turn.revision);
  const before = (await readSnapshot(context)).parameters;
  assert.equal(before.version, 2);
  assert.deepEqual(before.objects.left.grid, before.objects.right.grid);
  assert.equal(before.objects.left.grid!.axes.length, 1);
  assert.equal(estimate.costs.find((r: {targetId: string}) => r.targetId === 'left').direct.keyforms, 12);
  assert.equal(estimate.costs.length, 1);
  const expanded = await call(edit, { revision: turn.revision, operations });
  const after = (await readSnapshot(context)).parameters;
  assert.equal(after.version, 2);
  assert.deepEqual(after.objects.right, before.objects.right);
  assert.equal(after.objects.left.grid!.axes.length, 2);
  const read = async () => {
    const snapshot = await readSnapshot(context);
    return (u: number, v: number, id = 'left') =>
      rigGeometry(snapshot, { [x]: u, [y]: v }).point(id, id === 'left' ? [32, 32] : [88, 32]);
  };
  const initial = await read();
  assert.deepEqual(initial(-10, 10), [26, 32]);
  assert.deepEqual(initial(-10, 10, 'right'), [89, 32]);
  const draw = (revision: string, u: number, v: number, dx: number, dy: number) =>
    call(sculpt, { revision, source, params: { [x]: u, [y]: v }, operations: [transform('left', dx, dy)] });
  const down = await draw(expanded.revision, 0, -10, 0, 3);
  const up = await draw(down.revision, 0, 10, 0, -4);
  assert.deepEqual(up.cornerCoverage, [{ targetId: 'left', offAxis: 6, rest: 0, reused: 6, empty: 0 }]);
  const synth = { op: 'synthesize_corners', targetIds: ['left'] };
  const filled = await call(edit, { revision: up.revision, operations: [synth] });
  assert.equal(filled.synthesized[0].slots.length, 6);
  assert.equal(filled.cornerCoverage[0].reused, 0);
  assert.deepEqual((await call(inspect, { parameterIds: [y] })).cornerCoverage, filled.cornerCoverage);
  const combined = await read();
  assert.deepEqual(combined(-10, 10), [26, 28]);
  assert.deepEqual(combined(-10, 6.5), [26, 30]);
  assert.deepEqual(combined(-4, -10), [30, 35]);
  const corrected = await draw(filled.revision, -10, 10, -2, -1);
  assert.equal(corrected.nodes[0].targetId, 'left');
  assert.equal(corrected.nodes[0].slot, '0,2');
  assert.equal(corrected.nodes[0].previousPose, corrected.nodes[0].pose);
  const saved = await call(edit, { revision: corrected.revision, operations: [
    synth, { op: 'insert_key', targetIds: ['left'], parameterId: y, value: 6.5 },
  ] });
  assert.deepEqual(saved.synthesized[0].slots, []);
  const final = await read();
  assert.deepEqual(final(-10, 10), [24, 27]);
  assert.deepEqual(final(-10, 3), [26, 32]);
  assert.deepEqual(final(0, 10), [32, 28]);
  assert.deepEqual(final(10, 10), [37, 28]);
  const single = await call(edit, { revision: saved.revision, operations: [{ ...synth, overwriteSlots: ['0,3'] }] });
  assert.deepEqual(single.synthesized[0].slots, ['0,3']);
  assert.deepEqual((await read())(-10, 10), [26, 28]);
  const failed = await edit.execute({ revision: single.revision, operations: [
    { ...synth, overwriteSlots: ['0,1'] },
  ] }, signal);
  assert.equal(failed.success, false);
  assert.equal((await call(inspect, {})).revision, single.revision);
});

test('v2 compressed head diagonals report their own cells, roll back and accept a correction in the same edit', async t => {
  const { context } = await fixture(t);
  const edit = await createEditParameterTool(context), sculpt = await createEditFormTool(context);
  const inspect = await createInspectParametersTool(context);
  const x = 'ParamAngleX', y = 'ParamAngleY', keys = [-10, 0, 10];
  const base = await call(edit, { revision: (await call(inspect, {})).revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: { source, axes: [axis(x, keys), axis(y, keys)],
      keyforms: { '0,0': 'ld', '1,0': 'down', '2,0': 'rd', '0,1': 'left', '1,1': 'rest',
        '2,1': 'right', '0,2': 'lu', '1,2': 'up', '2,2': 'ru' } } },
  ] });
  const scale = (sx: number) => ({ op: 'transform', targetId: 'left', origin: [24, 24], scale: [sx, 1] });
  const axes = await call(sculpt, { revision: base.revision, source,
    poses: ['left', 'right', 'up', 'down'].map(pose => ({ pose, operations: [scale(pose === 'right' ? 1 : .6)] })) });
  const operations = [{ op: 'synthesize_corners', targetIds: ['left'] }];
  const result = await edit.execute({ revision: axes.revision, operations }, signal);
  assert.equal(result.success, false);
  const item = result.contentItems[0];
  assert.equal(item.type, 'inputText');
  const { error } = JSON.parse(item.text);
  assert.match(error, /left\[0,0\].*row \d+, col \d+/);
  assert.match(error, /left\[0,2\].*0\.2000/);
  const unchanged = await call(inspect, { parameterIds: [x] });
  assert.equal(unchanged.revision, axes.revision);
  assert.equal(unchanged.cornerCoverage[0].empty, 4);
  let revision = axes.revision;
  for (const v of [-10, 10]) {
    const combined = await call(sculpt, { revision, source, params: { [x]: -10, [y]: v },
      operations: [{ op: 'apply_deformation', sourcePose: 'left' },
        { op: 'apply_deformation', sourcePose: v < 0 ? 'down' : 'up' }, scale(2)] });
    revision = combined.revision;
  }
  const final = await call(edit, { revision, operations });
  assert.deepEqual(final.synthesized[0].slots.sort(), ['2,0', '2,2']);
  const position = rigGeometry(await readSnapshot(context), { [x]: -10, [y]: -10 }).point('left', [44, 32]);
  assert.ok(Math.abs(position[0] - 32) < 1e-5);
});

test('v2 expansion of a one-sided turn still carries pitch on the neutral side', async t => {
  const { context } = await fixture(t);
  const edit = await createEditParameterTool(context), sculpt = await createEditFormTool(context);
  const first = await call(await createInspectParametersTool(context), {});
  const x = 'ParamBodyAngleX', y = 'ParamBodyAngleY';
  const turn = await call(edit, { revision: first.revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: { source, axes: [axis(x, [-10, 0, 10])],
      keyforms: { 0: 'rest', 1: 'rest', 2: 'right' } } },
    { op: 'expand_axis', targetIds: ['left'], axis: axis(y, [-10, 0, 10]) },
  ] });
  assert.equal(turn.cornerCoverage[0].empty, 2);
  const right = await call(sculpt, { revision: turn.revision, source, pose: 'right',
    operations: [{ op: 'transform', targetId: 'left', translate: [6, 0] }] });
  const pose = await call(sculpt, { revision: right.revision, source, params: { [x]: 0, [y]: 10 },
    operations: [{ op: 'transform', targetId: 'left', translate: [0, -4] }] });
  await call(edit, { revision: pose.revision, operations: [{ op: 'synthesize_corners', targetIds: ['left'] }] });
  const state = await readSnapshot(context);
  for (const u of [-10, -5, 0, 5, 10]) {
    assert.deepEqual(rigGeometry(state, { [x]: u, [y]: 10 }).point('left', [32, 32]), [32 + Math.max(u, 0) * 0.6, 28]);
  }
});

test('v2 local shoulder synthesis is a starting pose and a saved diagonal survives resynthesis', async t => {
  // Isolated joint coordinates from an authored body turn and pitch. The
  // combined pose has an additional (-31, -9) offset in the parent space.
  const { context, step, taskRoot } = await fixture(t);
  const snapshot = await readSnapshot(context);
  const targetId = 'Shoulder', pivot: Vec2 = [1746, 1655];
  snapshot.deformers.deformers.push({ id: targetId, kind: 'rotation', pivot, parent: null });
  const x = 'ParamBodyAngleX', y = 'ParamBodyAngleY';
  snapshot.parameters.parameters = [x, y].map(id => ({ id, kind: 'ordinary', min: -10, default: 0, max: 10 }));
  const id = 'shoulderXY', arm = (origin: Vec2) => ({ [targetId]: { rotation: { origin } } });
  snapshot.forms.set(id, createFormGroup(id, {
    turn: arm([1739.1378, 1628.3371]), pitch: arm([1756, 1637]), diagonal: {},
  }));
  assert.equal(snapshot.parameters.version, 2);
  snapshot.parameters.objects[targetId] = { grid: { source: id, axes: [axis(x, [-10, 0]), axis(y, [-10, 0, 10])],
    keyforms: { '0,0': 'diagonal', '0,1': 'turn', '0,2': 'rest', '1,0': 'pitch', '1,1': 'rest', '1,2': 'rest' } } };
  await saveStepSnapshot(taskRoot, step, snapshot);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context);
  const info = await call(inspect, { parameterIds: [x] });
  assert.deepEqual(info.cornerCoverage, [{ targetId, offAxis: 2, rest: 1, reused: 0, empty: 1 }]);
  const synthesize = (revision: string) => call(edit, { revision, operations: [{ op: 'synthesize_corners', targetIds: [targetId] }] });
  const drafted = await synthesize(info.revision);
  assert.deepEqual(drafted.synthesized[0].slots, ['0,0']);
  const at = async (u: number, v: number) => rigGeometry(await readSnapshot(context), { [x]: u, [y]: v })
    .deformerSpace(targetId).point(pivot);
  const before = await at(-10, -10);
  const origin = [1718.1378, 1601.3371];
  assert.ok(Math.abs(Math.hypot(before[0] - origin[0], before[1] - origin[1]) - Math.hypot(31, 9)) < 1e-8);
  const saved = await call(await createEditFormTool(context), { revision: drafted.revision, source: id, params: { [x]: -10, [y]: -10 }, operations: [{ op: 'set_rotation', targetId, rotation: { origin } }] });
  assert.deepEqual((await synthesize(saved.revision)).synthesized[0].slots, []);
  assert.deepEqual(await at(-10, -10), origin);
  assert.deepEqual(await at(-10, 0), [1739.1378, 1628.3371]);
  assert.deepEqual(await at(0, -10), [1756, 1637]);
  assert.deepEqual(await at(-10, 10), pivot);
});

test('v2 rejects ordinary weighted drivers at the edit boundary and preserves native blend weights', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context);
  const revision = (await call(inspect, {})).revision;
  const x = 'ParamBodyAngleX', y = 'ParamBodyAngleY', extra = 'ParamShoulderLift';
  const weight = { parameterId: x, keys: [-10, 0, 10], weights: [1, 0.5, 0] };
  const bind = (parameterId: string) => ({ op: 'set_blend_shape', targetIds: ['left'], blendShape: { source,
    parameterId, constraints: [weight], deltas: [{ value: 1, pose: 'lift' }] } });
  const reject = async (revision: string, operations: object[]) => {
    const result = await edit.execute({ revision, operations }, signal);
    assert.equal(result.success, false);
    assert.equal((await call(inspect, {})).revision, revision);
  };
  await reject(revision, [bind(y)]);
  const grid = { source, axes: [axis(y, [0, 1])], keyforms: { 0: 'rest', 1: 'lift' } };
  await reject(revision, [{ op: 'set_binding', binding: { ...grid, mode: 'blend', constraints: [weight] } }]);
  for (const extra of [{ mode: 'primary' }, { mode: 'blend' }, { baseKeyIndex: 0 }, { constraints: [weight] }]) {
    await reject(revision, [{ op: 'set_grid', targetIds: ['left'], grid: { ...grid, ...extra } }]);
    await reject(revision, [{ op: 'set_grid', targetIds: ['left'], grid, ...extra }]);
  }
  await reject(revision, [{ op: 'set_grid', targetIds: ['left'], grid, blendShape: bind(y).blendShape }]);
  await reject(revision, [{ op: 'set_grid', targetIds: ['left', 'face'], grid }]);
  await reject(revision, [{ op: 'set_grid', targetIds: ['left'], newId: 'legacy', grid }]);
  await reject(revision, [{ op: 'create_parameter', parameter: param('CustomOrdinary') }, bind('CustomOrdinary')]);
  const spec = { id: extra, kind: 'blend_shape', min: 0, default: 0, max: 1 };
  await reject(revision, [{ op: 'set_parameter', parameter: { ...spec, id: y } }]);
  await reject(revision, [{ op: 'create_parameter', parameter: { ...spec, default: 0.5 } }]);
  const made = await call(edit, { revision, operations: [{ op: 'create_parameter', parameter: spec }, bind(extra)] });
  assert.deepEqual(made.objects, { left: { blendShapes: { [extra]: { source, deltas: 1, constraints: [x] } } } });
  await reject(made.revision, [{ op: 'set_grid', targetIds: ['left'], grid: { ...grid, axes: [axis(extra, [0, 1])] } }]);
  for (const patch of [{ axes: grid.axes }, { baseKeyIndex: 1 }, { deltas: [{ value: 0, pose: 'lift' }] }]) {
    await reject(made.revision, [{ op: 'set_blend_shape', targetIds: ['left'], blendShape: { ...bind(extra).blendShape, ...patch } }]);
  }
  await reject(made.revision, [{ op: 'set_parameter', parameter: { ...spec, kind: 'ordinary' } }]);
  await reject(made.revision, [{ op: 'remove_key', targetIds: ['left'], parameterId: extra, value: 0 }]);
  const next = await call(await createEditFormTool(context), { source, revision: made.revision, pose: 'lift',
    operations: [{ op: 'transform', targetId: 'left', translate: [4, 0] }] });
  await call(edit, { revision: next.revision, operations: [{ op: 'set_grid', targetIds: ['left'], grid: {
    source, axes: [axis(y, [-10, 0, 10])], keyforms: { 0: 'low', 1: 'rest', 2: 'up' },
  } }] });
  const file = JSON.parse(await readFile(join(context.taskRoot, 'parameters.json'), 'utf8'));
  const { parameterId, ...shape } = bind(extra).blendShape;
  assert.deepEqual(file.objects.left.blendShapes, { [parameterId]: shape });
  assert.ok(!('bindings' in file) && !('grids' in file));
  assert.deepEqual(Object.keys(file.objects.left.grid).sort(), ['axes', 'keyforms', 'source']);
  const detail = await call(inspect, { parameterIds: [x, y] });
  assert.deepEqual(detail.objects, file.objects);
  assert.equal(detail.bindings, undefined);
  assert.equal(detail.slots.left[1].pose, 'rest');
  assert.equal(detail.slots.left[2].authored, false);
  const snapshot = await readSnapshot(context);
  // A constraint limits a separate signal. Even at full weight the two
  // ordinary body axes alone must never activate a dedicated correction.
  assert.deepEqual(rigGeometry(snapshot, { [x]: -10, [y]: -10 }).point('left', [32, 32]), [32, 32]);
  assert.deepEqual(rigGeometry(snapshot, { [x]: -10, [extra]: 1 }).point('left', [32, 32]), [36, 32]);
  assert.deepEqual(rigGeometry(snapshot, { [x]: 0, [extra]: 1 }).point('left', [32, 32]), [34, 32]);
  assert.deepEqual(rigGeometry(snapshot, { [x]: 10, [extra]: 1 }).point('left', [32, 32]), [32, 32]);
  const plan = prepareRigPoses(snapshot, [], 'hybrid');
  const mesh = { name: 'left', axes: [], forms: [], morphs: [] } as unknown as BakeTarget['mesh'];
  plan.bake(new Map([['left', { mesh, bounds: [24, 24, 24, 24], paintBounds: [24, 24, 24, 24],
    hidden: false, groupMask: false }]]), true);
  assert.deepEqual(plan.parameters.filter(p => p.kind === 'blend_shape').map(p => p.runtime_id), [extra]);
  assert.equal(mesh.morphs.length, 1);
  assert.deepEqual(mesh.morphs[0].constraints?.[0].weights, weight.weights);
  assert.deepEqual(mesh.morphs[0].positions[1][0], [4, 0]);
});

test('v2 inserting signed BlendShape keys preserves the neutral key, limited motion and ordinary poses', async t => {
  const { context } = await fixture(t);
  const edit = await createEditParameterTool(context), parameterId = 'Flex', targetIds = ['left'];
  const base = await call(edit, { revision: (await readRig(context)).revision, operations: [
    { op: 'create_parameter', parameter: { id: parameterId, kind: 'blend_shape', min: -1, default: 0, max: 1 } },
    { op: 'set_grid', targetIds, grid: { source, axes: [axis('ParamAngleX', [0, 30])], keyforms: { 0: 'rest', 1: 'turn' } } },
    { op: 'set_blend_shape', targetIds, blendShape: { parameterId, source,
      deltas: [{ value: -1, pose: 'down' }, { value: 1, pose: 'up' }],
      constraints: [{ parameterId: 'ParamAngleX', keys: [0, 30], weights: [1, 0.5] }] } },
  ] });
  const made = await call(await createEditFormTool(context), { revision: base.revision, source,
    poses: ['down', 'up', 'turn'].map((pose, i) => ({ pose, operations: [
      { op: 'transform', targetId: 'left', translate: [[0, 4], [0, -8], [6, 0]][i] },
    ] })) });
  const positions = async () => {
    const snapshot = await readSnapshot(context);
    return [-1, -0.5, -0.25, 0, 0.125, 0.5, 1].map(Flex =>
      rigGeometry(snapshot, { ParamAngleX: 30, Flex }).point('left', [32, 32]));
  };
  const before = await positions();
  assert.deepEqual(before, [[38, 34], [38, 33], [38, 32.5], [38, 32], [38, 31.5], [38, 30], [38, 28]]);
  const keys = [-0.5, 0.5].map(value => ({ parameterId, targetIds, value }));
  const inserted = await call(edit, { revision: made.revision, operations: keys.map(k => ({ op: 'insert_key', ...k })) });
  assert.deepEqual(await positions(), before);
  const restored = await call(edit, { revision: inserted.revision, operations: keys.map(k => ({ op: 'remove_key', ...k })) });
  assert.deepEqual(await positions(), before);
  await call(edit, { revision: restored.revision, operations: [{ op: 'remove_blend_shape', targetIds, parameterId }] });
  assert.ok((await positions()).every(([x, y]) => x === 38 && y === 32));
  assert.deepEqual(Object.keys((await readSnapshot(context)).forms.get(source)!.poses).sort(), ['down', 'turn', 'up']);
});

test('v2 head and body stages retain the keyed nonzero default and four independent native tables', async t => {
  const { context, taskRoot, step } = await fixture(t);
  const { canvas, layers } = await readSnapshot(context);
  let model = initialAngleSnapshot(canvas, layers);
  for (const stage of [bodyTurnStep, bodyVerticalStep, bodyTiltStep, bodyZposStep, bodyXposStep] as const) {
    model = seedBodyPose(model, stage);
  }
  assert.equal(model.parameters.version, 2);
  assert.equal(model.parameters.parameters.length, 7);
  assert.ok(model.parameters.parameters.every(p => p.kind === 'ordinary'));
  const y = 'ParamBodyAngleY';
  Object.assign(model.parameters.parameters.find(p => p.id === y)!, { min: -9, default: 3, max: 9 });
  const three = [-10, 0, 10];
  let parent: string | null = null;
  for (const [id, axes] of [
    ['Shift', [axis('ParamBodyPosX', three)]],
    ['Torso', [axis('ParamBodyAngleX', three), axis(y, [-9, -1, 3, 5, 9])]],
    ['Lean', [axis('ParamBodyAngleZ', three)]],
    ['Depth', [axis('ParamBodyPosZ', [-10, -5, 0, 10])]],
  ] as const) {
    model.deformers.deformers.push({ id, parent, kind: 'rotation', pivot: [32, 32] });
    parent = id;
    const group = createFormGroup(id);
    const keyforms: Record<string, string> = {};
    for (const [i, k] of axes[0].keys.entries()) {
      for (const [j, v] of (axes[1]?.keys ?? [3]).entries()) {
        const slot = axes.length === 2 ? i + ',' + j : String(i);
        if (!k && v === 3) { keyforms[slot] = 'rest'; continue; }
        const pose = 'k' + i + '_' + j;
        keyforms[slot] = pose;
        group.poses[pose] = { [id]: { rotation: { translate: [k / 5, (v - 3) / 3] } } };
      }
    }
    model.forms.set(id, group);
    model.parameters.objects[id] = { grid: { source: id, axes: [...axes], keyforms } };
  }
  model.deformers.parents = { left: parent! };
  await saveStepSnapshot(taskRoot, step, model);
  const loaded = await readSnapshot(context);
  const info = await call(await createInspectParametersTool(context), { targetIds: ['left'] });
  const leaf = info.costs.find((c: {targetId: string}) => c.targetId === 'left');
  assert.equal(leaf.direct.keyforms, 0);
  assert.deepEqual(leaf.inheritedFrom, ['Depth', 'Lean', 'Torso', 'Shift']);
  assert.equal(leaf.flattened.keyforms, 540);
  assert.equal(info.costs.reduce((n: number, c: {direct: {keyforms: number}}) => n + c.direct.keyforms, 0), 25);
  assert.deepEqual(rigGeometry(loaded, { ParamBodyPosX: 10, ParamBodyAngleX: 10, [y]: 9 }).point('left', [32, 32]), [36, 34]);
  const plan = prepareRigPoses(loaded, [], 'hybrid');
  const mesh = { name: 'left', axes: [], forms: [], morphs: [] } as unknown as BakeTarget['mesh'];
  plan.bake(new Map([['left', { mesh, bounds: [24, 24, 24, 24], paintBounds: [24, 24, 24, 24],
    hidden: false, groupMask: false }]]), true);
  assert.deepEqual(plan.deformers.map(d => d.forms.length), [3, 15, 3, 4]);
  assert.equal(plan.parameters.find(p => p.runtime_id === y)?.default_value, 3);
  assert.equal(mesh.axes.length, 0);
  assert.equal(mesh.forms.length, 0);
});

test('editing a fractional key creates an independent interpolated row and preserves other slots', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), edit = await createEditParameterTool(context);
  const binding = { source,
    axes: [axis('ParamAngleX', [-10, 2, 12]), axis('ParamAngleY', [-8, 0, 20])],
    keyforms: { '0,0': 'rest', '1,0': 'rest', '2,0': 'rest', '0,1': 'rest', '1,1': 'rest', '2,1': 'side',
      '0,2': 'rest', '1,2': 'rest', '2,2': 'corner' } };
  const start = await call(edit, { revision: (await call(inspect, {})).revision, operations: [
    { op: 'set_parameter', parameter: { id: 'ParamAngleX', min: -10, default: 2, max: 12 } },
    { op: 'set_grid', targetIds: ['left'], grid: binding },
  ] });
  const authored = await call(await createEditFormTool(context), { revision: start.revision, source,
    poses: ['side', 'corner'].map((pose, i) => ({ pose, operations: [
      { op: 'transform', targetId: 'left', translate: [2, i * 4] },
    ] })) });
  const position = async () => rigGeometry(await readSnapshot(context), { ParamAngleX: 12, ParamAngleY: 7.5 }).point('left', [20, 20]);
  const original = await position();
  const key = { targetIds: ['left'], parameterId: 'ParamAngleY', value: 7.5 };
  const inserted = await call(edit, { revision: authored.revision, operations: [{ op: 'insert_key', ...key }] });
  const current = await readSnapshot(context);
  assert.equal(current.parameters.version, 2);
  const b = current.parameters.objects.left.grid!;
  assert.deepEqual(b.axes[1].keys, [-8, 0, 7.5, 20]);
  assert.notEqual(b.keyforms['0,2'], 'rest');
  assert.notEqual(b.keyforms['2,2'], 'corner');
  assert.equal(b.keyforms['2,3'], 'corner');
  const interpolated = await position();
  assert.ok(interpolated.every((v, i) => Math.abs(v - original[i]) < 1e-10));
  const moved = await call(edit, { revision: inserted.revision, operations: [{ op: 'move_key', ...key, to: 8 }] });
  const movedDoc = (await readSnapshot(context)).parameters;
  assert.equal(movedDoc.version, 2);
  assert.equal(movedDoc.objects.left.grid!.keyforms['2,2'], b.keyforms['2,2']);
  await call(edit, { revision: moved.revision, operations: [{ op: 'remove_key', ...key, value: 8 }] });
  const restored = await readSnapshot(context);
  assert.equal(restored.parameters.version, 2);
  assert.deepEqual(restored.parameters.objects.left.grid!.keyforms, binding.keyforms);
  assert.deepEqual(Object.keys(restored.forms.get(source)!.poses).sort(), ['corner', 'side']);
  assert.deepEqual(await position(), original);
});

// Fixtures with historic physics compilation, weighted corrections or raw
// untyped parameters must continue exercising those actual v1 documents.
async function legacyFixture(t: TestContext) {
  const f = await fixture(t);
  const snapshot = await readSnapshot(f.context);
  snapshot.parameters = { version: 1, kind: 'parameters', parameters: [], bindings: [] };
  await saveStepSnapshot(f.taskRoot, f.step, snapshot);
  return f;
}

test('inspect_paramaters reads current files after edits and distinguishes direct inputs, physics drivers and final tracking', async t => {
  const { context, taskRoot, step } = await legacyFixture(t);
  const snapshot = await readSnapshot(context);
  snapshot.parameters.parameters = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX',
    'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBodyPosX'].map(param);
  snapshot.forms.set('body-fixture', createFormGroup('body-fixture', {}));
  assert.equal(snapshot.parameters.version, 1);
  snapshot.parameters.bindings = ['ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamBodyPosX'].map(id => ({
    id: 'bind_' + id, mode: 'primary' as const, source: 'body-fixture',
    axes: [{ parameterId: id, keys: [-30, 0, 30] }], keyforms: { '0': 'rest', '1': 'rest', '2': 'rest' },
  }));
  const inspect = await createInspectParametersTool(context);
  const inspectVTube = createInspectVTubeTool(context);
  await saveStepSnapshot(taskRoot, step, snapshot);
  const first = await call(inspect, {});
  assert.equal(first.vtube, undefined);
  assert.equal(first.position.length, 1);
  assert.equal((await call(inspectVTube, {})).present, false);
  const locked = await createInspectParametersTool(context, ['ParamAngleY']);
  assert.equal((await call(locked, { group: 'head' })).head.length, 2);
  assert.equal((await call(locked, { group: 'head', includeReadOnly: true })).head[1].readOnly, '本轮锁定');
  assert.equal((await readRig(context)).revision, first.revision);

  assert.equal(first.head[0].id, 'ParamAngleX');
  snapshot.parameters.parameters.push(param('ParamHairSway'));
  snapshot.physics = {
    version: 2, kind: 'physics3', fps: 60,
    groups: [{
      id: 'HairSway',
      normalization: { position: { minimum: -1, default: 0, maximum: 1 }, angle: { minimum: -30, default: 0, maximum: 30 } },
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
      outputs: [{ param: 'ParamHairSway', type: 'angle', vertexIndex: 1, scale: 10, weight: 100 }],
      vertices: [
        { position: [0, 0], mobility: 1, delay: 1, acceleration: 1, radius: 0 },
        { position: [0, 6], mobility: 0.8, delay: 1, acceleration: 1, radius: 6 },
      ],
    }],
  };
  await saveStepSnapshot(taskRoot, step, snapshot);
  const pending = await call(inspect, {});
  assert.notEqual(pending.revision, first.revision);
  assert.equal(pending.vtube, undefined);
  assert.equal(pending.inactive, undefined);
  assert.equal(pending.head[0].id, 'ParamAngleX');
  assert.equal(pending.head[0].physicsInput, true);
  assert.equal(pending.head.length, 3);
  assert.equal(pending.other, undefined);

  // edit_physics forbids hijacking built-in standard parameters as physics outputs.
  const editPhysics = createEditPhysicsTool({ ...context, base: snapshot, drivers: {} });
  await assert.rejects(
    editPhysics.execute({
      revision: pending.revision,
      groups: [{
        id: 'BadHijack',
        inputs: [{ param: 'ParamBodyPosX', type: 'angle', weight: 100 }],
        pendulum: [{ length: 6, mobility: 0.8, delay: 1, acceleration: 1 }],
        outputs: [{ param: 'ParamAngleX', vertexIndex: 1, scale: 10, weight: 100 }],
      }],
    }, new AbortController().signal),
    /内置标准参数 ParamAngleX 不能作为物理输出/,
  );

  snapshot.vtube = fixtureTracking(snapshot.parameters, { reverseX: true, reverseZ: false, movement: 'model' });
  await saveStepSnapshot(taskRoot, step, snapshot);
  const final = await call(inspect, {});
  assert.equal(final.vtube, undefined);
  assert.equal(final.position[0].vtube, undefined);
  const routes = await call(inspectVTube, {});
  assert.equal(routes.present, true);
  assert.deepEqual(routes.signals.FaceAngleX.map((m: { target: string }) => m.target), ['ParamAngleX', 'ParamBodyAngleX']);
  assert.deepEqual(routes.signals.FaceAngleX[1].output, [30, -30]);
  assert.equal(routes.signals.FaceAngleX[1].smoothing, snapshot.vtube.ParameterSettings[1].Smoothing);
  const filtered = await call(inspectVTube, { signals: ['FacePositionX'] });
  assert.deepEqual(Object.keys(filtered.signals), ['FacePositionX']);
});

test('a shared cast follows both physics groups without double motion, even with a scoped edit', async t => {
  const { context } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.parameters.parameters = [param('Y')];
  const rig = { ...context, base, drivers: { y: 'Y' }, source: 'physics', angleRange: 30 };
  const group = (id: string) => ({ id, inputs: [{ type: 'y' as const, param: 'Y', weight: 1 }],
    pendulum: [{ length: 6, delay: .9, mobility: .85, acceleration: 1 }],
    primitives: [{ type: 'rigid' as const, partId: id, anchor: [30, 24] as Vec2, maxAngle: 18, verticalAmplitude: 4 }] });
  const shadow = (...casterLayerUuids: string[]) => ({ shadows: [{ shadowLayerUuid: 'body', casterLayerUuids }] });
  const single = authorPhysics(rig, [group('left')], shadow('left'));
  const both = authorPhysics(rig, [group('left'), group('right')], shadow('left', 'right'));
  const partial = authorPhysics(rig, [group('left')], shadow('left', 'right'));
  const points = (model: StepSnapshot, params: Record<string, number>) =>
    evaluateRig(model, params, { applyPhysics: false }).drawables.find(d => d.id === 'body')!.positions;
  const left = { ParamLift_left_0: 1 }, right = { ParamLift_right_0: 1 };
  const rest = points(single, {}), full = points(single, left), together = points(both, { ...left, ...right });
  const l = points(both, left), r = points(both, right);
  assert.notDeepEqual(full, rest);
  assert.notDeepEqual(l, rest);
  assert.notDeepEqual(r, rest);
  assert.deepEqual(points(partial, left), l);
  assert.ok(together.every((v, i) => Math.abs(v - full[i]) < .002));
});

test('a shared Warp carries caster and shadow once and preserves local corrections through Cubism baking', async t => {
  const { context, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.deformers.deformers.push({ id: 'HairWarp', kind: 'warp', parent: null, bbox: [0, 0, 128, 128] });
  base.deformers.parents = { left: 'HairWarp', body: 'HairWarp' };
  base.parameters.parameters = [param('ParamSwing')];
  assert.equal(base.parameters.version, 1);
  base.parameters.bindings = [{ id: 'sway', mode: 'blend', source: 'physics',
    axes: [axis('ParamSwing', [-30, 0, 30])], keyforms: { 0: 'rest', 1: 'rest', 2: 'out' } }];
  base.forms.set('physics', createFormGroup('physics', { out: {} }));
  await saveStepSnapshot(context.taskRoot, step, base);
  const edit = await createEditFormTool(context);
  const shift = async (targetId: string, dx: number) => {
    const { revision } = await readRig(context);
    await call(edit, { revision, source: 'physics', pose: 'out',
      operations: [{ op: 'transform', targetId, translate: [dx, 0] }] });
    return readSnapshot(context);
  };
  const inherited = await shift('HairWarp', 4);
  assert.deepEqual(Object.keys(inherited.forms.get('physics')!.poses.out), ['HairWarp']);
  const dx = (snapshot: StepSnapshot, id: string) =>
    rigGeometry(snapshot, { ParamSwing: 30 }).point(id, [32, 32])[0] - 32;
  assert.equal(dx(inherited, 'left'), 4);
  assert.equal(dx(inherited, 'body'), 4);
  const corrected = await shift('body', 1);
  const final = await shift('left', 2);
  assert.deepEqual(final.forms.get('physics')!.poses.out.body, corrected.forms.get('physics')!.poses.out.body);
  assert.equal(dx(final, 'left'), 6);
  assert.equal(dx(final, 'body'), 5);
  assert.equal(dx(final, 'right'), 0);
  const targets = new Map<string, BakeTarget>();
  for (const id of ['left', 'body', 'right']) {
    const [x, y, r, b] = boxes[id];
    const bounds: BakeTarget['bounds'] = [x, y, r - x, b - y];
    targets.set(id, { bounds, paintBounds: bounds, hidden: false, groupMask: false,
      mesh: { name: id, axes: [], forms: [], morphs: [] } as unknown as BakeTarget['mesh'] });
  }
  prepareRigPoses(final, [], 'bake').bake(targets, true);
  for (const id of ['left', 'body']) {
    const [morph] = targets.get(id)!.mesh.morphs;
    const offsets = morph.positions[morph.keys.indexOf(30)];
    assert.ok(offsets.length && offsets.every(([x, y]) => x === dx(final, id) && y === 0));
  }
  assert.equal(targets.get('right')!.mesh.morphs.length, 0);
});

test('long pendulums and multiple independently driven groups can deform the same layer', async t => {
  const { context } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.parameters.parameters = [param('X')];
  const rig = { ...context, base, drivers: { x: 'X' }, source: 'physics', angleRange: 30 };
  const inputs = [{ param: 'X', type: 'x' as const, weight: 1 }];
  const link = { length: 8, delay: .9, mobility: .85, acceleration: 1, gain: -12 };
  const anchor: Vec2 = [50, 80];
  const result = authorPhysics(rig, [
    { id: 'bend', inputs, pendulum: Array.from({ length: 6 }, () => link), primitives: [
      { type: 'sway', partId: 'body', anchor, fixedRatio: .1, direction: [0, 1], maxAngle: 30, segments: 6 }] },
    { id: 'carry', inputs, pendulum: [link], primitives: [{ type: 'rigid', partId: 'body', anchor, maxAngle: 20 }] },
  ], undefined);
  assert.equal(result.physics!.groups[0].vertices.length, 7);
  assert.ok(result.physics!.groups[0].outputs[5].scale < -600);
  const pose = (bend: number, carry: number) =>
    evaluateRig(result, { ParamSwing_bend_5: bend, ParamSwing_carry_0: carry }, { applyPhysics: false })
      .drawables.find(d => d.id === 'body')!.positions;
  const both = pose(15, 10);
  assert.notDeepEqual(both, pose(0, 10));
  assert.notDeepEqual(both, pose(15, 0));
});

test('physics groups survive a read-only stage and support scoped multi-driver edits in another section', async t => {
  const { taskRoot, step, kra, context } = await legacyFixture(t);
  const first = defineSnapshotChain('rig', [{ id: 'authoring', writes: ['physics'] }]).stage('authoring');
  const chain = defineSnapshotChain('next', [
    { id: 'carry' }, { id: 'motion', writes: ['physics'] }, { id: 'end' },
  ], first);
  const base = await readSnapshot(context);
  base.parameters.parameters = ['X', 'Y', 'Z'].map(param);
  const head: PhysicsContext = { ...context, source: 'head-physics', angleRange: 30, drivers: { y: 'Y' }, base };
  const group = (id: string) => ({ id,
    inputs: [{ type: 'x' as const, param: 'X', weight: 1 }, { type: 'y' as const, param: 'Y', weight: 1, scale: 2 },
      { type: 'angle' as const, param: 'Z', weight: .8 }],
    pendulum: [{ length: 6, delay: .9, mobility: .85, acceleration: 1 }],
    primitives: [{ type: 'rigid' as const, partId: id, anchor: [30, 24] as Vec2, maxAngle: 18, verticalAmplitude: 4 }] });
  await saveStepSnapshot(taskRoot, step, authorPhysics(head, [group('left'), group('right')], undefined));
  const original = await readRig(context);
  const before = await readSnapshot(context);
  const carry = await openSnapshotStage(taskRoot, chain.stage('carry'), base);
  assert.equal(carry.base.parameters.version, 1);
  carry.base.parameters.parameters.push(param('BodyY'));
  const copied = await carry.seed(carry.base);
  assert.deepEqual(copied.physics, before.physics);
  assert.throws(() => carry.check({ ...copied, physics: undefined }), /physics.json/);
  const stage = chain.stage('motion');
  const motion = await openSnapshotStage(taskRoot, stage, base);
  const child: PhysicsContext = { ...head, angleRange: 15, base: motion.base, kraPath: kra, stepDir: '.', source: 'body-physics',
    assertEdit: motion.check };
  await motion.seed(authorPhysics(child, [group('body')], undefined));
  await motion.seed(authorPhysics(child, [group('body')], undefined));
  const seeded = await readSnapshot(child);
  const edit = createEditPhysicsTool(child);
  const inspect = () => call(createInspectPhysicsTool(child), { detail: 'full' });
  const { revision, groups } = await inspect();
  assert.deepEqual(groups.slice(0, before.physics!.groups.length).map((g: { id: string }) => g.id), before.physics!.groups.map(g => g.id));
  const readOnlyInspected = await call(createInspectPhysicsTool({ taskRoot, stepDir: '.', kraPath: kra }), {});
  assert.equal(readOnlyInspected.drivers, undefined);
  assert.equal(readOnlyInspected.groupCount, groups.length);
  assert.ok(!await readdir(step).then(items => items.includes('workspace')));
  const patches = before.physics!.groups.filter(g => ['left', 'ParamLift_left_0'].includes(g.id)).map(g => {
    const y = g.inputs.find(i => i.param === 'Y')!;
    return { id: g.id, normalization: { ...g.normalization, position: { minimum: -3, default: 0, maximum: 3 } },
      inputs: [...g.inputs.map(i => i.type === 'angle' ? i : { ...i, weight: i.weight * 2 / 3 }),
        { ...y, param: 'BodyY', weight: y.weight / 3, reflect: !y.reflect }] };
  });
  const patched = await call(edit, { revision, groups: patches });
  const inputsOnly = await readSnapshot(child);
  assert.deepEqual(inputsOnly.parameters, seeded.parameters);
  for (const [key, forms] of motion.base.forms) assert.deepEqual(inputsOnly.forms.get(key), forms);
  const target = 'ParamLift_left_0';
  const changed = await call(edit, { revision: patched.revision, fps: 60, groups: [{
    id: 'mixer', normalization: { position: { minimum: -3, default: 0, maximum: 3 }, angle: { minimum: -15, default: 0, maximum: 15 } },
    inputs: [{ param: 'Z', type: 'angle', weight: 100 }],
    pendulum: [{ length: 6, mobility: .8, delay: 1, acceleration: 1 }],
    outputs: [{ param: target, vertexIndex: 1, scale: 1, weight: 25 }],
  }] });
  const after = await readSnapshot(child);
  assert.equal((await inspect()).groups.at(-1).outputs[0].weight, 25);
  const solve = (s: StepSnapshot) => createPhysicsRuntime(s.physics!, s.parameters).stabilize({ Z: 15 })[target];
  const onlyLast = { ...after, physics: { ...after.physics!, groups: after.physics!.groups.slice(-1) } };
  assert.ok(Math.abs(solve(onlyLast)) > 0);
  assert.ok(Math.abs(solve(after) - (solve(inputsOnly) * .75 + solve(onlyLast))) < 1e-9);
  await assert.rejects(call(edit, { revision: changed.revision, order: ['mixer'] }), /every remaining group/);
  const moved = await call(edit, { revision: changed.revision,
    order: ['mixer', ...changed.groups.slice(0, -1)] });
  const reordered = await readSnapshot(child);
  assert.equal(solve(reordered), solve(inputsOnly));
  const wire = prepareRigPoses(reordered, [], 'bake').physics!.wire;
  assert.equal(wire.Meta.Fps, 60);
  assert.deepEqual(wire.PhysicsSettings.map(g => g.Id), reordered.physics!.groups.map(g => g.id));
  const mixed = wire.PhysicsSettings.flatMap(g => g.Output).filter(o => o.Destination.Id === target);
  assert.deepEqual(mixed.map(o => o.Weight), [25, 100]);
  assert.equal(mixed[0].VertexIndex, 1);
  assert.equal(mixed[0].Scale, 1);
  assert.equal(after.physics!.groups.filter(g => g.id === 'left').length, 1);
  assert.equal(after.physics!.groups.find(g => g.id === 'left')!.inputs.length, 4);
  assert.equal(after.physics!.groups.find(g => g.id === 'left')!.normalization.angle.maximum, 30);
  assert.equal(after.physics!.groups.find(g => g.id === 'mixer')!.normalization.angle.maximum, 15);
  assert.deepEqual(after.physics!.groups.find(g => g.id === 'right'), before.physics!.groups.find(g => g.id === 'right'));
  // Hold the discrete driver trace fixed while changing normalization. A smooth
  // first key can trip Physics3's position cutoff (proportional to the range).
  const sequence = (params: Record<string, number>) => Array.from({ length: 7 }, (_, i) => ({
    time: i / fps, params: Object.fromEntries(Object.entries(params).map(([key, v]) => [key, v * i / 6])),
  }));
  const lift = (model: StepSnapshot, values: Record<string, number>) =>
    planPreview(model, sequence(values)).frames[fps / 10].params.ParamLift_left_0;
  const response = lift(before, { Y: 12 });
  assert.ok(Math.abs(response) > .01);
  assert.ok(Math.abs(lift(inputsOnly, { Y: 12 }) - response) < 1e-8);
  assert.ok(Math.abs(lift(inputsOnly, { BodyY: -24 }) - response) < 1e-8);
  assert.ok(Math.abs(lift(inputsOnly, { Y: 12, BodyY: 24 })) < 1e-8);
  await assert.rejects(call(edit, { action: 'set', revision, remove: ['left'] }), /Stale/);
  const removed = await call(edit, { action: 'set', revision: moved.revision, remove: ['mixer'] });
  const current = await readSnapshot(child);
  assert.deepEqual(current.physics, inputsOnly.physics);
  assert.deepEqual(current.parameters, inputsOnly.parameters);
  assert.notEqual((await readRig(context)).revision, original.revision);
  assert.equal((await readRig(child)).revision, removed.revision);
  const last = chain.stage('end'), end = await openSnapshotStage(taskRoot, last, base);
  assert.deepEqual((await end.seed(end.base)).physics, current.physics);
  const files = await snapshotFiles(taskRoot, last, true);
  assert.ok(files.includes(join(step, 'forms/head-physics.json')));
  assert.ok(files.includes(join(taskRoot, 'forms/body-physics.json')));
  assert.ok(!(await readdir(taskRoot)).includes('workspace'));
});

async function alphaAt(path: string | Buffer, x: number, y: number) {
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
}

test('KRA-only rig authoring, fitting and Chromium rendering', async t => {
  const { taskRoot, context, step, kra, exports } = await fixture(t);
  const inspect = await createInspectParametersTool(context), deform = createEditDeformerTool(context);
  const form = await createEditFormTool(context);
  const fit = createFitFormTool(context), view = createViewRigTool(context);
  const shadowDir = join(taskRoot, 'shadow', 'step01_mask');
  await mkdir(shadowDir, { recursive: true });
  await writeFile(join(shadowDir, 'shadows.json'), JSON.stringify({ bindings: [{ layer: 'mask', receiver: 'left' }] }));
  const initial = await call(inspect, { include: ['layers', 'deformers'] });
  const artwork = await call(createInspectRigTool(context), { pathPrefix: 'face/eyes' });
  assert.equal(artwork.kraPath, kra);
  assert.deepEqual(artwork.canvas, [128, 128]);
  assert.ok(!('shadows' in artwork) && !('parameters' in artwork));
  assert.equal(artwork.layers.length, 4);
  assert.deepEqual(initial.deformers, []);
  assert.ok(!('shadows' in initial));
  assert.equal(initial.layers.find((l: { uuid: string }) => l.uuid === 'left').path, 'face/eyes/left');
  assert.deepEqual((await readdir(step)).sort(), ['.cache', 'character.kra', 'shadow']);

  const editResult = await call(deform, { revision: initial.revision, operations: [
    { op: 'create_rotation', id: 'pivot', pivot: [62, 38] },
    { op: 'create_warp', id: 'faceWarp', parent: 'pivot', targets: ['left', 'right'] },
    { op: 'create_warp', id: 'eyeWarp', parent: 'faceWarp', bbox: [70, 16, 112, 56] },
    { op: 'reparent', targetId: 'right', parent: 'eyeWarp', preserveWorld: true },
    { op: 'set_layer_override', targetId: 'left', override: { clip: { by: ['mask'], invert: true } } },
    { op: 'set_axis', axis: 64 },
    { op: 'set_mirror_pair', first: 'left', second: 'right' },
    { op: 'set_glue', glue: { id: 'seam', meshA: 'left', meshB: 'right', intensity: 0,
      pairs: [{ id: 'join', uvA: [1, 0.5], uvB: [0, 0.5], weightA: 0.5, weightB: 0.5 }] } },
  ] });
  assert.deepEqual(Object.keys(editResult).sort(), ['applied', 'revision']);
  assert.deepEqual(editResult.applied, ['create_rotation', 'create_warp', 'create_warp', 'reparent',
    'set_layer_override', 'set_axis', 'set_mirror_pair', 'set_glue']);
  const structural = await call(inspect, { include: ['deformers'] });
  assert.equal(structural.revision, editResult.revision);
  assert.deepEqual(structural.deformers.find((d: { id: string }) => d.id === 'faceWarp').bbox, [16, 16, 112, 56]);
  assert.equal(structural.parents.right, 'eyeWarp');
  assert.equal(structural.layerOverrides.left.clip.invert, true);
  assert.equal(structural.layerOverrides.right.mirror, 'left');
  const boundLayers = await call(inspect, { include: ['layers'], pathPrefix: 'face/', bindingStatus: 'bound' });
  assert.deepEqual(boundLayers.layers.map((layer: { uuid: string }) => layer.uuid).sort(), ['left', 'right']);
  assert.equal(boundLayers.parameters, undefined);
  assert.equal(boundLayers.revision, structural.revision);

  const draft = await call(form, { revision: structural.revision, source, pose: 'turn', operations: [
    { op: 'set_appearance', targetId: 'left', appearance: { opacity: 0.9 } },
  ] });
  // The unbound draft must reload from disk before the binding references it.
  assert.deepEqual((await call(inspect, { include: ['forms'] })).forms[0].poses, ['turn']);
  const targetIds = ['left', 'pivot', 'eyeWarp', 'faceWarp', 'seam'];
  const bound = await call(await createEditParameterTool(context), { revision: draft.revision, operations: [
    { op: 'set_parameter', parameter: param('ParamAngleY') },
    { op: 'set_grid', targetIds, grid: { source, axes: [axis('ParamAngleX', [0, 15, 30])],
      keyforms: { '0': 'rest', '1': pose, '2': 'turn' } } },
    { op: 'expand_axis', targetIds, axis: axis('ParamAngleY', [0, 30]) },
  ] });
  const table = (await readSnapshot(context)).parameters;
  assert.equal(table.version, 2);
  for (const id of targetIds) {
    const grid: KeyformGrid = table.objects[id].grid!;
    assert.equal(grid.source, source);
    assert.deepEqual(grid.axes.map(a => a.keys), [[0, 15, 30], [0, 30]]);
    assert.equal(grid.keyforms['1,0'], pose);
    assert.equal(grid.keyforms['1,1'], pose);
  }

  const edited = await call(form, { revision: bound.revision, source, pose, params: x, operations: [
    { op: 'set_rotation', targetId: 'pivot', rotation: { angle: 10, translate: [2, 1] } },
    { op: 'set_points', targetId: 'left', cols: 1, rows: 1, points: [[25, 24], [49, 24], [25, 48], [49, 48]] },
    { op: 'set_points', targetId: 'left', updates: [{ row: 0, col: 1, to: [50, 24] }] },
    { op: 'drag', targetId: 'left', row: 0, col: 0, delta: [0.5, 1], radius: 8 },
    { op: 'transform', targetId: 'left', translate: [1, 0], rotateDeg: 2, space: 'world' },
    { op: 'set_appearance', targetId: 'left', appearance: { visible: true, opacity: 0.8, drawOrder: 20,
      multiplyColor: [1, 0.95, 0.9], screenColor: [0.01, 0, 0] } },
    { op: 'set_appearance', targetId: 'seam', appearance: { glueIntensity: 0 } },
    { op: 'resample', targetId: 'left', cols: 2, rows: 2, exact: true },
    { op: 'transform', targetId: 'eyeWarp', translate: [-2, 1] },
  ] });
  assert.equal(edited.nodes.find((node: { targetId: string }) => node.targetId === 'left').pointCount, 9);
  assert.ok(edited.nodes.every((node: { form: object }) => !('points' in node.form)));
  let snap = await readSnapshot(context);
  const beforeReparent = evaluateRig(snap, x, { includeHiddenGeometry: true }).drawables.find(d => d.id === 'left')!;
  const reparented = await call(deform, { revision: edited.revision, operations: [
    { op: 'create_warp', id: 'carrier', parent: 'eyeWarp', bbox: [70, 16, 112, 56] },
    { op: 'reparent', targetId: 'right', parent: 'carrier', preserveWorld: true, params: x },
    { op: 'reparent', targetId: 'left', parent: 'eyeWarp', preserveWorld: true, params: x },
  ] });
  snap = await readSnapshot(context);
  const afterReparent = evaluateRig(snap, x, { includeHiddenGeometry: true }).drawables.find(d => d.id === 'left')!;
  assert.equal(afterReparent.positions.length, beforeReparent.positions.length);
  assert.ok(afterReparent.positions.every((value, i) => Math.abs(value - beforeReparent.positions[i]) < 1e-4));

  const mirrored = await call(form, { revision: reparented.revision, source, pose: 'mirror-draft', params: x, operations: [
    { op: 'mirror', targetId: 'right', sourcePose: pose },
  ] });
  const leftForm = snap.forms.get(source)!.poses[pose].left;
  assert.equal(leftForm.rows, 2);
  const mirroredForm = (await readSnapshot(context)).forms.get(source)!.poses['mirror-draft'].right;
  const local = leftForm.points!.flat();
  const geometry = rigGeometry(snap, x);
  const leftWorld = geometry.parentSpace('left').point([local[4], local[5]]);
  const rightWorld = geometry.parentSpace('right').point(mirroredForm.points![0] as Vec2);
  assert.ok(Math.hypot(rightWorld[0] - (128 - leftWorld[0]), rightWorld[1] - leftWorld[1]) < 1e-6);
  const removed = await call(form, { revision: mirrored.revision, source, pose: 'mirror-draft', params: x, operations: [
    { op: 'remove_pose', targetId: 'right' },
  ] });
  assert.equal(removed.nodes[0].form, null);

  // The moving ancestor is a Rotation; the trace belongs to a leaf below a
  // moving descendant Warp. Translate in the fitted Warp's parent space.
  const expectedParent = geometry.parentSpace('faceWarp');
  const from = [[80, 24], [104, 24], [80, 48], [104, 48], [91, 35]] as Vec2[];
  const samples = from.map(p => {
    const current = geometry.pointBefore('right', 'faceWarp', p);
    return { from: p, to: expectedParent.point([current[0] + 4, current[1] + 3]) };
  });
  const reference = join(taskRoot, 'reference.png');
  await sharp({ create: { width: 64, height: 64, channels: 4, background: '#00000000' } })
    .composite([{ input: { create: { width: 12, height: 12, channels: 4, background: '#21da72' } }, left: 42, top: 14 }]).png().toFile(reference);
  const features = [{ id: 'eye contour', part: 'right', samples }];
  const viewFeatures = [{ ...features[0], samples: samples.map(s => ({
    from: s.from.map(v => v / 2), to: s.to.map(v => v / 2),
  })) }];
  const overlay = await call(fit, { action: 'inspect', revision: removed.revision, source, pose, targetId: 'faceWarp',
    params: x, features: viewFeatures, reference, space: 'view', size: 128 });
  assert.deepEqual(overlay.features, [{ id: 'eye contour', sampleCount: 5 }]);
  assert.ok(overlay.savedPath.startsWith(step));
  assert.equal((await sharp(overlay.savedPath).metadata()).width, 256);
  const fitted = await call(fit, { action: 'fit', revision: overlay.revision, source, pose, targetId: 'faceWarp',
    params: x, features: viewFeatures, reference, space: 'view', cols: 1, rows: 1 });
  assert.equal(fitted.pointCount, 4);
  assert.ok(!('points' in fitted));
  assert.ok(fitted.rmsError < 0.005, JSON.stringify(fitted));
  assert.ok(fitted.features[0].maxError < 0.01);
  assert.ok(fitted.beforeRmsError > 4);
  assert.ok(fitted.features[0].beforeMeanError > 4);
  assert.ok(fitted.features[0].afterMeanError < 0.005);
  snap = await readSnapshot(context);
  for (const sample of samples) {
    const landed = rigGeometry(snap, x).point('right', sample.from);
    assert.ok(Math.hypot(landed[0] - sample.to[0], landed[1] - sample.to[1]) < 0.01);
  }

  const sheet = await call(view, { frames: [{ label: 'Rest', params: {} }, { label: 'Turn', params: x }],
    only: ['face/'], hidden: ['face/eyes/right'], size: 128, output: 'sheet.png' });
  assert.equal(sheet.revision, fitted.revision);
  assert.deepEqual(Object.keys(sheet).sort(), ['revision', 'savedPath']);
  const { width, height } = await sharp(sheet.savedPath).metadata();
  assert.deepEqual([width, height], [256, 152]);
  const paint = await alphaAt(sheet.savedPath, 26, 24 + 27);
  assert.ok(paint[0] > 200 && paint[1] < 60, 'the selected layer contributes real WebGL pixels');
  const clipped = await alphaAt(sheet.savedPath, 34, 24 + 34);
  assert.ok(clipped[0] < 100, 'the inverted mask excludes its center in the rendered pixels');
  const hidden = await alphaAt(sheet.savedPath, 90, 24 + 30);
  assert.ok(hidden[1] < 80, 'the excluded green layer is absent');
  const wire = await call(view, { frames: [{ params: x }], only: ['eyes'], hidden: ['left'],
    mode: 'wireframe', overlayNodes: ['faceWarp', 'pivot', 'right'], crop: [8, 8, 120, 64], size: 224 });
  assert.ok(!('videoPath' in wire));
  const wirePixels = await sharp(wire.savedPath).ensureAlpha().raw().toBuffer();
  assert.ok(wirePixels.some((n, i) => i % 4 === 3 && n > 0));
  const edge = await call(view, { frames: [{ params: x }], only: ['right'], mode: 'edge', reference, size: 128 });
  const edgePixels = await sharp(edge.savedPath).ensureAlpha().raw().toBuffer();
  const hasColor = (test: (r: number, g: number, b: number) => boolean) =>
    edgePixels.some((n, i) => i % 4 === 0 && test(n, edgePixels[i + 1], edgePixels[i + 2]));
  assert.ok(hasColor((r, g, b) => r < 100 && g > 150 && b > 200), 'model contour');
  assert.ok(hasColor((r, g, b) => r > 200 && g < 175 && b < 120), 'reference contour');
  const wirePreview = await call(view, { frames: [{ params: {} }], size: 128, mode: 'wireframe', only: ['left'] });
  assert.ok(!('frames' in wirePreview));
  assert.equal(exports.length, 1);
  assert.deepEqual((await readdir(step)).sort(), ['.cache', 'character.kra', 'deformers.json', 'forms', 'parameters.json', 'reference.png', 'shadow', 'sheet.png', 'workspace']);
});

test('current KRA UUIDs and tight bounds refresh by content hash', async t => {
  const { taskRoot, context, kra, exports } = await fixture(t);
  const inspect = createInspectRigTool(context);
  const original = await call(inspect, {});
  const right = original.layers.find((l: { uuid: string }) => l.uuid === 'right');
  assert.deepEqual(right.bbox, boxes.right);
  await writeKra(kra, 'changed');
  const refresh = await call(inspect, {});
  assert.equal(refresh.layers.some((l: { uuid: string }) => l.uuid === 'right'), false);
  assert.deepEqual(refresh.layers.find((l: { uuid: string }) => l.uuid === 'changed').bbox, boxes.changed);
  assert.notEqual(refresh.revision, original.revision);
  assert.equal(exports.length, 2);
  const cache = join(taskRoot, '.cache', 'rig-preview');
  const dirs = (await readdir(cache)).filter(n => /^v2-[a-f0-9]{64}$/.test(n));
  assert.equal(dirs.length, 2);
  for (const dir of dirs) {
    const manifest = JSON.parse(await readFile(join(cache, dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.kraHash, dir.slice(3));
  }
});

test('view_rig fits visible paint and host movement around a fixed center and keeps half-body framing', async t => {
  const { context } = await fixture(t);
  const snapshot = await readSnapshot(context);
  const frame = evaluateRig(snapshot);
  assert.deepEqual(paintBounds(frame, snapshot), [24, 24, 104, 116]);
  const evaluator = createPaintEvaluator(snapshot);
  const shadows = createShadowVisibility(snapshot.layers, null);
  const plan = previewFraming(snapshot, evaluator, shadows);
  const upper = plan.fit(128, 64, { framing: 'half' }), narrow = plan.fit(64, 128, { framing: 'half' });
  assert.ok(upper.y0 < 24 && upper.y0 + upper.height < 116, 'half keeps the top and crops below the waist');
  assert.ok(Math.abs(upper.y0 + upper.height - narrow.y0 - narrow.height) < 1e-6);
  const vtube = { ParameterSettings: [], ModelPositionMovement: {
    Use: true, X: 5, Y: -5, Z: -10, SmoothingX: 0, SmoothingY: 0, SmoothingZ: 0,
  } };
  const host = createPositionMovementMapper(vtube).map({ FacePositionX: 10, FacePositionY: 10, FacePositionZ: -10 });
  const shot = plan.fit(240, 120, { vtube });
  assert.equal(shot.width, 2 * shot.height);
  assert.equal(shot.x0 + shot.width / 2, 64);
  assert.equal(shot.y0 + shot.height / 2, 64);
  const view = applyPositionMovementRect(shot, host, snapshot.canvas);
  assert.ok(view.x0 < 24 && view.x0 + view.width > 104 && view.y0 < 24 && view.y0 + view.height > 116);
  assert.ok(Math.abs((116 - view.y0) / view.height * 120 - 119) < 1e-6, 'host zoom is included exactly once');
  const zoom = plan.fit(240, 120, { vtube, zoom: 2, center: [11, 30] });
  assert.equal(zoom.width, shot.width / 2);
  assert.equal(zoom.x0 + zoom.width / 2, 11);
  assert.equal(zoom.y0 + zoom.height / 2, 30);
  assert.deepEqual(plan.fit(240, 120, { vtube }), shot);
  snapshot.layers.find(layer => layer.uuid === 'face')!.visible = false;
  assert.deepEqual(paintBounds(frame, snapshot), boxes.body, 'a hidden ancestor excludes its children');
});

test('view_rig and live framing cover a lean with the face still pointing forward', async t => {
  const { context } = await fixture(t);
  const base = await readSnapshot(context);
  const ids = ['ParamAngleX', 'ParamBodyAngleX', 'ParamAngleZ'];
  assert.equal(base.parameters.version, 2);
  base.parameters.parameters = ids.map(id => ({ ...param(id), kind: 'ordinary' }));
  base.parameters.objects.right = { grid: { source: 'lean',
    axes: ids.map(id => ({ ...axis(id, [0, 10]), outOfRange: 'disable' })),
    keyforms: Object.fromEntries(Array.from({ length: 8 }, (_, i) =>
      [i.toString(2).padStart(3, '0').split('').join(','), i === 3 ? 'lean' : 'rest'])) } };
  base.forms.set('lean', createFormGroup('lean', {
    lean: { right: { cols: 1, rows: 1, points: [[150, 24], [174, 24], [150, 48], [174, 48]] } },
  }));
  const evaluator = createPaintEvaluator(base);
  const plan = previewFraming(base, evaluator, createShadowVisibility(base.layers, null));
  const live = plan.fit(128, 128);
  assert.ok(live.x0 + live.width > 174);
  const lean = evaluator.evaluate({ ParamBodyAngleX: 10, ParamAngleZ: 10 });
  assert.ok(paintBounds(lean, base)![2] < live.x0 + live.width);
  assert.deepEqual(plan.fit(128, 128), live);
});

test('v2 framing includes a BlendShape at an interior key with its weight constraint open', async t => {
  const { context } = await fixture(t);
  const base = await readSnapshot(context);
  assert.equal(base.parameters.version, 2);
  base.parameters.parameters = [
    { ...param('ParamAngleX'), kind: 'ordinary' },
    { id: 'ParamLift', kind: 'blend_shape', min: 0, default: 0, max: 1 },
  ];
  base.parameters.objects.right = { blendShapes: { ParamLift: {
    source: 'lift', deltas: [{ value: 0.5, pose: 'reach' }, { value: 1, pose: 'lower' }],
    constraints: [{ parameterId: 'ParamAngleX', keys: [0, 10, 30], weights: [0, 1, 0] }],
  } } };
  base.forms.set('lift', createFormGroup('lift', {
    reach: { right: { cols: 1, rows: 1, points: [[150, 24], [174, 24], [150, 48], [174, 48]] } },
    lower: { right: { cols: 1, rows: 1, points: [[80, 25], [104, 25], [80, 49], [104, 49]] } },
  }));
  const evaluator = createPaintEvaluator(base);
  const shot = previewFraming(base, evaluator, createShadowVisibility(base.layers, null)).fit(128, 128);
  const peak = paintBounds(evaluator.evaluate({ ParamLift: 0.5, ParamAngleX: 10 }), base)!;
  assert.equal(peak[2], 174);
  assert.ok(peak[2] < shot.x0 + shot.width);
});

test('view_rig keeps both sides of a roll in a single fixed shot, including between video keys', async t => {
  await ensureFFmpeg({ signal: t.signal });
  const { context, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  assert.equal(base.parameters.version, 1);
  base.deformers.deformers.push({ id: 'neck', kind: 'rotation', parent: null, pivot: [64, 112] });
  base.deformers.parents = { right: 'neck' };
  base.parameters.parameters = [param('ParamAngleZ')];
  base.parameters.bindings = [{ id: 'roll', mode: 'primary', source: 'roll',
    axes: [axis('ParamAngleZ', [-30, 0, 15, 30])], keyforms: { 0: 'right', 1: 'rest', 2: 'left', 3: 'rest' } }];
  base.forms.set('roll', createFormGroup('roll', {
    left: { neck: { rotation: { angle: -90 } } }, right: { neck: { rotation: { angle: 90 } } },
  }));
  await saveStepSnapshot(context.taskRoot, step, base);
  const view = createViewRigTool(context);
  const poses = [15, -30].map(ParamAngleZ => ({ params: { ParamAngleZ } }));
  // The green square rotates entirely outside [0,128]. The red square stays
  // still and must keep the same screen position throughout the take.
  const sheet = await call(view, { frames: poses, size: 128 });
  const single = await call(view, { frames: [poses[0]], crop: 'full', size: 128 });
  const cell = await sharp(sheet.savedPath).extract({ left: 0, top: 24, width: 128, height: 128 }).removeAlpha().raw().toBuffer();
  const separate = await sharp(single.savedPath).flatten({ background: '#20242b' }).raw().toBuffer();
  assert.ok(separate.equals(cell));
  assert.ok((await alphaAt(sheet.savedPath, 20, 24 + 76))[1] > 180);
  assert.ok((await alphaAt(sheet.savedPath, 128 + 108, 24 + 108))[1] > 180);
  for (const x of [0, 128]) assert.ok((await alphaAt(sheet.savedPath, x + 50, 24 + 50))[0] > 200);
  const local = await call(view, { frames: [poses[0]], crop: [0, 0, 128, 128], only: ['right'], size: 128 });
  assert.equal((await sharp(local.savedPath).stats()).channels[3].max, 0);
  const enlarged = await call(view, { frames: [poses[0]], crop: 'half', zoom: 3, center: [-12, 84], size: 128 });
  assert.ok((await alphaAt(enlarged.savedPath, 64, 32))[1] > 180);
  for (const input of [{ crop: 'head' }, { zoom: 0 }, { center: [1] }, { crop: [0, 0, 64, 64], zoom: 2 }]) {
    await assert.rejects(view.execute({ frames: poses, ...input }, signal));
  }
  const motion = await call(view, { crop: 'full', size: 128, frames: [
    { time: 0, params: { ParamAngleZ: 0 } }, { time: 2 / fps, params: { ParamAngleZ: 30 } },
  ] });
  const page = await createVideoViewTool().execute({ path: motion.videoPath, fps }, signal);
  const attachment = page.contentItems[1];
  assert.equal(attachment.type, 'inputImage');
  const video = Buffer.from(attachment.imageUrl.split(',')[1], 'base64');
  assert.ok((await alphaAt(video, 128 + 20, 24 + 76))[1] > 180);
  for (const x of [0, 128]) assert.ok((await alphaAt(video, x + 50, 24 + 50))[0] > 200);
  assert.deepEqual((await readSnapshot(context)).deformers, base.deformers);

  // Both endpoints coincide, but the interpolated mesh swings well below the canvas.
  base.forms.get('roll')!.poses.left.neck.rotation!.angle = 360;
  const evaluator = createPaintEvaluator(base);
  const shot = previewFraming(base, evaluator, createShadowVisibility(base.layers, null)).fit(240, 120);
  const halfway = paintBounds(evaluator.evaluate({ ParamAngleZ: 7.5 }), base)!;
  assert.ok(halfway[3] > 190 && halfway[3] < shot.y0 + shot.height);
});

test('view_rig composites KRA group opacity and inherited alpha once, as in Studio', async t => {
  const { context, kra } = await fixture(t);
  const xml = `<DOC><IMAGE width="128" height="128"><layers>
    <layer uuid="{eyes}" name="eyes" nodetype="grouplayer" opacity="128"><layers>
      <layer uuid="{mask}" name="highlight" nodetype="paintlayer" alphainherit="1"/>
      <layer uuid="{left}" name="left" nodetype="paintlayer" opacity="128"/>
      <layer uuid="{right}" name="right" nodetype="paintlayer"/>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  await writeFile(kra, zipSync({ 'maindoc.xml': strToU8(xml) }));
  const result = await call(createViewRigTool(context), { frames: [{ params: {} }], size: 128 });
  const pixel = (x: number) => alphaAt(result.savedPath, x, 34);
  assert.ok(Math.abs((await pixel(90))[3] - 128) <= 1, 'opaque sibling receives group opacity once');
  assert.ok(Math.abs((await pixel(26))[3] - 64) <= 1, 'local opacity combines with group opacity');
  const [r, g, b, a] = await pixel(34);
  assert.ok(Math.abs(a - 64) <= 1 && Math.min(r, g, b) > 245, 'white inherits the base alpha without a second mesh clip');
});

test('view_rig clips a linked shadow to its receiver and removes it with either endpoint or an explicit hide', async t => {
  const { taskRoot, context, kra } = await fixture(t);
  // The red patch extends past the white receiver on all sides. The green
  // caster is separate so it cannot cover either sample.
  const xml = `<DOC><IMAGE width="128" height="128"><layers>
    <layer uuid="{left}" name="shadow" nodetype="paintlayer"/>
    <layer uuid="{mask}" name="receiver" nodetype="paintlayer"/>
    <layer uuid="{right}" name="caster" nodetype="paintlayer"/>
  </layers></IMAGE></DOC>`;
  await writeFile(kra, zipSync({ 'maindoc.xml': strToU8(xml) }));
  await writeFile(join(taskRoot, 'shadows.json'), JSON.stringify({
    version: 2,
    shadows: [{ id: 'fixture-shadow', shadowLayerUuid: 'left',
      casterLayerUuids: ['right'], receiverLayerUuids: ['mask'] }],
  }));
  const view = createViewRigTool(context);
  const sample = async (hidden: string[]) => {
    const result = await call(view, { frames: [{ params: {} }], only: ['right', 'mask'], hidden, size: 128 });
    assert.equal((await alphaAt(result.savedPath, 26, 34))[3], 0, 'no shadow outside the receiver');
    return alphaAt(result.savedPath, 34, 34);
  };
  const [r, g, b, a] = await sample([]);
  assert.ok(r > 200 && g < 100 && b < 100 && a === 255, 'linked shadow over the receiver');
  assert.deepEqual(await sample(['right']), [255, 255, 255, 255], 'caster hidden');
  assert.equal((await sample(['mask']))[3], 0, 'receiver hidden');
  assert.deepEqual(await sample(['left']), [255, 255, 255, 255], 'shadow hidden');
});

test('v2 Warp shares divisions across sources and explicitly resamples every key and delta together', async t => {
  const { context } = await fixture(t);
  const form = await createEditFormTool(context), edit = await createEditParameterTool(context);
  const targetId = 'hair', ids = [targetId], pose = 'turn';
  let { revision } = await call(createEditDeformerTool(context), { revision: (await readRig(context)).revision, operations: [
    { op: 'create_warp', id: targetId, bbox: boxes.left, targets: ['left'] },
  ] });
  ({ revision } = await call(edit, { revision, operations: [
    { op: 'set_grid', targetIds: ids, grid: { source, axes: [axis('ParamAngleX', [0, 10])], keyforms: { 0: 'rest', 1: pose } } },
    { op: 'create_parameter', parameter: { id: 'HairWave', kind: 'blend_shape', min: 0, default: 0, max: 1 } },
    { op: 'set_blend_shape', targetIds: ids, blendShape: { parameterId: 'HairWave', source: 'wind', deltas: [{ value: 1, pose: 'wave' }] } },
  ] }));
  ({ revision } = await call(form, { revision, source, pose, operations: [
    { op: 'transform', targetId, cols: 3, rows: 2, translate: [2, 0] },
    { op: 'transform', targetId: 'left', cols: 1, rows: 1, translate: [0, 1] },
  ] }));
  const wave = { source: 'wind', pose: 'wave' };
  const bend = { op: 'drag', targetId, col: 1, row: 1, delta: [0, 1], radius: 0.4 };
  await assert.rejects(form.execute({ ...wave, revision, operations: [{ ...bend, cols: 2, rows: 2 }] }, signal), /3x2/);
  assert.equal((await readRig(context)).revision, revision);
  const saved = await call(form, { ...wave, revision, operations: [bend] });
  assert.equal(saved.nodes[0].pointCount, 12);
  revision = saved.revision;
  const resize = { op: 'resample', targetId, cols: 6, rows: 4 };
  for (const op of [resize, { ...resize, scope: 'warp', targetId: 'left' },
    ...[true, false].map(exact => ({ ...resize, scope: 'warp', exact }))]) {
    await assert.rejects(form.execute({ revision, source, pose, operations: [op] }, signal), /one grid|does not accept exact|v2 Warp/);
    assert.equal((await readRig(context)).revision, revision);
  }
  const before = await readSnapshot(context);
  const changed = await call(form, { revision, source, pose, operations: [{ ...resize, scope: 'warp' }] });
  assert.deepEqual(changed.resampled[0], {
    targetId, cols: 6, rows: 4, changedPosesBySource: { [source]: 1, wind: 1 }, maxControlPointErrorPx: 0,
  });
  const after = await readSnapshot(context);
  assert.deepEqual(after.parameters, before.parameters);
  const turn = resolveGroup(after.forms, source).poses.turn;
  assert.deepEqual(turn.left, resolveGroup(before.forms, source).poses.turn.left);
  for (const f of [turn.hair, resolveGroup(after.forms, 'wind').poses.wave.hair]) {
    assert.deepEqual([f.cols, f.rows, f.points!.flat().length], [6, 4, 70]);
  }
  const sample = (s: StepSnapshot) => evaluateRig(s, { ParamAngleX: 5, HairWave: .7 }).drawables.find(d => d.id === 'left')!.positions;
  assert.deepEqual(sample(after), sample(before));
  const reduced = await call(form, { revision: changed.revision, source, pose, operations: [{ ...resize, scope: 'warp', cols: 2 }] });
  // The old peak was +1px at u=1/3. Its new height interpolates from 0 to +0.5 at u=1/2.
  assert.ok(Math.abs(reduced.resampled[0].maxControlPointErrorPx - 2 / 3) < 1e-5);
  assert.deepEqual(reduced.resampled[0].worst, { source: 'wind', pose: 'wave', col: 2, row: 2 });
  assert.equal(resolveGroup((await readSnapshot(context)).forms, 'wind').poses.wave.hair.cols, 2);

  // An existing mixed draft stays readable. Changing an unrelated mesh leaves it intact.
  const path = join(context.taskRoot, 'forms', 'wind.json');
  const mixed = JSON.stringify(resolveGroup(before.forms, 'wind'));
  await writeFile(path, mixed);
  const other = await call(form, { revision: (await readRig(context)).revision, source, pose, operations: [
    { op: 'transform', targetId: 'left', translate: [0, 1] },
  ] });
  assert.equal(await readFile(path, 'utf8'), mixed);
  await call(form, { revision: other.revision, source, pose, operations: [{ ...resize, scope: 'warp' }] });
  assert.equal(resolveGroup((await readSnapshot(context)).forms, 'wind').poses.wave.hair.cols, 6);
});

test('edit_form applies existing geometry to a pose before local refinements', async t => {
  const { context } = await fixture(t);
  const inspect = createInspectRigTool(context), deform = createEditDeformerTool(context), form = await createEditFormTool(context);
  let { revision } = await call(inspect, {});
  ({ revision } = await call(deform, { revision, operations: [
    { op: 'create_rotation', id: 'pivot', pivot: [60, 40] },
    { op: 'create_warp', id: 'warp', bbox: boxes.left, targets: ['left'] },
  ] }));
  ({ revision } = await call(form, { revision, source, pose: 'left-turn', operations: [
    { op: 'transform', targetId: 'warp', cols: 2, rows: 2, translate: [-2, 0] },
    { op: 'set_rotation', targetId: 'pivot', rotation: { translate: [2, 0], angle: 10, scale: 1.5 } },
    { op: 'set_appearance', targetId: 'left', appearance: { opacity: 0.2 } },
  ] }));
  ({ revision } = await call(form, { revision, source, pose: 'up-tilt', operations: [
    { op: 'transform', targetId: 'warp', translate: [0, -3] },
    { op: 'set_rotation', targetId: 'pivot', rotation: { origin: [60, 39], angle: -3, scale: 2 } },
  ] }));
  const saved = async () => resolveGroup((await readSnapshot(context)).forms, source).poses;
  const before = await saved();
  const combined = await call(form, { revision, source, pose: 'left-up', operations: [
    { op: 'apply_deformation', sourcePose: 'left-turn' },
    { op: 'apply_deformation', sourcePose: 'up-tilt' },
    { op: 'drag', targetId: 'warp', row: 0, col: 0, delta: [1, 0] },
  ] });
  assert.deepEqual(combined.nodes.map((node: { targetId: string }) => node.targetId).sort(), ['pivot', 'warp']);
  const after = await saved(), corner = after['left-up'];
  assert.deepEqual(after['left-turn'], before['left-turn']);
  assert.deepEqual(after['up-tilt'], before['up-tilt']);
  assert.equal(corner.left, undefined);
  assert.deepEqual([corner.warp.cols, corner.warp.rows], [2, 2]);
  assert.deepEqual(corner.warp.points!.flat().slice(0, 4), [23, 21, 34, 21]);
  assert.deepEqual(corner.pivot.rotation, { origin: [62, 39], angle: 7, scale: 3, reflectX: false, reflectY: false });
  const single = await call(form, { revision: combined.revision, source, pose: 'left-down', operations: [
    { op: 'apply_deformation', sourcePose: 'left-turn', targetId: 'warp' },
  ] });
  assert.deepEqual(single.nodes.map((node: { targetId: string }) => node.targetId), ['warp']);
  assert.deepEqual((await saved())['left-down'].warp, before['left-turn'].warp);
  const scaled = await call(form, { revision: single.revision, source, pose: 'scaled', operations: [
    { op: 'apply_deformation', sourcePose: 'left-turn', factor: .5 },
    { op: 'apply_deformation', sourcePose: 'up-tilt', factor: -1, targetId: 'warp' },
  ] });
  const half = (await saved()).scaled;
  assert.deepEqual(half.warp.points!.flat().slice(0, 4), [23, 27, 35, 27]);
  assert.deepEqual(half.pivot.rotation?.translate, [1, 0]);
  assert.equal(half.pivot.rotation?.angle, 5);
  assert.ok(Math.abs(half.pivot.rotation!.scale! - Math.sqrt(1.5)) < 1e-6);
  await call(form, { revision: scaled.revision, source, pose: 'scaled', operations: [
    { op: 'apply_deformation', sourcePose: 'scaled', factor: 1.5, targetId: 'warp' },
    { op: 'apply_deformation', sourcePose: 'scaled', factor: 0 },
  ] });
  const final = await saved();
  assert.deepEqual(final.scaled.warp.points!.flat().slice(0, 4), [21.5, 31.5, 33.5, 31.5]);
  assert.deepEqual(final.scaled.pivot, half.pivot);
  assert.deepEqual(final['left-turn'], before['left-turn']);
});

test('a batch of form edits writes one revision and rolls back if a later pose fails', async t => {
  const { context } = await fixture(t);
  const inspect = await createInspectParametersTool(context), form = await createEditFormTool(context);
  const initial = await call(inspect, {});
  const up = { pose: 'up', operations: [{ op: 'transform', targetId: 'left', translate: [0, -4] }] };
  const down = { pose: 'down', operations: [{ op: 'transform', targetId: 'left', translate: [0, 4] }] };
  await assert.rejects(() => call(form, { revision: initial.revision, source, poses: [up, {
    ...down, operations: [{ op: 'transform', targetId: 'missing', translate: [0, 4] }],
  }] }), /missing/i);
  assert.equal((await call(inspect, {})).revision, initial.revision);
  const request = { revision: initial.revision, source, poses: [up, down] };
  await assert.rejects(call(form, { ...request, ...up }), /either one pose/);
  await assert.rejects(call(form, { ...request, params: {} }), /either one pose/);
  await assert.rejects(call(form, { ...request, poses: [up, up] }), /distinct poses/);
  const batch = await call(form, request);
  assert.deepEqual(batch.poses.map((item: { pose: string }) => item.pose), ['up', 'down']);
  assert.notEqual(batch.revision, initial.revision);
  assert.deepEqual((await call(inspect, { include: ['forms'] })).forms[0].poses.sort(), ['down', 'up']);
  assert.ok(batch.poses.every((entry: { nodes: { pointCount: number; form: object }[] }) =>
    entry.nodes[0].pointCount === 9 && !('points' in entry.nodes[0].form)));
  const compact = await call(form, {
    revision: batch.revision, source, ...up,
  });
  assert.equal(compact.nodes[0].pointCount, 9);
  assert.equal(compact.nodes[0].form.points, undefined);
  assert.ok((await readSnapshot(context)).forms.get(source)!.poses.up.left.points);
});

test('local inspection and cross-group mirroring keep the source and destination rest geometry separate', async t => {
  const { context, kra } = await fixture(t);
  await writeKra(kra, 'changed');
  const inspect = await createInspectParametersTool(context), form = await createEditFormTool(context);
  let { revision } = await call(inspect, {});
  ({ revision } = await call(createEditDeformerTool(context), { revision, operations: [
    { op: 'create_warp', id: 'eye-warp', targets: ['left', 'changed'] },
    { op: 'set_layer_override', targetId: 'left', override: { clip: { by: ['mask'] }, mesh: [3, 2] } },
  ] }));
  ({ revision } = await call(form, { revision, source: 'left-eye', pose: 'close', operations: [
    { op: 'transform', targetId: 'left', cols: 1, rows: 1, translate: [2, 3] },
  ] }));
  const local = await call(inspect, { targetIds: ['left'], sources: ['left-eye'], include: ['layers', 'deformers', 'forms'] });
  assert.deepEqual(local.layers.map((layer: { uuid: string }) => layer.uuid).sort(), ['left', 'mask']);
  assert.deepEqual(local.layers.find((layer: { uuid: string }) => layer.uuid === 'left').mesh, [3, 2]);
  assert.deepEqual(local.deformers.map((node: { id: string }) => node.id), ['eye-warp']);
  assert.deepEqual(local.forms[0].authored.close, ['left']);
  assert.equal(local.revision, revision);
  const summary = await call(inspect, {});
  assert.deepEqual(summary.forms, ['left-eye']);
  const body = await call(inspect, { pathPrefix: 'body' });
  assert.deepEqual(body.layers.map((layer: { uuid: string }) => layer.uuid), ['body']);
  assert.deepEqual(Object.keys(body).sort(), ['layers', 'revision']);
  const other = await call(inspect, { sources: ['left-eye'] });
  assert.deepEqual(other.forms, local.forms);
  assert.ok(!('layers' in other) && !('deformers' in other));
  const target = await call(inspect, { targetIds: ['left'] });
  assert.deepEqual(target.layers, local.layers);
  assert.deepEqual(target.forms, local.forms);
  assert.ok(!('shadows' in target));
  assert.equal((await call(inspect, { include: ['layers'] })).layers.length, 6);
  assert.equal((await call(inspect, { bindingStatus: 'all' })).layers.length, 6);
  const combined = await call(inspect, { pathPrefix: 'body', sources: ['left-eye'] });
  assert.deepEqual(combined.layers, body.layers);
  assert.deepEqual(combined.forms, other.forms);
  assert.ok(!('deformers' in combined));

  const request = { revision, source: 'right-eye', pose: 'close', operations: [
    { op: 'mirror', sourceGroup: 'left-eye', sourcePose: 'close', sourceTargetId: 'left', targetId: 'changed' },
  ] };
  const upstream = await readSnapshot(context);
  const result = await call(await createEditFormTool(context), request);
  assert.equal(result.nodes[0].pointCount, 4);
  const next = await readSnapshot(context);
  assert.deepEqual(next.forms.get('right-eye')!.poses.close.changed.points, [[73, 21], [105, 21], [73, 47], [105, 47]]);
  assert.deepEqual(next.forms.get('left-eye'), upstream.forms.get('left-eye'));
});

test('an opening lattice can use a lower positive floor without accepting folds', async t => {
  const { context } = await fixture(t);
  const { revision } = await call(createInspectRigTool(context), {});
  const request = { revision, source: 'eye-opening', pose: 'closed', operations: [
    { op: 'transform', targetId: 'left', scale: [1, 0.06] },
  ] };
  await assert.rejects(call(await createEditFormTool(context), request), /minimum Jacobian 0.0600, required 0.28/);
  const scoped = await createEditFormTool({ ...context, latticeJacobianFloors: new Map([['left', 0.02]]) });
  const edited = await call(scoped, request);
  assert.equal(edited.nodes[0].targetId, 'left');
  await assert.rejects(call(scoped, { ...request, revision: edited.revision, operations: [
    { op: 'set_points', targetId: 'left', cols: 1, rows: 1, points: [[48, 24], [24, 24], [48, 48], [24, 48]] },
  ] }), /folded/);
});

test('stale and concurrent writes and local catalog', async t => {
  const { context } = await fixture(t);
  const inspect = createInspectRigTool(context), deform = createEditDeformerTool(context), form = await createEditFormTool(context);
  const initial = await call(inspect, {});
  const updates = await Promise.allSettled([36, 64].map(value => call(deform, {
    revision: initial.revision, operations: [{ op: 'set_axis', axis: value }],
  })));
  assert.equal(updates.filter(result => result.status === 'fulfilled').length, 1);
  const failed = updates.find(result => result.status === 'rejected')!;
  assert.match(String(failed.reason), /Stale rig revision/);
  let { revision } = await call(inspect, {});
  await assert.rejects(call(form, { revision, source, pose: 'rest', operations: [{ op: 'transform', targetId: 'left' }] }), /other than rest/);
  await assert.rejects(call(form, { revision, source, pose: 'bad', operations: [
    { op: 'set_points', targetId: 'left', cols: 1, rows: 1, points: [[48, 24], [24, 24], [48, 48], [24, 48]] },
  ] }), /folded/);
  assert.equal((await call(inspect, {})).revision, revision);
  ({ revision } = await call(form, { revision, source, pose: 'turn', operations: [
    { op: 'set_appearance', targetId: 'left', appearance: { opacity: 0.8 } },
  ] }));
  ({ revision } = await call(await createEditParameterTool(context), { revision, operations: [
    { op: 'set_grid', targetIds: ['left'], grid: { source, axes: [axis('ParamAngleX', [0, 30])], keyforms: { 0: 'rest', 1: 'turn' } } },
  ] }));
  assert.ok(!JSON.stringify(deform.inputSchema).includes('insert_keyform'));
  await assert.rejects(call(deform, { revision, operations: [
    { op: 'set_axis', axis: 12 },
    { op: 'insert_keyform', bindingId: 'headXY', axisIndex: 0, value: 15 },
  ] }), /Unknown deformer operation/);
  assert.equal((await call(inspect, {})).revision, revision);
  const shared = new ToolCatalog();
  for (const name of ['inspect_rig', 'inspect_physics', 'edit_deformer', 'edit_motion', 'edit_expression', 'edit_vtube', 'edit_form', 'fit_form', 'inspect_paramaters', 'view_rig']) assert.ok(shared.names().includes(name));
});

test('ArtMesh fits invert non-affine ancestors, anneal conflicts, and reject folds', async t => {
  const { context } = await fixture(t);
  const snapshot = await readSnapshot(context);
  const bbox: Bbox = [0, 0, 128, 128];
  const bend = Array.from(buildRestLattice(bbox, 2, 2), (value, i) => i % 2 === 0 && i === 8 ? value + 13 : value);
  const s: StepSnapshot = {
    ...snapshot,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [{ kind: 'warp', id: 'bent', parent: null, bbox }],
      parents: { left: 'bent' } },
    forms: new Map([['example', createFormGroup('example', { drawn: { bent: { cols: 2, rows: 2, points: bend } } })]]),
    parameters: { version: 1, kind: 'parameters', parameters: [param('ParamAngleX')],
      bindings: [{ id: 'xy', source: 'example', mode: 'primary', axes: [{ parameterId: 'ParamAngleX', keys: [0, 30] }],
        keyforms: { '0': 'rest', '1': 'drawn' } }] },
  };
  const params = { ParamAngleX: 30 }, parent = rigGeometry(s, params).parentSpace('left');
  const from = [[24, 24], [48, 24], [24, 48], [48, 48]] as Vec2[];
  const visible = { id: 'visible', part: 'left', samples: from.map(p => ({ from: p, to: parent.point([p[0] + 3, p[1] + 2]) })) };
  const occluded = { id: 'prior', part: 'left', visibility: 'occluded' as const, weight: 10,
    samples: from.map(p => ({ from: p, to: parent.point([p[0] - 15, p[1] - 9]) })) };
  const opts = { source: 'example', pose: 'drawn', targetId: 'left', params, cols: 1, rows: 1 };
  const fit = fitFormToTraces(s, { ...opts, features: [visible, occluded] });
  assert.ok(fit.occludedWeightScale < 0.01);
  assert.ok(fit.features[0].rmsError < 0.1);
  const inverted = { ...visible, samples: from.map(p => ({ from: p, to: parent.point([72 - p[0], p[1]]) })) };
  assert.throws(() => fitFormToTraces(s, { ...opts, features: [inverted] }), /folded/);
});


test('Warp fitting follows the world-space tangent inherited by descendant rotations', async t => {
  const { context } = await fixture(t);
  const base = await readSnapshot(context);
  const bbox: Bbox = [12, 12, 72, 72];
  const s: StepSnapshot = {
    ...base,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [
      { kind: 'warp', id: 'rootWarp', parent: null, bbox },
      { kind: 'rotation', id: 'childRotation', parent: 'rootWarp', pivot: [22, 22] },
    ], parents: { left: 'childRotation' } },
    forms: new Map([['draft', createFormGroup('draft', { turn: { rootWarp: {
      cols: 1, rows: 1, points: Array.from(buildRestLattice(bbox, 1, 1)),
    } } })]]),
  };
  const authored = { id: 'rootWarp', form: { cols: 1, rows: 1, points: [12, 12, 72, 12, 24, 72, 84, 72] } };
  const target = rigGeometry(s, {}, authored), from = [[24, 24], [48, 24], [24, 48], [48, 48]] as Vec2[];
  const result = fitFormToTraces(s, { source: 'draft', pose: 'turn', targetId: 'rootWarp', smoothness: 0.001,
    features: [{ id: 'rotated leaf', part: 'left', samples: from.map(p => ({ from: p, to: target.point('left', p) })) }],
  });
  assert.ok(result.maxError < 0.025, JSON.stringify(result.features));
  const projected = rigGeometry(s, {}, { id: 'rootWarp', form: result });
  for (const p of from) {
    const [x, y] = target.point('left', p), [px, py] = projected.point('left', p);
    assert.ok(Math.hypot(x - px, y - py) < 0.025);
  }
});

test('shared rig implementations sit beside registered tool schemas', async () => {
  const catalog = new ToolCatalog();
  const entries = await readdir(toolsDirectory, { withFileTypes: true });
  assert.deepEqual(catalog.names(), entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort());
  for (const name of ['inspect_rig', 'inspect_physics', 'edit_deformer', 'edit_motion', 'edit_expression', 'edit_vtube', 'edit_form', 'fit_form', 'inspect_paramaters', 'view_rig']) {
    assert.ok((await readdir(join(toolsDirectory, name))).includes('index.ts'));
    assert.equal(catalog.get(name).inputSchema.type, 'object');
  }
  for (const name of ['rig.ts', 'rig-bindings.ts', 'rig-context.ts', 'rig-form-state.ts', 'rig-preview.ts']) {
    assert.ok(entries.some(entry => entry.isFile() && entry.name === name));
  }
});

test('fit reports default weights and before/after canvas errors without launching Chromium for raw samples', async t => {
  const { context } = await fixture(t);
  const revision = (await call(createInspectRigTool(context), {})).revision;
  const browser = t.mock.method(chromium, 'launch', () => { throw Error('Unexpected Chromium launch'); });
  const features = [
    { id: 'visible', part: 'left', samples: [{ from: [24, 24], to: [28, 27] }, { from: [48, 24], to: [52, 27] }] },
    { id: 'hidden', part: 'left', visibility: 'occluded', samples: [{ from: [24, 48], to: [28, 51] }] },
  ];
  const report = await call(createFitFormTool(context), {
    action: 'fit', revision, source: 'draft', pose: 'turn', targetId: 'left', features, cols: 1, rows: 1,
  });
  assert.equal(browser.mock.callCount(), 0);
  const { beforeRmsError, beforeMaxError, beforeMeanError, meanError, rmsError, maxError } = report;
  assert.deepEqual([beforeRmsError, beforeMaxError, beforeMeanError], [5, 5, 5]);
  assert.ok(maxError < 0.003 && rmsError < 0.003 && meanError < 0.003);
  const [visible, hidden] = report.features;
  assert.deepEqual([visible.visibility, visible.weight, visible.samples, visible.sampleCount], ['visible', 1, 2, 2]);
  assert.deepEqual([hidden.visibility, hidden.weight, hidden.samples, hidden.sampleCount], ['occluded', 0.03, 1, 1]);
  for (const feature of report.features) {
    assert.equal(feature.beforeMeanError, 5);
    assert.equal(feature.beforeMaxError, 5);
    assert.ok(feature.afterMeanError < 0.003 && feature.rmsError < 0.003);
    assert.equal(feature.maxError, feature.afterMaxError);
  }
});

test('fit uses the stronger membrane for child and secondary lattices', async t => {
  const { context } = await fixture(t);
  const base = await readSnapshot(context);
  const bbox = boxes.left;
  const rest = Array.from(buildRestLattice(bbox, 1, 1));
  const features = [{ id: 'widen', part: 'left', samples: [
    { from: [24, 24], to: [19, 24] }, { from: [48, 24], to: [53, 24] },
    { from: [24, 48], to: [19, 48] }, { from: [48, 48], to: [53, 48] },
  ] }] satisfies Parameters<typeof fitFormToTraces>[1]['features'];
  const root: StepSnapshot = {
    ...base,
    deformers: { version: 3, kind: 'deformer-tree', deformers: [{ id: 'warp', kind: 'warp', bbox, parent: null }],
      parents: { left: 'warp' } },
  };
  const child: StepSnapshot = {
    ...root,
    deformers: { ...root.deformers, deformers: [
      { id: 'parent', kind: 'rotation', parent: null, pivot: [0, 0] },
      { id: 'warp', kind: 'warp', bbox, parent: 'parent' },
    ] },
  };
  const secondary: StepSnapshot = {
    ...root,
    parameters: { version: 1, kind: 'parameters', parameters: [param('X'), param('Y')], bindings: [
      { id: 'turn', source: 'draft', mode: 'primary', axes: [{ parameterId: 'X', keys: [0, 30] }],
        keyforms: { 0: 'rest', 1: 'turn' } },
      { id: 'fine', source: 'overlay', mode: 'blend', axes: [{ parameterId: 'Y', keys: [0, 30] }],
        keyforms: { 0: 'rest', 1: 'fine' } },
    ] },
    forms: new Map([
      ['draft', createFormGroup('draft', { turn: { warp: { cols: 1, rows: 1, points: rest } } })],
      ['overlay', createFormGroup('overlay', { fine: { warp: { cols: 1, rows: 1, points: rest } } })],
    ]),
  };
  const options = { source: 'draft', pose: 'turn', targetId: 'warp', cols: 1, rows: 1, smoothness: 10, features };
  for (const [snapshot, membrane] of [[root, 2], [child, 3], [secondary, 3]] as const) {
    const result = fitFormToTraces(snapshot, { ...options, params: snapshot === secondary ? { X: 30, Y: 30 } : undefined });
    // Each corner has sample weight 16, and widening puts opposite displacements across each horizontal edge.
    const expectedDisplacement = 5 * 16 / (16 + 2 * membrane + 0.0001);
    assert.ok(Math.abs(rest[0] - result.points[0] - expectedDisplacement) < 1e-8, JSON.stringify(result));
  }
});

test('fit_form combines step-relative SVG traces, landmarks and samples, checks completion, and saves a marked PNG', async t => {
  const { context, taskRoot, step } = await fixture(t);
  const exportLayers = context.exporter!;
  context.exporter = async (...args) => {
    const layers = await exportLayers(...args);
    const hidden = layers.find(layer => layer.uuid === 'mask')!;
    await sharp({ create: { width: 600, height: 600, channels: 4, background: '#00000000' } })
      .composite([{ input: { create: { width: 300, height: 300, channels: 4, background: '#ffffff' } }, left: 150, top: 150 }])
      .png().toFile(hidden.file);
    return layers;
  };
  const inspect = createInspectRigTool(context), fit = createFitFormTool(context);
  const initial = await call(inspect, {});
  const authored = await call(createEditDeformerTool(context), { revision: initial.revision, operations: [
    { op: 'create_warp', id: 'warp', bbox: [16, 12, 80, 108], targets: ['left', 'mask'] },
  ] });
  const reference = join(taskRoot, 'reference.png');
  await sharp({ create: { width: 32, height: 32, channels: 4, background: '#444444' } }).png().toFile(reference);
  const completion = { part: 'left', source: 'M4 4 H24 V17 H4 Z', target: 'M6 5 H26 V18 H6 z' };
  const curve = { id: 'rim', part: 'left', source: 'M4 4 H5 H24', target: 'M6 5 H7 H26' };
  const trace = {
    version: 1, space: 'view', completion,
    curves: [curve, { id: 'hidden rim', part: 'left', visibility: 'occluded', source: 'M4 17 H24', target: 'M6 18 H26' }],
    landmarks: [{ id: 'corner', part: 'left', source: [4, 10], target: [6, 11] }],
    features: [{ id: 'excluded', part: 'left', samples: [{ from: [14, 4], to: [16, 5] }] }],
  };
  await writeFile(join(step, 'trace.json'), JSON.stringify(trace));
  const args = {
    revision: authored.revision, source: 'draft', pose: 'turn', targetId: 'warp',
    traceFile: 'trace.json', featureIds: ['rim', 'hidden rim', 'corner'], reference: { path: reference, bounds: [16, 12, 80, 108] as Bbox },
    features: [{ id: 'raw', part: 'left', samples: [8, 9, 10, 11, 12].map(y => ({ from: [24, y] as Vec2, to: [26, y + 1] as Vec2 })) }],
  };
  const preview = await call(fit, { ...args, action: 'inspect', size: [256, 384] });
  assert.ok(!('traces' in preview) && !('correspondence' in preview));
  assert.deepEqual(preview.features.map((f: { id: string }) => f.id), ['raw', 'rim', 'hidden rim', 'corner']);
  assert.ok(preview.savedPath.startsWith(step));
  assert.deepEqual(preview.crop, [16, 12, 80, 108]);
  assert.deepEqual(preview.alphaParts.toSorted(), ['left', 'mask']);
  assert.deepEqual(preview.completionMismatch, []);
  const snapshot = await readSnapshot(context);
  const { selected } = await traceInput(context, snapshot, args, signal);
  const rim = selected.find(row => row.feature.id === 'rim')!;
  assert.equal(rim.feature.samples.length, 16);
  assert.deepEqual(rim.feature.samples[0].from, [24, 24]);
  assert.deepEqual(rim.feature.samples.at(-1)!.to, [68, 27]);
  const markers = { source: rim.markers!.map(p => p.from), target: rim.markers!.map(p => p.to) };
  assert.deepEqual(markers.source, [[24, 24], [34, 24], [44, 24], [54, 24], [64, 24]]);
  assert.deepEqual(markers.target, [[28, 27], [38, 27], [48, 27], [58, 27], [68, 27]]);
  assert.deepEqual(selected.find(row => row.feature.id === 'raw')!.markers!.map(p => p.from),
    [[64, 36], [64, 39], [64, 42], [64, 45], [64, 48]]);

  const { data, info } = await sharp(preview.savedPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [512, 408]);
  const pixel = ([x, y]: Vec2, panel: number) => {
    const offset = ((24 + Math.round((y - 12) * 4)) * info.width + Math.round((x - 16) * 4) + panel * 256) * 4;
    return [...data.subarray(offset, offset + 3)];
  };
  const colors = [[255, 255, 255], [255, 176, 0], [0, 229, 255], [180, 138, 255], [112, 255, 112]];
  assert.deepEqual(markers.source.map((point: Vec2) => pixel(point, 0)), colors);
  assert.deepEqual(markers.target.map((point: Vec2) => pixel(point, 1)), colors);
  assert.deepEqual(pixel([29, 24], 0), [255, 49, 93]);
  assert.deepEqual(pixel([26, 63], 0), [84, 201, 255]);
  assert.deepEqual(pixel([24, 42], 0), [255, 235, 85]);
  assert.deepEqual(pixel([28, 45], 1), [255, 235, 85]);
  assert.deepEqual(pixel([32.25, 34], 0), [0, 255, 200], 'hidden layer alpha interior edge');
  assert.deepEqual(pixel([32.25, 34], 1), [68, 68, 68], 'alpha outline appears only on model');

  const mismatch = { ...completion, target: 'M6 6 H26 V18 H6 Z' };
  const loop = { id: 'loop', part: 'right', source: 'M20 20 H28 V24 H20 Z', target: 'M22 21 H30 V25 H22 z' };
  const checked = await call(fit, { ...args, targetId: undefined, action: 'inspect', completion: mismatch, curves: [loop], size: 128 });
  assert.deepEqual(checked.alphaParts.toSorted(), ['left', 'right']);
  const input = await traceInput(context, snapshot, { ...args, completion: mismatch, curves: [loop] }, signal);
  const loopSamples = input.selected.find(row => row.feature.id === loop.id)!.feature.samples;
  assert.equal(loopSamples.length, 16);
  assert.deepEqual(loopSamples[0].from, [56, 72]);
  assert.deepEqual(loopSamples.at(-1)!.from, [56, 76.5]);
  for (const id of ['rim', 'excluded']) {
    const issue = checked.completionMismatch.find((row: { id: string }) => row.id === id);
    assert.deepEqual(issue, { id, sourcePixels: 0, targetPixels: 3 });
  }
  await assert.rejects(call(fit, { ...args, action: 'fit', completion: mismatch }), /completionMismatch.*2 canvas pixels/);
  assert.equal((await call(inspect, {})).revision, authored.revision);
  await assert.rejects(call(fit, { ...args, action: 'fit', completion: { ...completion, target: 'M6 5 H26' } }), /closed.*paths/);
  await assert.rejects(call(fit, { ...args, action: 'fit', curves: [curve] }), /IDs must be nonempty and unique/);
  await assert.rejects(call(fit, { ...args, action: 'fit', featureIds: ['raw'] }), /featureIds.*traceFile/);
  await assert.rejects(call(fit, { ...args, action: 'fit',
    curves: Array.from({ length: 127 }, (_, i) => ({ ...curve, id: 'curve-' + i })),
  }), /128 curves/);
  await assert.rejects(call(fit, { ...args, action: 'fit',
    curves: [{ ...curve, id: 'too long', source: 'M0 0' + ' '.repeat(31_996) }],
  }), /32,000 characters/);
  await writeFile(join(taskRoot, 'large.json'), 'é'.repeat(500_001));
  await assert.rejects(call(fit, { ...args, action: 'fit', traceFile: 'large.json' }), /1,000,000 bytes/);
  const result = await call(fit, { ...args, action: 'fit', traceFile: context.stepDir + '/trace.json', cols: 1, rows: 1 });
  assert.ok(result.rmsError < 0.001, JSON.stringify(result));
  assert.ok(Math.abs(result.beforeRmsError - 5) < 1e-5);
  assert.deepEqual(result.features.map((row: { id: string }) => row.id), ['raw', 'rim', 'hidden rim', 'corner']);
  assert.notEqual(result.revision, authored.revision);
});

test('ArtMesh mesh override, curved-Warp auto density floor, asymmetric/self mirror, brush, and fit_form anchor slicing', async t => {
  const { taskRoot, context, step } = await fixture(t);
  const inspect = createInspectRigTool(context), deform = createEditDeformerTool(context);
  const form = await createEditFormTool(context), fit = createFitFormTool(context);
  // Shift the right layer's bbox slightly in KRA? No: use two asymmetric warps around axis=64 to test exact asymmetry!
  let rev = (await call(inspect, {})).revision;
  const setup = await call(deform, { revision: rev, operations: [
    { op: 'set_axis', axis: 64 },
    { op: 'create_warp', id: 'curvedFace', bbox: [16, 12, 112, 108], targets: ['left'] },
    { op: 'create_warp', id: 'eyeL', bbox: [20, 24, 52, 48] },
    // Deliberately asymmetric opposite-side bbox (narrower by 4px and 3px lower than exact mirror [76, 24, 108, 48])
    { op: 'create_warp', id: 'eyeR', bbox: [78, 27, 106, 51] },
    { op: 'set_mirror_pair', first: 'eyeL', second: 'eyeR' },
  ] });
  rev = setup.revision;

  // 1. Structural ArtMesh subdivision override in deformers.json applies across all poses without dummy layer poses
  const curved = await call(form, { revision: rev, source: 'head', pose: 'pose-a', params: { ParamX: 1 }, operations: [
    { op: 'transform', targetId: 'curvedFace', cols: 4, rows: 5, translate: [4, -2] },
  ] });
  rev = curved.revision;
  const overridden = await call(deform, { revision: rev, operations: [
    { op: 'set_layer_override', targetId: 'left', override: { mesh: [10, 12] } },
  ] });
  rev = overridden.revision;
  const snap = await readSnapshot(context);
  const explicitMesh = evaluateRig(snap, { ParamX: 0 }).drawables.find(d => d.id === 'left')!;
  assert.equal(explicitMesh.positions.length, 2 * 11 * 13);
  // edit_form automatically inherits structural layerOverrides.mesh when cols/rows are omitted
  const inheritedEdit = await call(form, { revision: rev, source: 'head', pose: 'mesh-inherit', params: { ParamX: 0 }, operations: [
    { op: 'transform', targetId: 'left', translate: [1, -1] },
  ] });
  rev = inheritedEdit.revision;
  assert.equal(inheritedEdit.nodes[0].form.cols, 10);
  assert.equal(inheritedEdit.nodes[0].form.rows, 12);

  // 2. Decoupled mirror: explicit sourceTargetId without pairing, axis:'self', explicit origin + flip:'y', and chained transform after mirror
  const freeSetup = await call(deform, { revision: rev, operations: [
    { op: 'create_warp', id: 'freeA', bbox: [20, 24, 52, 48] },
    { op: 'create_warp', id: 'freeB', bbox: [78, 27, 106, 51] },
  ] });
  rev = freeSetup.revision;
  const asymSource = await call(form, { revision: rev, source: 'head', pose: 'pose-a', params: { ParamX: 1 }, operations: [
    { op: 'transform', targetId: 'eyeL', cols: 2, rows: 4, translate: [-6, 2] },
    { op: 'transform', targetId: 'freeA', cols: 2, rows: 2, translate: [-4, 3] },
  ] });
  rev = asymSource.revision;
  const mirrored = await call(form, { revision: rev, source: 'head', pose: 'pose-b', params: { ParamX: 0 }, operations: [
    { op: 'mirror', targetId: 'eyeR', sourcePose: 'pose-a', sourceParams: { ParamX: 1 } },
    { op: 'mirror', targetId: 'curvedFace', sourcePose: 'pose-a', sourceParams: { ParamX: 1 } },
    // Explicit sourceTargetId with NO set_mirror_pair, explicit canvas origin, followed immediately by transform adjustment!
    { op: 'mirror', targetId: 'freeB', sourceTargetId: 'freeA', sourcePose: 'pose-a', sourceParams: { ParamX: 1 }, origin: [64, 40] },
    { op: 'transform', targetId: 'freeB', translate: [2, -1] },
    // Mirror around target's own center (axis: 'self') with vertical flip:'y'
    { op: 'mirror', targetId: 'freeA', sourcePose: 'pose-a', sourceParams: { ParamX: 1 }, axis: 'self', flip: 'y' },
  ] });
  rev = mirrored.revision;
  const mirrorPose = (await readSnapshot(context)).forms.get('head')!.poses['pose-b'];
  const eyeRPoints = mirrorPose.eyeR.points as Vec2[];
  assert.ok(Math.hypot(eyeRPoints[0][0] - 84, eyeRPoints[0][1] - 29) < 1e-4, JSON.stringify(eyeRPoints[0]));
  const selfFacePoints = mirrorPose.curvedFace.points as Vec2[];
  assert.ok(Math.hypot(selfFacePoints[0][0] - 12, selfFacePoints[0][1] - 10) < 1e-4, JSON.stringify(selfFacePoints[0]));
  const freeBPoints = mirrorPose.freeB.points as Vec2[];
  // freeA (-4, +3) mirrored across x=64 -> (+4, +3), then chained transform (+2, -1) -> (+6, +2) on rest [78, 27] => [84, 29]
  assert.ok(Math.hypot(freeBPoints[0][0] - 84, freeBPoints[0][1] - 29) < 1e-4, JSON.stringify(freeBPoints[0]));
  const freeAVert = mirrorPose.freeA.points as Vec2[];
  // freeA (-4, +3) flipped vertically around its own center -> (-4, -3) on rest [20, 24] => [16, 21]
  assert.ok(Math.hypot(freeAVert[0][0] - 16, freeAVert[0][1] - 21) < 1e-4, JSON.stringify(freeAVert[0]));

  // 3. Cubism-style brush: multi-target world elliptical stroke + contour-pinned interior sculpt
  const contourPath = join(step, 'face-contour.svg');
  await writeFile(contourPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M24 24 L48 24 L48 48 L24 48 Z"/></svg>');
  const brushed = await call(form, { revision: rev, source: 'head', pose: 'brush-draft', params: { ParamX: 0 }, operations: [
    // Shared horizontal band shift across two asymmetric targets with different bboxes
    { op: 'brush', targetIds: ['eyeL', 'eyeR'], space: 'world', center: [64, 36], radius: [200, 10], delta: [0, 3] },
    // Contour-pinned interior brush on 'left' (bbox [24, 24, 48, 48]): outer border stays frozen, interior center moves!
    { op: 'brush', targetId: 'left', center: [36, 36], radius: [8, 8], delta: [0, -2.5], cols: 6, rows: 6,
      pinEdge: 6, pinInset: 1, pinContour: { svg: 'face-contour.svg' } },
  ] });
  rev = brushed.revision;
  const brushPose = (await readSnapshot(context)).forms.get('head')!.poses['brush-draft'];
  const leftBrushPts = brushPose.left.points as Vec2[];
  // Corner (row=0, col=0) sits on boundary -> pinned at rest [24, 24]
  assert.deepEqual(leftBrushPts[0], [24, 24]);
  // Center (row=3, col=3, index 3*7+3=24) is 12px inside boundary -> full -2.5px shift from [36, 36] to [36, 33.5]
  assert.ok(Math.abs(leftBrushPts[24][1] - 33.5) < 1e-4, JSON.stringify(leftBrushPts[24]));
  // Both eyeL and eyeR vertices share the exact same world-space vertical brush field
  const eyeLBrush = brushPose.eyeL.points as Vec2[];
  const eyeRBrush = brushPose.eyeR.points as Vec2[];
  const expectedEyeL = 36 + 3 * Math.exp(-0.5 * ((20 - 64) / 200) ** 2);
  const expectedEyeR = 39 + 3 * Math.exp(-0.5 * (((78 - 64) / 200) ** 2 + (3 / 10) ** 2));
  assert.ok(Math.abs(eyeLBrush[2 * 3][1] - expectedEyeL) < 1e-4);
  assert.ok(Math.abs(eyeRBrush[2 * 3][1] - expectedEyeR) < 1e-4);

  // 4. fit_form anchor-based contour slicing with sourceSvg/targetSvg & opposite contour winding (CW vs CCW)
  await writeFile(join(step, 'src-loop.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M24 24 L48 24 L48 48 L24 48 Z"/></svg>');
  // Target loop translated by (+5, +3) AND wound in reverse order (CCW)!
  await writeFile(join(step, 'dst-loop.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="M29 27 L29 51 L53 51 L53 27 Z"/></svg>');
  const refPath = join(taskRoot, 'ref-anchor.png');
  await writeFile(refPath, await sharp({ create: { width: 128, height: 128, channels: 4, background: '#444' } }).png().toBuffer());
  const traceArgs = {
    source: 'head', pose: 'anchor-fit', targetId: 'left', params: { ParamX: 0 },
    reference: { path: refPath, bounds: [0, 0, 128, 128] as [number, number, number, number] },
    completion: { part: 'left', sourceSvg: 'src-loop.svg', targetSvg: 'dst-loop.svg' },
    anchors: [
      { id: 'top', source: [24, 24] as Vec2, target: [29, 27] as Vec2, visibility: 'visible' as const },
      { id: 'right', source: [48, 24] as Vec2, target: [53, 27] as Vec2, visibility: 'visible' as const },
      { id: 'bottom', source: [48, 48] as Vec2, target: [53, 51] as Vec2, visibility: 'visible' as const },
      { id: 'left-edge', source: [24, 48] as Vec2, target: [29, 51] as Vec2, visibility: 'occluded' as const, weight: 0.2 },
    ],
  };
  const inspected = await call(fit, { ...traceArgs, action: 'inspect', size: 128 });
  assert.deepEqual(inspected.completionMismatch, []);
  const fitted = await call(fit, { ...traceArgs, action: 'fit', revision: inspected.revision, cols: 1, rows: 1 });
  assert.ok(fitted.rmsError < 0.05, JSON.stringify(fitted));
  assert.deepEqual(fitted.features.map((f: { id: string }) => f.id), ['top', 'right', 'bottom', 'left-edge']);
});

test('edit_motion lists, creates, validates and removes local clips with revision checks', async t => {
  const { context, step } = await legacyFixture(t);
  const snapshot = await readSnapshot(context);
  snapshot.parameters.parameters = [param('ParamAngleX')];
  await saveStepSnapshot(context.taskRoot, step, snapshot);
  const tool = createEditMotionTool(context);
  const list = () => call(tool, { action: 'list_motions' });
  const { revision } = await list();
  const set = { action: 'set_motion', revision, ref: { id: 'turn', role: 'idle' },
    keyframes: [{ parameterId: 'ParamAngleX', keys: [[0, 0], [.25, 12], [1, 0]] }] };
  const failed = async (args: object, pattern: RegExp, target = tool) => {
    const response = await target.execute(args, signal);
    assert.equal(response.success, false);
    const item = response.contentItems[0];
    assert.equal(item.type, 'inputText');
    const body = JSON.parse(item.text);
    assert.equal(body.success, false);
    assert.match(body.error, pattern);
  };
  await failed({ ...set, keyframes: [{ ...set.keyframes[0], parameterId: 'Ghost' }] }, /Ghost/);
  await failed(set, /denied/, createEditMotionTool({ ...context, assertEdit() { throw Error('denied'); } }));
  assert.equal((await list()).revision, revision);
  const added = await call(tool, set);
  assert.deepEqual(added.motions, [{ ...set.ref, source: 'turn' }]);
  const file = join(step, 'animations/turn.motion3.json');
  const doc = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(doc.Curves[0].Segments, [0, 0, 0, .25, 12, 0, 1, 0]);
  assert.deepEqual(doc.Meta, { Duration: 1, Fps: 60, Loop: true, AreBeziersRestricted: true,
    CurveCount: 1, TotalSegmentCount: 2, TotalPointCount: 3, UserDataCount: 0, TotalUserDataSize: 0 });
  doc.Curves[0].Segments[4] = 10;
  await writeFile(file, JSON.stringify(doc));
  await failed({ ...set, revision: added.revision }, /Stale/);
  doc.Curves[0].Segments = [0, 0, 1, .9, 12, .1, -12, 1, 0];
  delete doc.Meta.TotalPointCount;
  const changed = await call(tool, { action: 'set_motion', revision: (await list()).revision, ref: set.ref, doc });
  const normalized = { ...doc, Meta: { ...doc.Meta, TotalSegmentCount: 1, TotalPointCount: 4 } };
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), normalized);
  assert.deepEqual((await readSnapshot(context)).animations?.get('turn'), normalized);
  await call(tool, { action: 'remove_motion', revision: changed.revision, id: 'turn' });
  assert.deepEqual((await list()).motions, []);
  assert.deepEqual((await readSnapshot(context)).animations, new Map());
});

test('edit_vtube lists, upserts, removes mappings with scope/physics checks and feeds view_rig signals', async t => {
  const { context, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.parameters.parameters = [
    { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
    { id: 'ParamEyeLOpen', min: 0, max: 1.25, default: 1 },
    { id: 'ParamMouthOpenY', min: 0, max: 1, default: 0 },
    { id: 'ParamSwingOut', min: -1, max: 1, default: 0 },
  ];
  base.physics = {
    version: 2,
    kind: 'physics3',
    fps: 60,
    gravity: [0, 1],
    wind: [0, 0],
    groups: [{
      id: 'EyeChain',
      normalization: { position: { minimum: -10, maximum: 10, default: 0 }, angle: { minimum: -10, maximum: 10, default: 0 } },
      inputs: [{ param: 'ParamEyeLOpen', type: 'x', weight: 100, reflect: false }],
      vertices: [
        { position: [0, 0], radius: 0, delay: 1, mobility: 1, acceleration: 1 },
        { position: [0, 8], radius: 8, delay: 0.9, mobility: 0.9, acceleration: 1.2 },
      ],
      outputs: [{ param: 'ParamSwingOut', type: 'angle', vertexIndex: 1, scale: 10, weight: 100, reflect: false }],
    }],
  };
  base.vtube = {
    Name: 'Demo',
    ParameterSettings: [{
      Input: 'FaceAngleX', OutputLive2D: 'ParamAngleX',
      InputRangeLower: -25, InputRangeUpper: 25, OutputRangeLower: -30, OutputRangeUpper: 30,
      ClampOutput: true, Smoothing: 15,
    }],
  };
  await saveStepSnapshot(context.taskRoot, step, base);

  const tool = createEditVTubeTool(context);
  const failed = async (args: object, pattern: RegExp) => {
    const response = await tool.execute(args, signal);
    assert.equal(response.success, false);
    const item = response.contentItems[0];
    assert.equal(item.type, 'inputText');
    const body = JSON.parse(item.text);
    assert.equal(body.success, false);
    assert.match(body.error, pattern);
  };

  const listed = await call(tool, { action: 'list_mappings' });
  assert.equal(listed.mappings.length, 1);
  assert.equal(listed.controllableInputs.some((p: { id: string }) => p.id === 'ParamSwingOut'), false);
  assert.deepEqual(listed.modelPositionMovement, { Use: false, X: 0, Y: 0, Z: 0, SmoothingX: 0, SmoothingY: 0, SmoothingZ: 0 });

  await failed({
    action: 'set_position_movement',
    revision: listed.revision,
    modelPositionMovement: { Use: true, X: 2, SmoothingX: -5 },
  }, /非负/);

  const moved = await call(tool, {
    action: 'set_position_movement',
    revision: listed.revision,
    modelPositionMovement: { Use: true, X: 2, SmoothingX: 20 },
  });
  assert.deepEqual(moved.modelPositionMovement, { Use: true, X: 2, Y: 0, Z: 0, SmoothingX: 20, SmoothingY: 0, SmoothingZ: 0 });
  assert.equal(moved.mappings.length, 1);

  await failed({
    action: 'set_mappings',
    revision: moved.revision,
    mappings: [{ Input: 'EyeOpenLeft', OutputLive2D: 'ParamSwingOut', InputRangeLower: 0, InputRangeUpper: 1, OutputRangeLower: -1, OutputRangeUpper: 1 }],
  }, /物理输出参数/);

  const saved = await call(tool, {
    action: 'set_mappings',
    revision: moved.revision,
    mappings: [
      { Name: 'Eye Open L', Input: 'EyeOpenLeft', OutputLive2D: 'ParamEyeLOpen', InputRangeLower: 0.05, InputRangeUpper: 0.85, OutputRangeLower: 0, OutputRangeUpper: 1.25, Smoothing: 10 },
      { Name: 'Mouth Open', Input: 'MouthOpen', OutputLive2D: 'ParamMouthOpenY', InputRangeLower: 0, InputRangeUpper: 0.45, OutputRangeLower: 0, OutputRangeUpper: 1, Smoothing: 0 },
    ],
  });
  assert.equal(saved.mappings.length, 3);
  assert.equal(saved.mappings[0].OutputLive2D, 'ParamAngleX');
  assert.deepEqual(saved.modelPositionMovement, { Use: true, X: 2, Y: 0, Z: 0, SmoothingX: 20, SmoothingY: 0, SmoothingZ: 0 });

  // Upsert by OutputLive2D updates in place without duplicating.
  const updated = await call(tool, {
    action: 'set_mappings',
    revision: saved.revision,
    mappings: [{ Input: 'EyeOpenLeft', OutputLive2D: 'ParamEyeLOpen', InputRangeLower: 0, InputRangeUpper: 0.65, OutputRangeLower: 0, OutputRangeUpper: 1, Smoothing: 12 }],
  });
  assert.equal(updated.mappings.length, 3);
  assert.equal(updated.mappings.find((m: { OutputLive2D: string }) => m.OutputLive2D === 'ParamEyeLOpen').Smoothing, 12);

  // Verify view_rig consumes the updated vtube.json via signals seamlessly, including ModelPositionMovement.
  const snapshotAfter = await readSnapshot(context);
  const preview = planPreview(snapshotAfter, [
    { label: 'rest', signals: { EyeOpenLeft: 0.65, MouthOpen: 0, FacePositionX: 0 } },
    { label: 'talk', signals: { EyeOpenLeft: 0.65, MouthOpen: 0.45, FacePositionX: 5 } },
  ]);
  assert.equal(preview.frames[0].params.ParamEyeLOpen, 1);
  assert.equal(preview.frames[1].params.ParamMouthOpenY, 1);
  assert.ok(preview.positionMovement && preview.positionMovement.maxAbsX > 0);
  assert.ok((preview.frames[1].hostTransform?.x ?? 0) > 0);

  // Verify negative X gives camera-parallax direction (positive FacePositionX shifts model screen-left, camera x0 shifts right).
  const parallax = createPositionMovementMapper({
    ParameterSettings: [],
    ModelPositionMovement: { Use: true, X: -2, Y: 0, Z: 0, SmoothingX: 20, SmoothingY: 0, SmoothingZ: 0 },
  });
  const shifted = parallax.map({ FacePositionX: 5 });
  assert.ok(shifted.x < 0);
  const shiftedRect = applyPositionMovementRect({ x0: 0, y0: 0, width: 100, height: 100 }, shifted, [100, 100]);
  assert.ok(shiftedRect.x0 > 0);
  const smoothed = parallax.map({ FacePositionX: 0 }, { dt: 1 / 60 });
  assert.ok(smoothed.x < 0 && smoothed.x > shifted.x);

  // Timed signal preview settles ModelPositionMovement smoothing tail and exposes summary.
  const timedPos = planPreview(snapshotAfter, [
    { time: 0, signals: { FacePositionX: 0 } },
    { time: 0.1, signals: { FacePositionX: 5 } },
  ]);
  assert.ok(timedPos.frames.length > 6);
  assert.ok(timedPos.positionMovement && timedPos.positionMovement.maxAbsX > 0);

  const inspectVTube = createInspectVTubeTool(context);
  const inspected = await call(inspectVTube, {});
  assert.deepEqual(inspected.positionMovement, { Use: true, X: 2, Y: 0, Z: 0, SmoothingX: 20, SmoothingY: 0, SmoothingZ: 0 });

  const removed = await call(tool, { action: 'remove_mappings', revision: updated.revision, targets: ['ParamMouthOpenY'] });
  assert.equal(removed.mappings.length, 2);
  assert.equal(removed.mappings.some((m: { OutputLive2D: string }) => m.OutputLive2D === 'ParamMouthOpenY'), false);
});

test('edit_expression manages exp3 presets with merge/scope checks and view_rig evaluates expressions jointly with physics', async t => {
  const { context, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.parameters.parameters = [
    { id: 'ParamAngleX', min: -30, max: 30, default: 0 },
    { id: 'ParamEyeLOpen', min: 0, max: 1.25, default: 1 },
    { id: 'ParamMouthForm', min: -1, max: 1, default: 0 },
    { id: 'ParamSwingOut', min: -1, max: 1, default: 0 },
  ];
  base.physics = {
    version: 2,
    kind: 'physics3',
    fps: 60,
    gravity: [0, 1],
    wind: [0, 0],
    groups: [{
      id: 'EyeChain',
      normalization: { position: { minimum: -10, maximum: 10, default: 0 }, angle: { minimum: -10, maximum: 10, default: 0 } },
      inputs: [{ param: 'ParamEyeLOpen', type: 'x', weight: 100, reflect: false }],
      vertices: [
        { position: [0, 0], radius: 0, delay: 1, mobility: 1, acceleration: 1 },
        { position: [0, 8], radius: 8, delay: 0.9, mobility: 0.9, acceleration: 1.2 },
      ],
      outputs: [{ param: 'ParamSwingOut', type: 'angle', vertexIndex: 1, scale: 10, weight: 100, reflect: false }],
    }],
  };
  await saveStepSnapshot(context.taskRoot, step, base);

  const tool = createEditExpressionTool(context);
  const failed = async (args: object, pattern: RegExp) => {
    const response = await tool.execute(args, signal);
    assert.equal(response.success, false);
    const item = response.contentItems[0];
    assert.equal(item.type, 'inputText');
    const body = JSON.parse(item.text);
    assert.equal(body.success, false);
    assert.match(body.error, pattern);
  };

  const listed = await call(tool, { action: 'list_expressions' });
  assert.deepEqual(listed.expressions, []);
  assert.equal(listed.controllableInputs.some((p: { id: string }) => p.id === 'ParamSwingOut'), false);

  await failed({
    action: 'set_expression',
    revision: listed.revision,
    ref: { id: 'bad_phys' },
    parameters: [{ Id: 'ParamSwingOut', Value: 1 }],
  }, /物理输出参数/);

  const created = await call(tool, {
    action: 'set_expression',
    revision: listed.revision,
    ref: { id: 'angry', name: '生气' },
    fadeInTime: 0.1,
    fadeOutTime: 0.1,
    parameters: [{ Id: 'ParamMouthForm', Value: -0.8, Blend: 'Add' }],
  });
  assert.equal(created.expressions.length, 1);

  // Incremental merge adds ParamEyeLOpen Multiply while preserving ParamMouthForm.
  const merged = await call(tool, {
    action: 'set_expression',
    revision: created.revision,
    ref: { id: 'angry' },
    merge: true,
    parameters: [{ Id: 'ParamEyeLOpen', Value: 0.6, Blend: 'Multiply' }],
  });
  const docOnDisk = JSON.parse(await readFile(join(step, 'expressions/angry.exp3.json'), 'utf8'));
  assert.equal(docOnDisk.Parameters.length, 2);
  assert.equal(docOnDisk.FadeInTime, 0.1);

  // Full doc with merge: true also merges by parameter ID and preserves existing fade times when omitted.
  const docMerged = await call(tool, {
    action: 'set_expression',
    revision: merged.revision,
    ref: { id: 'angry' },
    merge: true,
    doc: {
      Type: 'Live2D Expression',
      Parameters: [{ Id: 'ParamMouthForm', Value: -0.8, Blend: 'Add' }],
    },
  });
  const docAfterDocMerge = JSON.parse(await readFile(join(step, 'expressions/angry.exp3.json'), 'utf8'));
  assert.equal(docAfterDocMerge.Parameters.length, 2);
  assert.equal(docAfterDocMerge.FadeInTime, 0.1);
  assert.equal(docAfterDocMerge.FadeOutTime, 0.1);

  // Verify view_rig static multi-expression preview and timed fade + physics joint evaluation.
  const snapAfter = await readSnapshot(context);
  const staticPreview = planPreview(snapAfter, [
    { label: 'rest', params: {} },
    { label: 'angry', params: {}, expressions: ['angry'] },
  ]);
  assert.equal(staticPreview.frames[0].params.ParamMouthForm, undefined);
  assert.ok(Math.abs(staticPreview.frames[1].params.ParamMouthForm - (-0.8)) < 1e-9);
  assert.ok(Math.abs(staticPreview.frames[1].params.ParamEyeLOpen - 0.6) < 1e-9);

  const timedPreview = planPreview(snapAfter, [
    { time: 0, params: {}, expressions: [] },
    { time: 0.1, params: {}, expressions: ['angry'] },
    { time: 0.4, params: {}, expressions: [] },
  ], {}, { physicsStats: { params: ['ParamSwingOut'] } });
  assert.ok(timedPreview.frames.length > 24);
  // At peak of angry fade-in, ParamEyeLOpen reaches 0.6 and drives the physics pendulum.
  const minOpen = Math.min(...timedPreview.frames.map(f => f.params.ParamEyeLOpen ?? 1));
  assert.ok(Math.abs(minOpen - 0.6) < 1e-3);
  assert.ok((timedPreview.physics?.channels.ParamSwingOut.peak ?? 0) > 0);

  const removed = await call(tool, { action: 'remove_expression', revision: docMerged.revision, id: 'angry' });
  assert.deepEqual(removed.expressions, []);
});

test('view_rig measures small channels between thumbnails, plateaus and delayed reversals about a held pose', () => {
  const trace = [0, 0, 1, 1, -1, -1, .5, .5, -.5, -.5, .05, .05, 0];
  const frames = trace.map((v, i) => ({ params: { pose: i, large: i * 100, small: .08 + v / 100, flat: 0 } }));
  const outputs = new Map(['large', 'small', 'flat'].map(id => [id, { id, min: -1, max: 1, default: 0 }]));
  const pause = { start: 1, end: 12, settled: true };
  const info = summarizePhysics(frames, outputs, fps, [0, 12], pause);
  assert.deepEqual(info.span, [0, .2]);
  assert.deepEqual(Object.keys(info.channels), ['large', 'small', 'flat']);
  assert.deepEqual(info.channels.small, { peak: .09, turns: 5, period: .067, decay10: .15, maxStepRatio: .01, maxStepTime: .067 });
  assert.deepEqual(info.channels.flat, { peak: 0, turns: 0, period: null, decay10: 0, maxStepRatio: 0, maxStepTime: null });
  assert.equal(summarizePhysics(frames, outputs, fps, [0, 12], { ...pause, settled: false }).channels.small.decay10, null);
  const early = summarizePhysics(frames, outputs, fps, [2, 5]);
  assert.equal(early.stop, null);
  assert.deepEqual(early.channels.small, { peak: .09, turns: 0, period: null, decay10: null, maxStepRatio: .01, maxStepTime: .067 });
});

test('view_rig separates raw signed travel from the final mixed movement', () => {
  const specs = new Map([['out', { id: 'out', min: -2, max: 1, default: 0 }]]);
  const limits = { minimum: -10, default: 0, maximum: 10 };
  const groups = ['first', 'last'].map((id, i) => ({
    id, normalization: { position: limits, angle: limits }, vertices: [], inputs: [],
    outputs: ['ignored', 'out'].map(param => ({ param, vertexIndex: 1, type: 'angle' as const, scale: i ? .5 : 2, weight: 100 })),
  }));
  const meter = outputMeter({ version: 2, kind: 'physics3', groups }, specs);
  for (const angle of [-1, 1.5, .5, -2]) {
    meter.sample({ groups: groups.map(({ id }) => ({ id, particles: [], outputs: [99, angle] })) });
  }
  assert.deepEqual(meter.summary(), [
    { groupId: 'first', outputIndex: 1, param: 'out', rawPeakRatio: 3, clippedRatio: .5 },
    { groupId: 'last', outputIndex: 1, param: 'out', rawPeakRatio: .75, clippedRatio: 0 },
  ]);
  const frames = [-2, -.5, .75, .25, -1].map(out => ({ params: { out } }));
  const { channels } = summarizePhysics(frames, specs, fps, [1, 4]);
  assert.equal(channels.out.maxStepRatio, .4167);
  assert.equal(channels.out.maxStepTime, .033);
});

test('view_rig returns one complete recording with per-output timing and video_view can inspect its tail', async t => {
  await ensureFFmpeg({ signal: t.signal });
  const { context, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  base.parameters.parameters = [param('X')];
  const rig = { ...context, base, drivers: { x: 'X' }, source: 'physics', angleRange: 30 };
  const model = authorPhysics(rig, [{ id: 'strand', inputs: [{ type: 'x', param: 'X', weight: 1 }],
    pendulum: [{ length: 8, delay: .9, mobility: .8, acceleration: 1 }],
    primitives: [{ type: 'rigid', partId: 'left', anchor: [30, 24], maxAngle: 18 }] }], undefined);
  await saveStepSnapshot(context.taskRoot, step, model);
  const tool = createViewRigTool(context);
  assert.ok('physicsStats' in (tool.inputSchema.properties as object));
  assert.equal('window' in (tool.inputSchema.properties as object), false);
  const frames = [{ time: 0, params: {} }, { time: .2, label: 'hold', params: { X: 15 } },
    { time: .3, params: { X: 15 } }, { time: .4, params: {} }];
  const view = await call(tool, { frames, physicsStats: { params: ['ParamSwing_strand_0'], window: [.2, .45] }, size: 128, output: 'clip.mp4' });
  assert.equal(view.savedPath, undefined);
  assert.equal(view.videoPath, join(context.taskRoot, 'clip.mp4'));
  assert.deepEqual(view.labels, [{ time: .2, label: 'hold' }]);
  assert.equal(view.fps, fps);
  assert.equal(view.duration, view.frameCount / fps);
  assert.ok(view.duration > .45);
  const page = await createVideoViewTool().execute({ path: view.videoPath, start: (view.frameCount - 2) / fps, fps }, signal);
  const [info, sheet] = page.contentItems;
  assert.ok(info.type === 'inputText' && sheet.type === 'inputImage');
  assert.deepEqual(JSON.parse(info.text).timestamps, [(view.frameCount - 2) / fps, (view.frameCount - 1) / fps]);
  assert.equal((await readFile(view.videoPath)).toString('ascii', 4, 8), 'ftyp');
  assert.deepEqual(view.physics.span, [.2, .45]);
  assert.equal(view.physics.stop, .2);
  assert.ok(view.physics.channels.ParamSwing_strand_0.peak > 0);
  assert.equal(view.physics.channels.X, undefined);
  assert.equal(view.physics.sources[0].param, 'ParamSwing_strand_0');
  assert.ok(view.physics.sources[0].rawPeakRatio > 0);
  const plain = await call(tool, { frames, size: 128, output: 'plain.mp4' });
  assert.equal('physics' in plain, false);
  assert.equal(plain.frameCount, view.frameCount);
  assert.deepEqual((await readRig(context)).revision, view.revision);
});

test('view_rig records motion3-driven visibility in the same WebGL frames as its MP4', async t => {
  await ensureFFmpeg({ signal: t.signal });
  const { context, step } = await legacyFixture(t);
  const snapshot = await readSnapshot(context);
  snapshot.parameters.parameters = [{ id: 'hide', min: 0, max: 1, default: 0 }];
  assert.equal(snapshot.parameters.version, 1);
  snapshot.parameters.bindings = [{ id: 'blink', mode: 'primary', axes: [axis('hide', [0, 1])],
    source: 'blink', keyforms: { 0: 'rest', 1: 'closed' } }];
  snapshot.forms.set('blink', createFormGroup('blink', { closed: { left: { opacity: 0 } } }));
  await saveStepSnapshot(context.taskRoot, step, snapshot);
  const { revision } = await readRig(context);
  await call(createEditMotionTool(context), { action: 'set_motion', revision,
    ref: { id: 'blink', role: 'idle', fadeIn: 0 },
    keyframes: [{ parameterId: 'hide', keys: [[0, 0], [1 / fps, 1], [1, 0]] }] });
  const view = await call(createViewRigTool(context), {
    frames: [{ time: 0, params: {} }, { time: 1 / fps, params: {} }], size: 128, only: ['left'],
  });
  assert.equal((await readFile(view.videoPath)).toString('ascii', 4, 8), 'ftyp');
  const page = await createVideoViewTool().execute({ path: view.videoPath, fps }, signal);
  const [info, sheet] = page.contentItems;
  assert.ok(info.type === 'inputText' && sheet.type === 'inputImage');
  assert.deepEqual(JSON.parse(info.text).timestamps, [0, 1 / fps]);
  const bytes = Buffer.from(sheet.imageUrl.split(',')[1], 'base64');
  assert.ok((await alphaAt(bytes, 36, 24 + 36))[0] > 220);
  const background = await alphaAt(bytes, 128 + 36, 24 + 36);
  assert.ok([135, 145, 163].every((channel, i) => Math.abs(channel - background[i]) < 8));
});

test('inspect_paramaters exposes L0 binding summaries, L1 parameterIds multi-axis drill-down, and edit_parameter returns affected binding receipts', async t => {
  const { context, taskRoot, step } = await legacyFixture(t);
  const snapshot = await readSnapshot(context);
  snapshot.parameters.parameters = [
    { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0 },
    { id: 'ParamAngleY', name: '角度 Y', min: -30, max: 30, default: 0 },
    { id: 'ParamEyeLOpen', name: '左眼开合', min: 0, max: 1.25, default: 1 },
    { id: 'ParamEyeLSmile', name: '左眼微笑', min: 0, max: 1, default: 0 },
    { id: 'ParamGate', name: '权重门控', min: 0, max: 1, default: 1 },
  ];
  assert.equal(snapshot.parameters.version, 1);
  snapshot.parameters.bindings = [
    {
      id: 'headXY', mode: 'primary', source: 'head-xy',
      axes: [axis('ParamAngleX', [-30, 0, 30]), axis('ParamAngleY', [-30, 0, 30])],
      keyforms: {
        '0,0': 'head-left', '1,0': 'rest', '2,0': 'head-right',
        '0,1': 'head-left', '1,1': 'rest', '2,1': 'head-right',
        '0,2': 'head-left', '1,2': 'rest', '2,2': 'head-right',
      },
    },
    {
      id: 'eye-l-2d', mode: 'blend', source: 'eye-left', baseKeyIndex: 1,
      axes: [axis('ParamEyeLOpen', [0, 1, 1.25]), axis('ParamEyeLSmile', [0, 1])],
      constraints: [{ parameterId: 'ParamGate', keys: [0, 1], weights: [0, 1] }],
      keyforms: {
        '0,0': 'l-closed', '1,0': 'l-base', '2,0': 'l-wide',
        '0,1': 'l-laugh', '1,1': 'l-laugh', '2,1': 'l-wide',
      },
    },
  ];
  snapshot.forms.set('head-xy', createFormGroup('head-xy', {
    'head-left': { left: { opacity: 0.9 } },
    'head-right': { left: { opacity: 0.95 } },
  }));
  snapshot.forms.set('eye-left', createFormGroup('eye-left', {
    'l-base': { left: { opacity: 1 } },
    'l-closed': { left: { opacity: 0.5 } },
    'l-laugh': { left: { opacity: 0.6 } },
    'l-wide': { right: { opacity: 0.8 } },
  }));
  await saveStepSnapshot(taskRoot, step, snapshot);

  const inspect = await createInspectParametersTool(context);
  // L0 catalog exposes compact binding pointers including constraints without inflating grid shape.
  const catalog = await call(inspect, {});
  const eyeOpen = catalog.face.find((p: { id: string }) => p.id === 'ParamEyeLOpen');
  assert.deepEqual(eyeOpen.bindings, [{
    id: 'eye-l-2d', mode: 'blend', axes: ['ParamEyeLOpen', 'ParamEyeLSmile'], shape: [3, 2], constraints: ['ParamGate'],
  }]);
  const gate = catalog.other.find((p: { id: string }) => p.id === 'ParamGate');
  assert.deepEqual(gate.bindings, eyeOpen.bindings);
  const angleX = catalog.head.find((p: { id: string }) => p.id === 'ParamAngleX');
  assert.deepEqual(angleX.bindings, [{ id: 'headXY', mode: 'primary', axes: ['ParamAngleX', 'ParamAngleY'], shape: [3, 3] }]);

  // L1 drill-down preserves baseKeyIndex, pulls partner + constraint specs, and reports shared target bindings.
  const drill = await call(inspect, { parameterIds: ['ParamEyeLOpen'] });
  assert.deepEqual(drill.parameters.map((p: { id: string }) => p.id), ['ParamEyeLOpen', 'ParamEyeLSmile', 'ParamGate']);
  assert.equal(drill.bindings.length, 1);
  assert.equal(drill.bindings[0].id, 'eye-l-2d');
  assert.equal(drill.bindings[0].baseKeyIndex, 1);
  const closedEntry = drill.bindings[0].keyforms.find((k: { slot: string }) => k.slot === '0,0');
  assert.deepEqual(closedEntry.params, { ParamEyeLOpen: 0, ParamEyeLSmile: 0 });
  assert.equal(closedEntry.pose, 'l-closed');
  assert.deepEqual(closedEntry.targets, [{ id: 'left', path: 'face/eyes/left', otherBindings: ['headXY'] }]);
  // Combining parameterIds with sources or targetIds intersects at binding level (even inside a shared source).
  snapshot.parameters.parameters.push({ id: 'ParamOnlyRight', min: 0, max: 1, default: 0 });
  assert.equal(snapshot.parameters.version, 1);
  snapshot.parameters.bindings.push({
    id: 'only-right', mode: 'blend', source: 'eye-left',
    axes: [axis('ParamOnlyRight', [0, 1])],
    keyforms: { 0: 'rest', 1: 'l-wide' },
  });
  await saveStepSnapshot(taskRoot, step, snapshot);
  const refreshed = await readRig(context);
  const intersected = await call(inspect, { parameterIds: ['ParamAngleX', 'ParamEyeLOpen'], sources: ['eye-left'] });
  assert.deepEqual(intersected.bindings.map((b: { id: string }) => b.id), ['eye-l-2d']);
  assert.deepEqual(intersected.forms.map((f: { id: string }) => f.id), ['eye-left']);
  const byTargetAndParam = await call(inspect, { parameterIds: ['ParamOnlyRight'], targetIds: ['left'] });
  assert.deepEqual(byTargetAndParam.bindings, []);
  const byRightAndParam = await call(inspect, { parameterIds: ['ParamOnlyRight'], targetIds: ['right'] });
  assert.deepEqual(byRightAndParam.bindings.map((b: { id: string }) => b.id), ['only-right']);
  await assert.rejects(call(inspect, { parameterIds: ['ParamDoesNotExist'] }), /Unknown parameter/);

  // L2 edit_parameter receipt reports affected bindings for both axis and constraint parameters.
  const editParam = await createEditParameterTool(context);
  const edited = await call(editParam, {
    revision: refreshed.revision,
    operations: [{ op: 'set_parameter', parameter: { id: 'ParamGate', name: '权重门控', min: 0, max: 1, default: 0.5 } }],
  });
  assert.deepEqual(edited.applied, ['set_parameter']);
  assert.deepEqual(edited.bindings, [{
    id: 'eye-l-2d', source: 'eye-left', mode: 'blend',
    axes: ['ParamEyeLOpen', 'ParamEyeLSmile'], shape: [3, 2], constraints: ['ParamGate'], keyforms: 6,
  }]);
});

test('inspect_physics exposes progressive summary-to-detail views, solver-ordered feedsGroups, constraints targets, and round-trip edit_physics', async t => {
  const { context, taskRoot, step } = await legacyFixture(t);
  const base = await readSnapshot(context);
  const emptyInspect = createInspectPhysicsTool(context);
  const empty = await call(emptyInspect, {});
  assert.equal(empty.groupCount, 0);
  assert.deepEqual(empty.groups, []);

  base.parameters.parameters = [param('ParamAngleX'), param('ParamBreath'), param('ParamMid'), param('ParamStrand'), param('ParamGate')];
  assert.equal(base.parameters.version, 1);
  base.parameters.bindings = [{
    id: 'strand-blend', mode: 'blend', source: 'physics',
    axes: [axis('ParamStrand', [-10, 0, 10])],
    constraints: [{ parameterId: 'ParamGate', keys: [0, 1], weights: [0, 1] }],
    keyforms: { 0: 'strand-l', 1: 'rest', 2: 'strand-r' },
  }];
  base.forms.set('physics', createFormGroup('physics', {
    'strand-l': { left: { opacity: 0.9 } },
    'strand-r': { left: { opacity: 0.9 } },
  }));
  const norm = { position: { minimum: -10, default: 0, maximum: 10 }, angle: { minimum: -10, default: 0, maximum: 10 } };
  const link2 = [
    { position: [0, 0] as Vec2, radius: 0, mobility: 1, delay: 1, acceleration: 1 },
    { position: [0, 8] as Vec2, radius: 8, mobility: 0.9, delay: 0.9, acceleration: 1 },
  ];
  base.physics = {
    version: 2, kind: 'physics3', fps: 60,
    groups: [
      {
        id: 'early_reader', normalization: norm,
        inputs: [{ param: 'ParamMid', type: 'x', weight: 100 }],
        vertices: link2,
        outputs: [{ param: 'ParamGate', type: 'angle', vertexIndex: 1, scale: 1, weight: 100 }],
      },
      {
        id: 'driver_group', name: '驱动组', normalization: norm,
        inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
        vertices: link2,
        outputs: [{ param: 'ParamMid', type: 'angle', vertexIndex: 1, scale: 1, weight: 100 }],
      },
      {
        id: 'strand_group', name: '发丝组', normalization: norm,
        inputs: [{ param: 'ParamMid', type: 'x', weight: 85 }, { param: 'ParamBreath', type: 'y', weight: 15 }],
        vertices: [
          { position: [0, 0], radius: 0, mobility: 1, delay: 1, acceleration: 1 },
          { position: [0, 6], radius: 6, mobility: 0.85, delay: 0.9, acceleration: 1 },
          { position: [0, 14], radius: 8, mobility: 0.9, delay: 0.8, acceleration: 1 },
        ],
        outputs: [{ param: 'ParamStrand', type: 'angle', vertexIndex: 2, scale: 2, weight: 100 }],
      },
      {
        id: 'overwrite_mid', normalization: norm,
        inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
        vertices: link2,
        outputs: [{ param: 'ParamMid', type: 'angle', vertexIndex: 1, scale: 1, weight: 100 }],
      },
      {
        id: 'after_overwrite', normalization: norm,
        inputs: [{ param: 'ParamMid', type: 'x', weight: 100 }],
        vertices: link2,
        outputs: [{ param: 'ParamStrand', type: 'angle', vertexIndex: 1, scale: 1, weight: 50 }],
      },
      {
        id: 'zero_weight_group', normalization: norm,
        inputs: [{ param: 'ParamMid', type: 'x', weight: 0 }],
        vertices: link2,
        outputs: [{ param: 'ParamStrand', type: 'angle', vertexIndex: 1, scale: 1, weight: 0 }],
      },
    ],
  };
  await saveStepSnapshot(taskRoot, step, base);

  // L0 summary: solver-ordered downstream feedsGroups excludes earlier readers, zero-weight links, and stops at 100% overwrite; outputs stay pure Physics3 shape.
  const summary = await call(emptyInspect, {});
  assert.equal(summary.groupCount, 6);
  assert.deepEqual(summary.groups[0].downstream.ParamGate.targets, [{ id: 'left', path: 'face/eyes/left' }]);
  assert.equal(summary.groups[1].pendulumLinks, 1);
  assert.equal(summary.groups[1].pendulum, undefined);
  assert.deepEqual(summary.groups[1].downstream.ParamMid.feedsGroups, ['strand_group']);
  assert.deepEqual(summary.groups[3].downstream.ParamMid.feedsGroups, ['after_overwrite']);
  assert.equal(summary.groups[5].downstream, undefined);
  assert.equal(summary.groups[2].pendulumLinks, 2);
  assert.deepEqual(summary.groups[2].outputs[0], { param: 'ParamStrand', vertexIndex: 2, scale: 2, weight: 100 });
  assert.deepEqual(summary.groups[2].downstream.ParamStrand.targets, [{ id: 'left', path: 'face/eyes/left' }]);

  // L1 filtered drill-downs auto-expand full pendulum & normalization, with bindings under downstream.
  const byInput = await call(emptyInspect, { inputParams: ['ParamBreath'] });
  assert.deepEqual(byInput.groups.map((g: { id: string }) => g.id), ['strand_group']);
  assert.equal(byInput.groups[0].pendulum.length, 2);
  assert.deepEqual(byInput.groups[0].downstream.ParamStrand.bindings, ['strand-blend']);

  const byTarget = await call(emptyInspect, { targetIds: ['left'] });
  assert.deepEqual(byTarget.groups.map((g: { id: string }) => g.id), ['early_reader', 'strand_group', 'after_overwrite']);

  const byPrefix = await call(emptyInspect, { pathPrefix: 'face/eyes' });
  assert.deepEqual(byPrefix.groups.map((g: { id: string }) => g.id), ['early_reader', 'strand_group', 'after_overwrite']);

  // A 100% overwrite of ParamStrand truncates earlier groups' downstream targets and target-filtered queries.
  base.physics.groups.push({
    id: 'clobber_strand', normalization: norm,
    inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
    vertices: link2,
    outputs: [{ param: 'ParamStrand', type: 'angle', vertexIndex: 1, scale: 1, weight: 100 }],
  });
  await saveStepSnapshot(taskRoot, step, base);
  const afterClobber = await call(emptyInspect, { targetIds: ['left'] });
  assert.deepEqual(afterClobber.groups.map((g: { id: string }) => g.id), ['early_reader', 'clobber_strand']);

  await assert.rejects(call(emptyInspect, { groupIds: ['no_such_group'] }), /Unknown physics group/);

  // A read-only stage context without drivers must not leak editing drivers or candidates.
  const readOnlyCtx = { ...context, base };
  const readOnlyResult = await call(createInspectPhysicsTool(readOnlyCtx), { includeCandidates: true });
  assert.equal(readOnlyResult.drivers, undefined);
  assert.equal(readOnlyResult.candidates, undefined);

  // With PhysicsContext, drivers are exposed and candidates stay opt-in; pure fields round-trip straight into edit_physics.
  const physContext = { ...context, base, drivers: { x: 'ParamAngleX' } };
  const physInspect = createInspectPhysicsTool(physContext);
  const withMeta = await call(physInspect, { groupIds: ['strand_group'] });
  assert.deepEqual(withMeta.drivers, { x: 'ParamAngleX' });
  assert.equal(withMeta.candidates, undefined);
  const { downstream: _downstream, ...roundTripGroup } = withMeta.groups[0];
  const roundTripped = await call(createEditPhysicsTool(physContext), { revision: withMeta.revision, groups: [roundTripGroup] });
  assert.equal(roundTripped.groups.length, 7);
  const withCandidates = await call(physInspect, { includeCandidates: true });
  assert.ok(Array.isArray(withCandidates.candidates) && withCandidates.candidates.length > 0);
});
