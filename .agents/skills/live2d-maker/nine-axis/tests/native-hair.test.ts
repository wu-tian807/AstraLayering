import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readCubismSources } from '../../cubism-export/sources.ts';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { sessionPath } from '../../shared/agents/step-session.ts';
import { missingDeliveries } from '../../shared/step-deliveries.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { PhysicsDocument } from '../../shared/deformer/types.js';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { headHairStep, headMouseMappingStep, nineAxisModelRounds } from '../../shared/nine-axis.ts';
import { readStep } from '../../shared/step-chain.ts';
import { readRig } from '../../shared/tools/rig-context.ts';
import { angleModelStep, initialAngleSnapshot } from '../angles-step.ts';
import { readHairProgress } from '../hair-progress.ts';
import { runWorkflow } from '../run.ts';

test('native hair continues the same four-round snapshot after interruption without requiring legacy jaw or rewriting Step03', async t => {
  const root = await mkdtemp(join(tmpdir(), 'astra-native-hair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const taskRoot = join(root, 'case'), nine = join(taskRoot, 'nine-axis');
  const model = join(nine, angleModelStep), hair = join(nine, headHairStep);
  const kraPath = join(taskRoot, kraTaskPaths.characterAssembled);
  const names = ['face/face_base', 'hair/front_side_hair/lock', 'hair/side_hair/lock', 'hair/back_hair', 'hair/ahoge'];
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
  await writeFile(join(nine, 'step02_frames/left.png'), png);
  const xBefore = await readFile(join(model, 'forms/head-xy.json'), 'utf8');
  const called: string[] = [];
  let interrupt = true;
  const runner = async (task: AgentTask) => {
    assert.equal(task.step, 'nine_axis_head_hair');
    assert.equal((await readStep(join(nine, headMouseMappingStep))).status, 'completed');
    for (const name of ['view_rig', 'view_bitmap', 'inspect_rig', 'edit_deformer', 'edit_form', 'krita']) {
      assert.ok(task.tools?.some(tool => tool.name === name));
    }
    for (const input of [
      join(nine, 'step01_video', 'upper-body.png'), join(nine, 'step01_video', 'left.mp4'),
      join(nine, 'step02_frames', 'left.png'), join(hair, 'character-nine-axis.kra'), join(hair, 'notes.md'),
    ]) assert.ok(task.prompt.includes(input), `Missing hair round path: ${input}`);
    assert.doesNotMatch(task.prompt, /\{uri:/);
    const state = await readHairProgress(hair);
    if (state.next === 'side' && interrupt) throw Error('fixture interruption');
    const targets = state.next === 'remaining' ? ids.slice(4) : [ids[state.completed.length + 1]];
    const scope = { ...base, stepDir: hair, kraPath: join(hair, 'character-nine-axis.kra') };
    const edit = task.tools?.find(tool => tool.name === 'edit_form');
    assert.ok(edit);
    const signal = new AbortController().signal;
    if (state.next === 'front') {
      const { revision } = await readRig(scope);
      await assert.rejects(edit.execute({ revision, source: 'head-xy', pose: 'left',
        operations: [{ op: 'transform', targetId: ids[0], translate: [2, 0] }] }, signal), { code: 'POLICY' });
    }
    for (const [pose, x] of [['left', -2], ['right', 2]] as const) {
      const { revision } = await readRig(scope);
      const reply = await edit.execute({ revision, source: 'hair-x', pose,
        operations: targets.map(targetId => ({ op: 'transform', targetId, translate: [x, 0] })) }, signal);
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
  assert.deepEqual((await readHairProgress(hair)).completed, ['front', 'side', 'back', 'remaining']);
  assert.equal(called.length, 4);
  const mapped = join(nine, headMouseMappingStep);
  assert.deepEqual(JSON.parse(await readFile(join(mapped, 'physics.json'), 'utf8')), physics);
  const source = 'nine-axis/step03_angles/model/forms/head-xy.json';
  const mapping = await readFile(join(mapped, 'vtube.json'), 'utf8');
  const paramsPath = join(hair, 'parameters.json'), localHead = join(hair, 'forms/head-xy.json');
  const params = JSON.parse(await readFile(paramsPath, 'utf8'));
  assert.equal(params.bindings[0].source, source);
  assert.equal(params.bindings[1].source, 'hair-x');
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-x.json']);
  assert.equal(await readFile(join(hair, 'vtube.json'), 'utf8'), mapping);
  assert.deepEqual(JSON.parse(await readFile(join(hair, 'physics.json'), 'utf8')), physics);
  assert.deepEqual(await missingDeliveries(nine, 'nine-axis', headHairStep), []);
  const exported = await readCubismSources(taskRoot, {
    version: 1, from: 'part-layering', to: 'nine-axis', status: 'running', standard: false, jobs: 1,
    createdAt: '', updatedAt: '', sections: { 'nine-axis': { status: 'running', updatedAt: '' } },
  });
  assert.equal(exported.document, join(hair, 'character-nine-axis.kra'));
  assert.deepEqual([...exported.rig!.forms.keys()], [source, 'hair-x']);
  assert.deepEqual(exported.rig!.vtube, JSON.parse(mapping));
  assert.equal(await readFile(join(model, 'forms/head-xy.json'), 'utf8'), xBefore);
  assert.equal((await readStep(join(nine, 'step06_jaw-line'))).status, 'absent');
  await runWorkflow(options, dependencies);
  assert.equal(called.length, 4);
  const owned = [join(hair, 'forms/hair-x.json'), join(hair, 'hair-progress.json'), join(hair, 'character-nine-axis.kra'),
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
  assert.deepEqual(await readdir(join(hair, 'forms')), ['hair-x.json']);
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
  assert.equal(called.length, 4);
  await rm(join(taskRoot, source));
  for (const step of [headHairStep, headMouseMappingStep]) {
    assert.deepEqual(await missingDeliveries(nine, 'nine-axis', step), [join(taskRoot, source)]);
  }
  await assert.rejects(runWorkflow(options, dependencies), /head-xy\.json/);
  await writeFile(join(taskRoot, source), xBefore);
  await rm(join(hair, 'forms/hair-x.json'));
  await assert.rejects(runWorkflow(options, dependencies), /hair-x\.json/);
});
