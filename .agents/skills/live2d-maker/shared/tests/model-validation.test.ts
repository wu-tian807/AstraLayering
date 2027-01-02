import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readCubismSources } from '../../cubism-export/sources.ts';
import type { AgentTask } from '../agents/dispatcher.ts';
import { modelValidator } from '../agents/model-validation.ts';
import { validateModel } from '../deformer/model-validation.js';
import type { ObjectSnapshot } from '../deformer/types.js';
import { createFormGroup } from '../deformer/mutate.js';
import { saveStepSnapshot } from '../deformer/snapshot.js';
import { buildRestLattice } from '../deformer/uv-grid.js';
import { asCheck, checkedTurn } from '../harness/checked-turn.ts';
import { workspaceKey } from '../run-layout.ts';
import { runSection } from '../step-section.ts';
import { createEditFormTool } from '../tools/edit_form/index.ts';
import { editRig, readRig, type RigToolContext } from '../tools/rig-context.ts';
import { contourBounds, contourKra, exportContourLayer } from './contour-fixture.ts';
import { mockRequest, seedModel } from './managed-task.ts';

const signal = new AbortController().signal;
const path = 'forms/turn.json';
const files = ['deformers.json', 'parameters.json', path];
const grid = (cols = 1) => ({ points: Array.from(buildRestLattice(contourBounds, cols, 1)) });
const form = (right = grid()) => createFormGroup('turn', { left: { hair: grid() }, right: { hair: right } });
const task = { name: 'pose', prompt: 'edit pose' };

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'model-change-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyFile(contourKra, join(root, 'character.kra'));
  const context: RigToolContext = { taskRoot: root, stepDir: '.', exporter: exportContourLayer };
  const { snapshot } = await readRig(context);
  const base: ObjectSnapshot = { ...snapshot, forms: new Map([['turn', form()]]), parameters: {
    version: 2 as const, kind: 'parameters' as const,
    parameters: [{ id: 'ParamAngleX', kind: 'ordinary' as const, min: -1, max: 1, default: 0 }],
    objects: { hair: { grid: { source: 'turn', axes: [{ parameterId: 'ParamAngleX', keys: [-1, 0, 1] }],
      keyforms: { '0': 'left', '1': 'rest', '2': 'right' } } } },
  } };
  base.deformers.deformers.push({ id: 'hair', kind: 'warp', divisions: [1, 1], bbox: contourBounds, parent: null });
  await saveStepSnapshot(root, '.', base);
  const write = (value: unknown, target = path) => execFileSync(process.execPath, ['-e',
    "require('node:fs').writeFileSync(process.argv[1],require('node:fs').readFileSync(0))", target],
  { cwd: root, input: JSON.stringify(value), windowsHide: true });
  return { root, context, base, write };
}

test('edit_form and external writes in different turns reject the same wrong point count and folded keys', async t => {
  const { root, context, write } = await fixture(t);
  const tool = await createEditFormTool(context);
  for (const [right, reason] of [[grid(2), /expected 4 control points/],
    [{ ...grid(), points: [24,4,3,4,24,18,3,18] }, /folded/],
    // Both keys and their midpoint are positively oriented. The quarter key collapses.
    [{ points: [45,32,-18,32,45,-10,-18,-10] }, /hair at ParamAngleX=0.25/]] satisfies [ReturnType<typeof grid>, RegExp][]) {
    for (const step of ['nine_axis_head_hair', 'body_nine_axis_vertical'] as const) {
      const validate = modelValidator(context);
      const { revision } = await readRig(context);
      const args = { revision, source: 'turn', pose: 'right', operations: [{ op: 'set_points', targetId: 'hair', ...right }] };
      const error = await tool.execute(args, signal).then(() => assert.fail('accepted invalid form'), e => e as Error);
      assert.match(error.message, reason);
      assert.equal((await readRig(context)).revision, revision);
      let calls = 0, goals = 0;
      await checkedTurn({ task: { ...task, step }, validators: [validate],
        agents: { async run(input) {
          if (++calls === 1) {
            write(form(right));
            // Reopening the file does not change the verdict.
            await assert.rejects(validate(), { message: error.message });
          } else {
            assert.ok(input.prompt.includes(error.message));
            write(form());
          }
          return { text: '', images: [] };
        } }, check: () => { goals++; } });
      assert.deepEqual([calls, goals], [2, 1]);
      assert.deepEqual(JSON.parse(await readFile(join(root, path), 'utf8')), form());
    }
  }
});

