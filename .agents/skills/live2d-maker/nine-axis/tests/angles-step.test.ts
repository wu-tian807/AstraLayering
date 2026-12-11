import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { resolveGroup, setNodePose } from '../../shared/deformer/mutate.js';
import { evaluateRig } from '../../shared/deformer/evaluate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { evaluateVTubeMapping } from '../../shared/deformer/vtube.js';
import { buildRestLattice, checkGridSafety } from '../../shared/deformer/uv-grid.js';
import type { NodePoseForm, StepSnapshot, VTubeDocument } from '../../shared/deformer/types.js';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import type { FunctionTool } from '../../shared/harness/function-tools.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { headMouseMappingStep } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { contourBounds, contourComposite, contourKra, exportContourLayer } from '../../shared/tests/contour-fixture.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { createEditFormTool } from '../../shared/tools/edit_form/index.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { angleRoundLabel, angleRounds, readAngleProgress } from '../angle-progress.ts';
import { angleModelStep, headAngleSource, headBinding, initialAngleSnapshot, seedAngleModel, synthesizeHeadCorners,
  verifyAngleRound } from '../angles-step.ts';
import { angleScale } from '../angles.ts';
import { needsNineAxisFFmpeg, runWorkflow } from '../run.ts';
import { createEditAngleKeyformsTool } from '../tools/edit-angle-keyforms.ts';

const signal = new AbortController().signal;
const success = (threadId: string) => ({ text: '{"error":null}', threadId, images: [], harness: 'codex' as const });

async function put(file: string, data: string | Buffer) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'astra-angle-model-')), taskRoot = join(root, 'case'), nine = join(taskRoot, 'nine-axis');
  t.after(() => rm(root, { recursive: true, force: true }));
  const stepDir = join(nine, angleModelStep), video = join(nine, 'step03_angles/video');
  const kraPath = join(taskRoot, kraTaskPaths.characterAssembled);
  await mkdir(dirname(kraPath), { recursive: true });
  await copyFile(contourKra, kraPath);
  const crop = join(nine, 'step01_video/crop.json');
  await put(crop, JSON.stringify({ box: { x: 0, y: -2, size: 24 }, axis: 11 }));
  const png = await contourComposite(kraPath);
  for (const round of angleRounds) await put(join(nine, 'step02_frames', round + '.png'), png);
  const options = { name: 'case', dir: root };
  const context = { taskRoot, stepDir, kraPath, exporter: exportContourLayer };
  const upstream = await readFile(kraPath);
  return { options, context, nine, crop, video, upstream };
}

async function call(tool: FunctionTool, args: object) {
  const result = await tool.execute(args, signal);
  const [item] = result.contentItems;
  assert.equal(result.success, true);
  assert.equal(item.type, 'inputText');
  return JSON.parse(item.text);
}

const tool = (task: AgentTask, name: string) => {
  const found = task.tools?.find(tool => tool.name === name);
  assert.ok(found, name);
  return found;
};

function formEdit(revision: string, pose: string, x: number, y: number) {
  return { revision, source: headAngleSource, pose,
    operations: [{ op: 'transform', targetId: 'face', translate: [x, y] }] };
}

