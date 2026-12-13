import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readCubismSources } from '../../cubism-export/sources.ts';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { sessionPath } from '../../shared/agents/step-session.ts';
import { readSessions, rememberSession, resolveSession } from '../../shared/agents/session-data.ts';
import { missingDeliveries } from '../../shared/step-deliveries.ts';
import { sectionDeliveryAvailable } from '../../workflow/readiness.ts';
import { exportFiles } from '../../workflow/export.ts';
import { exportFixture } from '../../workflow/tests/export-fixture.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { createRigEvaluator, evaluateVTubeMapping } from '../../shared/deformer/index.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { insertKeyform } from '../../shared/deformer/mutate.js';
import type { PhysicsDocument } from '../../shared/deformer/types.js';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { sampleMotion } from '../../shared/tools/edit_physics/index.ts';
import { headPhysicsStep, headRollStep, headHairStep, headMouseMappingStep, nineAxisModelRounds } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { angleModelStep, initialAngleSnapshot } from '../angles-step.ts';
import { readHairProgress } from '../hair-progress.ts';
import { runWorkflow } from '../run.ts';
import { runWorkflow as runBody } from '../../body-nine-axis/run.ts';
import { bodyPhysicsFiles, bodyPhysicsStep } from '../../shared/body-nine-axis.ts';

