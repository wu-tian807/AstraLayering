import '../../shared/tests/ignore-local-env.ts';
import { managedTask, mockRequest } from '../../shared/tests/managed-task.ts';
import { rounds } from './head-fixture.ts';
import { videoFiles } from '../../shared/step-deliveries.ts';
import { writeExecution } from '../../workflow/executions.ts';
import { initialAngleSnapshot, xyGrid } from './head-fixture.ts';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { resolveGroup, setNodePose } from '../../shared/deformer/mutate.js';
import { evaluateRig } from '../../shared/deformer/evaluate.js';
import { loadStepSnapshot, saveStepSnapshot, stepFormSource } from '../../shared/deformer/snapshot.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import type { FunctionTool } from '../../shared/harness/function-tools.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { readStep } from '../../shared/step-chain.ts';
import { contourBounds, contourComposite, contourKra, exportContourLayer } from '../../shared/tests/contour-fixture.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { createEditFormTool } from '../../shared/tools/edit_form/index.ts';
import { angleRoundLabel, angleRounds } from '../angle-progress.ts';
import { modelValidator } from '../../shared/agents/model-validation.ts';
import { angleModelStep, seedAngleModel, checkHeadParameters } from '../angles-step.ts';
import { angleScale } from '../angles.ts';
import { runWorkflow as start } from '../run.ts';

const headAngleSource = 'head-xy';
const signal = new AbortController().signal;

async function put(file: string, data: string | Buffer) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

const key = 'nine-axis/step02_angles';
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-angle-model-'))), taskRoot = join(root, 'case'), nine = join(taskRoot, 'nine-axis');
  t.after(() => rm(root, { recursive: true, force: true }));
  const stepDir = taskRoot, video = join(taskRoot, 'videos');
  const kraPath = join(taskRoot, kraTaskPaths.characterAssembled);
  await mkdir(dirname(kraPath), { recursive: true });
  await copyFile(contourKra, kraPath);
  const crop = join(video, 'crop.json');
  await put(crop, JSON.stringify({ box: { x: 0, y: -2, size: 24 }, axis: 11 }));
  const png = await contourComposite(kraPath);
  await put(join(video, 'upper-body.png'), png);
  await put(join(video, 'videos.json'), '{}');
  for (const name of ['left', 'up', 'down']) await put(join(video, name + '.mp4'), 'fixture video');
  const options = { name: 'case', dir: root };
  const context = { taskRoot, stepDir, kraPath, exporter: exportContourLayer };
  const upstream = await readFile(kraPath);
  const manager = await managedTask(taskRoot);
  await manager.seed('shadow', ['character.kra'], 'step01_mask');
  await manager.seed('nine-axis', videoFiles, 'step01_video');
  const runWorkflow = (...args: Parameters<typeof start>) => manager.run(() => start(...args));
  const progress = () => rounds(manager, angleModelStep, angleRounds);
  return { options, context, nine, crop, video, upstream, manager, runWorkflow, progress };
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