test('real workflow runs one model session and a concurrent video branch, then publishes safe headXY corners', async t => {
  const f = await fixture(t), seen: string[] = [];
  await assert.rejects(runWorkflow({ ...f.options, step: angleModelStep + '/up' }), /已定义的九轴步骤或分支/);
  const videoStarted = Promise.withResolvers<void>(), leftStarted = Promise.withResolvers<void>();
  const scale = angleScale();
  let sessions = 0, repair = false;
  await runWorkflow({ ...f.options, step: 'step03_angles' }, {
    environment: loadWorkflowEnvironment({}),
    angleRig: { exporter: exportContourLayer },
    async generate() {
      videoStarted.resolve();
      await leftStarted.promise;
      return { id: 'corner', status: { status: 'completed' }, bytes: Buffer.from('corner video') };
    },
    angleAgent: {
      async run() { throw Error('Expected persisted model session'); },
      createSession(thread) {
        assert.equal(thread, undefined);
        sessions++;
        return {
          async run(task) {
            seen.push(task.name);
            assert.equal(task.outputDirectory, f.context.stepDir);
            assert.equal(task.step, 'nine_axis_head');
            assert.deepEqual(task.tools?.map(tool => tool.name), [
              'inspect_rig', 'edit_deformer', 'edit_form', 'fit_form', 'view_rig',
              'trace_alpha_contour', 'edit_contour_svg', 'edit_angle_keyforms', 'view_bitmap', 'preview_svg',
            ]);
            assert.equal(await readStep(join(f.nine, angleModelStep)).then(s => s.status), 'running');
            const inspect = tool(task, 'inspect_rig'), deformer = tool(task, 'edit_deformer'), edit = tool(task, 'edit_form');
            const keys = tool(task, 'edit_angle_keyforms');
            let rig = await call(inspect, {});
            const state = await readAngleProgress(f.context.stepDir);
            assert.equal(task.name, angleRoundLabel(state.next as typeof angleRounds[number]));
            if (state.next === 'left') {
              leftStarted.resolve();
              await videoStarted.promise;
              assert.equal(rig.axis, 11);
              assert.deepEqual(rig.bindings[0].axes.map((axis: { keys: number[] }) => axis.keys), [
                [scale.x[0], 0, scale.x[1]], [scale.y[0], 0, scale.y[1]],
              ]);
              assert.deepEqual(rig.bindings[0].keyforms, {
                '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down', '0,1': 'left', '1,1': 'rest', '2,1': 'right',
                '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
              });
              if (!repair) {
                repair = true;
                return success('model-thread'); // no pose yet; checkedTurn requests a repair
              }
              rig = await call(deformer, { revision: rig.revision,
                operations: [{ op: 'create_warp', id: 'face', bbox: contourBounds, targets: [rig.layers[0].uuid] }] });
              rig = await call(edit, formEdit(rig.revision, 'left', -3, 0));
              await call(edit, formEdit(rig.revision, 'right', 3, 0));
              const inserted = await call(keys, { op: 'insert_keyform', value: scale.x[0] / 2, posePrefix: 'x' });
              assert.equal(inserted.poses.length, 3);
              for (const value of [scale.x[0], scale.x[1], 0]) await assert.rejects(keys.execute({ op: 'remove_keyform', value }, signal), /strictly inside/);
              const added = await call(keys, { op: 'insert_keyform', value: scale.x[1] / 2 });
              assert.equal(added.poses.length, 3);
              await call(keys, { op: 'remove_keyform', value: scale.x[1] / 2 });
            } else if (state.next === 'up') {
              assert.deepEqual(state.completed, ['left']);
              await assert.rejects(edit.execute(formEdit(rig.revision, 'left', -1, 0), signal), /POLICY/);
              await assert.rejects(edit.execute(formEdit(rig.revision, 'down', 0, 2), signal), /POLICY/);
              await assert.rejects(keys.execute({ op: 'insert_keyform', value: scale.y[0] / 2 }, signal), /strictly inside/);
              await call(edit, formEdit(rig.revision, 'up', 0, -2));
              await call(keys, { op: 'insert_keyform', value: scale.y[1] / 2, posePrefix: 'y' });
            } else {
              assert.deepEqual(state.completed, ['left', 'up']);
              for (const pose of ['left', 'right', 'up', 'x_2']) {
                await assert.rejects(edit.execute(formEdit(rig.revision, pose, 0, 1), signal), /POLICY/);
              }
              await assert.rejects(keys.execute({ op: 'insert_keyform', value: scale.y[1] / 3 }, signal), /strictly inside/);
              await call(edit, formEdit(rig.revision, 'down', 0, 2));
            }
            await put(join(f.context.stepDir, 'notes.md'), seen.join('\n'));
            return success('model-thread');
          },
          async close() {},
        };
      },
    },
  });
  assert.equal(sessions, 1);
  assert.deepEqual(seen, ['左右转头', '左右转头', '抬头', '低头']);
  assert.equal((await readStep(join(f.nine, 'step03_angles'))).status, 'completed');
  assert.equal((await readStep(f.video)).status, 'completed');
  assert.equal((await readStep(f.context.stepDir)).status, 'completed');
  assert.deepEqual(await readAngleProgress(f.context.stepDir), { version: 1, order: angleRounds, completed: angleRounds, next: 'done' });
  assert.equal((await readStepSession(f.nine, angleModelStep))?.threadId, 'model-thread');
  assert.deepEqual(await readFile(f.context.kraPath), f.upstream);
  await assert.rejects(readFile(join(f.context.stepDir, 'character.kra')), { code: 'ENOENT' });
  const { snapshot } = await readRig(f.context);
  const frame = (x: number, y: number) => evaluateRig(snapshot, { ParamAngleX: x, ParamAngleY: y }).drawables[0].positions;
  const rest = frame(0, 0);
  for (const x of [scale.x[0], 0, scale.x[1]]) for (const y of [scale.y[0], 0, scale.y[1]]) {
    const points = frame(x, y);
    assert.equal(points[0], rest[0] + 3 * Math.sign(x));
    assert.equal(points[1], rest[1] - 2 * Math.sign(y));
  }
  assert.equal(frame(scale.x[0] / 2, scale.y[1] / 2)[0], rest[0] - 1.5);
  assert.equal(frame(scale.x[0] / 2, scale.y[1] / 2)[1], rest[1] - 1);
  assert.deepEqual(synthesizeHeadCorners(snapshot), snapshot);
  // If the final branch marker was interrupted after progress was committed,
  // finish it with the existing documents and without another model turn.
  await rename(join(f.context.stepDir, '.completed'), join(f.context.stepDir, '.running'));
  await rename(join(f.nine, 'step03_angles/.completed'), join(f.nine, 'step03_angles/.running'));
  await runWorkflow({ ...f.options, step: angleModelStep }, { environment: loadWorkflowEnvironment({}),
    angleAgent: { async run() { throw Error('completed rounds must not be dispatched'); } } });
  assert.equal((await readStep(f.context.stepDir)).status, 'completed');
});

