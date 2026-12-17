import { fixturePose } from '../../body-nine-axis/tests/pose-fixture.ts';
import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { prepareRigPoses } from '../../cubism-export/rig-poses.ts';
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
import { insertKeyform, resolveGroup } from '../../shared/deformer/mutate.js';
import type { PhysicsDocument } from '../../shared/deformer/types.js';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { planPreview, fps } from '../../shared/tools/view_rig/motion.ts';
import { discoverRigSteps } from '../../shared/deformer/kra-catalog.ts';
import { discoverFacialUpstream } from '../../facial-rig/preparation.ts';
import { headPhysicsStep, headRollStep, headHairStep, nineAxisModelRounds } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { angleModelStep } from '../angles-step.ts';
import { initialAngleSnapshot, xyBinding, writeFrameSelection } from './head-fixture.ts';
import { readHairProgress } from '../hair-progress.ts';
import { runWorkflow } from '../run.ts';
import { runWorkflow as runBody } from '../../body-nine-axis/run.ts';
import { bodyZposStep, bodyXposStep, bodyVtubeStep, nativeBodyFiles, bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep } from '../../shared/body-nine-axis.ts';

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
  const animation = 'nine-axis/step03_angles/model/animations/nod.motion3.json';
  await saveStepSnapshot(taskRoot, model, { ...initialAngleSnapshot(canvas, layers), physics,
    motions: { version: 1, kind: 'motions', motions: [{ id: 'nod', source: 'nod', role: 'trigger' }] },
    animations: new Map([['nod', { Version: 3, Meta: { Duration: 1, Fps: 30, Loop: false, AreBeziersRestricted: true,
      CurveCount: 1, TotalSegmentCount: 2, TotalPointCount: 3, UserDataCount: 0, TotalUserDataSize: 0 },
      Curves: [{ Target: 'Parameter', Id: 'ParamAngleY', Segments: [0, 0, 0, .5, -10, 0, 1, 0] }] }]]),
  });
  await writeFile(join(model, '.completed'), '');
  await writeFile(join(model, 'angle-progress.json'), JSON.stringify({
    version: 2, order: nineAxisModelRounds, completed: nineAxisModelRounds, next: 'done',
  }));
  await writeFile(join(model, 'notes.md'), 'authored model');
  for (const step of ['step01_video', 'step02_frames', 'step03_angles']) {
    await mkdir(join(nine, step), { recursive: true });
    await writeFile(join(nine, step, '.completed'), '');
  }
  await writeFrameSelection(nine, png);
  const xBefore = await readFile(join(model, 'forms/head-xy.json'), 'utf8');
  const called: string[] = [];
  let interrupt = true;
  const runner = async (task: AgentTask) => {
    assert.equal(task.step, 'nine_axis_head_hair');
    assert.equal((await readStep(model)).status, 'completed');
    const state = await readHairProgress(hair);
    const yaw = state.completed.length < 4;
    assert.equal(task.tools?.some(tool => tool.name === 'edit_deformer'), yaw);
    const single = state.next !== 'xy';
    for (const name of ['trace_alpha_contour', 'edit_contour_svg', 'preview_svg']) {
      assert.equal(task.tools?.some(tool => tool.name === name), single);
    }
    assert.equal(!!task.onImageSaved, single);
    assert.equal(task.onlyTools?.includes('imagegen') ?? true, single);
    for (const name of ['view_rig', 'view_bitmap', 'inspect_paramaters', 'inspect_rig', 'edit_form', 'fit_form', 'krita']) {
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
    if (!(await readRig(scope)).snapshot.parameters.bindings.some(b => b.source === 'hair-xy')) {
      const result = await task.tools!.find(t => t.name === 'edit_parameter')!.execute({
        revision: (await readRig(scope)).revision, operations: [{ op: 'set_binding', binding: xyBinding('hairXY','hair-xy') }],
      }, signal);
      assert.equal(result.success, true);
    }
    const query = task.tools!.find(tool => tool.name === 'inspect_paramaters')!;
    const [answer] = (await query.execute({ group: 'head' }, signal)).contentItems;
    assert.equal(answer.type, 'inputText');
    const { head } = JSON.parse(answer.text);
    assert.equal(head.some((entry: { id: string }) => entry.id === 'ParamAngleY'), !yaw);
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
  assert.deepEqual(JSON.parse(await readFile(join(model, 'physics.json'), 'utf8')), physics);
  const source = 'nine-axis/step03_angles/model/forms/head-xy.json';
  await assert.rejects(readFile(join(model, 'vtube.json')), { code: 'ENOENT' });
  const paramsPath = join(hair, 'parameters.json'), localHead = join(hair, 'forms/head-xy.json');
  const params = JSON.parse(await readFile(paramsPath, 'utf8'));
  assert.equal(params.bindings[0].source, source);
  assert.equal(params.bindings[1].source, 'hair-xy');
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-xy.json']);
  await assert.rejects(readFile(join(hair, 'vtube.json')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headHairStep), []);
  const exported = await readCubismSources(taskRoot, {
    version: 1, from: 'part-layering', to: 'nine-axis', status: 'running', standard: false, jobs: 1,
    createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'running', updatedAt: '' } },
  });
  assert.equal(exported.document, join(hair, 'character-nine-axis.kra'));
  assert.deepEqual([...exported.rig!.forms.keys()], [source, 'hair-xy']);
  assert.deepEqual(exported.rig!.vtube, undefined);
  assert.ok(exported.rig!.animations?.has(animation));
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
  const yawProgress = await readHairProgress(oldDir);
  await assert.rejects(runWorkflow({ ...options, step: old }, dependencies), /up.png/);
  assert.deepEqual(await readHairProgress(hair), yawProgress);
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

  // A local face copy must match its original source before it can be reattached.
  params.bindings[0].source = 'head-xy';
  await writeFile(paramsPath, JSON.stringify(params));
  await writeFile(localHead, JSON.stringify({ ...JSON.parse(xBefore), id: 'changed' }));
  await runWorkflow({ ...options, dryRun: true }, dependencies);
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
  await assert.rejects(readFile(join(hair, 'vtube.json')), { code: 'ENOENT' });
  assert.deepEqual(await readOwned(), before);

  await rename(join(hair, '.completed'), join(hair, '.running'));
  await rm(join(hair, 'physics.json'));
  await rm(join(hair, 'motions.json'));
  await runWorkflow(options, dependencies);
  assert.equal((await readStep(hair)).status, 'completed');
  await assert.rejects(readFile(join(hair, 'vtube.json')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await readOwned(), before);
  assert.equal(called.length, 10);
  assert.equal(JSON.parse(await readFile(join(hair, 'motions.json'), 'utf8')).motions[0].source, animation);
  await t.test('accessories and jaw inherit separate artwork and shadow copies before dispatch and keep interrupted edits', async headTest => {
    const accessories = 'step05_head-accessories', jaw = 'step07_jaw-line';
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
        assert.equal(snapshot.parameters.bindings.find(b => b.id === 'headZ')?.source,
          'nine-axis/' + headRollStep + '/forms/head-z.json');
        assert.ok(snapshot.deformers.deformers.some(node => node.id === 'HeadRoll'));
        if (calls === 2) {
          const made = await task.tools!.find(t => t.name === 'edit_parameter')!.execute({
            revision: (await readRig({ taskRoot, stepDir: dir, exporter })).revision,
            operations: [{ op: 'set_binding', binding: xyBinding('jawXY','jaw-xy') }],
          }, new AbortController().signal);
          assert.equal(made.success, true);
          const refined = insertKeyform((await readRig({ taskRoot, stepDir: dir, exporter })).snapshot, 'jawXY', 1, 9);
          await saveStepSnapshot(taskRoot, dir, refined, { writableForms: ['jaw-xy'] });
          throw Error('interrupted jaw');
        }
        assert.ok(snapshot.parameters.bindings.find(b => b.id === 'jawXY')?.axes[1].keys.includes(9));
      }
      if (calls === 3 || calls === 4) await writeFile(bindings, '{}');
      if (!first && calls >= 5) {
        const signal = new AbortController().signal;
        const execute = (name: string, args: object) => task.tools!.find(t => t.name === name)!.execute(args, signal);
        const frames = [0, -15, -30, 0, 15, 30, 0].map(v => ({ params: { ParamAngleX: v, ParamAngleY: Math.abs(v) * .8, ParamAngleZ: v } }));
        const result = await execute('view_rig', { frames, size: 128 });
        const item = result.contentItems[0];
        assert.ok(item.type === 'inputText');
        assert.equal(result.contentItems[1].type, 'inputImage');
        assert.equal((await sharp(JSON.parse(item.text).savedPath).metadata()).format, 'png');
      }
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
    assert.equal(rollKra, join(nine, accessories, 'character-nine-axis.kra'));
    assert.deepEqual(snapshot.physics, physics);
    assert.equal(snapshot.vtube, undefined);
    const mapped = { ParamAngleX: 30, ParamAngleY: -25 };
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
    assert.equal(published.document, originalRig.kraPath);
    assert.deepEqual(published.rig?.vtube, snapshot.vtube);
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
      const sample = stepKnowledge('nine-axis', headPhysicsStep).reference('hair-motion.mp4');
      assert.ok(task.prompt.includes(sample));
      const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
      for (const name of ['view_rig', 'inspect_paramaters', 'inspect_physics', 'edit_physics', 'edit_parameter', 'edit_form']) assert.ok(tools.has(name));
      for (const name of ['view_bitmap', 'edit_deformer', 'krita']) assert.ok(!tools.has(name));
      assert.doesNotMatch(JSON.stringify(tools.get('edit_physics')!.inputSchema), /primitives/);
      const signal = new AbortController().signal;
      const call = async (value: object, tool = 'edit_physics') => {
        const result = await tools.get(tool)!.execute(value, signal);
        const item = result.contentItems[0];
        assert.ok(item.type === 'inputText');
        assert.ok(result.success, item.text);
        return JSON.parse(item.text);
      };
      const { revision, groups, source } = await call({ detail: 'full' }, 'inspect_physics');
      assert.equal(source, 'head-physics');
      const inputs = [{ type: 'x', param: 'ParamAngleX', reflect: true, weight: 80 },
        { type: 'x', param: 'ParamAngleY', weight: 20 }];
      const link = { length: 6, delay: .9, mobility: .85, acceleration: 1 };
      const normalization = { position: { minimum: -2.5, default: 0, maximum: 2.5 }, angle: { minimum: -10, default: 0, maximum: 10 } };
      const drop = { id: 'drop', inputs, normalization, pendulum: [link],
        outputs: [{ param: 'ParamFringe', vertexIndex: 1, scale: 180 / Math.PI, weight: 100 }] };
      const formPath = join(stepDir, 'forms/head-physics.json');
      if (attempts === 1) {
        assert.deepEqual(groups, []);
        await assert.rejects(call({ revision, groups: [{ ...drop, primitives: [] }] }), /pendulum/);
        const forbidden = await tools.get('edit_parameter')!.execute({ revision, operations: [
          { op: 'set_parameter', parameter: { id: 'ParamAngleX', min: -1, max: 1, default: 0 } },
        ] }, signal);
        assert.equal(forbidden.success, false);
        const params = await call({ revision, operations: ['ParamFringe', 'ParamTip', 'ParamEcho'].flatMap(id => [
          { op: 'create_parameter', parameter: { id, min: -16, max: 16, default: 0 } },
          { op: 'set_binding', binding: { id, mode: 'blend', source, axes: [{ parameterId: id, keys: [-16, 0, 16] }],
            keyforms: { 0: id + 'In', 1: 'rest', 2: id + 'Out' } } },
        ]) }, 'edit_parameter');
        await assert.rejects(call({ source, revision: params.revision, pose: 'ParamFringeOut',
          operations: [{ op: 'transform', targetId: ids[0], translate: [2, 0] }] }, 'edit_form'), /候选图层/);
        const sculpt = await call({ source, revision: params.revision, poses: [
          { pose: 'ParamFringeIn', operations: [{ op: 'transform', targetId: ids[1], rotateDeg: -8, origin: [16, 0] }] },
          { pose: 'ParamFringeOut', operations: [{ op: 'transform', targetId: ids[1], rotateDeg: 12, origin: [16, 0] }] },
          { pose: 'ParamTipOut', operations: [{ op: 'drag', targetId: ids[2], row: 2, col: 1, delta: [3, -1] }] },
          { pose: 'ParamEchoIn', operations: [{ op: 'drag', targetId: ids[4], row: 2, col: 1, delta: [-2, -1] }] },
        ] }, 'edit_form');
        await assert.rejects(call({ revision: sculpt.revision, groups: [
          { ...drop, outputs: [{ ...drop.outputs[0], param: 'ParamAngleX' }] }] }), /本地通道/);
        await call({ revision: sculpt.revision, groups: [drop] });
        await assert.rejects(call({ revision: sculpt.revision, groups: [drop] }), /Stale/);
        throw Error('interrupted physics');
      }
      const { downstream: _dropDownstream, ...restoredDrop } = groups[0];
      assert.deepEqual([restoredDrop], [drop]);
      const original = await readFile(formPath);
      const update = await call({ revision, groups: [
        { id: 'stream', normalization, inputs, pendulum: [link, link, link, link, link],
          outputs: [{ param: 'ParamTip', vertexIndex: 5, scale: .7 * (180 / Math.PI), reflect: true, weight: 100 }] },
        { id: 'spring', inputs: [{ ...inputs[0], param: 'ParamFringe' }], pendulum: [link],
          outputs: [{ param: 'ParamEcho', vertexIndex: 1, scale: 180 / Math.PI, weight: 100 }] },
      ] });
      assert.deepEqual(update.groups, ['drop', 'stream', 'spring']);
      const retuned = await call({ revision: update.revision,
        groups: [{ ...drop, pendulum: [{ ...link, mobility: .8 }] }] });
      assert.deepEqual(retuned.groups, update.groups);
      assert.deepEqual(await readFile(formPath), original);
      const view = tools.get('view_rig')!;
      const key = { params: { ParamFringe: 16 } };
      await assert.rejects(view.execute({ frames: [key] }, signal), /Invalid input/);
      await assert.rejects(view.execute({ isolate: true, frames: [{ time: 0, ...key }] }, signal), /static params/);
      const isolated = await view.execute({ isolate: true, size: 128, frames: [key] }, signal);
      assert.equal(isolated.contentItems[1].type, 'inputImage');
      const result = await view.execute({ size: 128, frames: [
        { time: 0, params: {} }, { time: .15, params: { ParamAngleX: 22 } },
        { time: .3, params: {} }, { time: .6, params: { ParamAngleX: 0 } },
      ] }, new AbortController().signal);
      const [text] = result.contentItems;
      assert.equal(result.contentItems.length, 1);
      assert.ok(text.type === 'inputText');
      const preview = JSON.parse(text.text);
      assert.ok((await readFile(preview.videoPath)).subarray(4, 8).equals(Buffer.from('ftyp')));
      assert.equal(preview.savedPath, undefined);
      assert.ok(preview.duration > .6);
      return { text: '{"error":null}', threadId: task.step, images: [], harness: 'codex' as const };
    } };
    const trial = { ...deps, physicsAgent };
    await runWorkflow({ ...physicsOptions, dryRun: true }, trial);
    await assert.rejects(runWorkflow(physicsOptions, trial), /interrupted physics/);
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    await runWorkflow(physicsOptions, trial);
    await runWorkflow(physicsOptions, trial);
    assert.equal(attempts, 2);
    const head = await readRig({ taskRoot, stepDir, exporter });
    assert.equal(head.snapshot.vtube, undefined);
    await assert.rejects(readFile(join(stepDir, 'vtube.json')), { code: 'ENOENT' });
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), true);
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headPhysicsStep), []);
    assert.equal((await readRig({ taskRoot, stepDir: roll, exporter })).revision, beforePhysics.revision);
    const { snapshot: dynamic, kraPath: physicsKra } = head;
    assert.equal(physicsKra, originalRig.kraPath);
    assert.deepEqual(dynamic.deformers, snapshot.deformers);
    assert.equal(dynamic.physics!.kind, 'physics3');
    assert.equal(dynamic.physics!.groups[0].vertices[1].mobility, .8);
    const stream = dynamic.physics!.groups.find(g => g.id === 'stream')!;
    assert.equal(stream.vertices.length, 6);
    assert.deepEqual(stream.vertices[5], { position: [0, 30], radius: 6, delay: .9, mobility: .85, acceleration: 1 });
    assert.equal(stream.outputs[0].scale, .7 * (180 / Math.PI));
    assert.equal(stream.outputs[0].reflect, true);
    assert.equal(stream.outputs[0].vertexIndex, 5);
    assert.equal(dynamic.parameters.bindings.filter(b => b.source === 'head-physics').length, 3);
    assert.throws(() => planPreview(dynamic, [{ params: { ParamFringe: 16 } }], {}, { isolate: true }), /static params/);
    assert.throws(() => planPreview(dynamic, [{ signals: {} }], { editablePhysics: 'head-physics' }, { isolate: true }), /static params/);
    const { frames } = planPreview(dynamic, [{ time: 0, params: {} },
      { time: .15, params: { ParamAngleX: 22 } }, { time: .3, params: { ParamAngleX: 0 } }]);
    const motion = [frames[0], frames[9], frames[18], frames.at(-1)!];
    assert.ok(frames.length > 19);
    const swing = 'ParamFringe';
    assert.ok(Math.abs(motion[2].params[swing]) > .1);
    assert.ok(Math.abs(motion[2].params.ParamEcho) > .01);
    assert.ok(Math.abs(motion[3].params[swing]) < .1);
    const animated = createRigEvaluator(dynamic);
    const deflected = animated.evaluate({ [swing]: 16 }, { applyPhysics: false });
    const neutral = animated.evaluate({}, { applyPhysics: false });
    const mesh = (frame: typeof neutral) => frame.drawables.find(d => d.id === ids[1])!.positions;
    assert.notDeepEqual(mesh(deflected), mesh(neutral));
    const diagonal = (p: Float32Array) => Math.hypot(p[0] - p.at(-2)!, p[1] - p.at(-1)!);
    assert.ok(Math.abs(diagonal(mesh(deflected)) - diagonal(mesh(neutral))) < .01);
    const retired = 'step10_head-vtube';
    await cp(stepDir, join(nine, retired), { recursive: true });
    await writeFile(join(nine, retired, 'vtube.json'), JSON.stringify({ ParameterSettings: [] }));
    await assert.rejects(runWorkflow({ ...options, step: retired }, trial), /--step/);
    const discovered = await discoverRigSteps(taskRoot);
    assert.equal(discovered[0], 'nine-axis/' + headPhysicsStep);
    assert.ok(!discovered.includes('nine-axis/' + retired));
    assert.equal(await discoverFacialUpstream(taskRoot), discovered[0]);
    const exported = await readCubismSources(taskRoot, {
      version: 1, from: 'part-layering', to: 'nine-axis', status: 'completed', standard: false, jobs: 1,
      createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'completed', updatedAt: '' } },
    });
    assert.deepEqual(exported.rig?.physics, dynamic.physics);
    assert.equal(exported.rig?.vtube, undefined);
    const wire = prepareRigPoses(exported.rig!, [], 'bake').physics!.wire;
    const chain = wire.PhysicsSettings.find(g => g.Id === 'stream')!;
    assert.equal(chain.Vertices.length, 6);
    assert.equal(chain.Output[0].Destination.Id, 'ParamTip');
    assert.equal(chain.Output[0].VertexIndex, 5);
    assert.equal(chain.Output[0].Scale, stream.outputs[0].scale);
    assert.equal(chain.Output[0].Reflect, true);
    assert.equal(wire.PhysicsSettings.at(-1)!.Input[0].Source.Id, 'ParamFringe');
    const run = await exportFixture(t);
    await cp(nine, join(run.root, 'nine-axis'), { recursive: true });
    const { entries } = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
    for (const file of ['physics.json', 'parameters.json', 'forms/head-physics.json']) {
      assert.ok(entries.has('nine-axis/' + headPhysicsStep + '/' + file));
    }
    assert.ok(![...entries.keys()].some(path => path.includes('/workspace/physics/')));
    assert.ok(![...entries.keys()].some(path => path.includes(retired) || path.endsWith('/vtube.json')));
    await headTest.test('native body stages resume edits, compose poses and export only finished snapshots', async () => {
      const body = join(taskRoot, 'body-nine-axis', bodyPhysicsStep);
      const before = await readRig({ taskRoot, stepDir, exporter });
      const input = { name: options.name, dir: root, step: bodyPhysicsStep };
      const poses = [
        [bodyTurnStep, 'body_nine_axis_turn', 'bodyX', 'left', 'right', [-4, 0], 'body-turn.mp4'],
        [bodyVerticalStep, 'body_nine_axis_vertical', 'bodyY', 'down', 'up', [0, 3], 'body-pitch.mp4'],
        [bodyTiltStep, 'body_nine_axis_tilt', 'bodyZ', 'left', 'right', [-6, 0], 'body-tilt.mp4'],
        [bodyZposStep, 'body_nine_axis_zpos', 'bodyPosZ', 'near', 'far', [0, 1]],
        [bodyXposStep, 'body_nine_axis_xpos', 'bodyPosX', 'left', 'right', [-1, 0]],
      ] as const;
      async function view(task: AgentTask, axes: string[], dynamic = false) {
        const signal = new AbortController().signal;
        const call = (name: string, args: object) => task.tools!.find(t => t.name === name)!.execute(args, signal);
        // Preview shape is the agent's choice, independent of snapshot validation.
        const frames = [0, 10, 10, 0].map((v, i) => ({
          time: i * .15, params: Object.fromEntries(axes.map(id => [id, v])),
        }));
        const result = await call('view_rig', { frames: dynamic ? frames : frames.map(({ params }) => ({ params })), size: 128 });
        const [item, image] = result.contentItems;
        assert.ok(item.type === 'inputText');
        const preview = JSON.parse(item.text);
        if (dynamic) {
          assert.equal(image, undefined);
          assert.equal((await readFile(preview.videoPath)).toString('ascii', 4, 8), 'ftyp');
        } else {
          assert.equal(image.type, 'inputImage');
          assert.equal((await sharp(preview.savedPath).metadata()).format, 'png');
        }
      }
      const poseStep = async ([id, role, source, negative, positive, delta, reference]: typeof poses[number], upstream = head) => {
        const path = join(taskRoot, 'body-nine-axis', id);
        const clip = reference && stepKnowledge('body-nine-axis', id).reference(reference);
        if (clip) assert.equal((await readFile(clip)).toString('ascii', 4, 8), 'ftyp');
        let calls = 0;
        const stageDeps = { rig: { exporter: exporter }, agents: { async run(task: AgentTask) {
          assert.equal(task.step, role);
          assert.equal(task.outputDirectory, path);
          if (clip) assert.ok(task.prompt.includes(clip));
          assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
          const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
          for (const name of ['inspect_rig', 'view_rig', 'edit_form']) assert.ok(tools.has(name));
          assert.ok(!tools.has('view_bitmap'));
          assert.ok(!tools.has('edit_physics'));
          assert.equal(tools.has('draw_body_axis'), id === bodyTurnStep || id === bodyTiltStep);
          assert.equal(tools.has('draw_step_guide'), id === bodyXposStep);
          assert.equal(tools.has('draw_hip_line'), false);
          if (!calls) {
            const before = await readRig({ taskRoot, stepDir: path, exporter });
            const local = fixturePose(before.snapshot, id, source).parameters.bindings.filter(b => b.source === source);
            const result = await tools.get('edit_parameter')!.execute({ revision: before.revision,
              operations: local.map(binding => ({ op: 'set_binding', binding })) }, new AbortController().signal);
            assert.notEqual(result.success, false, JSON.stringify(result.contentItems));
          }
          const { snapshot, revision } = await readRig({ taskRoot, stepDir: path, exporter: stageDeps.rig.exporter });
          const axes = snapshot.parameters.bindings.filter(b => b.source === source).map(b => b.axes[0].parameterId);
          const pose = ++calls === 1 ? negative : positive;
          if (calls > 2) {
            assert.ok(task.resumeContext);
            if (clip) assert.ok(task.resumeContext.includes(clip));
            assert.ok(resolveGroup(snapshot.forms, source).poses[positive][ids[6]]);
            if (calls === 3) throw Error('interrupt self check');
            const guide = tools.get('draw_body_axis');
            if (guide) {
              const landmark = (i: number, x: number, y: number) => ({ id: ids[i], point: [x, y] });
              const marks = {
                axis: [landmark(0, 16, 5), landmark(6, 16, 12), landmark(6, 16, 20)],
                support: [landmark(6, 10, 30), landmark(6, 22, 30)],
              };
              const result = await guide.execute({ ...marks, frames: [{ params: { [axes[0]]: 10 } }], size: 128 },
                new AbortController().signal);
              const [item, preview] = result.contentItems;
              assert.ok(preview.type === 'inputImage');
              assert.match(preview.imageUrl, /^data:image\/png;base64,/);
              assert.ok(item.type === 'inputText');
              const { savedPath } = JSON.parse(item.text);
              const inline = Buffer.from(preview.imageUrl.split(',')[1], 'base64');
              const image = await sharp(inline).removeAlpha().raw().toBuffer({ resolveWithObject: true });
              assert.deepEqual(image.data, await sharp(savedPath).removeAlpha().raw().toBuffer());
              // The neutral reference and posed preview each carry the projected guide.
              const { width, height } = image.info;
              const cell = width / 2;
              for (const start of [0, cell]) {
                const x = start + cell / 2 + (start ? -delta[0] * cell / 32 : 0);
                const y = height - 128 + 16 * 4;
                const row = image.data.subarray(3 * (y * width + x - 6), 3 * (y * width + x + 6));
                assert.ok(row.some((_, i) => i % 3 === 0 && row[i + 2] > row[i] + 60));
              }
              assert.equal((await readRig({ taskRoot, stepDir: path, exporter })).revision, revision);
            }
            if (id === bodyXposStep) {
              assert.ok(resolveGroup(snapshot.forms, source).poses.left[ids[6]]);
              const pair = (y: number) => [10, 22].map(x => ({ id: ids[6], point: [x, y] }));
              const guide = tools.get('draw_step_guide')!;
              const marks = { hips: pair(14), knees: pair(21), feet: pair(29), only: [ids[6]], size: 128 };
              const { contentItems: [item, image] } = await guide.execute(marks, new AbortController().signal);
              assert.ok(item.type === 'inputText' && image.type === 'inputImage');
              const result = JSON.parse(item.text);
              assert.equal(result.revision, revision);
              assert.equal((await sharp(result.savedPath).metadata()).width, 5 * 128);
              const inline = Buffer.from(image.imageUrl.split(',')[1], 'base64');
              assert.deepEqual(await sharp(inline).raw().toBuffer(), await sharp(result.savedPath).raw().toBuffer());
              assert.equal((await readRig({ taskRoot, stepDir: path, exporter })).revision, revision);
              await view(task, ['ParamBodyAngleX', 'ParamBodyPosX']);
            }
            return { text: JSON.stringify({ error: null }),
              threadId: task.step, images: [], harness: 'codex' as const };
          }
          assert.equal(task.resumeContext, undefined);
          const translate = calls === 1 ? delta : delta.map(v => -v);
          if (calls === 2) assert.ok(resolveGroup(snapshot.forms, source).poses[negative][ids[6]]);
          const move = (pose: string, translate: readonly number[]) => ({ pose,
            operations: [{ op: 'transform', targetId: ids[6], translate }] });
          const poses = [move(pose, translate)];
          if (calls === 1 && id === bodyVerticalStep) {
            poses.push(move('rightUp', [0, 1]));
          }
          await tools.get('edit_form')!.execute({ revision, source, poses }, new AbortController().signal);
          if (calls === 1) throw Error('interrupt body pose');
          await view(task, axes);
          const text = JSON.stringify({ error: null });
          return { text, threadId: task.step, images: [], harness: 'codex' as const };
        } } };
        const stageInput = { ...input, step: id.slice(0, 6) };
        const preview = await runBody({ ...stageInput, dryRun: true }, stageDeps);
        assert.match(preview, /self_check/);
        assert.equal(calls, 0);
        assert.equal((await readStep(path)).status, 'absent');
        await assert.rejects(runBody(stageInput, stageDeps), /interrupt body pose/);
        await assert.rejects(runBody(stageInput, stageDeps), /interrupt self check/);
        assert.equal((await readStep(path)).status, 'running');
        const remaining = await runBody({ ...stageInput, dryRun: true }, stageDeps);
        assert.match(remaining, /self_check/);
        assert.doesNotMatch(remaining, /· initial/);
        assert.deepEqual(JSON.parse(await readFile(join(path, '.rounds.json'), 'utf8')).completed, ['initial']);
        if (id === bodyVerticalStep) {
          const pending = join(run.root, 'body-nine-axis', id);
          await cp(path, pending, { recursive: true });
          const partial = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
          assert.ok(partial.entries.has('body-nine-axis/' + bodyTurnStep + '/forms/bodyX.json'));
          assert.ok(![...partial.entries.keys()].some(file => file.startsWith('body-nine-axis/' + id + '/')));
          const current = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
          assert.ok(current.rig?.parameters.bindings.some(b => b.id === 'bodyX'));
          assert.ok(!current.rig?.parameters.bindings.some(b => b.id === 'bodyY' || b.id === 'bodyXY'));
          await rm(join(pending, '.running'));
        }
        await runBody(stageInput, stageDeps);
        await runBody(stageInput, stageDeps);
        assert.equal(calls, 4);
        assert.equal((await readStep(path)).status, 'completed');
        const next = await readRig({ taskRoot, stepDir: path, exporter: stageDeps.rig.exporter });
        assert.deepEqual(next.snapshot.physics, upstream.snapshot.physics);
        const bindings = next.snapshot.parameters.bindings;
        if (id === bodyTurnStep) {
          assert.equal(bindings.find(b => b.id === 'bodyX')?.source, 'bodyX');
          assert.ok(!bindings.some(b => b.id === 'bodyY' || b.id === 'bodyXY'));
        } else {
          assert.equal(bindings.find(b => b.id === 'bodyX')?.source, 'body-nine-axis/' + bodyTurnStep + '/forms/bodyX.json');
          assert.equal(bindings.find(b => b.id === 'bodyXY')?.source,
            id === bodyVerticalStep ? 'bodyY' : 'body-nine-axis/' + bodyVerticalStep + '/forms/bodyY.json');
        }
        if (id === bodyZposStep || id === bodyXposStep) {
          assert.equal(bindings.find(b => b.id === 'bodyPosZ')?.source,
            id === bodyZposStep ? 'bodyPosZ' : 'body-nine-axis/' + bodyZposStep + '/forms/bodyPosZ.json');
        }
        assert.equal(next.snapshot.vtube, undefined);
        await cp(path, join(run.root, 'body-nine-axis', id), { recursive: true });
        const saved = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
        for (const file of nativeBodyFiles[id]) assert.ok(saved.entries.has('body-nine-axis/' + id + '/' + file));
        assert.ok(![...saved.entries.keys()].some(file => file.startsWith('body-nine-axis/' + id + '/') && file.endsWith('rounds.json')));
      };
      for (const step of poses) {
        await poseStep(step);
        const directory = join(taskRoot, 'body-nine-axis', step[0]);
        assert.ok(!(await readdir(directory)).some(path => path.endsWith('.kra') || path === 'shadows.json'));
      }
      const shade = join(taskRoot, 'body-nine-axis', bodyShadingStep);
      const kra = join(shade, 'character-nine-axis.kra'), shadows = join(shade, 'shadows.json');
      const shadowId = '00000000-0000-4000-8000-000000001234';
      const withShadow = xml.replace('</layers>', '<layer name="ground" uuid="{' + shadowId +
        '}" nodetype="paintlayer" visible="1" opacity="0" compositeop="normal"/></layers>');
      const painted = Buffer.from(zipSync({ 'maindoc.xml': strToU8(withShadow), 'mergedimage.png': png }));
      const bodyExporter = async (file: string, dir: string) => {
        const layers = await exporter(file, dir);
        const texture = join(dir, shadowId + '.png');
        await writeFile(texture, png);
        return [...layers, { ...layers[0], uuid: shadowId, file: texture }];
      };
      let shadeTurns = 0;
      const shading = { rig: { exporter: bodyExporter }, agents: { async run(task: AgentTask) {
        assert.equal(task.step, 'body_nine_axis_shading');
        assert.equal(task.shell, true);
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        for (const tool of ['krita', 'view_bitmap', 'view_rig', 'edit_form', 'fit_form']) assert.ok(tools.has(tool));
        assert.ok(!tools.has('edit_physics'));
        if (++shadeTurns === 1) {
          assert.deepEqual(await readFile(kra), edited);
          assert.equal(await readFile(shadows, 'utf8'), document('jaw'));
          await writeFile(kra, painted);
          await writeFile(shadows, document('body'));
          const before = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
          const binding = { id: 'stepShade', source: 'bodyShading', mode: 'blend',
            axes: [{ parameterId: 'ParamBodyPosX', keys: [-10, 0, 10] }],
            keyforms: { '0': 'shiftLeft', '1': 'rest', '2': 'rest' } };
          await tools.get('edit_parameter')!.execute({ revision: before.revision,
            operations: [{ op: 'set_binding', binding }] }, new AbortController().signal);
          const { revision } = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
          await tools.get('edit_form')!.execute({ revision, source: 'bodyShading', pose: 'shiftLeft',
            operations: [{ op: 'set_appearance', targetId: shadowId, appearance: { opacity: .8 } },
              { op: 'transform', targetId: shadowId, scale: [1.4, 1] }] }, new AbortController().signal);
          throw Error('interrupt shading');
        }
        assert.deepEqual(await readFile(kra), painted);
        assert.equal(await readFile(shadows, 'utf8'), document('body'));
        await view(task, ['ParamBodyAngleY', 'ParamBodyAngleX', 'ParamBodyAngleZ', 'ParamBodyPosX']);
        return { text: '{"error":null}', threadId: task.step, images: [], harness: 'codex' as const };
      } } };
      const shadeInput = { ...input, step: bodyShadingStep };
      await assert.rejects(runBody(shadeInput, shading), /interrupt shading/);
      await runBody(shadeInput, shading);
      assert.equal(shadeTurns, 2);
      assert.deepEqual(await readFile(join(nine, jaw, 'character-nine-axis.kra')), edited);
      assert.equal(await readFile(join(nine, jaw, 'shadows.json'), 'utf8'), document('jaw'));
      const shaded = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
      const ev = createRigEvaluator(shaded.snapshot);
      const shiftShade = (x: number, pitch = 0) => ev.evaluate({ ParamBodyPosX: x, ParamBodyAngleY: pitch }, { applyPhysics: false }).drawables.find(d => d.id === shadowId)!;
      assert.equal(shiftShade(0).visible, false);
      assert.equal(shiftShade(0, -10).visible, false);
      assert.ok(Math.abs(shiftShade(-5, 10).opacity - .4) < 1e-6);
      assert.equal(shiftShade(10).visible, false);
      assert.ok(Math.abs(shiftShade(-5).opacity - .4) < 1e-6);
      assert.ok(Math.abs(shiftShade(-10).opacity - .8) < 1e-6);
      await cp(shade, join(run.root, 'body-nine-axis', bodyShadingStep), { recursive: true });
      let turns = 0;
      const agents = { async run(task: AgentTask) {
        turns++;
        assert.equal(task.step, 'body_nine_axis_physics');
        assert.equal(task.outputDirectory, body);
        assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        for (const name of ['inspect_rig', 'view_rig', 'inspect_physics', 'edit_physics']) assert.ok(tools.has(name));
        assert.ok(!tools.has('view_bitmap'));
        assert.ok(tools.has('edit_form') && tools.has('edit_parameter') && !tools.has('edit_deformer'));
        const call = async (args: object, name = 'edit_physics') => {
          const result = await tools.get(name)!.execute(args, new AbortController().signal);
          const item = result.contentItems[0];
          assert.ok(item.type === 'inputText');
          return JSON.parse(item.text);
        };
        const { revision, groups, drivers, source } = await call({}, 'inspect_physics');
        assert.deepEqual(drivers, { x: 'ParamBodyAngleX', y: 'ParamBodyAngleY', angle: 'ParamBodyAngleZ' });
        if (turns === 1) {
          assert.equal(source, 'body-physics');
          assert.deepEqual(groups.slice(7).map((g: {id: string}) => g.id), dynamic.physics!.groups.map(g => g.id));
          const param = 'ParamCloth';
          const defined = await call({ revision, operations: [
            { op: 'create_parameter', parameter: { id: param, min: -16, max: 16, default: 0 } },
            { op: 'set_binding', binding: { id: 'cloth', mode: 'blend', source,
              axes: [{ parameterId: param, keys: [-16, 0, 16] }], keyforms: { 0: 'back', 1: 'rest', 2: 'forward' } } },
          ] }, 'edit_parameter');
          const sculpt = await call({ revision: defined.revision, source, pose: 'forward',
            operations: [{ op: 'transform', targetId: ids[6], rotateDeg: 16, origin: [16, 0] }] }, 'edit_form');
          await call({ revision: sculpt.revision, groups: [{
            id: 'cloth', inputs: [{ type: 'x', param: drivers.x, weight: 100 }],
            pendulum: [{ length: 6, delay: .9, mobility: .85, acceleration: 1 }],
            outputs: [{ param, vertexIndex: 1, scale: 50, weight: 100 }],
          }] });
          throw Error('interrupt body physics');
        }
        assert.ok(groups.some((group: { id: string }) => group.id === 'cloth'));
        if (turns === 3) {
          assert.ok(task.resumeContext);
          throw Error('interrupt body physics self check');
        }
        assert.equal(!!task.resumeContext, turns >= 4);
        await view(task, ['ParamHeadInputX', 'ParamHeadInputZ', 'ParamBodyInputY', 'ParamBodyInputX',
          'ParamBodyInputZ', 'ParamBodyPosInputX'], turns === 2);
        const text = '{"error":null}';
        return { text, threadId: task.step, images: [], harness: 'codex' as const };
      } };
      const deps = { agents, rig: { exporter: bodyExporter } };
      await runBody({ ...input, dryRun: true }, deps);
      assert.equal((await readStep(body)).status, 'absent');
      await assert.rejects(runBody(input, deps), /interrupt body physics/);
      await assert.rejects(runBody({ ...input, step: 'step07' }, deps), /interrupt body physics self check/);
      assert.deepEqual(JSON.parse(await readFile(join(body, '.rounds.json'), 'utf8')).completed, ['initial']);
      await runBody({ ...input, recovery: 'resume' }, deps);
      await runBody(input, deps);
      assert.equal(turns, 7);
      assert.deepEqual(JSON.parse(await readFile(join(body, '.rounds.json'), 'utf8')).completed,
        ['initial','x','z','xpos','combined']);
      assert.equal((await readStep(body)).status, 'completed');
      const rig = await readRig({ taskRoot, stepDir: body, exporter: bodyExporter });
      assert.equal(rig.kraPath, shaded.kraPath);
      assert.equal(rig.snapshot.vtube, undefined);
      let mappingTurns = 0;
      const finalStep = join(taskRoot, 'body-nine-axis', bodyVtubeStep);
      const end = { ...deps, agents: { async run(task: AgentTask) {
        assert.equal(task.step, 'body_nine_axis_vtube');
        assert.ok(!task.tools!.some(tool => tool.name === 'view_bitmap'));
        assert.ok(!task.tools!.some(tool => tool.name === 'edit_physics'));
        const inspectPhysics = task.tools!.find(t => t.name === 'inspect_physics')!;
        const inspected = await inspectPhysics.execute({ includeCandidates: true }, new AbortController().signal);
        assert.equal(inspected.success, true);
        const inspectedBody = JSON.parse((inspected.contentItems[0] as { text: string }).text);
        assert.equal(inspectedBody.source, undefined);
        assert.equal(inspectedBody.drivers, undefined);
        assert.equal(inspectedBody.candidates, undefined);
        const view = task.tools!.find(t => t.name === 'view_rig')!;
        const preview = await view.execute({ size: 128, candidate: { reverseX: true, reverseZ: false, movement: 'model' },
          frames: [{ signals: { FaceAngleX: 12 } }, { signals: { FaceAngleX: -12 } }] }, new AbortController().signal);
        assert.equal(preview.contentItems[1].type, 'inputImage');
        assert.equal((await readRig({ taskRoot, stepDir: finalStep, exporter: bodyExporter })).snapshot.vtube, undefined);
        if (++mappingTurns === 1) throw Error('interrupt before publishing tracking');
        return { text: '{"error":null,"reverseX":true,"reverseZ":false,"movement":"model"}',
          threadId: task.step, images: [], harness: 'codex' as const };
      } } };
      const trackingInput = { ...input, step: bodyVtubeStep };
      await assert.rejects(runBody(trackingInput, end), /interrupt before publishing tracking/);
      assert.equal((await readStep(finalStep)).status, 'running');
      await assert.rejects(readFile(join(finalStep, 'vtube.json')), { code: 'ENOENT' });
      assert.equal(await discoverFacialUpstream(taskRoot), 'body-nine-axis/' + bodyPhysicsStep);
      await runBody({ ...trackingInput, recovery: 'resume' }, end);
      await runBody(trackingInput, end);
      assert.equal(mappingTurns, 2);
      assert.equal(await discoverFacialUpstream(taskRoot), 'body-nine-axis/' + bodyVtubeStep);
      const tracked = await readRig({ taskRoot, stepDir: finalStep, exporter: bodyExporter });
      const face = evaluateVTubeMapping(tracked.snapshot.vtube!, { FaceAngleX: 25, FaceAngleY: -18, FaceAngleZ: 12.5,
        FacePositionX: 3.5, FacePositionY: -2.5, FacePositionZ: -3 });
      assert.deepEqual([face.ParamHeadInputX, face.ParamHeadInputY, face.ParamHeadInputZ], [30, -25, 15]);
      assert.deepEqual([face.ParamBodyInputX, face.ParamBodyInputY, face.ParamBodyInputZ], [-10, -6, 5]);
      assert.equal(face.ParamBodyPosInputX, 10);
      assert.deepEqual(tracked.snapshot.vtube!.ParameterSettings.filter(p => p.Input.startsWith('FacePosition')).map(p => p.Input), ['FacePositionX']);
      assert.ok(rig.snapshot.forms.has('nine-axis/' + headPhysicsStep + '/forms/head-physics.json'));
      assert.ok(rig.snapshot.forms.has('body-physics'));
      const { frames: motion } = planPreview(rig.snapshot, [{ time: 0, params: {} }, { time: .15, params: { ParamBodyInputX: 10 } }]);
      assert.ok(Math.abs(motion[Math.round(.15 * fps)].params.ParamCloth) > .01);
      assert.equal((await readRig({ taskRoot, stepDir, exporter })).revision, before.revision);
      await cp(body, join(run.root, 'body-nine-axis', bodyPhysicsStep), { recursive: true });
      const archive = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
      for (const file of nativeBodyFiles[bodyPhysicsStep]) assert.ok(archive.entries.has('body-nine-axis/' + bodyPhysicsStep + '/' + file));
      for (const file of nativeBodyFiles[bodyShadingStep]) assert.ok(archive.entries.has('body-nine-axis/' + bodyShadingStep + '/' + file));
      assert.ok(![...archive.entries.keys()].some(path => path.endsWith('/vtube.json')));
      await cp(finalStep, join(run.root, 'body-nine-axis', bodyVtubeStep), { recursive: true });
      const published = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
      assert.deepEqual([...published.entries.keys()].filter(path => path.endsWith('/vtube.json')),
        ['body-nine-axis/' + bodyVtubeStep + '/vtube.json']);
      assert.equal((await readRig({ taskRoot, stepDir: body, exporter: bodyExporter })).revision, rig.revision);
      await runBody({ ...input, step: undefined }, deps);
      const final = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
      assert.deepEqual(final.rig?.physics, rig.snapshot.physics);
      assert.deepEqual(final.rig?.vtube, tracked.snapshot.vtube);
      assert.ok(final.rig?.animations?.has(animation));
      assert.ok(archive.entries.has(animation));
      const depthSource = 'body-nine-axis/' + bodyZposStep + '/forms/bodyPosZ.json';
      assert.ok(final.rig?.forms.has(depthSource));
      assert.equal(final.rig?.parameters.bindings.find(b => b.id === 'bodyPosZ')?.source, depthSource);
      assert.ok(final.rig?.forms.has('body-nine-axis/' + bodyXposStep + '/forms/bodyPosX.json'));
      assert.equal(final.rig?.parameters.bindings.find(b => b.id === 'bodyPosX')?.source,
        'body-nine-axis/' + bodyXposStep + '/forms/bodyPosX.json');
      await rm(join(body, 'forms/body-physics.json'));
      await assert.rejects(runBody(input, deps), /body-physics\.json/);
      turns = 0;
      await assert.rejects(runBody({ ...input, recovery: 'retry' }, deps), /interrupt body physics/);
      assert.equal((await readStep(finalStep)).status, 'absent');
      assert.deepEqual(JSON.parse(await readFile(join(body, '.rounds.json'), 'utf8')).completed, []);
      assert.equal((await readStep(join(taskRoot, 'body-nine-axis', bodyShadingStep))).status, 'completed');

      // Retrying an optional shift keeps the independent upstream depth pose.
      const steps: string[] = [];
      const fixed = { rig: { exporter }, agents: { async run(task: AgentTask) {
        steps.push(task.step);
        const text = task.step === 'body_nine_axis_vtube'
          ? JSON.stringify({ error: null, reverseX: false, reverseZ: false, movement: 'host' })
          : JSON.stringify({ error: null });
        return { text, threadId: task.step, images: [], harness: 'codex' as const };
      } } };
      await runBody({ ...input, step: 'step05', recovery: 'retry' }, fixed);
      assert.equal((await readStep(join(taskRoot, 'body-nine-axis', bodyZposStep))).status, 'completed');
      assert.equal((await readStep(join(taskRoot, 'body-nine-axis', bodyTiltStep))).status, 'completed');
      assert.equal((await readStep(shade)).status, 'absent');
      assert.equal((await readStep(body)).status, 'absent');
      await runBody({ ...input, step: undefined }, fixed);
      assert.deepEqual(steps, ['body_nine_axis_xpos', 'body_nine_axis_xpos', 'body_nine_axis_shading',
        ...Array(4).fill('body_nine_axis_physics'), 'body_nine_axis_vtube']);
      assert.deepEqual(JSON.parse(await readFile(join(body, '.rounds.json'), 'utf8')).completed,
        ['initial', 'x', 'z', 'combined']);
      const fixedSources = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
      assert.ok(fixedSources.rig?.vtube);
      assert.deepEqual(fixedSources.rig.vtube.ModelPositionMovement, {
        Use: true, X: 2, Y: 0, Z: 0, SmoothingX: 18, SmoothingY: 18, SmoothingZ: 20,
      });
      assert.deepEqual(fixedSources.rig.parameters.parameters.filter(p => p.id.startsWith('ParamBodyPos')).map(p => p.id),
        ['ParamBodyPosZ']);
      assert.equal(fixedSources.rig.parameters.bindings.find(b => b.id === 'bodyPosZ')?.source, depthSource);
      assert.ok(!fixedSources.rig.parameters.bindings.some(b => b.id === 'bodyShadePosX'));
      assert.ok(!fixedSources.rig.vtube.ParameterSettings.some(p => p.Input.startsWith('FacePosition')));
    });
    await rm(join(stepDir, 'forms/head-physics.json'));
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    await assert.rejects(runWorkflow(physicsOptions, trial), /head-physics\.json/);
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
  delete broken.poses['left-up'];
  await writeFile(group, JSON.stringify(broken));
  await assert.rejects(runWorkflow(options, dependencies), /left-up/);
  await writeFile(group, JSON.stringify(original));
  await rm(join(taskRoot, source));
  for (const step of [headHairStep, angleModelStep]) {
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', step), [join(taskRoot, source)]);
  }
  await assert.rejects(runWorkflow(options, dependencies), /head-xy\.json/);
  await writeFile(join(taskRoot, source), xBefore);
  await rm(join(hair, 'forms/hair-xy.json'));
  await assert.rejects(runWorkflow(options, dependencies), /hair-xy\.json/);
});