test('direct v2 export rejects a published folded form even when a valid local copy replaces it', async t => {
  const { root, context, write } = await fixture(t);
  write(form({ points: [24, 4, 3, 4, 24, 18, 3, 18] }));
  const error = await modelValidator(context)().then(() => assert.fail('accepted a folded key'), e => e as Error);
  assert.match(error.message, /folded/);
  const { state } = await seedModel(t, root);
  write(form());
  await modelValidator(context)();
  await assert.rejects(readCubismSources(root, state), { message: error.message });
});

test('motion validation uses native layer bounds in both the tool candidate and the finished Turn', async t => {
  const { context, write } = await fixture(t);
  const { snapshot, revision } = await readRig(context);
  const layer = snapshot.layers.find(l => l.nodeType === 'paintlayer')!;
  assert.deepEqual(layer.bbox, contourBounds);
  const id = layer.uuid;
  const group = snapshot.forms.get('turn')!;
  group.poses.right[id] = { cols: 1, rows: 1, points: [45,32,-18,32,45,-10,-18,-10] };
  snapshot.parameters.objects[id] = snapshot.parameters.objects.hair;
  const error = await editRig(context, revision, signal, () => ({ snapshot, result: {} }))
    .then(() => assert.fail('accepted a degenerate interpolant'), e => e as Error);
  assert.ok(error.message.includes(id + ' at ParamAngleX=0.25'), error.message);
  write(group);
  write(snapshot.parameters, 'parameters.json');
  await assert.rejects(modelValidator(context)(), { message: error.message });
});

test('joint cells, nested grids, additive keys and Glue use the same rendered geometry', async t => {
  const { context, base, write } = await fixture(t);
  const { revision } = await readRig(context);
  const axis = (parameterId: string) => ({ parameterId, keys: [0, 1] });
  const row = (id: string, kind: 'ordinary' | 'blend_shape' = 'ordinary') => ({ id, kind, min: 0, max: 1, default: 0 });
  const ordinary = (id: string, pose: string) => ({ source: 'turn', axes: [axis(id)], keyforms: { 0: 'rest', 1: pose } });
  const delta = (pose: string) => ({ source: 'turn', deltas: [{ pose, value: 1 }] });
  async function compare(snapshot: ObjectSnapshot, reason: RegExp) {
    const error = await editRig(context, revision, signal, () => ({ snapshot, result: {} }))
      .then(() => assert.fail('accepted an invalid combination'), e => e as Error);
    assert.match(error.message, reason);
    const publish = (s: ObjectSnapshot) => {
      write(s.deformers, 'deformers.json');
      write(s.parameters, 'parameters.json');
      write(s.forms.get('turn'));
    };
    publish(snapshot);
    await assert.rejects(modelValidator(context)(), { message: error.message });
    publish(base);
  }
  const joint = structuredClone(base);
  joint.parameters.parameters = [row('X'), row('Y')];
  joint.parameters.objects.hair.grid = { source: 'turn', axes: [axis('X'), axis('Y')],
    keyforms: { '0,0': 'rest', '0,1': 'rest', '1,0': 'rest', '1,1': 'right' } };
  joint.forms.get('turn')!.poses.right.hair = { points: [45,32,-18,32,45,-10,-18,-10] };
  await compare(joint, /X=.*Y=/);
  joint.parameters.objects.hair.grid.axes[0].interpolation = 'step';
  joint.parameters.objects.hair.grid.axes[1].interpolation = 'step';
  validateModel(joint);

  const nested = structuredClone(base);
  nested.deformers.deformers[0].parent = 'arch';
  nested.deformers.deformers.push({ id: 'arch', kind: 'warp', parent: null, bbox: contourBounds, divisions: [2, 1] });
  nested.parameters.parameters = [row('X'), row('Y')];
  nested.parameters.objects = { arch: { grid: ordinary('X', 'left') }, hair: { grid: ordinary('Y', 'right') } };
  nested.forms.get('turn')!.poses = {
    left: { arch: { points: [3,4,13.5,18,24,4,3,18,13.5,32,24,18] } },
    right: { hair: { points: [3,4,13.5,4,13.5,18,24,18] } },
  };
  await compare(nested, /hair at X=1, Y=1/);

  for (const both of [false, true]) {
    const mixed = structuredClone(base);
    mixed.parameters.parameters = [row('X', both ? 'blend_shape' : 'ordinary'), row('Y', 'blend_shape')];
    mixed.parameters.objects.hair = both ? { blendShapes: { X: delta('left'), Y: delta('right') } }
      : { grid: ordinary('X', 'left'), blendShapes: { Y: delta('right') } };
    for (const pose of Object.values(mixed.forms.get('turn')!.poses)) pose.hair.points = [3,4,12,4,3,18,12,18];
    await compare(mixed, /hair at X=1, Y=1/);
    mixed.parameters.objects.hair.blendShapes!.Y.constraints = [{ ...axis('X'), weights: [1, 0] }];
    validateModel(mixed);
  }

  const glued = structuredClone(base), id = glued.layers.find(l => l.nodeType === 'paintlayer')!.uuid;
  glued.deformers.glues = [{ id: 'join', meshA: id, meshB: id, intensity: 0,
    pairs: [{ id: 'p', uvA: [0, 0], uvB: [1, 0], weightA: 1, weightB: 0 }] }];
  glued.parameters.objects.join = { grid: ordinary('ParamAngleX', 'right') };
  glued.forms.get('turn')!.poses.right.join = { glueIntensity: 1 };
  await compare(glued, /ParamAngleX=1/);
});

