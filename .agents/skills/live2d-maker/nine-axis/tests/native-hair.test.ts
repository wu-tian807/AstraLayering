import { seedModel, mockRequest } from '../../shared/tests/managed-task.ts';
import { videoFiles } from '../../shared/step-deliveries.ts';
import { rounds } from './head-fixture.ts';
import { realpath } from 'node:fs/promises';
import { bodyAxes } from '../../body-nine-axis/body-poses.ts';
import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { prepareRigPoses } from '../../cubism-export/rig-poses.ts';
import { readCubismSources } from '../../cubism-export/sources.ts';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { missingDeliveries } from '../../shared/step-deliveries.ts';
import { sectionDeliveryAvailable } from '../../workflow/readiness.ts';
import { exportFiles } from '../../workflow/export.ts';
import { createRigEvaluator, evaluateVTubeMapping } from '../../shared/deformer/index.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import type { PhysicsDocument } from '../../shared/deformer/types.js';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { ensureFFmpeg } from '../../shared/ffmpeg.ts';
import { planPreview, fps } from '../../shared/tools/view_rig/motion.ts';
import { discoverRigSteps } from '../../shared/deformer/kra-catalog.ts';
import { discoverFacialUpstream } from '../../facial-rig/preparation.ts';
import { headPhysicsStep, headRollStep, headHairStep } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { angleModelStep } from '../angles-step.ts';
import { initialAngleSnapshot, xyGrid, writeVideoFixtures } from './head-fixture.ts';
import { hairRounds } from '../hair-progress.ts';
import { runWorkflow as startHead } from '../run.ts';
import { runWorkflow as startBody } from '../../body-nine-axis/run.ts';
import { bodyZposStep, bodyXposStep, nativeBodyFiles, bodyVtubeStep, bodyShadingStep, bodyPhysicsStep, bodyVerticalStep, bodyTurnStep, bodyTiltStep } from '../../shared/body-nine-axis.ts';