test('native hair continues the same seven-round snapshot after interruption without requiring legacy jaw or rewriting Step03', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-native-hair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskRoot = join(root, 'case'), nine = join(taskRoot, 'nine-axis');
  const model = join(nine, angleModelStep), hair = join(nine, headHairStep);
  const kraPath = join(taskRoot, kraTaskPaths.characterAssembled);
  const names = ['face/face_base', 'hair/front_side_hair/lock', 'hair/side_hair/lock', 'hair/back_hair', 'hair/ahoge', 'neck', 'body'];
  const ids = names.map((_, i) => '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'));
  const png = await sharp({ create: { width: 32, height: 32, channels: 4, background: 'white' } }).png().toBuffer();
  const xml = '<DOC><IMAGE width="32" height="32"><layers>' + names.map((name, i) =>
    `<layer name="${name}" uuid="{${ids[i]}}" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal"/>`).join('') + '</layers></IMAGE></DOC>';
  await mkdir(dirname(kraPath), { recursive: true });
  await writeFile(kraPath, zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png }));
  const exporter = async (_: string, dir: string) => Promise.all(ids.map(async uuid => {
    const file = join(dir, uuid + '.png');
    await writeFile(file, png);
    return { uuid, file, bbox: [0, 0, 32, 32] as [number, number, number, number] };
  }));
  const base = { taskRoot, stepDir: model, kraPath, exporter };
  const { canvas, layers } = await readRig(base);
  const physics: PhysicsDocument = { version: 2, kind: 'physics3', groups: [], fps: 30, gravity: [0, 1], wind: [0, 0] };
  await saveStepSnapshot(taskRoot, model, { ...initialAngleSnapshot(canvas, layers), physics });
  await writeFile(join(model, '.completed'), '');
  await writeFile(join(model, 'angle-progress.json'), JSON.stringify({
    version: 2, order: nineAxisModelRounds, completed: nineAxisModelRounds, next: 'done',
  }));
  await writeFile(join(model, 'notes.md'), 'authored model');
  for (const step of ['step01_video', 'step02_frames', 'step03_angles']) {
    await mkdir(join(nine, step), { recursive: true });
    await writeFile(join(nine, step, '.completed'), '');
  }
  for (const view of ['left', 'up', 'down']) await writeFile(join(nine, 'step02_frames', view + '.png'), png);
  const xBefore = await readFile(join(model, 'forms/head-xy.json'), 'utf8');
  const called: string[] = [];
  let interrupt = true;
  const runner = async (task: AgentTask) => {
    assert.equal(task.step, 'nine_axis_head_hair');
    assert.equal((await readStep(join(nine, headMouseMappingStep))).status, 'completed');
    const state = await readHairProgress(hair);
    const yaw = state.completed.length < 4;
    assert.equal(task.tools?.some(tool => tool.name === 'edit_deformer'), yaw);
    const single = state.next !== 'xy';
    for (const name of ['trace_alpha_contour', 'edit_contour_svg', 'preview_svg']) {
      assert.equal(task.tools?.some(tool => tool.name === name), single);
    }
    assert.equal(!!task.onImageSaved, single);
    assert.equal(task.onlyTools?.includes('imagegen') ?? true, single);
    for (const name of ['view_rig', 'view_bitmap', 'inspect_rig', 'edit_form', 'fit_form', 'krita']) {
      assert.ok(task.tools?.some(tool => tool.name === name));
    }
    for (const input of [
      join(nine, 'step01_video', 'upper-body.png'),
      ...yaw ? [join(nine, 'step01_video', 'left.mp4'), join(nine, 'step02_frames', 'left.png')]
        : state.next === 'xy' ? [] : [join(nine, 'step02_frames', state.next + '.png')], join(hair, 'character-nine-axis.kra'), join(hair, 'notes.md'),
    ]) assert.ok(task.prompt.includes(input), `Missing hair round path: ${input}`);
    assert.doesNotMatch(task.prompt, /\{uri:/);
    if (state.next === 'side' && interrupt) throw Error('fixture interruption');
    const targets = !yaw ? ids.slice(1, 5) : state.next === 'remaining' ? ids.slice(4, 5) : [ids[state.completed.length + 1]];
    const scope = { ...base, stepDir: hair, kraPath: join(hair, 'character-nine-axis.kra') };
    const edit = task.tools?.find(tool => tool.name === 'edit_form');
    assert.ok(edit);
    const signal = new AbortController().signal;
    if (state.next === 'front') {
      const trace = task.tools!.find(tool => tool.name === 'trace_alpha_contour')!;
      const path = task.tools!.find(tool => tool.name === 'edit_contour_svg')!;
      const fit = task.tools!.find(tool => tool.name === 'fit_form')!;
      await trace.execute({ layerUuid: ids[1], outputSvg: 'source.svg', space: 'view' }, signal);
      await path.execute({ path: 'target.svg', add: [{ d: 'M0 0H30V32H0Z' }], preview: 'edge' }, signal);
      const args = {
        source: 'hair-xy', pose: 'left', targetId: ids[1], params: { ParamAngleX: -30, ParamAngleY: 0 },
        reference: { path: join(nine, 'step02_frames/left.png'), bounds: [0, 0, 32, 32] },
        completion: { part: ids[1], sourceSvg: 'source.svg', targetSvg: 'target.svg' },
        anchors: [[0, 0], [32, 0], [32, 32], [0, 32]].map(([x, y], i) =>
          ({ id: 'a' + i, source: [x, y], target: [x === 32 ? 30 : x, y] })),
      };
      const checked = await fit.execute({ ...args, action: 'inspect', size: 128 }, signal);
      const meta = checked.contentItems[0];
      assert.ok(meta.type === 'inputText');
      const inspection = JSON.parse(meta.text);
      assert.deepEqual(inspection.completionMismatch, []);
      const fitted = await fit.execute({ ...args, action: 'fit', revision: inspection.revision, cols: 1, rows: 1 }, signal);
      assert.equal(fitted.success, true);
      const { revision } = await readRig(scope);
      await assert.rejects(edit.execute({ revision, source: 'head-xy', pose: 'left',
        operations: [{ op: 'transform', targetId: ids[0], translate: [2, 0] }] }, signal), { code: 'POLICY' });
    }
    const poses = yaw ? ['left', 'right'] : state.next === 'xy'
      ? ['left-up', 'left-down', 'right-up', 'right-down'] : [state.next];
    if (!yaw) {
      const { revision } = await readRig(scope);
      await assert.rejects(edit.execute({ revision, source: 'hair-xy', pose: 'left',
        operations: [{ op: 'transform', targetId: ids[1], translate: [3, 0] }] }, signal), /本轮不能修改/);
    }
    for (const pose of poses) {
      const x = pose.includes('left') ? -2 : pose.includes('right') ? 2 : 0;
      const y = pose.includes('up') ? -2 : pose.includes('down') ? 2 : 0;
      const { revision } = await readRig(scope);
      const reply = await edit.execute({ revision, source: 'hair-xy', pose,
        operations: targets.map(targetId => ({ op: 'transform', targetId, translate: [x, y] })) }, signal);
      assert.equal(reply.success, true);
    }
    called.push(task.name);
    await writeFile(join(hair, 'notes.md'), called.join('\n'));
    return { text: '{"error":null}', threadId: 'hair-thread', images: [], harness: 'codex' as const };
  };
  const options = { name: 'case', dir: root, step: headHairStep };
  const dependencies = { environment: loadWorkflowEnvironment({}), hairAgent: { run: runner }, angleRig: { exporter } };
  // Enter through the default route, then resume only the interrupted step.
  await assert.rejects(runWorkflow({ name: options.name, dir: root }, {
    ...dependencies, prepareFFmpeg: async () => process.execPath,
    async generate() { assert.fail('completed videos should be reused'); },
    angleAgent: { async run() { assert.fail('completed model should be reused'); } },
  }), /fixture interruption/);
  assert.deepEqual((await readHairProgress(hair)).completed, ['front']);
  assert.equal((await readStep(hair)).status, 'running');
  interrupt = false;
  await runWorkflow(options, dependencies);
  assert.equal((await readStep(hair)).status, 'completed');
  assert.deepEqual((await readHairProgress(hair)).completed, ['front', 'side', 'back', 'remaining', 'up', 'down', 'xy']);
  assert.equal(called.length, 7);
  const mapped = join(nine, headMouseMappingStep);
  assert.deepEqual(JSON.parse(await readFile(join(mapped, 'physics.json'), 'utf8')), physics);
  const source = 'nine-axis/step03_angles/model/forms/head-xy.json';
  const mapping = await readFile(join(mapped, 'vtube.json'), 'utf8');
  const paramsPath = join(hair, 'parameters.json'), localHead = join(hair, 'forms/head-xy.json');
  const params = JSON.parse(await readFile(paramsPath, 'utf8'));
  assert.equal(params.bindings[0].source, source);
  assert.equal(params.bindings[1].source, 'hair-xy');
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-xy.json']);
  assert.equal(await readFile(join(hair, 'vtube.json'), 'utf8'), mapping);
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headHairStep), []);
  const exported = await readCubismSources(taskRoot, {
    version: 1, from: 'part-layering', to: 'nine-axis', status: 'running', standard: false, jobs: 1,
    createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'running', updatedAt: '' } },
  });
  assert.equal(exported.document, join(hair, 'character-nine-axis.kra'));
  assert.deepEqual([...exported.rig!.forms.keys()], [source, 'hair-xy']);
  assert.deepEqual(exported.rig!.vtube, JSON.parse(mapping));
  assert.equal(await readFile(join(model, 'forms/head-xy.json'), 'utf8'), xBefore);
  assert.equal((await readStep(join(nine, 'step07_jaw-line'))).status, 'absent');
  await runWorkflow(options, dependencies);
  assert.equal(called.length, 7);
  // A completed horizontal task must continue in the saved thread. Reading it,
  // or discovering two competing destinations, must leave both trees intact.
  const old = 'step07_hair', oldDir = join(nine, old);
  const original = JSON.parse(await readFile(join(hair, 'forms/hair-xy.json'), 'utf8'));
  const { left, right } = original.poses;
  const oldParams = structuredClone(params);
  oldParams.bindings[1] = { id: 'hairX', source: 'hair-x', mode: 'primary',
    axes: [params.bindings[1].axes[0]], keyforms: { '0': 'left', '1': 'rest', '2': 'right' } };
  await writeFile(paramsPath, JSON.stringify(oldParams));
  await writeFile(join(hair, 'forms/hair-x.json'), JSON.stringify({ ...original, id: 'hair-x', poses: { left, right } }));
  await rm(join(hair, 'forms/hair-xy.json'));
  const plan = JSON.parse(await readFile(join(hair, 'hair-progress.json'), 'utf8'));
  await writeFile(join(hair, 'hair-progress.json'), JSON.stringify({ ...plan, next: 'done',
    completed: plan.completed.slice(0, 4), rounds: plan.rounds.slice(0, 4) }));
  await rename(hair, oldDir);
  await rename(dirname(sessionPath(nine, headHairStep)), dirname(sessionPath(nine, old)));
  const agents = join(nine, 'agents'), data = 'nine-axis/agents/yaw/cli-data';
  await mkdir(join(taskRoot, data), { recursive: true });
  await writeFile(join(taskRoot, data, 'history.jsonl'), '{}');
  await rememberSession(agents, 'hair-thread', { harness: 'codex', data, rollout: data + '/history.jsonl',
    workspace: 'nine-axis/step07_hair/workspace' });
  await runWorkflow({ ...options, dryRun: true }, dependencies);
  assert.equal((await readStep(oldDir)).status, 'completed');
  assert.equal((await readStep(hair)).status, 'absent');
  await mkdir(hair);
  await assert.rejects(runWorkflow(options, dependencies), /两份原生头发/);
  await rm(hair, { recursive: true });
  const upFrame = join(nine, 'step02_frames', 'up.png');
  await rm(upFrame);
  await assert.rejects(runWorkflow({ ...options, step: old }, dependencies), /up.png/);
  assert.equal((await readHairProgress(hair)).next, 'up');
  assert.equal(JSON.parse(await readFile(sessionPath(nine, headHairStep), 'utf8')).threadId, 'hair-thread');
  const session = await resolveSession(agents, taskRoot, (await readSessions(agents))['hair-thread']);
  assert.equal(session.workspace, join(hair, 'workspace'));
  assert.equal(session.data, join(taskRoot, data));
  assert.equal(called.length, 7);
  await writeFile(upFrame, png);
  await runWorkflow(options, dependencies);
  assert.deepEqual(called.slice(7), called.slice(4, 7));
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'forms/hair-xy.json'), 'utf8')), original);
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-xy.json']);
  assert.equal((await readStep(oldDir)).status, 'absent');
  assert.equal(called.length, 10);
  const owned = [join(hair, 'forms/hair-xy.json'), join(hair, 'hair-progress.json'), join(hair, 'character-nine-axis.kra'),
    sessionPath(nine, headHairStep), join(hair, 'notes.md'), join(hair, 'deformers.json')];
  const readOwned = () => Promise.all(owned.map(file => readFile(file)));
  const before = await readOwned();

  // Recreate the mapping-only Step04 and the original copied Step07 layout.
  for (const file of ['parameters.json', 'deformers.json']) await rm(join(mapped, file));
  await rm(join(hair, 'vtube.json'));
  params.bindings[0].source = 'head-xy';
  await writeFile(paramsPath, JSON.stringify(params));
  await writeFile(localHead, JSON.stringify({ ...JSON.parse(xBefore), id: 'changed' }));
  await runWorkflow({ ...options, dryRun: true }, dependencies);
  await assert.rejects(readFile(join(mapped, 'parameters.json')), { code: 'ENOENT' });
  await assert.rejects(runWorkflow(options, dependencies), /head-xy.json.*不一致/);
  assert.equal(JSON.parse(await readFile(localHead, 'utf8')).id, 'changed');
  assert.equal(JSON.parse(await readFile(paramsPath, 'utf8')).bindings[0].source, 'head-xy');
  await writeFile(localHead, xBefore);
  await writeFile(join(hair, 'vtube.json'), JSON.stringify({ ParameterSettings: [] }));
  await assert.rejects(runWorkflow(options, dependencies), /vtube.json/);
  assert.deepEqual(await readOwned(), before);
  assert.equal(await readFile(localHead, 'utf8'), xBefore);
  await rm(join(hair, 'vtube.json'));
  await runWorkflow(options, dependencies);
  assert.equal(JSON.parse(await readFile(paramsPath, 'utf8')).bindings[0].source, source);
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-xy.json']);
  assert.equal(await readFile(join(hair, 'vtube.json'), 'utf8'), mapping);
  assert.deepEqual(await readOwned(), before);

  await applyStepAction({ ...options, step: headMouseMappingStep, section: 'nine-axis', action: 'retry' });
  await runWorkflow({ ...options, step: headMouseMappingStep }, dependencies);
  assert.equal(await readFile(join(hair, 'vtube.json'), 'utf8'), mapping);
  await rename(join(hair, '.completed'), join(hair, '.running'));
  await rm(join(hair, 'vtube.json'));
  await rm(join(hair, 'physics.json'));
  await runWorkflow(options, dependencies);
  assert.equal((await readStep(hair)).status, 'completed');
  assert.equal(await readFile(join(hair, 'vtube.json'), 'utf8'), mapping);
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await readOwned(), before);
  assert.equal(called.length, 10);
  await t.test('accessories and jaw inherit separate artwork and shadow copies before dispatch and keep interrupted edits', async headTest => {
    const accessories = 'step06_head-accessories', jaw = 'step07_jaw-line';
    const masks = join(taskRoot, 'shadow/step01_mask');
    await mkdir(masks, { recursive: true });
    const document = (label: string) => JSON.stringify({ version: 2, shadows: [], excluded: [label] });
    await writeFile(join(masks, 'shadows.json'), document('original'));
    const previous = await readFile(join(hair, 'character-nine-axis.kra'));
    const edited = Buffer.from(zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png, 'fixture': strToU8('edited') }));
    let calls = 0;
    const finishingAgent = { async run(task: AgentTask) {
      const first = calls++ === 0, dir = join(nine, first ? accessories : jaw);
      assert.equal(task.step, first ? 'nine_axis_head_accessories' : 'nine_axis_head_jaw');
      assert.equal(!!task.onImageSaved, first);
      assert.equal(task.tools?.some(tool => tool.name === 'trace_alpha_contour'), first);
      for (const tool of ['krita', 'inspect_rig', 'edit_deformer', 'edit_form', 'fit_form', 'view_rig']) {
        assert.ok(task.tools?.some(t => t.name === tool), tool);
      }
      const kra = join(dir, 'character-nine-axis.kra');
      if (calls <= 3) assert.ok(task.prompt.includes(kra));
      assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
      assert.deepEqual(await readFile(kra), first ? previous : edited);
      const bindings = join(dir, 'shadows.json');
      if (calls <= 3) assert.equal(await readFile(bindings, 'utf8'), document(first ? 'original' : calls === 2 ? 'accessories' : 'jaw'));
      else assert.equal(await readFile(bindings, 'utf8'), '{}');
      await writeFile(kra, edited);
      await writeFile(bindings, document(first ? 'accessories' : 'jaw'));
      if (!first) {
        const { snapshot } = await readRig({ taskRoot, stepDir: dir, exporter });
        if (calls === 2) {
          const refined = insertKeyform(snapshot, 'jawXY', 1, 9);
          await saveStepSnapshot(taskRoot, dir, refined, { writableForms: ['jaw-xy'] });
          throw Error('interrupted jaw');
        }
        assert.ok(snapshot.parameters.bindings.find(b => b.id === 'jawXY')?.axes[1].keys.includes(9));
      }
      if (calls === 3 || calls === 4) await writeFile(bindings, '{}');
      return { text: '{"error":null}', threadId: task.step, images: [], harness: 'codex' as const };
    } };
    const deps = { ...dependencies, finishingAgent };
    const range = { name: 'case', dir: root, selection: { fromStep: accessories, toStep: jaw } };
    await runWorkflow({ ...range, dryRun: true }, deps);
    await assert.rejects(readFile(join(nine, accessories, 'shadows.json')), { code: 'ENOENT' });
    await assert.rejects(runWorkflow(range, deps), /interrupted jaw/);
    await runWorkflow(range, deps);
    assert.equal(calls, 5);
    assert.deepEqual(await readFile(join(hair, 'character-nine-axis.kra')), previous);
    assert.equal(await readFile(join(masks, 'shadows.json'), 'utf8'), document('original'));
    assert.equal(await readFile(join(nine, accessories, 'shadows.json'), 'utf8'), document('accessories'));
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', jaw), []);
    assert.deepEqual(await readdir(join(nine, jaw, 'forms')), ['jaw-xy.json']);
    const roll = join(nine, headRollStep), rollOptions = { ...options, step: headRollStep };
    await runWorkflow(rollOptions, deps);
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headRollStep), []);
    assert.deepEqual(await readdir(join(roll, 'forms')), ['head-z.json']);
    const { snapshot, kraPath: rollKra } = await readRig({ taskRoot, stepDir: roll, exporter });
    assert.equal(rollKra, join(nine, jaw, 'character-nine-axis.kra'));
    assert.deepEqual(snapshot.physics, physics);
    const mapped = evaluateVTubeMapping(snapshot.vtube!, { MousePositionX: 1, MousePositionY: -1 });
    assert.deepEqual(mapped, { ParamAngleX: 30, ParamAngleY: -25 });
    assert.deepEqual(evaluateVTubeMapping(snapshot.vtube!, { FaceAngleZ: 45 }), { ParamAngleZ: 30 });
    const originalRig = await readRig({ taskRoot, stepDir: join(nine, jaw), exporter });
    const beforeRoll = createRigEvaluator(originalRig.snapshot).evaluate(mapped).drawables;
    const evaluator = createRigEvaluator(snapshot);
    assert.deepEqual(evaluator.evaluate(mapped).drawables, beforeRoll);
    for (const z of [-30, 15, 30]) {
      const frame = evaluator.evaluate({ ...mapped, ParamAngleZ: z }).drawables;
      for (const item of frame) {
        const rest = beforeRoll.find(d => d.id === item.id)!.positions;
        if (ids.slice(5).includes(item.id)) assert.deepEqual(item.positions, rest);
        else {
          const angle = z * Math.PI / 360;
          assert.ok(Math.abs(item.positions[0] - (16 + (rest[0] - 16) * Math.cos(angle) - rest[1] * Math.sin(angle))) < 1e-4);
          assert.ok(Math.abs(item.positions[1] - ((rest[0] - 16) * Math.sin(angle) + rest[1] * Math.cos(angle))) < 1e-4);
        }
      }
    }
    const published = await readCubismSources(taskRoot, {
      version: 1, from: 'part-layering', to: 'nine-axis', status: 'running', standard: false, jobs: 1,
      createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'running', updatedAt: '' } },
    });
    assert.equal(published.document, rollKra);
    assert.deepEqual(published.rig?.vtube, snapshot.vtube);
    await rm(join(roll, 'vtube.json'));
    await assert.rejects(runWorkflow(rollOptions, deps), /vtube.json/);
    await rename(join(roll, '.completed'), join(roll, '.running'));
    await runWorkflow(rollOptions, deps);
    assert.equal(calls, 5);
    const stepDir = join(nine, headPhysicsStep), physicsOptions = { ...options, step: headPhysicsStep };
    const beforePhysics = await readRig({ taskRoot, stepDir: roll, exporter });
    let attempts = 0;
    const physicsAgent = { async run(task: AgentTask) {
      attempts++;
      assert.equal(task.step, 'nine_axis_head_physics');
      assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
      assert.ok(task.prompt.includes(join(stepDir, 'physics.json')));
      const tool = task.tools!.find(t => t.name === 'edit_physics')!;
      for (const name of ['view_bitmap', 'view_rig']) assert.ok(task.tools!.some(t => t.name === name));
      assert.ok(!task.tools!.some(t => ['edit_form', 'edit_deformer', 'krita'].includes(t.name)));
      const call = async (value: object) => {
        const result = await tool.execute(value, new AbortController().signal);
        const item = result.contentItems[0];
        assert.ok(item.type === 'inputText');
        return JSON.parse(item.text);
      };
      const { revision, native } = await call({ action: 'inspect' });
      const inputs = [{ type: 'x', param: 'ParamAngleX', weight: 1, scale: 2 },
        { type: 'y', param: 'ParamAngleY', weight: 1, scale: .5 }];
      const link = { length: 6, delay: .9, mobility: .85, acceleration: 1 };
      const rigid = { id: 'drop', inputs, pendulum: [link], primitives: [
        { type: 'rigid', partId: ids[1], anchor: [16, 0], maxAngle: 16 }] };
      if (attempts === 1) {
        assert.deepEqual(native, []);
        await assert.rejects(call({ action: 'set', revision, groups: [
          { ...rigid, primitives: [{ ...rigid.primitives[0], partId: ids[0] }] }] }), /target/);
        await call({ action: 'set', revision, groups: [rigid] });
        await assert.rejects(call({ action: 'replace', revision, groups: [rigid] }), /Stale/);
        throw Error('interrupted physics');
      }
      assert.deepEqual(native.map((g: { id: string }) => g.id), ['drop', 'ParamLift_drop_0']);
      const update = await call({ action: 'set', revision, groups: [
        { id: 'stream', inputs, pendulum: [link, link, link, link, { ...link, gain: .7 }], primitives: [{ type: 'sway', partId: names[2], anchor: [[2, 2], [30, 2]],
          direction: [0, 1], fixedRatio: .2, segments: 5, ends: [.3, .5, .65, .8, 1], response: [1, 1, 1, .8, .5], maxAngle: 20, verticalAmplitude: 3 }] },
        { id: 'spring', inputs, pendulum: [link], primitives: [{ type: 'jelly', partId: names[4], anchor: [16, 30], maxAngle: 18, squash: .2 }] },
      ] });
      for (const id of ['drop', 'stream', 'spring']) assert.ok(update.groups.includes(id));
      return { text: '{"error":null}', threadId: task.step, images: [], harness: 'codex' as const };
    } };
    const trial = { ...deps, physicsAgent };
    await runWorkflow({ ...physicsOptions, dryRun: true }, trial);
    await assert.rejects(runWorkflow(physicsOptions, trial), /interrupted physics/);
    await runWorkflow(physicsOptions, trial);
    await runWorkflow(physicsOptions, trial);
    assert.equal(attempts, 2);
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), true);
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headPhysicsStep), []);
    assert.equal((await readRig({ taskRoot, stepDir: roll, exporter })).revision, beforePhysics.revision);
    const { snapshot: dynamic, kraPath: physicsKra } = await readRig({ taskRoot, stepDir, exporter });
    assert.equal(physicsKra, rollKra);
    assert.deepEqual(dynamic.vtube, snapshot.vtube);
    assert.deepEqual(dynamic.deformers, snapshot.deformers);
    assert.equal(dynamic.physics!.kind, 'physics3');
    assert.ok(dynamic.physics!.groups.some(g => g.id === 'ParamShapeLag_spring'));
    const stream = dynamic.physics!.groups.find(g => g.id === 'stream')!;
    assert.equal(stream.vertices.length, 6);
    assert.deepEqual(stream.vertices[5], { position: [0, 30], radius: 6, delay: .9, mobility: .85, acceleration: 1 });
    assert.equal(stream.outputs[4].scale, .7 / (Math.PI / 180));
    assert.equal(dynamic.parameters.bindings.filter(b => b.id.startsWith('stream_swing_')).length, 5);
    const motion = sampleMotion(dynamic, [{ time: 0, params: {} }, { time: .15, params: { ParamAngleX: 22 } },
      { time: .3, params: { ParamAngleX: 0 } }, { time: 5, params: {} }]);
    const keys = [{ time: 0, params: { ParamAngleX: 0 } }, { time: .1, params: { ParamAngleX: 30 } },
      { time: 1, params: { ParamAngleX: 30 } }];
    const peaks: Record<string, { percent: number; time: number; clippedFrames: number }> = {};
    const overload = structuredClone(dynamic);
    overload.physics!.groups.find(g => g.id === 'drop')!.outputs[0].scale *= 10;
    const sparse = sampleMotion(overload, keys, 2, peaks);
    const dense = sampleMotion(overload, keys, 11);
    assert.equal(dense.length, 11);
    assert.deepEqual(dense.at(-1), sparse.at(-1));
    assert.equal(dense[1].params.ParamAngleX, 30);
    assert.ok(peaks.ParamSwing_drop_0.time > 0 && peaks.ParamSwing_drop_0.time < 1);
    assert.ok(peaks.ParamSwing_drop_0.percent > 100 && peaks.ParamSwing_drop_0.clippedFrames > 0);
    assert.throws(() => sampleMotion(dynamic, keys, 17));
    const swing = 'ParamSwing_drop_0';
    assert.ok(Math.abs(motion[2].params[swing]) > .1);
    assert.ok(Math.abs(motion[3].params[swing]) < .1);
    const animated = createRigEvaluator(dynamic);
    const deflected = animated.evaluate({ [swing]: 16 }, { applyPhysics: false });
    const neutral = animated.evaluate({}, { applyPhysics: false });
    const mesh = (frame: typeof neutral) => frame.drawables.find(d => d.id === ids[1])!.positions;
    assert.notDeepEqual(mesh(deflected), mesh(neutral));
    const diagonal = (p: Float32Array) => Math.hypot(p[0] - p.at(-2)!, p[1] - p.at(-1)!);
    assert.ok(Math.abs(diagonal(mesh(deflected)) - diagonal(mesh(neutral))) < .01);
    const exported = await readCubismSources(taskRoot, {
      version: 1, from: 'part-layering', to: 'nine-axis', status: 'completed', standard: false, jobs: 1,
      createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'completed', updatedAt: '' } },
    });
    assert.deepEqual(exported.rig?.physics, dynamic.physics);
    const run = await exportFixture(t);
    await cp(nine, join(run.root, 'nine-axis'), { recursive: true });
    const { entries } = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
    for (const file of ['physics.json', 'parameters.json', 'forms/physics.json']) {
      assert.ok(entries.has('nine-axis/' + headPhysicsStep + '/' + file));
    }
    assert.ok(![...entries.keys()].some(path => path.includes('/workspace/physics/')));
    await headTest.test('body physics continues from native head physics and keeps both form sources after resume and export', async () => {
      const body = join(taskRoot, 'body-nine-axis', bodyPhysicsStep);
      const before = await readRig({ taskRoot, stepDir, exporter });
      let turns = 0;
      const agents = { async run(task: AgentTask) {
        turns++;
        assert.equal(task.step, 'body_nine_axis_physics');
        assert.equal(task.outputDirectory, body);
        assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        for (const name of ['inspect_rig', 'view_rig', 'edit_form', 'edit_deformer', 'view_bitmap']) assert.ok(tools.has(name));
        const call = async (args: object) => {
          const result = await tools.get('edit_physics')!.execute(args, new AbortController().signal);
          const item = result.contentItems[0];
          assert.ok(item.type === 'inputText');
          return JSON.parse(item.text);
        };
        const { revision, native, drivers } = await call({ action: 'inspect' });
        assert.deepEqual(drivers, { x: 'ParamBodyAngleX', y: 'ParamBodyAngleY', angle: 'ParamBodyAngleZ' });
        if (turns === 1) {
          assert.deepEqual(native, dynamic.physics!.groups);
          await call({ action: 'set', revision, groups: [{
            id: 'cloth', inputs: [{ type: 'x', param: drivers.x, weight: 1, scale: 1 }],
            pendulum: [{ length: 6, delay: .9, mobility: .85, acceleration: 1 }],
            primitives: [{ type: 'rigid', partId: ids[6], anchor: [16, 0], maxAngle: 16 }],
          }] });
          throw Error('interrupt body physics');
        }
        assert.ok(native.some((group: { id: string }) => group.id === 'cloth'));
        return { text: '{"error":null}', threadId: task.step, images: [], harness: 'codex' as const };
      } };
      const input = { name: options.name, dir: root, step: bodyPhysicsStep };
      const deps = { agents, rig: { exporter } };
      await runBody({ ...input, dryRun: true }, deps);
      assert.equal((await readStep(body)).status, 'absent');
      await assert.rejects(runBody(input, deps), /interrupt body physics/);
      await runBody({ ...input, step: undefined }, deps);
      await runBody(input, deps);
      assert.equal(turns, 2);
      assert.equal((await readStep(body)).status, 'completed');
      const rig = await readRig({ taskRoot, stepDir: body, exporter });
      assert.equal(rig.kraPath, before.kraPath);
      assert.deepEqual(rig.snapshot.vtube, dynamic.vtube);
      assert.ok(rig.snapshot.forms.has('nine-axis/' + headPhysicsStep + '/forms/physics.json'));
      assert.ok(rig.snapshot.forms.has('forms/physics.json'));
      const motion = sampleMotion(rig.snapshot, [{ time: 0, params: {} }, { time: .15, params: { ParamBodyAngleX: 10 } }]);
      assert.ok(Math.abs(motion[1].params.ParamSwing_cloth_0) > .01);
      assert.equal((await readRig({ taskRoot, stepDir, exporter })).revision, before.revision);
      await cp(body, join(run.root, 'body-nine-axis', bodyPhysicsStep), { recursive: true });
      const archive = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
      for (const file of bodyPhysicsFiles) assert.ok(archive.entries.has('body-nine-axis/' + bodyPhysicsStep + '/' + file));
      await rm(join(body, 'forms/physics.json'));
      await assert.rejects(runBody(input, deps), /physics.json/);
    });
    await rm(join(stepDir, 'forms/physics.json'));
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    await assert.rejects(runWorkflow(physicsOptions, trial), /physics.json/);
    await rm(join(nine, jaw, 'shadows.json'));
    await assert.rejects(runWorkflow({ ...options, step: jaw }, deps), /shadows.json/);
    await applyStepAction({ ...options, step: accessories, section: 'nine-axis', action: 'retry' });
    assert.equal((await readStep(join(nine, jaw))).status, 'absent');
    assert.equal((await readStep(roll)).status, 'absent');
    assert.equal((await readStep(stepDir)).status, 'absent');
    assert.equal((await readStep(hair)).status, 'completed');
  });
  const group = join(hair, 'forms/hair-xy.json');
  const broken = structuredClone(original);
  broken.poses['left-up'] = {};
  await writeFile(group, JSON.stringify(broken));
  await assert.rejects(runWorkflow(options, dependencies), /left-up/);
  await writeFile(group, JSON.stringify(original));
  await rm(join(taskRoot, source));
  for (const step of [headHairStep, headMouseMappingStep]) {
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', step), [join(taskRoot, source)]);
  }
  await assert.rejects(runWorkflow(options, dependencies), /head-xy\.json/);
  await writeFile(join(taskRoot, source), xBefore);
  await rm(join(hair, 'forms/hair-xy.json'));
  await assert.rejects(runWorkflow(options, dependencies), /hair-xy\.json/);
});