test('an explicit reflection and a small positive area remain valid', async t => {
  const { base } = await fixture(t);
  const id = base.layers.find(l => l.nodeType === 'paintlayer')!.uuid;
  base.deformers.parents = { [id]: 'hair' };
  base.deformers.deformers[0].parent = 'mirror';
  base.deformers.deformers.push({ id: 'mirror', kind: 'rotation', parent: null, pivot: [0, 0] });
  base.parameters.objects.mirror = { grid: base.parameters.objects.hair.grid };
  const right = base.forms.get('turn')!.poses.right;
  right.mirror = { rotation: { reflectX: true } };
  right.hair.points = [3,4,3.0001,4,3,18,3.0001,18];
  const original = structuredClone(base);
  validateModel(base);
  assert.deepEqual(base, original);
});

test('external algorithms can replace unfinished geometry before the Turn ends', async t => {
  const { context, write, root } = await fixture(t);
  const pitch = form();
  const points = pitch.poses.right.hair.points!;
  pitch.poses.right.hair.points = points.flat().map((v, i, p) => i % 2 ? v + (p[i - 1] - 4) * .1 : v);
  let calls = 0;
  await checkedTurn({ task: { ...task, step: 'body_nine_axis_vertical' }, validators: [modelValidator(context)],
    agents: { async run() {
      calls++;
      write(form(grid(2)));
      assert.deepEqual(JSON.parse(await readFile(join(root, path), 'utf8')), form(grid(2)));
      write(pitch);
      return { text: '', images: [] };
    } }, check: () => {} });
  assert.equal(calls, 1);
  assert.deepEqual((await readRig(context)).snapshot.forms.get('turn'), pitch);
});

test('an object declares its own grid even before a pose is bound', async t => {
  const { base, context, write } = await fixture(t);
  const { revision } = await readRig(context);
  const extra = form();
  extra.poses.unbound = { hair: { ...grid(), cols: 1, rows: 1 } };
  const snapshot = { ...base, forms: new Map([['turn', extra]]) };
  await assert.rejects(editRig(context, revision, signal, () => ({ snapshot, result: {} })), /owns its divisions/);
  write(extra);
  await assert.rejects(modelValidator(context)(), /owns its divisions/);
  write(form());
  const tree = structuredClone(base.deformers);
  const hair = tree.deformers.find(d => d.id === 'hair')!;
  write({ ...tree, deformers: [{ ...hair, divisions: undefined }] }, 'deformers.json');
  await assert.rejects(modelValidator(context)(), /divisions/);
});