test('native hair continues the same seven-round snapshot after interruption without requiring legacy jaw or rewriting Step02', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'astra-native-hair-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskRoot = join(root, 'case'), nine = join(taskRoot, 'nine-axis');
  const model = taskRoot, hair = taskRoot;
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
  const animation = 'nod';
  const seed = initialAngleSnapshot(canvas, layers);
  seed.parameters.objects = { [ids[0]]: { grid: xyGrid() } };
  await saveStepSnapshot(taskRoot, model, { ...seed, physics,
    motions: { version: 1, kind: 'motions', motions: [{ id: 'nod', source: 'nod', role: 'trigger' }] },
    animations: new Map([['nod', { Version: 3, Meta: { Duration: 1, Fps: 30, Loop: false, AreBeziersRestricted: true,
      CurveCount: 1, TotalSegmentCount: 2, TotalPointCount: 3, UserDataCount: 0, TotalUserDataSize: 0 },
      Curves: [{ Target: 'Parameter', Id: 'ParamAngleY', Segments: [0, 0, 0, .5, -10, 0, 1, 0] }] }]]),
  });
  await writeVideoFixtures(taskRoot, png);
  const document = (label: string) => JSON.stringify({ version: 2, shadows: [], excluded: [label] });
  await writeFile(join(taskRoot, 'shadows.json'), document('original'));
  const manager = await seedModel(t, taskRoot);
  await manager.seed('nine-axis', videoFiles, 'step01_video');
  const runWorkflow = (...args: Parameters<typeof startHead>) => manager.run(() => startHead(...args));
  const runBody = (...args: Parameters<typeof startBody>) => manager.run(() => startBody(...args));
  const progress = () => rounds(manager, headHairStep, hairRounds);
  const xBefore = await readFile(join(model, 'forms/head-xy.json'), 'utf8');
  const called: string[] = [];
  let interrupt = true;
  const runner = async (task: AgentTask) => {
    const done = await mockRequest(task, 'hair-thread');
    assert.equal(task.step, 'nine_axis_head_hair');
    assert.equal((await readStep(join(nine, angleModelStep))).status, 'completed');
    const state = await progress();
    const yaw = state.completed.length < 4;
    for (const name of ['edit_deformer', 'extract_video_frame', 'trace_alpha_contour', 'edit_contour_svg', 'preview_svg']) {
      assert.ok(task.tools?.some(tool => tool.name === name), name);
    }
    assert.ok(task.onImageSaved);
    assert.ok(!task.tools?.some(tool => tool.name === 'edit_shadows'));
    for (const name of ['view_rig', 'view_bitmap', 'inspect_paramaters', 'inspect_rig', 'edit_form', 'fit_form', 'krita']) {
      assert.ok(task.tools?.some(tool => tool.name === name));
    }
    for (const input of [
      join(taskRoot, 'videos', 'upper-body.png'),
      join(taskRoot, 'frames'),
      ...yaw ? [join(taskRoot, 'videos', 'left.mp4')]
        : state.next === 'xy' ? [] : [join(taskRoot, 'videos', state.next + '.mp4')], join(hair, 'character.kra'),
    ]) assert.ok(task.prompt.includes(input), `Missing hair round path: ${input}`);
    assert.doesNotMatch(task.prompt, /\{uri:/);
    if (state.next === 'side' && interrupt) throw Error('fixture interruption');
    const targets = !yaw ? ids.slice(1, 5) : state.next === 'remaining' ? ids.slice(4, 5) : [ids[state.completed.length + 1]];
    const scope = { ...base, stepDir: hair, kraPath: join(hair, 'character.kra') };
    const edit = task.tools?.find(tool => tool.name === 'edit_form');
    assert.ok(edit);
    const signal = new AbortController().signal;
    const { parameters } = (await readRig(scope)).snapshot;
    assert.equal(parameters.version, 2);
    if (!parameters.objects[ids[1]]?.grid) {
      const result = await task.tools!.find(t => t.name === 'edit_parameter')!.execute({
        revision: (await readRig(scope)).revision, operations: [{ op: 'set_grid', targetIds: ids.slice(1, 5), grid: xyGrid('hair-xy') }],
      }, signal);
      assert.equal(result.success, true);
    }
    const query = task.tools!.find(tool => tool.name === 'inspect_paramaters')!;
    const [answer] = (await query.execute({ group: 'head' }, signal)).contentItems;
    assert.equal(answer.type, 'inputText');
    const { head } = JSON.parse(answer.text);
    assert.ok(head.some((entry: { id: string }) => entry.id === 'ParamAngleY'));
    if (state.next === 'front') {
      const view = task.tools!.find(tool => tool.name === 'view_rig')!;
      const preview = await view.execute({ size: 96, frames: [0, 12, -12].map(ParamAngleY => ({
        params: { ParamAngleX: -15, ParamAngleY },
      })) }, signal);
      assert.ok(preview.success && preview.contentItems.some(item => item.type === 'inputImage'));
      const trace = task.tools!.find(tool => tool.name === 'trace_alpha_contour')!;
      const path = task.tools!.find(tool => tool.name === 'edit_contour_svg')!;
      const fit = task.tools!.find(tool => tool.name === 'fit_form')!;
      await trace.execute({ layerUuid: ids[1], outputSvg: 'source.svg', space: 'view' }, signal);
      await path.execute({ path: 'target.svg', add: [{ d: 'M0 0H30V32H0Z' }], preview: 'edge', reference: join(taskRoot, 'videos/upper-body.png') }, signal);
      const args = {
        source: 'hair-xy', pose: 'left', targetId: ids[1], params: { ParamAngleX: -30, ParamAngleY: 0 },
        reference: { path: join(taskRoot, 'videos/upper-body.png'), bounds: [0, 0, 32, 32] },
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
    return done();
  };
  const options = { name: 'case', dir: root, step: headHairStep };
  const dependencies = { environment: loadWorkflowEnvironment({}), hairAgent: { run: runner }, angleRig: { exporter } };
  // Enter through the default route, then resume only the interrupted step.
  await assert.rejects(runWorkflow({ name: options.name, dir: root }, {
    ...dependencies,
    async generate() { assert.fail('completed videos should be reused'); },
    angleAgent: { async run() { assert.fail('completed model should be reused'); } },
  }), /fixture interruption/);
  assert.deepEqual((await progress()).completed, ['front']);
  assert.equal((await readStep(join(nine, headHairStep))).status, 'running');
  interrupt = false;
  await manager.recover('nine-axis/' + headHairStep, 'continue');
  await runWorkflow(options, dependencies);
  assert.equal((await readStep(join(nine, headHairStep))).status, 'completed');
  assert.deepEqual((await progress()).completed, ['front', 'side', 'back', 'remaining', 'up', 'down', 'xy']);
  assert.equal(called.length, 7);
  assert.deepEqual(JSON.parse(await readFile(join(model, 'physics.json'), 'utf8')), physics);
  const source = 'head-xy';
  await assert.rejects(readFile(join(model, 'vtube.json')), { code: 'ENOENT' });
  const paramsPath = join(hair, 'parameters.json'), localHead = join(hair, 'forms/head-xy.json');
  const params = JSON.parse(await readFile(paramsPath, 'utf8'));
  assert.equal(params.objects[ids[0]].grid.source, source);
  assert.equal(params.objects[ids[1]].grid.source, 'hair-xy');
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-xy.json', 'head-xy.json']);
  await assert.rejects(readFile(join(hair, 'vtube.json')), { code: 'ENOENT' });
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headHairStep), []);
  const exported = await readCubismSources(taskRoot, manager.state);
  assert.equal(exported.document, join(hair, 'character.kra'));
  assert.deepEqual([...exported.rig!.forms.keys()], [source, 'hair-xy']);
  assert.deepEqual(exported.rig!.vtube, undefined);
  assert.ok(exported.rig!.animations?.has(animation));
  assert.equal(await readFile(join(model, 'forms/head-xy.json'), 'utf8'), xBefore);
  assert.equal((await readStep(join(nine, 'step07_jaw-line'))).status, 'absent');
  await runWorkflow(options, dependencies);
  assert.equal(called.length, 7);
  const original = JSON.parse(await readFile(join(hair, 'forms/hair-xy.json'), 'utf8'));
  const hairCommit = await manager.history.head();
  await t.test('accessories and jaw update the root model and keep committed artwork across interruptions', async headTest => {
    await ensureFFmpeg({ signal: headTest.signal });
    const accessories = 'step04_head-accessories', jaw = 'step07_jaw-line';
    const masks = taskRoot;
    await mkdir(masks, { recursive: true });
    const previous = await readFile(join(hair, 'character.kra'));
    const edited = Buffer.from(zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': png, 'fixture': strToU8('edited') }));
    let calls = 0, accessoryDepthCalls = 0, mountCalls = 0;
    const finishingAgent = { async run(task: AgentTask) {
      if (task.step === 'nine_axis_head_accessories' && task.resumeContext) {
        accessoryDepthCalls++;
        assert.equal(task.name, '头部强纵深立体件');
        assert.ok(task.prompt.includes(join(taskRoot, 'videos/up.mp4')));
        assert.ok(task.prompt.includes(join(taskRoot, 'videos/down.mp4')));
        assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
        assert.equal(task.tools?.some(tool => tool.name === 'trace_alpha_contour'), true);
        assert.equal(task.tools?.some(tool => tool.name === 'extract_video_frame'), true);
        if (accessoryDepthCalls === 1) throw Error('interrupted accessory depth');
        // Zero-edit delivery in depth round when no deep head objects exist.
        return { text: '无强纵深头部物件，保持原模型交付', threadId: task.step, images: [], harness: 'codex' as const };
      }
      if (task.step === 'nine_axis_head_jaw' && !task.resumeContext) {
        mountCalls++;
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        assert.ok(tools.has('edit_deformer') && tools.has('edit_shadows') && tools.has('edit_form'));
        assert.ok(!tools.has('edit_physics'));
        const signal = new AbortController().signal;
        const result = await tools.get('inspect_physics')!.execute({ targetIds: [ids[1]] }, signal);
        const [item] = result.contentItems;
        assert.ok(item.type === 'inputText');
        const { groups } = JSON.parse(item.text);
        assert.equal(groups[0].downstream.ParamFringe.targets[0].id, 'FringeWarp');
        const preview = await tools.get('view_rig')!.execute({
          physics: false, size: 128, frames: [{ params: { ParamFringe: 16 } }],
        }, signal);
        assert.equal(preview.contentItems[1].type, 'inputImage');
        await writeFile(join(taskRoot, 'shadows.json'), document('mounted'));
        return { text: '完成', threadId: task.step, images: [], harness: 'codex' as const };
      }
      const first = calls++ === 0, dir = taskRoot;
      assert.equal(task.step, first ? 'nine_axis_head_accessories' : 'nine_axis_head_jaw');
      assert.equal(!!task.onImageSaved, first);
      assert.equal(task.tools?.some(tool => tool.name === 'trace_alpha_contour'), first);
      assert.equal(task.tools?.some(tool => tool.name === 'edit_shadows'), !first);
      for (const tool of ['krita', 'inspect_rig', 'edit_deformer', 'edit_form', 'fit_form', 'view_rig']) {
        assert.ok(task.tools?.some(t => t.name === tool), tool);
      }
      if (first) {
        assert.equal(task.name, '头部贴合与随动件');
        assert.ok(task.prompt.includes(join(taskRoot, 'frames')));
        assert.ok(task.prompt.includes(join(taskRoot, 'videos/left.mp4')));
        assert.ok(task.prompt.includes(join(taskRoot, 'videos/up.mp4')));
        assert.ok(task.prompt.includes(join(taskRoot, 'videos/down.mp4')));
      } else if (calls <= 3) {
        assert.ok(task.prompt.includes(join(taskRoot, 'frames')));
      }
      const kra = join(dir, 'character.kra');
      if (calls <= 3) assert.ok(task.prompt.includes(kra));
      assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
      assert.deepEqual(await readFile(kra), first ? previous : edited);
      const bindings = join(dir, 'shadows.json');
      if (calls <= 3) assert.equal(await readFile(bindings, 'utf8'), document(first ? 'original' : calls === 2 ? 'mounted' : 'jaw'));
      else assert.equal(await readFile(bindings, 'utf8'), '{}');
      await writeFile(kra, edited);
      if (!first) await writeFile(bindings, document('jaw'));
      if (!first) {
        const { snapshot } = await readRig({ taskRoot, stepDir: dir, exporter });
        assert.equal(snapshot.parameters.version, 2);
        assert.equal(snapshot.parameters.objects.HeadRoll.grid?.source, 'head-z');
        assert.ok(snapshot.deformers.deformers.some(node => node.id === 'HeadRoll'));
        if (calls === 2) {
          const made = await task.tools!.find(t => t.name === 'edit_parameter')!.execute({
            revision: (await readRig({ taskRoot, stepDir: dir, exporter })).revision,
            operations: [
              { op: 'set_grid', targetIds: [ids[5]], grid: xyGrid('jaw-xy') },
              { op: 'insert_key', targetIds: [ids[5]], parameterId: 'ParamAngleY', value: 9 },
            ],
          }, new AbortController().signal);
          assert.equal(made.success, true);
          throw Error('interrupted jaw');
        }
        assert.ok(snapshot.parameters.objects[ids[5]].grid?.axes[1].keys.includes(9));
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
      return { text: '制作完成', threadId: task.step, images: [], harness: 'codex' as const };
    } };
    const deps = { ...dependencies, finishingAgent };
    const range = { name: 'case', dir: root, selection: { fromStep: accessories, toStep: accessories } };
    await runWorkflow({ ...range, dryRun: true }, deps);
    await assert.rejects(readFile(join(nine, accessories, 'shadows.json')), { code: 'ENOENT' });
    await assert.rejects(runWorkflow(range, deps), /interrupted accessory depth/);
    assert.equal(calls, 1);
    assert.equal(accessoryDepthCalls, 1);
    assert.deepEqual((await manager.execution('nine-axis/' + accessories)).units
      .filter(unit => unit.state === 'completed').map(unit => unit.id), ['initial']);
    await manager.recover('nine-axis/' + accessories, 'continue');
    await runWorkflow(range, deps);
    assert.equal(calls, 1);
    assert.equal(accessoryDepthCalls, 2);
    assert.deepEqual(await manager.history.read(hairCommit, 'character.kra'), previous);
    const accessory = await manager.execution('nine-axis/' + accessories);
    assert.equal((await manager.history.read((await manager.history.find(accessory.executionId, accessory.dir))!, 'shadows.json')).toString(), document('original'));
    const roll = taskRoot, rollOptions = { ...options, step: headRollStep };
    await runWorkflow(rollOptions, deps);
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headRollStep), []);
    assert.ok((await readdir(join(taskRoot, 'forms'))).includes('head-z.json'));
    const { snapshot, kraPath: rollKra } = await readRig({ taskRoot, stepDir: roll, exporter });
    assert.equal(rollKra, kraPath);
    assert.deepEqual(snapshot.physics, physics);
    assert.equal(snapshot.vtube, undefined);
    const mapped = { ParamAngleX: 30, ParamAngleY: -25 };
    const originalRig = await readRig({ taskRoot, stepDir: taskRoot, exporter });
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
    const published = await readCubismSources(taskRoot, manager.state);
    assert.equal(published.document, originalRig.kraPath);
    assert.deepEqual(published.rig?.vtube, snapshot.vtube);
    await runWorkflow(rollOptions, deps);
    assert.equal(calls, 1);
    const stepDir = taskRoot, physicsOptions = { ...options, step: headPhysicsStep };
    const beforePhysics = await readRig({ taskRoot, stepDir: roll, exporter });
    let attempts = 0;
    const physicsAgent = { async run(task: AgentTask) {
      attempts++;
      assert.equal(task.step, 'nine_axis_head_physics');
      assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
      assert.ok(task.prompt.includes(join(stepDir, 'physics.json')));
      const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
      for (const name of ['view_rig', 'inspect_paramaters', 'inspect_physics', 'edit_physics', 'edit_parameter', 'edit_form', 'edit_deformer']) assert.ok(tools.has(name));
      for (const name of ['view_bitmap', 'edit_shadows', 'krita']) assert.ok(!tools.has(name));
      assert.doesNotMatch(JSON.stringify(tools.get('edit_physics')!.inputSchema), /primitives/);
      const signal = new AbortController().signal;
      const call = async (value: object, tool = 'edit_physics') => {
        const result = await tools.get(tool)!.execute(value, signal);
        const item = result.contentItems[0];
        assert.ok(item.type === 'inputText');
        assert.ok(result.success, item.text);
        return JSON.parse(item.text);
      };
      if (attempts >= 3) {
        assert.ok(task.resumeContext);
        if (attempts === 3) {
          assert.equal(task.name, '兽耳物理');
          throw Error('interrupted ears');
        }
        if (attempts === 4) {
          assert.equal(task.name, '兽耳物理');
          // Round 2 (ears) may deliver with zero model edits when no animal ears apply.
          return { text: '核对无兽耳，保留已有头发物理', threadId: task.step, images: [], harness: 'codex' as const };
        }
        assert.equal(task.name, '头部挂件物理与整头验收');
        if (attempts === 5) throw Error('interrupted accessories physics');
        // Round 3 (accessories) may also deliver with zero edits when no soft head hangings apply.
        return { text: '无新增柔软挂件，整头联合验收通过', threadId: task.step, images: [], harness: 'codex' as const };
      }
      const sample = stepKnowledge('nine-axis', headPhysicsStep).reference('hair-motion.mp4');
      assert.ok(task.prompt.includes(sample));
      const { revision, groups, candidates } = await call({ detail: 'full', includeCandidates: true }, 'inspect_physics');
      assert.ok(candidates.some((entry: { uuid: string }) => entry.uuid === ids[0]),
        'head physics inspect_physics should expose non-hair/head_accessories layers such as face/ears without hardcoded filtering');
      const source = 'head-physics';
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
          { op: 'remove_parameter', id: 'ParamAngleX' },
        ] }, signal);
        assert.equal(forbidden.success, false);
        const warp = await call({ revision, operations: [
          { op: 'create_warp', id: 'FringeWarp', parent: snapshot.deformers.parents?.[ids[1]] ?? null,
            bbox: [0, 0, 32, 32], targets: [ids[1]], preserveWorld: false },
        ] }, 'edit_deformer');
        const targets = { ParamFringe: 'FringeWarp', ParamTip: ids[2], ParamEcho: ids[4] };
        const params = await call({ revision: warp.revision, operations: Object.entries(targets).flatMap(([id, target]) => [
          { op: 'create_parameter', parameter: { id, kind: 'blend_shape', min: -16, max: 16, default: 0 } },
          { op: 'set_blend_shape', targetIds: [target], blendShape: { parameterId: id, source,
            deltas: [{ value: -16, pose: id + 'In' }, { value: 16, pose: id + 'Out' }] } },
        ]) }, 'edit_parameter');
        const sculpt = await call({ source, revision: params.revision, poses: [
          { pose: 'ParamFringeIn', operations: [{ op: 'transform', targetId: 'FringeWarp', rotateDeg: -8, origin: [16, 0] }] },
          { pose: 'ParamFringeOut', operations: [{ op: 'transform', targetId: 'FringeWarp', rotateDeg: 12, origin: [16, 0] }] },
          { pose: 'ParamTipOut', operations: [{ op: 'drag', targetId: ids[2], row: 2, col: 1, delta: [3, -1] }] },
          { pose: 'ParamEchoIn', operations: [{ op: 'drag', targetId: ids[4], row: 2, col: 1, delta: [-2, -1] }] },
        ] }, 'edit_form');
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
      await assert.rejects(view.execute({ physics: false, frames: [{ time: 0, ...key }] }, signal), /static params/);
      const isolated = await view.execute({ physics: false, size: 128, frames: [key] }, signal);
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
      return { text: '制作完成', threadId: task.step, images: [], harness: 'codex' as const };
    } };
    const trial = { ...deps, physicsAgent };
    await runWorkflow({ ...physicsOptions, dryRun: true }, trial);
    await assert.rejects(runWorkflow(physicsOptions, trial), /interrupted physics/);
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    await manager.recover('nine-axis/' + headPhysicsStep, 'continue');
    await assert.rejects(runWorkflow(physicsOptions, trial), /interrupted ears/);
    assert.deepEqual((await manager.execution('nine-axis/' + headPhysicsStep)).units
      .filter(unit => unit.state === 'completed').map(unit => unit.id), ['initial']);
    await manager.recover('nine-axis/' + headPhysicsStep, 'continue');
    await assert.rejects(runWorkflow(physicsOptions, trial), /interrupted accessories physics/);
    assert.deepEqual((await manager.execution('nine-axis/' + headPhysicsStep)).units
      .filter(unit => unit.state === 'completed').map(unit => unit.id), ['initial', 'ears']);
    await manager.recover('nine-axis/' + headPhysicsStep, 'continue');
    await runWorkflow(physicsOptions, trial);
    await runWorkflow(physicsOptions, trial);
    assert.equal(attempts, 6);
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    const jawOptions = { ...options, step: jaw };
    await assert.rejects(runWorkflow(jawOptions, deps), /interrupted jaw/);
    assert.deepEqual((await manager.execution('nine-axis/' + jaw)).units
      .filter(unit => unit.state === 'completed').map(unit => unit.id), ['initial']);
    await manager.recover('nine-axis/' + jaw, 'continue');
    await runWorkflow(jawOptions, deps);
    assert.equal(mountCalls, 1);
    assert.equal(calls, 5);
    assert.equal(await readFile(join(masks, 'shadows.json'), 'utf8'), document('jaw'));
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', jaw), []);
    assert.ok((await readdir(join(taskRoot, 'forms'))).includes('jaw-xy.json'));
    const head = await readRig({ taskRoot, stepDir, exporter });
    assert.equal(head.snapshot.vtube, undefined);
    await assert.rejects(readFile(join(stepDir, 'vtube.json')), { code: 'ENOENT' });
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), true);
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headPhysicsStep), []);
    assert.notEqual((await readRig({ taskRoot, stepDir: roll, exporter })).revision, beforePhysics.revision);
    const { snapshot: dynamic, kraPath: physicsKra } = head;
    assert.equal(physicsKra, originalRig.kraPath);
    assert.equal(dynamic.deformers.parents?.[ids[1]], 'FringeWarp');
    assert.deepEqual(dynamic.deformers.deformers.filter(node => node.id !== 'FringeWarp'), snapshot.deformers.deformers);
    assert.equal(dynamic.physics!.kind, 'physics3');
    assert.equal(dynamic.physics!.groups[0].vertices[1].mobility, .8);
    const stream = dynamic.physics!.groups.find(g => g.id === 'stream')!;
    assert.equal(stream.vertices.length, 6);
    assert.deepEqual(stream.vertices[5], { position: [0, 30], radius: 6, delay: .9, mobility: .85, acceleration: 1 });
    assert.equal(stream.outputs[0].scale, .7 * (180 / Math.PI));
    assert.equal(stream.outputs[0].reflect, true);
    assert.equal(stream.outputs[0].vertexIndex, 5);
    assert.equal(dynamic.parameters.version, 2);
    assert.equal(Object.values(dynamic.parameters.objects).flatMap(o =>
      Object.values(o.blendShapes ?? {})).filter(b => b.source === 'head-physics').length, 3);
    assert.equal(planPreview(dynamic, [{ params: { ParamFringe: 16 } }], { physics: false }).frames.length, 1);
    assert.throws(() => planPreview(dynamic, [{ signals: {} }], { physics: false }), /static params/);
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
    await mkdir(join(nine, retired), { recursive: true });
    await writeFile(join(nine, retired, 'vtube.json'), JSON.stringify({ ParameterSettings: [] }));
    await assert.rejects(runWorkflow({ ...options, step: retired }, trial), /--step/);
    const discovered = await discoverRigSteps(taskRoot);
    assert.equal(discovered[0], 'nine-axis/' + jaw);
    assert.ok(!discovered.includes('nine-axis/' + retired));
    assert.equal(await discoverFacialUpstream(taskRoot), discovered[0]);
    const exported = await readCubismSources(taskRoot, manager.state);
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
    const run = { root: taskRoot, run: manager.state };
    const { entries } = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
    for (const file of ['physics.json', 'parameters.json', 'forms/head-physics.json']) {
      assert.ok(entries.has(file));
    }
    assert.ok(![...entries.keys()].some(path => path.includes('/workspace/physics/')));
    assert.ok(![...entries.keys()].some(path => path.includes(retired) || path === 'vtube.json'));
    const headCommit = await manager.history.head();
    await headTest.test('native body stages resume edits, compose poses and export only finished snapshots', async () => {
      const body = taskRoot;
      const progressOf = async (id: string) => (await manager.execution('body-nine-axis/' + id)).units
        .filter(unit => unit.state === 'completed').map(unit => unit.id);
      const continueBody = async (id: string) => manager.recover('body-nine-axis/' + id, 'continue');
      const statusOf = async (id: string) => {
        const key = 'body-nine-axis/' + id;
        if (!manager.state.executions?.[key]) return 'absent';
        const entry = await manager.execution(key);
        return entry.state === 'completed' ? 'completed' : entry.state === 'pending' ? 'absent' : 'running';
      };
      const before = await readRig({ taskRoot, stepDir, exporter });
      const input = { name: options.name, dir: root, step: bodyPhysicsStep };
      const poses = [
        [bodyTurnStep, 'body_nine_axis_turn', 'bodyX', 'left', 'right', [-4, 0], 'body-turn.mp4'],
        [bodyVerticalStep, 'body_nine_axis_vertical', 'bodyY', 'down', 'up', [0, 3], 'body-pitch.mp4'],
        [bodyTiltStep, 'body_nine_axis_tilt', 'bodyZ', 'left', 'right', [-6, 0], 'body-tilt.mp4'],
        [bodyZposStep, 'body_nine_axis_zpos', 'depth', 'near', 'far', [0, 1]],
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
        const path = taskRoot;
        const clip = reference && stepKnowledge('body-nine-axis', id).reference(reference);
        if (clip) assert.equal((await readFile(clip)).toString('ascii', 4, 8), 'ftyp');
        let calls = 0;
        const stageDeps = { rig: { exporter: exporter }, agents: { async run(task: AgentTask) {
          assert.equal(task.step, role);
          assert.ok(task.outputDirectory?.startsWith(join(taskRoot, 'workspace', 'body-nine-axis', id)));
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
            const signal = new AbortController().signal;
            const warp = await tools.get('edit_deformer')!.execute({ revision: before.revision, operations: [
              { op: 'create_warp', id: source, parent: before.snapshot.deformers.parents?.[ids[6]] ?? null,
                bbox: [0, 0, 32, 32], targets: [ids[6]], preserveWorld: false },
            ] }, signal);
            assert.equal(warp.success, true);
            const axis = { parameterId: bodyAxes[id], keys: [-10, 0, 10] };
            const grid = id === bodyVerticalStep
              ? { source, axes: [{ parameterId: bodyAxes[bodyTurnStep], keys: [-10, 0, 10] }, axis],
                keyforms: { '0,0': 'leftDown', '1,0': negative, '2,0': 'rightDown',
                  '0,1': 'rest', '1,1': 'rest', '2,1': 'rest', '0,2': 'leftUp', '1,2': positive, '2,2': 'rightUp' } }
              : { source, axes: [axis], keyforms: { 0: negative, 1: 'rest', 2: positive } };
            const { revision } = await readRig({ taskRoot, stepDir: path, exporter });
            const result = await tools.get('edit_parameter')!.execute({ revision,
              operations: [{ op: 'set_grid', targetIds: [source], grid }] }, signal);
            assert.notEqual(result.success, false, JSON.stringify(result.contentItems));
          }
          const { snapshot, revision } = await readRig({ taskRoot, stepDir: path, exporter: stageDeps.rig.exporter });
          assert.equal(snapshot.parameters.version, 2);
          const axes = snapshot.parameters.objects[source].grid!.axes.map(axis => axis.parameterId);
          const pose = ++calls === 1 ? negative : positive;
          if (calls > 2) {
            assert.ok(task.resumeContext);
            if (clip) assert.ok(task.resumeContext.includes(clip));
            assert.ok(resolveGroup(snapshot.forms, source).poses[positive][source]);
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
              assert.ok(resolveGroup(snapshot.forms, source).poses.left[source]);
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
          if (calls === 2) assert.ok(resolveGroup(snapshot.forms, source).poses[negative][source]);
          const move = (pose: string, translate: readonly number[]) => ({ pose,
            operations: [{ op: 'transform', targetId: source, translate }] });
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
        assert.equal(await statusOf(id), 'absent');
        await assert.rejects(runBody(stageInput, stageDeps), /interrupt body pose/);
        await continueBody(id);
        await assert.rejects(runBody(stageInput, stageDeps), /interrupt self check/);
        assert.equal(await statusOf(id), 'running');
        const remaining = await runBody({ ...stageInput, dryRun: true }, stageDeps);
        assert.match(remaining, /self_check/);
        assert.doesNotMatch(remaining, /· initial/);
        assert.deepEqual(await progressOf(id), ['initial']);
        if (id === bodyVerticalStep) {
          const partial = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
          assert.ok(partial.entries.has('forms/bodyX.json'));
          assert.ok(![...partial.entries.keys()].some(file => file.startsWith('body-nine-axis/' + id + '/')));
          const current = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
          assert.equal(current.rig?.parameters.version, 2);
          assert.equal(current.rig.parameters.objects.bodyX.grid?.source, 'bodyX');
          assert.equal(current.rig.parameters.objects.bodyY, undefined);
        }
        await continueBody(id);
        await runBody(stageInput, stageDeps);
        await runBody(stageInput, stageDeps);
        assert.equal(calls, 4);
        assert.equal(await statusOf(id), 'completed');
        const next = await readRig({ taskRoot, stepDir: path, exporter: stageDeps.rig.exporter });
        assert.deepEqual(next.snapshot.physics, upstream.snapshot.physics);
        assert.equal(next.snapshot.parameters.version, 2);
        const { objects } = next.snapshot.parameters;
        assert.equal(objects.bodyX.grid?.source, 'bodyX');
        if (id === bodyTurnStep) assert.equal(objects.bodyY, undefined);
        else assert.equal(objects.bodyY.grid?.axes.length, 2);
        assert.equal(next.snapshot.vtube, undefined);
        const saved = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
        if (id === bodyZposStep || id === bodyXposStep) {
          assert.equal(objects.depth.grid?.source, 'depth');
          assert.ok(saved.entries.has('forms/depth.json'));
        }
        for (const file of nativeBodyFiles[id]) assert.ok(saved.entries.has(file));
        assert.ok(![...saved.entries.keys()].some(file => file.startsWith('body-nine-axis/' + id + '/') && file.endsWith('rounds.json')));
      };
      for (const step of poses) {
        await poseStep(step);
        assert.equal(await statusOf(step[0]), 'completed');
      }
      const attempts: string[] = [];
      let softRevision: string | undefined;
      const agents = { async run(task: AgentTask) {
        const unit = task.scope!.unit;
        const retrying = attempts.includes(unit);
        attempts.push(unit);
        assert.equal(!!task.resumeContext, unit !== 'initial');
        assert.equal(task.step, 'body_nine_axis_physics');
        assert.ok(!task.tools?.some(tool => tool.name === 'edit_shadows'));
        assert.ok(task.outputDirectory?.startsWith(join(taskRoot, 'workspace', 'body-nine-axis', bodyPhysicsStep)));
        assert.doesNotMatch(task.prompt, /\{(?:uri|reference):/);
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        for (const name of ['inspect_rig', 'view_rig', 'inspect_physics', 'edit_physics']) assert.ok(tools.has(name));
        assert.ok(!tools.has('view_bitmap'));
        assert.ok(tools.has('edit_form') && tools.has('edit_parameter') && tools.has('edit_deformer'));
        const call = async (args: object, name = 'edit_physics') => {
          const result = await tools.get(name)!.execute(args, new AbortController().signal);
          const item = result.contentItems[0];
          assert.ok(item.type === 'inputText');
          return JSON.parse(item.text);
        };
        const { revision, groups, drivers } = await call({}, 'inspect_physics');
        assert.deepEqual(drivers, { x: 'ParamBodyAngleX', y: 'ParamBodyAngleY', angle: 'ParamBodyAngleZ' });
        if (unit === 'initial' && !retrying) {
          const source = 'cloth-sway';
          assert.deepEqual(groups.map((g: {id: string}) => g.id), dynamic.physics!.groups.map(g => g.id));
          const param = 'ParamCloth';
          const defined = await call({ revision, operations: [
            { op: 'create_parameter', parameter: { id: param, kind: 'blend_shape', min: -16, max: 16, default: 0 } },
            { op: 'set_blend_shape', targetIds: [ids[6]], blendShape: { parameterId: param, source,
              deltas: [{ value: -16, pose: 'back' }, { value: 16, pose: 'forward' }] } },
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
        if (unit === 'garments' && !retrying) throw Error('interrupt garments');
        if (unit === 'soft-tissue') {
          if (!retrying) throw Error('interrupt soft tissue');
          // The model needs no local bounce. Finish without any authoring call.
          softRevision = revision;
          return { text: '无需局部变形', threadId: task.step, images: [], harness: 'codex' as const };
        }
        if (unit === 'combined') {
          assert.ok(softRevision);
          assert.equal(revision, softRevision);
          if (!retrying) throw Error('interrupt combined');
        }
        await view(task, ['ParamAngleX', 'ParamAngleZ', 'ParamBodyAngleY', 'ParamBodyAngleX',
          'ParamBodyAngleZ', 'ParamBodyPosX'], unit === 'initial');
        const text = '制作完成';
        return { text, threadId: task.step, images: [], harness: 'codex' as const };
      } };
      const deps = { agents, rig: { exporter } };
      await runBody({ ...input, dryRun: true }, deps);
      assert.equal(await statusOf(bodyPhysicsStep), 'absent');
      await assert.rejects(runBody(input, deps), /interrupt body physics/);
      await continueBody(bodyPhysicsStep);
      await assert.rejects(runBody({ ...input, step: 'step06' }, deps), /interrupt garments/);
      assert.deepEqual(await progressOf(bodyPhysicsStep), ['initial']);
      await assert.rejects(runBody({ ...input, recovery: 'resume' }, deps), /interrupt soft tissue/);
      assert.deepEqual(await progressOf(bodyPhysicsStep), ['initial', 'garments']);
      await assert.rejects(runBody({ ...input, recovery: 'continue' }, deps), /interrupt combined/);
      assert.deepEqual(await progressOf(bodyPhysicsStep), ['initial', 'garments', 'soft-tissue']);
      await runBody({ ...input, recovery: 'resume' }, deps);
      await runBody(input, deps);
      assert.deepEqual(attempts, ['initial', 'initial', 'garments', 'garments',
        'soft-tissue', 'soft-tissue', 'combined', 'combined']);
      assert.deepEqual(await progressOf(bodyPhysicsStep),
        ['initial', 'garments', 'soft-tissue', 'combined']);
      assert.equal(await statusOf(bodyPhysicsStep), 'completed');
      const shade = taskRoot;
      const kra = join(shade, 'character.kra'), shadows = join(shade, 'shadows.json');
      const shadowId = '00000000-0000-4000-8000-000000001234';
      const withShadow = xml.replace(/<layer name="body"[^>]+\/>/, body =>
        '<layer name="clip" uuid="{00000000-0000-4000-8000-000000001235}" nodetype="grouplayer"><layers>' +
        '<layer name="ground" uuid="{' + shadowId + '}" nodetype="paintlayer" alphainherit="1" visible="1" opacity="0" compositeop="normal"/>' +
        body + '</layers></layer>');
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
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        for (const tool of ['krita', 'edit_shadows', 'inspect_physics', 'edit_deformer', 'view_bitmap', 'view_rig', 'edit_form', 'fit_form']) assert.ok(tools.has(tool));
        assert.ok(!tools.has('edit_physics'));
        if (++shadeTurns === 1) {
          assert.deepEqual(await readFile(kra), edited);
          assert.equal(await readFile(shadows, 'utf8'), document('jaw'));
          await writeFile(kra, painted);
          await tools.get('edit_shadows')!.execute({ operations: [
            { op: 'create_shadow', shadow: shadowId, casters: ['neck'], receivers: ['body'] },
          ] }, new AbortController().signal);
          const before = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
          const grid = { source: 'bodyShading',
            axes: [{ parameterId: 'ParamBodyPosX', keys: [-10, 0, 10] }],
            keyforms: { '0': 'shiftLeft', '1': 'rest', '2': 'rest' } };
          await tools.get('edit_parameter')!.execute({ revision: before.revision,
            operations: [{ op: 'set_grid', targetIds: [shadowId], grid }] }, new AbortController().signal);
          const { revision } = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
          await tools.get('edit_form')!.execute({ revision, source: 'bodyShading', pose: 'shiftLeft',
            operations: [{ op: 'set_appearance', targetId: shadowId, appearance: { opacity: .8 } },
              { op: 'transform', targetId: shadowId, scale: [1.4, 1] }] }, new AbortController().signal);
          return { text: '挂载完成', threadId: task.step, images: [], harness: 'codex' as const };
        }
        assert.ok(task.resumeContext);
        if (shadeTurns === 2) throw Error('interrupt shading');
        assert.deepEqual(await readFile(kra), painted);
        assert.deepEqual(JSON.parse(await readFile(shadows, 'utf8')), { version: 3, shadows: [
          { shadowLayerUuid: shadowId, casterLayerUuids: [ids[5]], receiverLayerUuids: [ids[6]] },
        ] });
        await view(task, ['ParamBodyAngleY', 'ParamBodyAngleX', 'ParamBodyAngleZ', 'ParamBodyPosX']);
        return { text: '制作完成', threadId: task.step, images: [], harness: 'codex' as const };
      } } };
      const shadeInput = { ...input, step: bodyShadingStep };
      await assert.rejects(runBody(shadeInput, shading), /interrupt shading/);
      assert.deepEqual(await progressOf(bodyShadingStep), ['initial']);
      await continueBody(bodyShadingStep);
      await runBody(shadeInput, shading);
      assert.equal(shadeTurns, 3);
      assert.deepEqual(await progressOf(bodyShadingStep), ['initial', 'shading']);
      assert.deepEqual(await manager.history.read(headCommit, 'character.kra'), edited);
      assert.equal((await manager.history.read(headCommit, 'shadows.json')).toString(), document('jaw'));
      const shaded = await readRig({ taskRoot, stepDir: shade, exporter: bodyExporter });
      const ev = createRigEvaluator(shaded.snapshot);
      const shiftShade = (x: number, pitch = 0) => ev.evaluate({ ParamBodyPosX: x, ParamBodyAngleY: pitch }, { applyPhysics: false }).drawables.find(d => d.id === shadowId)!;
      assert.equal(shiftShade(0).visible, false);
      assert.equal(shiftShade(0, -10).visible, false);
      assert.ok(Math.abs(shiftShade(-5, 10).opacity - .4) < 1e-6);
      assert.equal(shiftShade(10).visible, false);
      assert.ok(Math.abs(shiftShade(-5).opacity - .4) < 1e-6);
      assert.ok(Math.abs(shiftShade(-10).opacity - .8) < 1e-6);
      const rig = await readRig({ taskRoot, stepDir: body, exporter: bodyExporter });
      assert.equal(rig.kraPath, shaded.kraPath);
      assert.equal(rig.snapshot.vtube, undefined);
      const archive = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
      assert.equal(await discoverFacialUpstream(taskRoot), 'body-nine-axis/' + bodyShadingStep);
      assert.ok(rig.snapshot.forms.has('head-physics'));
      assert.ok(rig.snapshot.forms.has('cloth-sway'));
      const { frames: motion } = planPreview(rig.snapshot, [{ time: 0, params: {} }, { time: .15, params: { ParamBodyAngleX: 10 } }]);
      assert.ok(Math.abs(motion[Math.round(.15 * fps)].params.ParamCloth) > .01);
      assert.notEqual((await readRig({ taskRoot, stepDir, exporter: bodyExporter })).revision, before.revision);
      for (const file of nativeBodyFiles[bodyPhysicsStep]) assert.ok(archive.entries.has(file));
      assert.ok(archive.entries.has('forms/cloth-sway.json'));
      for (const file of nativeBodyFiles[bodyShadingStep]) assert.ok(archive.entries.has(file));
      assert.ok(![...archive.entries.keys()].some(path => path === 'vtube.json'));
      const bind = async (task: AgentTask) => {
        assert.equal(task.step, 'body_nine_axis_vtube');
        const tools = new Map(task.tools!.map(tool => [tool.name, tool]));
        assert.ok(tools.has('view_rig') && tools.has('inspect_paramaters') && tools.has('inspect_physics'));
        assert.deepEqual([...tools.keys()].filter(k => k.startsWith('edit_')), ['edit_vtube']);
        const edit = tools.get('edit_vtube')!;
        const signal = new AbortController().signal;
        const [item] = (await edit.execute({ action: 'list_mappings' }, signal)).contentItems;
        assert.ok(item.type === 'inputText');
        const { revision, mappings: previous } = JSON.parse(item.text);
        const mappings = ['X', 'Y', 'Z'].flatMap(axis => ['Head', 'Body'].map(part => {
          const angle = part === 'Head' ? 18 : 28;
          const extent = part === 'Head' ? 10 : axis === 'Z' ? -5 : 6;
          return { Input: 'FaceAngle' + axis, OutputLive2D: part === 'Head' ? 'ParamAngle' + axis : 'ParamBodyAngle' + axis,
            InputRangeLower: -angle, InputRangeUpper: angle, OutputRangeLower: -extent, OutputRangeUpper: extent, Smoothing: 12 };
        }));
        const interrupted = interruptMapping;
        const result = await edit.execute({ action: 'set_mappings', revision,
          mappings: interrupted ? mappings.slice(0, 2) : mappings.slice(previous.length) }, signal);
        assert.ok(result.success);
        if (interrupted) {
          interruptMapping = false;
          throw Error('interrupt mapping');
        }
        return { text: '面捕完成', threadId: task.step, images: [], harness: 'codex' as const };
      };
      let interruptMapping = true;
      const mapping = { rig: { exporter: bodyExporter }, agents: { run: bind } };
      const mappingInput = { ...input, step: bodyVtubeStep };
      await assert.rejects(runBody(mappingInput, mapping), /interrupt mapping/);
      assert.equal(JSON.parse(await readFile(join(taskRoot, 'vtube.json'), 'utf8')).ParameterSettings.length, 2);
      const partial = await exportFiles(run.root, { ...run.run, to: 'nine-axis' });
      assert.ok(!partial.entries.has('vtube.json'));
      await continueBody(bodyVtubeStep);
      await runBody(mappingInput, mapping);
      await runBody({ ...input, step: undefined }, deps);
      assert.equal(await discoverFacialUpstream(taskRoot), 'body-nine-axis/' + bodyVtubeStep);
      assert.ok((await exportFiles(run.root, { ...run.run, to: 'nine-axis' })).entries.has('vtube.json'));
      const final = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
      assert.deepEqual(final.rig?.physics, rig.snapshot.physics);
      assert.equal(final.rig?.vtube?.ParameterSettings.length, 6);
      assert.equal(final.rig?.vtube?.ParameterSettings.at(-1)?.OutputRangeUpper, -5);
      assert.deepEqual(final.rig?.parameters, rig.snapshot.parameters);
      assert.ok(final.rig?.animations?.has(animation));
      assert.ok(archive.entries.has('animations/nod.motion3.json'));
      assert.ok(final.rig?.forms.has('depth'));
      assert.ok(final.rig?.forms.has('bodyPosX'));
      assert.equal(final.rig?.parameters.version, 2);
      assert.equal(final.rig.parameters.objects.bodyPosX.grid?.source, 'bodyPosX');
      await rm(join(body, 'forms/cloth-sway.json'));
      await assert.rejects(runBody(input, deps), /cloth-sway\.json/);
      attempts.length = 0;
      await assert.rejects(runBody({ ...input, recovery: 'retry' }, deps), /interrupt body physics/);
      assert.deepEqual(await progressOf(bodyPhysicsStep), []);
      assert.equal(await statusOf(bodyShadingStep), 'absent');

      // Retrying an optional shift keeps the independent upstream depth pose.
      const steps: string[] = [];
      const fixed = { rig: { exporter }, agents: { async run(task: AgentTask) {
        assert.ok(task.step);
        steps.push(task.step);
        if (task.step === 'body_nine_axis_vtube') return bind(task);
        return { text: JSON.stringify({ error: null }), threadId: task.step, images: [], harness: 'codex' as const };
      } } };
      await runBody({ ...input, step: 'step05', recovery: 'retry' }, fixed);
      assert.equal((await readStep(join(taskRoot, 'body-nine-axis', bodyTiltStep))).status, 'completed');
      assert.equal(await statusOf(bodyZposStep), 'completed');
      assert.equal(await statusOf(bodyShadingStep), 'absent');
      assert.equal(await statusOf(bodyPhysicsStep), 'absent');
      await runBody({ ...input, step: undefined }, fixed);
      assert.deepEqual(steps, ['body_nine_axis_xpos',
        ...Array(4).fill('body_nine_axis_physics'), 'body_nine_axis_shading', 'body_nine_axis_shading', 'body_nine_axis_vtube']);
      assert.deepEqual(await progressOf(bodyPhysicsStep),
        ['initial', 'garments', 'soft-tissue', 'combined']);
      const fixedSources = await readCubismSources(taskRoot, { ...run.run, to: 'nine-axis' });
      assert.ok(fixedSources.rig);
      assert.equal(fixedSources.rig.vtube?.ParameterSettings.length, 6);
      assert.deepEqual(fixedSources.rig.parameters.parameters.filter(p => p.id.startsWith('ParamBodyPos')).map(p => p.id),
        ['ParamBodyPosZ', 'ParamBodyPosX']);
      assert.equal(fixedSources.rig.parameters.version, 2);
      assert.ok(!Object.values(fixedSources.rig.parameters.objects).some(o => o.grid?.axes.some(a => a.parameterId === 'ParamBodyPosX')));
      assert.ok(fixedSources.rig.forms.has('depth'));
      assert.equal(fixedSources.rig.parameters.objects[shadowId]?.grid, undefined);
    });
    await rm(join(stepDir, 'forms/head-physics.json'));
    assert.equal(await sectionDeliveryAvailable(taskRoot, 'nine-axis'), false);
    await assert.rejects(runWorkflow(physicsOptions, trial), /head-physics\.json/);
    await rm(join(taskRoot, 'shadows.json'));
    await assert.rejects(runWorkflow({ ...options, step: jaw }, deps), /shadows.json/);
    await manager.recover('nine-axis/' + accessories, 'retry');
    for (const id of [jaw, headRollStep, headPhysicsStep]) {
      assert.equal((await manager.execution('nine-axis/' + id)).state, 'pending');
    }
    assert.equal((await readStep(join(nine, headHairStep))).status, 'completed');
  });
  const group = join(hair, 'forms/hair-xy.json');
  const broken = structuredClone(original);
  delete broken.poses['left-up'];
  await writeFile(group, JSON.stringify(broken));
  await assert.rejects(readRig({ ...base, stepDir: taskRoot }), /left-up/);
  await writeFile(group, JSON.stringify(original));
  await rm(join(taskRoot, 'forms/head-xy.json'));
  for (const step of [headHairStep, angleModelStep]) {
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', step), [join(taskRoot, 'forms/head-xy.json')]);
  }
  await assert.rejects(runWorkflow(options, dependencies), /head-xy\.json/);
  await writeFile(join(taskRoot, 'forms/head-xy.json'), xBefore);
  await rm(join(hair, 'forms/hair-xy.json'));
  await assert.rejects(runWorkflow(options, dependencies), /hair-xy\.json/);
});