test('continue resumes the current round with its thread, resume detaches the thread and retry retains the video', async t => {
  const f = await fixture(t), observed: (string | undefined)[] = [];
  const options = { ...f.options, step: angleModelStep };
  const recovery = (action: string) => applyStepAction({ ...options, section: 'nine-axis', action });
  await put(join(f.video, 'left-up.mp4'), 'completed video');
  await put(join(f.video, '.completed'), '');
  const deps: NonNullable<Parameters<typeof runWorkflow>[1]> = {
    environment: loadWorkflowEnvironment({}), angleRig: { exporter: exportContourLayer },
    angleAgent: {
      async run() { throw Error('Expected step session'); },
      createSession(thread) {
        observed.push(thread);
        return {
          async run(task) {
            if (task.name === '抬头') throw Error('interrupt up');
            let { revision, layers } = await call(tool(task, 'inspect_rig'), {});
            ({ revision } = await call(tool(task, 'edit_deformer'), { revision,
              operations: [{ op: 'create_warp', id: 'face', bbox: contourBounds, targets: [layers[0].uuid] }] }));
            ({ revision } = await call(tool(task, 'edit_form'), formEdit(revision, 'left', -1, 0)));
            await call(tool(task, 'edit_form'), formEdit(revision, 'right', 1, 0));
            await put(join(f.context.stepDir, 'notes.md'), 'saved left');
            return success('left-thread');
          },
          async close() {},
        };
      },
    },
  };
  await assert.rejects(runWorkflow(options, deps), /interrupt up/);
  assert.equal((await readAngleProgress(f.context.stepDir)).next, 'up');
  await recovery('continue');
  await assert.rejects(runWorkflow(options, deps), /interrupt up/);
  await recovery('resume');
  await assert.rejects(runWorkflow(options, deps), /interrupt up/);
  assert.deepEqual(observed, [undefined, 'left-thread', undefined]);
  assert.equal((await readAngleProgress(f.context.stepDir)).next, 'up');
  await recovery('retry');
  assert.equal((await readStep(f.context.stepDir)).status, 'absent');
  assert.equal((await readAngleProgress(f.context.stepDir)).next, 'left');
  assert.equal(await readStepSession(f.nine, angleModelStep), undefined);
  assert.equal(await readFile(join(f.video, 'left-up.mp4'), 'utf8'), 'completed video');
});

test('Step 04 writes full mouse mapping from the completed model branch without requiring video', async t => {
  const f = await fixture(t);
  await seedAngleModel(f.context, f.crop);
  await put(join(f.context.stepDir, '.completed'), '');
  const parameters = join(f.context.stepDir, 'parameters.json');
  const original = await readFile(parameters, 'utf8');
  const deps = { environment: loadWorkflowEnvironment({}) };
  assert.equal(needsNineAxisFFmpeg({ selection: { fromStep: 'step04' } }), false);
  assert.equal(needsNineAxisFFmpeg({ selection: { fromStep: 'step05' } }), true);
  assert.equal(needsNineAxisFFmpeg({ selection: { fromStep: 'step04_frames' } }), true);
  await runWorkflow({ ...f.options, selection: { fromStep: 'step04' } }, deps);
  await runWorkflow({ ...f.options, step: headMouseMappingStep }, deps);

  const mapping: VTubeDocument = JSON.parse(await readFile(join(f.nine, headMouseMappingStep, 'vtube.json'), 'utf8'));
  const scale = angleScale();
  assert.deepEqual(mapping.ParameterSettings.map(({ Input, OutputLive2D }) =>
    [Input, OutputLive2D]), [['MousePositionX', 'ParamAngleX'], ['MousePositionY', 'ParamAngleY']]);
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
    const expectedX = x === 0 ? 0 : scale.x[x === -1 ? 0 : 1];
    const expectedY = y === 0 ? 0 : scale.y[y === -1 ? 0 : 1];
    assert.deepEqual(evaluateVTubeMapping(mapping, { MousePositionX: x, MousePositionY: y }),
      { ParamAngleX: expectedX, ParamAngleY: expectedY });
  }
  assert.equal((await readStep(join(f.nine, headMouseMappingStep))).status, 'completed');
  assert.equal((await readStep(f.video)).status, 'absent');
  assert.equal(await readFile(parameters, 'utf8'), original);
});