test('existing v2 conflicts fail on their own, including unbound drafts', async t => {
  const { base, context, write } = await fixture(t);
  const draft = form();
  draft.poses.extra = { hair: grid(2) };
  const mixed = { ...base, forms: new Map([['turn', draft]]) };
  assert.throws(() => validateModel(mixed), /expected 4 control points/);
  write(draft);
  await assert.rejects(modelValidator(context)(), /expected 4 control points/);
  write(form());
  await modelValidator(context)();
});

test('data and goal failures share two repairs, tool errors cost none, no second budget at save', async t => {
  const { root, context, write } = await fixture(t);
  const manager = await seedModel(t, root);
  const directory = join(root, 'nine-axis'), key = 'nine-axis/step03_hair';
  let calls = 0, goals = 0;
  const run = () => manager.run(() => runSection({ directory, steps: [{ number: 3, id: 'step03_hair', outputs: files }],
    async step() { return async () => {
      await checkedTurn({ task: { ...task, cwd: directory }, work: { owner: 'author', unit: 'xy' },
        validators: [modelValidator(context)], agents: { async run(input) {
          if (calls > 0) {
            const dir = join(root, workspaceKey(input.assignment!), 'checks', 'xy', String(calls));
            assert.equal(await readFile(join(dir, 'prompt.txt'), 'utf8'), input.prompt);
            assert.match(await readFile(join(dir, 'problems.txt'), 'utf8'), calls === 1 ? /expected 4 control points/ : /missing target/);
          }
          const done = await mockRequest(input, 'pose-thread');
          if (++calls === 1) {
            const edit = await createEditFormTool(context);
            for (let i = 0; i < 3; i++) await assert.rejects(edit.execute({ revision: 'expired', source: 'turn',
              pose: 'right', operations: [{ op: 'remove_pose', targetId: 'hair' }] }, signal), /Stale/);
            write(form(grid(2)));
          } else if (calls === 2) {
            assert.match(input.prompt, /expected 4 control points/);
            write(form());
          } else assert.match(input.prompt, /missing target/);
          return done();
        } }, check: () => asCheck('invalid-output', () => { goals++; throw Error('missing target'); }) });
    }; },
  }));
  await assert.rejects(run(), error => (error as { details?: { repairs?: number } }).details?.repairs === 2);
  const execution = await manager.execution(key);
  assert.deepEqual([calls, goals, execution.units[0].repairsUsed], [3, 2, 2]);
  assert.equal(await manager.history.find(execution.executionId, execution.dir), undefined);
});

test('interrupted turns recheck the current model before accepting a saved response', async t => {
  const { root, context, write } = await fixture(t);
  const manager = await seedModel(t, root);
  const directory = join(root, 'nine-axis'), key = 'nine-axis/step03_hair';
  let calls = 0;
  const run = (controller: AbortController) => manager.run(() => runSection({ directory, signal: controller.signal,
    steps: [{ number: 3, id: 'step03_hair', outputs: files }], async step() { return async () => {
      const completed = (await manager.execution(key)).units.filter(item => item.state === 'completed');
      for (const unit of ['left', 'up'].slice(completed.length)) {
        const scope = { ...context };
        await checkedTurn({ task: { ...task, cwd: directory }, work: { owner: 'author', unit }, signal: controller.signal,
          validators: [modelValidator(scope)], agents: { async run(input: AgentTask) {
            const done = await mockRequest(input, 'saved-thread');
            if (++calls === 1) write(form());
            if (calls === 2) {
              write(form(grid(2)));
              await done();
              controller.abort();
              throw Error('interrupted after CLI result');
            }
            if (calls === 3) {
              assert.match(input.prompt, /expected 4 control points/);
              write(form());
            }
            return done();
          } }, check: () => {} });
      }
    }; },
  }));
  await assert.rejects(run(new AbortController()), /interrupted after CLI result/);
  const interrupted = await manager.execution(key);
  assert.equal(interrupted.units[0].state, 'completed');
  assert.equal(interrupted.state, 'interrupted');
  await run(new AbortController());
  const saved = await manager.execution(key);
  assert.deepEqual([calls, saved.state, saved.units[1].repairsUsed], [3, 'completed', 1]);
});