test('head angles use one agent session to author and repair the full headXY table', async t => {
  const f = await fixture(t), seen: string[] = [];
  await assert.rejects(f.runWorkflow({ ...f.options, step: angleModelStep + '/up' }), /已定义的九轴步骤或分支/);
  const scale = angleScale();
  let sessions = 0, repair = false;
  await f.runWorkflow({ ...f.options, step: 'step02_angles' }, {
    environment: loadWorkflowEnvironment({}),
    angleRig: { exporter: exportContourLayer },
    async generate() { assert.fail('head angle authoring never generates corner videos'); },
    angleAgent: {
      async run() { throw Error('Expected persisted model session'); },
      createSession(thread) {
        assert.equal(thread, sessions ? 'model-thread' : undefined);
        sessions++;
        return {
          async run(task) {
            seen.push(task.name);
            const finish = await mockRequest(task, 'model-thread');
            assert.equal(task.outputDirectory, join(f.context.taskRoot, 'workspace', key, '001'));
            assert.equal(task.step, 'nine_axis_head');
            const state = await f.progress();
            assert.notEqual(state.next, 'done');
            assert.equal(task.name, angleRoundLabel(state.next as typeof angleRounds[number]));
            assert.equal(await readStep(join(f.nine, angleModelStep)).then(s => s.status), 'running');
            const inspect = tool(task, 'inspect_paramaters'), edit = tool(task, 'edit_form');
            let rig = await call(inspect, { include: ['layers', 'deformers', 'parameters'] });
            if (!Object.keys(rig.objects).length) {
              await call(tool(task, 'edit_parameter'), { revision: rig.revision, operations: [{ op: 'set_grid', targetIds: [rig.layers[0].uuid], grid: xyGrid() }] });
              rig = await call(inspect, { include: ['layers', 'deformers', 'parameters'] });
            }
            assert.deepEqual(task.tools?.map(tool => tool.name), [
              'krita', 'inspect_rig', 'edit_deformer', 'edit_parameter', 'edit_form', 'fit_form', 'inspect_paramaters', 'view_rig',
              'extract_video_frame', 'trace_alpha_contour', 'edit_contour_svg', 'view_bitmap', 'preview_svg',
            ]);
            if (state.next === 'xy') {
              const missing = 'right-up';
              const { axes, keyforms } = rig.objects.face.grid;
              const [x, y] = axes.map((axis: { keys: number[] }) => axis.keys);
              rig = await call(edit, formEdit(rig.revision, 'left', -1, 0));
              for (const [slot, pose] of Object.entries(keyforms) as [string, string][]) {
                const [i, j] = slot.split(',').map(Number);
                if (x[i] === 0 || y[j] === 0 || pose === missing) continue;
                rig = await call(edit, formEdit(rig.revision, pose, x[i] / 10, -2 * Math.sign(y[j])));
              }
              await call(edit, { revision: rig.revision, source: headAngleSource, pose: missing, operations: [
                { op: 'apply_deformation', sourcePose: 'right' },
                { op: 'apply_deformation', sourcePose: 'up' },
                { op: 'transform', targetId: 'face', translate: [1, 0] },
              ] });
              return finish();
            }
            const deformer = tool(task, 'edit_deformer'), paramsTool = tool(task, 'edit_parameter');
            const currentGrid = (rig.objects.face ?? rig.objects[rig.layers[0].uuid]).grid;
            if (state.next === 'left') {
              assert.equal(rig.axis, 11);
              assert.deepEqual(currentGrid.axes.map((axis: { keys: number[] }) => axis.keys), [
                [scale.x[0], 0, scale.x[1]], [scale.y[0], 0, scale.y[1]],
              ]);
              assert.deepEqual(currentGrid.keyforms, {
                '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down', '0,1': 'left', '1,1': 'rest', '2,1': 'right',
                '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
              });
              if (!repair) {
                repair = true;
                const { snapshot } = await readRig(f.context);
                const group = resolveGroup(snapshot.forms, headAngleSource);
                snapshot.forms.set(headAngleSource, setNodePose(group, 'left', rig.layers[0].uuid,
                  { cols: 1, rows: 1, points: [23, 5, 4, 5, 23, 17, 4, 17] }));
                await writeFile(join(f.context.taskRoot, stepFormSource('.', headAngleSource)),
                  JSON.stringify(snapshot.forms.get(headAngleSource)));
                return finish(); // folded lattice; checkedTurn requests a repair
              }
              const layerUuid = rig.layers[0].uuid;
              const restPts = buildRestLattice(contourBounds, 1, 1);
              rig = await call(edit, { revision: rig.revision, source: headAngleSource, pose: 'left',
                operations: [{ op: 'set_points', targetId: layerUuid, cols: 1, rows: 1,
                  points: Array.from({ length: 4 }, (_, i) => [restPts[i * 2], restPts[i * 2 + 1]]) }] });
              rig = await call(deformer, { revision: rig.revision,
                operations: [{ op: 'create_warp', id: 'face', bbox: contourBounds, targets: [layerUuid] }] });
              rig = await call(edit, formEdit(rig.revision, 'left', -3, 0));
              rig = await call(edit, formEdit(rig.revision, 'right', 3, 0));
              // Insert an intermediate X keypoint (-15) via general edit_parameter.
              rig = await call(paramsTool, {
                revision: rig.revision,
                operations: [{
                  op: 'set_grid', targetIds: ['face'],
                  grid: {
                    ...currentGrid,
                    axes: [
                      { ...currentGrid.axes[0], keys: [scale.x[0], scale.x[0] / 2, 0, scale.x[1]] },
                      currentGrid.axes[1],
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
              rig = await call(edit, formEdit(rig.revision, 'up', 0, -2));
              // Insert an intermediate Y keypoint (+12.5) via general edit_parameter.
              rig = await call(paramsTool, {
                revision: rig.revision,
                operations: [{
                  op: 'set_grid', targetIds: ['face'],
                  grid: {
                    ...currentGrid,
                    axes: [
                      currentGrid.axes[0],
                      { ...currentGrid.axes[1], keys: [scale.y[0], 0, scale.y[1] / 2, scale.y[1]] },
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
              await call(edit, formEdit(rig.revision, 'down', 0, 2));
            }
            return finish();
          },
          async close() {},
        };
      },
    },
  });
  assert.equal(sessions, 4);
  assert.deepEqual(seen, ['左右转头', '左右转头', '抬头', '低头', '二维关键形']);
  assert.equal((await readStep(join(f.nine, 'step02_angles'))).status, 'completed');
  assert.equal((await readStep(join(f.nine, angleModelStep))).status, 'completed');
  assert.deepEqual(await f.progress(), { completed: angleRounds, next: 'done' });
  assert.deepEqual(await readFile(f.context.kraPath), f.upstream);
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
  // Reconcile an interruption after the last checked turn without rerunning it.
  const completed = await f.manager.execution(key);
  await writeExecution(f.context.taskRoot, { ...completed, state: 'interrupted' });
  await f.runWorkflow({ ...f.options, step: angleModelStep }, { environment: loadWorkflowEnvironment({}),
    angleAgent: { async run() { throw Error('completed rounds must not be dispatched'); } } });
  assert.equal((await readStep(join(f.nine, angleModelStep))).status, 'completed');
});

test('continue resumes the current round with its thread, resume detaches the thread and retry retains the video', async t => {
  const f = await fixture(t), observed: (string | undefined)[] = [];
  const options = { ...f.options, step: angleModelStep };
  const recovery = (action: 'retry' | 'resume' | 'continue') => f.manager.recover(key, action);
  await put(join(f.video, 'left-up.mp4'), 'completed video');
  const deps: NonNullable<Parameters<typeof start>[1]> = {
    environment: loadWorkflowEnvironment({}), angleRig: { exporter: exportContourLayer },
    angleAgent: {
      async run() { throw Error('Expected step session'); },
      createSession(thread) {
        observed.push(thread);
        return {
          async run(task) {
            const finish = await mockRequest(task, 'left-thread');
            if (task.name === '抬头') throw Error('interrupt up');
            let { revision, layers } = await call(tool(task, 'inspect_rig'), {});
            ({ revision } = await call(tool(task, 'edit_parameter'), { revision, operations: [{ op: 'set_grid', targetIds: [layers[0].uuid], grid: xyGrid() }] }));
            ({ revision } = await call(tool(task, 'edit_deformer'), { revision,
              operations: [{ op: 'create_warp', id: 'face', bbox: contourBounds, targets: [layers[0].uuid] }] }));
            ({ revision } = await call(tool(task, 'edit_parameter'), { revision, operations: [{ op: 'set_grid', targetIds: ['face'], grid: xyGrid() }] }));
            ({ revision } = await call(tool(task, 'edit_form'), formEdit(revision, 'left', -1, 0)));
            await call(tool(task, 'edit_form'), formEdit(revision, 'right', 1, 0));
            return finish();
          },
          async close() {},
        };
      },
    },
  };
  await assert.rejects(f.runWorkflow(options, deps), /interrupt up/);
  assert.equal((await f.progress()).next, 'up');
  await recovery('continue');
  await assert.rejects(f.runWorkflow(options, deps), /interrupt up/);
  await recovery('resume');
  await assert.rejects(f.runWorkflow(options, deps), /interrupt up/);
  assert.deepEqual(observed, [undefined, 'left-thread', 'left-thread', undefined]);
  assert.equal((await f.progress()).next, 'up');
  await recovery('retry');
  assert.equal((await f.manager.execution(key)).state, 'pending');
  assert.equal((await f.progress()).next, 'left');
  assert.equal(await readFile(join(f.video, 'left-up.mp4'), 'utf8'), 'completed video');
});

test('delivery checks ignore unkeyed draft density and reject folded primary deformations', async t => {
  const f = await fixture(t);
  await mkdir(f.context.stepDir, { recursive: true });
  const draft = await seedAngleModel(f.context, f.crop);
  await saveStepSnapshot(f.context.taskRoot, f.context.stepDir, initialAngleSnapshot(draft.canvas, draft.layers, draft.deformers.axis));
  const { snapshot, revision, layers } = await readRig(f.context), uuid = layers[0].uuid;
  const edit = await createEditFormTool(f.context);
  await assert.rejects(edit.execute({ revision, source: headAngleSource, pose: 'left', operations: [
    { op: 'set_points', targetId: uuid, cols: 1, rows: 1, points: [[23, 5], [4, 5], [23, 17], [4, 17]] },
  ] }, signal), /Inverted, folded or degenerate/);
  const group = setNodePose(resolveGroup(snapshot.forms, headAngleSource), 'denseDraft', uuid, {
    cols: 3, rows: 3, points: Array.from(buildRestLattice(contourBounds, 3, 3)),
  });
  const identity = { cols: 1, rows: 1, points: Array.from(buildRestLattice(contourBounds, 1, 1)) };
  snapshot.forms.set(headAngleSource, setNodePose(setNodePose(group, 'left', uuid, identity), 'right', uuid, identity));
  await saveStepSnapshot(f.context.taskRoot, f.context.stepDir, snapshot);
  checkHeadParameters(await modelValidator(f.context)());
  const form = { cols: 1, rows: 1, points: [23, 5, 4, 5, 23, 17, 4, 17] };
  snapshot.forms.set(headAngleSource, setNodePose(setNodePose(group, 'left', uuid, form), 'right', uuid, form));
  await assert.rejects(saveStepSnapshot(f.context.taskRoot, f.context.stepDir, snapshot), /Inverted, folded or degenerate/);
  await writeFile(join(f.context.taskRoot, stepFormSource('.', headAngleSource)), JSON.stringify(snapshot.forms.get(headAngleSource)));
  await assert.rejects(modelValidator(f.context)(), /Inverted, folded or degenerate/);
  const loaded = await loadStepSnapshot(f.context.taskRoot, f.context.stepDir, layers, { canvas: snapshot.canvas });
  assert.deepEqual(loaded.parameters, snapshot.parameters);
});