test('delivery checks reject missing, identity and folded primary deformations', async t => {
  const f = await fixture(t);
  await mkdir(f.context.stepDir, { recursive: true });
  await seedAngleModel(f.context, f.crop);
  await put(join(f.context.stepDir, 'notes.md'), 'round notes');
  await assert.rejects(verifyAngleRound(f.context, 'left', {}), /缺少有效形变/);
  const { snapshot, revision, layers } = await readRig(f.context), uuid = layers[0].uuid;
  const edit = createEditFormTool(f.context);
  await assert.rejects(edit.execute({ revision, source: headAngleSource, pose: 'left', operations: [
    { op: 'set_points', targetId: uuid, cols: 1, rows: 1, points: [[23, 5], [4, 5], [23, 17], [4, 17]] },
  ] }, signal), /Inverted, folded or degenerate/);
  const group = resolveGroup(snapshot.forms, headAngleSource);
  const identity = { cols: 1, rows: 1, points: Array.from(buildRestLattice(contourBounds, 1, 1)) };
  snapshot.forms.set(headAngleSource, setNodePose(setNodePose(group, 'left', uuid, identity), 'right', uuid, identity));
  await saveStepSnapshot(f.context.taskRoot, f.context.stepDir, snapshot);
  await assert.rejects(verifyAngleRound(f.context, 'left', {}), /缺少有效形变/);
  const form = { cols: 1, rows: 1, points: [23, 5, 4, 5, 23, 17, 4, 17] };
  snapshot.forms.set(headAngleSource, setNodePose(setNodePose(group, 'left', uuid, form), 'right', uuid, form));
  await saveStepSnapshot(f.context.taskRoot, f.context.stepDir, snapshot);
  await assert.rejects(verifyAngleRound(f.context, 'left', {}), /Inverted, folded or degenerate/);
  const loaded = await loadStepSnapshot(f.context.taskRoot, f.context.stepDir, layers, { canvas: snapshot.canvas });
  assert.deepEqual(headBinding(loaded), headBinding(snapshot));
});

test('corner synthesis resamples unlike lattices, dampens a fold and combines compatible channels', () => {
  const bbox = [0, 0, 20, 20] as const;
  const snapshot = initialAngleSnapshot([30, 30], []);
  snapshot.deformers.deformers = [
    { id: 'face', kind: 'warp', bbox: [...bbox], parent: null },
    { id: 'pivot', kind: 'rotation', pivot: [5, 6], parent: null },
  ];
  const grid = (cols: number, rows: number, scale: number): NodePoseForm => ({
    cols, rows, points: Array.from(buildRestLattice(bbox, cols, rows), (p, i) => i % 2 ? p : p * scale),
  });
  const group = resolveGroup(snapshot.forms, headAngleSource);
  group.poses.left = { face: grid(1, 2, .4), pivot: { rotation: { translate: [2, 1], angle: 5, scale: 1.2 } } };
  group.poses.up = { face: grid(2, 1, .5), pivot: { rotation: { origin: [6, 3], angle: 10, scale: .9 } } };
  const synthesized: StepSnapshot = synthesizeHeadCorners(snapshot);
  const corner = resolveGroup(synthesized.forms, headAngleSource).poses['left-up'];
  assert.deepEqual([corner.face.cols, corner.face.rows], [2, 2]);
  const rest = buildRestLattice(bbox, 2, 2);
  assert.ok(checkGridSafety(rest, corner.face.points!, 2, 2));
  const points = corner.face.points as number[];
  assert.ok(points[4] >= 20 * .28 && points[4] < 20 * .4);
  assert.deepEqual(corner.pivot.rotation?.origin, [8, 4]);
  assert.equal(corner.pivot.rotation?.angle, 15);
  assert.ok(Math.abs(corner.pivot.rotation!.scale! - 1.1) < 1e-8);
});