test('resuming saving verifies the validated contents before the Git commit, without rerunning the agent', async t => {
  const { root, context, write } = await fixture(t);
  const manager = await seedModel(t, root);
  const directory = join(root, 'nine-axis'), key = 'nine-axis/step03_hair';
  let calls = 0;
  const run = () => manager.run(() => runSection({ directory,
    validateSaved: modelValidator(context),
    steps: [{ number: 3, id: 'step03_hair', outputs: files }], async step() { return async () => {
      await checkedTurn({ task: { ...task, cwd: directory }, validators: [modelValidator(context)],
        agents: { async run() { calls++; return { text: '', images: [] }; } }, check: () => {} });
    }; },
  }));
  const original = await readFile(join(root, path));
  const commit = t.mock.method(manager.history, 'commit', async () => { throw Error('crash before commit'); });
  await assert.rejects(run(), /crash before commit/);
  commit.mock.restore();
  const saving = await manager.execution(key);
  assert.equal(saving.state, 'saving');
  write(form(grid(2)));
  await assert.rejects(run(), /expected 4 control points/);
  assert.equal(await manager.history.find(saving.executionId, saving.dir), undefined);
  await writeFile(join(root, path), original);
  await run();
  assert.equal((await manager.execution(key)).state, 'completed');
  assert.equal(calls, 1);
});

test('a dangling binding or missing form target fails in both entry points', async t => {
  const { context, base, write } = await fixture(t);
  const { revision } = await readRig(context);
  const validate = modelValidator(context);
  for (const [file, mutate, pattern] of [
    ['parameters.json', s => { s.parameters.objects.hair.grid!.keyforms[2] = 'absent'; }, /missing pose absent/],
    [path, s => { s.forms.get('turn')!.poses.draft = { ghost: grid() }; }, /ghost/],
  ] satisfies [string, (snapshot: typeof base) => void, RegExp][]) {
    const snapshot = structuredClone(base);
    mutate(snapshot);
    const error = await editRig(context, revision, signal, () => ({ snapshot, result: {} }))
      .then(() => assert.fail('accepted invalid candidate'), error => error as Error);
    assert.match(error.message, pattern);
    assert.equal((await readRig(context)).revision, revision);
    write(file === path ? snapshot.forms.get('turn') : snapshot.parameters, file);
    await assert.rejects(validate(), { message: error.message });
    write(file === path ? base.forms.get('turn') : base.parameters, file);
  }
});

test('changing physics cannot turn an existing expression or tracking target into a second driver', async t => {
  const { context, base, root, write } = await fixture(t);
  const id = 'HairSway';
  base.parameters.parameters.push({ ...base.parameters.parameters[0], id });
  base.vtube = { ParameterSettings: [{ Input: 'Head', OutputLive2D: id, InputRangeLower: -1, InputRangeUpper: 1,
    OutputRangeLower: -1, OutputRangeUpper: 1 }] };
  base.expressions = { kind: 'expressions', version: 1, expressions: [{ id: 'smile', source: 'smile' }] };
  base.expressionDocs = new Map([['smile', { Type: 'Live2D Expression', Parameters: [{ Id: id, Value: 1 }] }]]);
  const range = { minimum: -1, default: 0, maximum: 1 };
  for (const [output, reason] of [[id, /绑定面捕/], [id, /写入表情/], ['ParamAngleX', /不能作为物理输出/]] as const) {
    await saveStepSnapshot(root, '.', base);
    const { revision, snapshot } = await readRig(context);
    const validate = modelValidator(context);
    snapshot.physics = { version: 2, kind: 'physics3', groups: [{
      id: 'wave', normalization: { position: range, angle: range },
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 100 }],
      vertices: [{ position: [0,0], radius: 0, acceleration: 1, mobility: 1, delay: 1 },
        { position: [0,1], radius: 1, acceleration: 1, mobility: .8, delay: 1 }],
      outputs: [{ type: 'angle', param: output, weight: 100, vertexIndex: 1, scale: 1 }],
    }] };
    await assert.rejects(editRig(context, revision, signal, () => ({ snapshot, result: {} })), reason);
    write(snapshot.physics, 'physics.json');
    await assert.rejects(validate(), reason);
    await rm(join(root, 'physics.json'));
    delete base.vtube;
  }
});
