import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { resolveGroup, setNodePose } from '../../shared/deformer/mutate.js';
import { evaluateRig } from '../../shared/deformer/evaluate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import type { FunctionTool } from '../../shared/harness/function-tools.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { headMouseMappingStep, nineAxisAngleRounds } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { contourBounds, contourComposite, contourKra, exportContourLayer } from '../../shared/tests/contour-fixture.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { createEditFormTool } from '../../shared/tools/edit_form/index.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { angleRoundLabel, angleRounds, readAngleProgress } from '../angle-progress.ts';
import { angleModelStep, headAngleSource, headBinding, seedAngleModel, verifyAngleRound } from '../angles-step.ts';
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
  for (const round of nineAxisAngleRounds) await put(join(nine, 'step02_frames', round + '.png'), png);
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

test('Step 03 uses one agent session to author and repair the full headXY table', async t => {
  const f = await fixture(t), seen: string[] = [];
  await assert.rejects(runWorkflow({ ...f.options, step: angleModelStep + '/up' }), /已定义的九轴步骤或分支/);
  const scale = angleScale();
  let sessions = 0, repair = false, xyCalls = 0;
  await runWorkflow({ ...f.options, step: 'step03_angles' }, {
    environment: loadWorkflowEnvironment({}),
    angleRig: { exporter: exportContourLayer },
    async generate() { assert.fail('Step 03 never generates corner videos'); },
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
            const state = await readAngleProgress(f.context.stepDir);
            assert.notEqual(state.next, 'done');
            assert.equal(task.name, angleRoundLabel(state.next as typeof angleRounds[number]));
            assert.equal(await readStep(f.context.stepDir).then(s => s.status), 'running');
            const inspect = tool(task, 'inspect_rig'), edit = tool(task, 'edit_form');
            let rig = await call(inspect, { include: ['layers', 'deformers', 'parameters'] });
            if (state.next === 'xy') {
              assert.deepEqual(task.tools?.map(tool => tool.name), ['inspect_rig', 'edit_parameter', 'edit_form', 'fit_form', 'inspect_paramaters', 'view_rig', 'view_bitmap']);
              const missing = 'right-up';
              const [x, y] = rig.bindings[0].axes.map((axis: { keys: number[] }) => axis.keys);
              if (xyCalls++ < 2) {
                // Existing single-axis poses remain editable in the final round.
                if (xyCalls === 1) rig = await call(edit, formEdit(rig.revision, 'left', -1, 0));
                assert.equal((await readStep(join(f.nine, headMouseMappingStep))).status, 'absent');
                if (xyCalls === 2) assert.match(task.prompt, /right-up \(X=30, Y=25\)/);
                return success('model-thread');
              }
              assert.match(task.prompt, /right-up \(X=30, Y=25\)/);
              assert.match(task.prompt, /X=-15, Y=12\.5/);
              for (const [slot, pose] of Object.entries(rig.bindings[0].keyforms) as [string, string][]) {
                const [i, j] = slot.split(',').map(Number);
                if (x[i] === 0 || y[j] === 0 || pose === missing) continue;
                rig = await call(edit, formEdit(rig.revision, pose, x[i] / 10, -2 * Math.sign(y[j])));
              }
              await call(edit, { revision: rig.revision, source: headAngleSource, pose: missing, operations: [
                { op: 'apply_deformation', sourcePose: 'right' },
                { op: 'apply_deformation', sourcePose: 'up' },
                { op: 'transform', targetId: 'face', translate: [1, 0] },
              ] });
              return success('model-thread');
            }
            assert.deepEqual(task.tools?.map(tool => tool.name), [
              'inspect_rig', 'edit_deformer', 'edit_parameter', 'edit_form', 'fit_form', 'inspect_paramaters', 'view_rig',
              'trace_alpha_contour', 'edit_contour_svg', 'view_bitmap', 'preview_svg',
            ]);
            const deformer = tool(task, 'edit_deformer'), paramsTool = tool(task, 'edit_parameter');
            const currentBinding = rig.bindings[0];
            if (state.next === 'left') {
              assert.equal(rig.axis, 11);
              assert.deepEqual(currentBinding.axes.map((axis: { keys: number[] }) => axis.keys), [
                [scale.x[0], 0, scale.x[1]], [scale.y[0], 0, scale.y[1]],
              ]);
              assert.deepEqual(currentBinding.keyforms, {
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
              rig = await call(edit, formEdit(rig.revision, 'right', 3, 0));
              // Insert an intermediate X keypoint (-15) via general edit_parameter.
              rig = await call(paramsTool, {
                revision: rig.revision,
                operations: [{
                  op: 'set_binding',
                  binding: {
                    ...currentBinding,
                    axes: [
                      { ...currentBinding.axes[0], keys: [scale.x[0], scale.x[0] / 2, 0, scale.x[1]] },
                      currentBinding.axes[1],
                    ],
                    keyforms: {
                      '0,0': 'left-down', '1,0': 'x_1', '2,0': 'down', '3,0': 'right-down',
                      '0,1': 'left', '1,1': 'x_2', '2,1': 'rest', '3,1': 'right',
                      '0,2': 'left-up', '1,2': 'x_3', '2,2': 'up', '3,2': 'right-up',
                    },
                  },
                }],
              });
              rig = await call(edit, formEdit(rig.revision, 'x_2', -1.5, 0));
            } else if (state.next === 'up') {
              assert.deepEqual(state.completed, ['left']);
              await assert.rejects(edit.execute(formEdit(rig.revision, 'left', -1, 0), signal), /POLICY/);
              await assert.rejects(edit.execute(formEdit(rig.revision, 'down', 0, 2), signal), /POLICY/);
              rig = await call(edit, formEdit(rig.revision, 'up', 0, -2));
              // Insert an intermediate Y keypoint (+12.5) via general edit_parameter.
              rig = await call(paramsTool, {
                revision: rig.revision,
                operations: [{
                  op: 'set_binding',
                  binding: {
                    ...currentBinding,
                    axes: [
                      currentBinding.axes[0],
                      { ...currentBinding.axes[1], keys: [scale.y[0], 0, scale.y[1] / 2, scale.y[1]] },
                    ],
                    keyforms: {
                      '0,0': 'left-down', '1,0': 'x_1', '2,0': 'down', '3,0': 'right-down',
                      '0,1': 'left', '1,1': 'x_2', '2,1': 'rest', '3,1': 'right',
                      '0,2': 'y_1', '1,2': 'y_2', '2,2': 'y_3', '3,2': 'y_4',
                      '0,3': 'left-up', '1,3': 'x_3', '2,3': 'up', '3,3': 'right-up',
                    },
                  },
                }],
              });
              await call(edit, formEdit(rig.revision, 'y_3', 0, -1));
            } else {
              assert.deepEqual(state.completed, ['left', 'up']);
              for (const pose of ['left', 'right', 'up', 'x_2']) {
                await assert.rejects(edit.execute(formEdit(rig.revision, pose, 0, 1), signal), /POLICY/);
              }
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
  assert.deepEqual(seen, ['左右转头', '左右转头', '抬头', '低头', '二维关键形', '二维关键形', '二维关键形']);
  assert.equal((await readStep(join(f.nine, 'step03_angles'))).status, 'completed');
  assert.equal((await readStep(f.video)).status, 'absent');
  assert.equal((await readStep(f.context.stepDir)).status, 'completed');
  assert.deepEqual(await readAngleProgress(f.context.stepDir), { version: 2, order: angleRounds, completed: angleRounds, next: 'done' });
  assert.equal((await readStepSession(f.nine, angleModelStep))?.threadId, 'model-thread');
  assert.deepEqual(await readFile(f.context.kraPath), f.upstream);
  await assert.rejects(readFile(join(f.context.stepDir, 'character.kra')), { code: 'ENOENT' });
  const { snapshot } = await readRig(f.context);
  const frame = (x: number, y: number) => evaluateRig(snapshot, { ParamAngleX: x, ParamAngleY: y }).drawables[0].positions;
  const rest = frame(0, 0);
  for (const x of [scale.x[0], 0, scale.x[1]]) for (const y of [scale.y[0], 0, scale.y[1]]) {
    const points = frame(x, y);
    const dx = x === scale.x[0] && y === 0 ? -4 : x === scale.x[1] && y === scale.y[1] ? 4 : x / 10;
    assert.equal(points[0], rest[0] + dx);
    assert.equal(points[1], rest[1] - 2 * Math.sign(y));
  }
  assert.equal(frame(scale.x[0] / 2, scale.y[1] / 2)[0], rest[0] - 1.5);
  assert.equal(frame(scale.x[0] / 2, scale.y[1] / 2)[1], rest[1] - 2);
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
            let { revision, layers } = await call(tool(task, 'inspect_rig'), { include: ['layers'] });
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

test('Step 04 hands off parameters from the completed model branch without requiring video', async t => {
  const f = await fixture(t);
  await seedAngleModel(f.context, f.crop);
  await put(join(f.context.stepDir, '.completed'), '');
  const parameters = join(f.context.stepDir, 'parameters.json');
  const original = await readFile(parameters, 'utf8');
  const deps = { environment: loadWorkflowEnvironment({}) };
  assert.equal(needsNineAxisFFmpeg({ selection: { fromStep: 'step04' } }), false);
  await runWorkflow({ ...f.options, selection: { fromStep: 'step04' } }, deps);
  await runWorkflow({ ...f.options, step: headMouseMappingStep }, deps);

  assert.equal((await readStep(join(f.nine, headMouseMappingStep))).status, 'completed');
  assert.equal((await readStep(f.video)).status, 'absent');
  assert.equal(await readFile(parameters, 'utf8'), original);
  const step = join(f.nine, headMouseMappingStep);
  assert.deepEqual((await readdir(step)).sort(), ['.completed', 'deformers.json', 'parameters.json']);
  const source = 'nine-axis/step03_angles/model/forms/head-xy.json';
  const snapshot = await loadStepSnapshot(f.context.taskRoot, step, []);
  assert.equal(snapshot.parameters.bindings[0].source, source);
  assert.deepEqual([...snapshot.forms.keys()], [source]);
  assert.deepEqual(snapshot.vtube, undefined);
  await rm(join(step, 'deformers.json'));
  await runWorkflow({ ...f.options, step: headMouseMappingStep }, deps);
  assert.deepEqual((await loadStepSnapshot(f.context.taskRoot, step, [])).deformers, snapshot.deformers);
  await writeFile(join(step, 'deformers.json'), JSON.stringify({ ...snapshot.deformers, axis: 88 }));
  await assert.rejects(runWorkflow({ ...f.options, step: headMouseMappingStep }, deps), /step04.*deformers.json/);
  assert.equal(JSON.parse(await readFile(join(step, 'deformers.json'), 'utf8')).axis, 88);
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

test('legacy completed models are reused and legacy unfinished models resume the full table', async t => {
  const f = await fixture(t);
  await seedAngleModel(f.context, f.crop);
  const progress = join(f.context.stepDir, 'angle-progress.json');
  await put(progress, JSON.stringify({ version: 1, order: nineAxisAngleRounds, completed: nineAxisAngleRounds, next: 'done' }));
  assert.equal((await readAngleProgress(f.context.stepDir)).next, 'xy');
  await put(join(f.context.stepDir, 'notes.md'), 'legacy model');
  await put(join(f.context.stepDir, '.completed'), '');
  await runWorkflow({ ...f.options, step: angleModelStep }, {
    environment: loadWorkflowEnvironment({}),
    angleAgent: { async run() { assert.fail('completed models are reused'); } },
  });
  assert.equal(JSON.parse(await readFile(progress, 'utf8')).version, 1);
});
