import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { type TestContext } from 'node:test';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import { loadWorkflowEnvironment } from '../../shared/harness/environment.ts';
import { toolDefinition } from '../../shared/harness/tool-config.ts';
import { stepKnowledge } from '../../shared/knowledge.ts';
import { headCouplingStep, headPhysicsStep, headRollStep, nineAxisArtifacts } from '../../shared/nine-axis.ts';
import { lattice, type HeadDeformer, type HeadNineAxis } from '../../shared/nine-axis-model.js';
import { readStep } from '../../shared/step-chain.ts';
import { applyStepAction } from '../../workflow/step-actions.ts';
import { sections } from '../../workflow/sections.ts';
import { headCouplingFile, readHeadCoupling } from '../head-coupling.ts';
import { createEditHeadCouplingTool } from '../head-coupling-tool.ts';
import { headPhysicsFile } from '../head-physics.ts';
import { prepareHeadRoll } from '../head-roll.ts';
import { KraMaterials } from '../kra-materials.ts';
import { runWorkflow } from '../run.ts';

const signal = new AbortController().signal;
const uuid = (index: number) => `22222222-2222-2222-2222-${String(index).padStart(12, '0')}`;
const browserArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

function makePart(id: string, level: HeadDeformer['level'], bounds: number[], index: number): HeadDeformer {
  const [x, y, w, h] = bounds;
  const node: HeadDeformer = {
    id, level, uuid: uuid(index), cols: 1, rows: 1, textureBounds: bounds, bbox: [x, y, x + w, y + h], keyforms: {},
  };
  const points = lattice(node);
  const flat = (dx: number, dy: number) =>
    Array.from({ length: points.length / 2 }, (_, i) => [points[i * 2] + dx, points[i * 2 + 1] + dy]);
  node.keyforms = { '-30': flat(-3, 0), '0': flat(0, 0), 30: flat(3, 0) };
  node.keyformsY = { '-25': flat(0, 2), 25: flat(0, -2) };
  return node;
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'head-coupling-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'case'), nine = join(task, 'nine-axis');
  const rollDir = join(nine, headRollStep), physicsDir = join(nine, headPhysicsStep), output = join(nine, headCouplingStep);
  const document = join(task, nineAxisArtifacts.accessoriesDocument);
  await mkdir(dirname(document), { recursive: true });
  await mkdir(rollDir, { recursive: true });
  await mkdir(physicsDir, { recursive: true });

  const face = makePart('face', 'face', [16, 12, 32, 32], 1);
  const strand = makePart('hair/strand', 'hair', [12, 10, 12, 38], 2);
  const neck = { ...makePart('neck', 'face', [24, 40, 16, 16], 3), keyformsY: undefined };
  neck.keyforms = { '0': neck.keyforms['0'] };
  delete neck.keyformsY;

  const paint = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#e5b8a4' } }).png().toBuffer();
  const layers = [strand, face, neck];
  const xml = `<DOC><IMAGE><layers>${layers.map(p => `<layer uuid="{${p.uuid}}" name="${p.id}" nodetype="paintlayer" compositeop="normal" visible="1" opacity="255"/>`).join('')}</layers></IMAGE></DOC>`;
  await writeFile(document, zipSync({ 'maindoc.xml': strToU8(xml), 'mergedimage.png': paint }));

  const rolled = prepareHeadRoll({
    version: 2, kind: 'head-nine-axis', canvas: [64, 64], axis: 32,
    view: { x: 0, y: 0, width: 64, height: 64 },
    source: { document: nineAxisArtifacts.accessoriesDocument },
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -30, max: 30, default: 0, keys: [-30, 0, 30] },
      { id: 'ParamAngleY', name: '角度 Y', min: -25, max: 25, default: 0, keys: [-25, 0, 25] },
    ],
    levels: [{ id: 'accessory', includes: ['face', 'hair', 'accessory'] }],
    deformers: [],
    parts: [neck, face, strand],
  });
  await writeFile(join(rollDir, 'deformers.json'), JSON.stringify(rolled));
  await writeFile(join(rollDir, '.completed'), '');
  await writeFile(headPhysicsFile(physicsDir), JSON.stringify({
    version: 1, kind: 'physics', fps: 60, gravity: [0, 1], wind: [0, 0],
    groups: [{
      id: 'hair', name: 'Hair', enabled: true,
      inputs: [{ param: 'ParamAngleX', type: 'x', weight: 1 }, { param: 'ParamAngleZ', type: 'angle', weight: 1 }],
      pendulum: [{ length: 12, delay: 1, mobility: 0.8, acceleration: 1 }],
      outputs: [{ id: 'swing', vertex: 1, scale: 1, weight: 1 }],
      primitives: [{
        type: 'sway', partId: 'hair/strand', anchor: [[14, 12], [22, 12]],
        direction: [0, 1], fixedRatio: 0.25, segments: 1, maxAngle: 18, outputX: 'swing', followShadows: false,
      }],
    }],
  }));
  await writeFile(join(physicsDir, 'notes.md'), 'physics done');
  await writeFile(join(physicsDir, 'source.json'), JSON.stringify({ version: 1 }));

  const materials = new KraMaterials(async (_kra, directory, rows) => Promise.all(rows.map(async row => {
    const bounds = row.bounds ?? [16, 12, 32, 32];
    const background = row.id === 'hair/strand' ? '#b54949' : row.id === 'neck' ? '#c89e88' : '#f2d3c2';
    await sharp({ create: { width: bounds[2], height: bounds[3], channels: 4, background } }).png().toFile(join(directory, row.texture));
    return { ...row, bounds };
  })));
  const materialize = (directory: string, built: { doc: HeadNineAxis; textures: Map<string, string> }, abort: AbortSignal, mode: boolean | 'studio' = 'studio') =>
    materials.resolve(task, directory, built, abort, mode);

  return {
    root, task, nine, rollDir, physicsDir, output, doc: rolled, materialize,
    options: { name: 'case', dir: root, step: headCouplingStep },
    markPhysicsDone: () => writeFile(join(physicsDir, '.completed'), ''),
  };
}

test('step14 dispatch inspects character portrait, validates coupling.json, renders overview, resumes and retries cleanly', async t => {
  const f = await fixture(t);
  assert.equal(toolDefinition('edit_head_coupling', fileURLToPath(new URL('../tools/', import.meta.url))).name, 'edit_head_coupling');
  const progress: string[] = [], sessions: (string | undefined)[] = [];
  const selection = { name: f.options.name, dir: f.options.dir, selection: { fromStep: headCouplingStep } };
  const recoveryOptions = { ...f.options, standalone: true, size: '1K' as const, krita: join(f.root, 'missing-krita') };
  const submitted = { headXYToZ: .42, curve: 1.35, headXToZ: 0, lagMs: 75, reason: '端庄沉稳气质，采用缓入曲线与克制歪头' };

  const deps = {
    environment: loadWorkflowEnvironment({}),
    prepareFFmpeg: async () => assert.fail('step14 does not need FFmpeg'),
    resolveInput: async () => assert.fail('step14 consumes no video input'),
    materialize: f.materialize,
    couplingAgents: {
      async run() { assert.fail('step14 uses a persisted step session'); },
      createSession(threadId?: string) {
        sessions.push(threadId);
        return {
          async run(task: AgentTask) {
            assert.equal(task.step, 'nine_axis_head_coupling');
            assert.deepEqual(task.tools?.map(tool => tool.name), ['edit_head_coupling']);
            const edit = task.tools![0];
            const inspected = await edit.execute({}, signal);
            assert.equal(inspected.contentItems.length, 2);
            assert.equal(inspected.contentItems[1].type, 'inputImage');
            const summary = JSON.parse(inspected.contentItems[0].text!);
            assert.equal(summary.angleLimits.z.max, 15);
            assert.equal(summary.physicsGroups.length, 1);

            await assert.rejects(() => edit.execute({ ...submitted, curve: 3 }, signal), /curve/);
            await assert.rejects(() => edit.execute({ ...submitted, scale: 1 }, signal), /crop|scale/);
            await assert.rejects(() => edit.execute({ headXYToZ: .5, curve: 1, headXToZ: 0, lagMs: 30 }, signal), /reason|preview/);

            const saved = await edit.execute(submitted, signal);
            assert.equal(saved.contentItems.length, 2);
            assert.equal(saved.contentItems[1].type, 'inputImage');
            const savedPayload = JSON.parse(saved.contentItems[0].text!);
            assert.equal(savedPayload.saved, true);
            assert.equal(savedPayload.preview.mode, 'overview');
            assert.equal(savedPayload.preview.frames.length, 8);
            assert.equal(savedPayload.preview.frames.filter((item: any) => item.kind === 'continuous').length, 4);
            assert.equal(savedPayload.preview.frames.filter((item: any) => item.kind === 'keyframe').length, 4);
            assert.ok(savedPayload.preview.frames.some((item: any) => Math.abs(item.lagDeg) > 0.1), 'overview continuous sweep should exhibit lagMs smoothing');

            const thread = 'coupling-' + sessions.length;
            if (sessions.length < 2) throw Object.assign(Error('simulated interruption'), { threadId: thread });
            return { text: '{"error":null}', images: [], threadId: thread, harness: 'codex' as const };
          },
          async close() {},
        };
      },
    },
  };

  const prompt = stepKnowledge('nine-axis', headCouplingStep).render('main', {}, { taskRoot: f.task }).trim();
  for (const path of [nineAxisArtifacts.headRollDeformers, nineAxisArtifacts.headPhysics, nineAxisArtifacts.headCoupling]) {
    assert.ok(prompt.includes(normalize(join(f.task, path))));
  }
  await runWorkflow({ ...selection, dryRun: true, progress: message => progress.push(message) }, deps);
  assert.equal(progress[0], '预览：' + prompt);
  assert.equal((await readStep(f.output)).status, 'absent');
  await assert.rejects(runWorkflow(selection, deps), new RegExp(headPhysicsStep));

  await f.markPhysicsDone();
  await sections['nine-axis'].checkRecovery(recoveryOptions, 'continue');
  await assert.rejects(runWorkflow(selection, deps), /simulated interruption/);
  assert.equal((await readStep(f.output)).status, 'running');
  assert.equal((await readStepSession(f.nine, headCouplingStep))?.threadId, 'coupling-1');

  await applyStepAction({ ...f.options, section: 'nine-axis', action: 'continue' });
  await runWorkflow(f.options, deps);
  assert.deepEqual(sessions, [undefined, 'coupling-1']);
  assert.equal((await readStep(f.output)).status, 'completed');
  assert.deepEqual(await readHeadCoupling(f.output), {
    version: 1,
    kind: 'head-coupling',
    secondaryCoupling: { headXYToZ: .42, curve: 1.35, headXToZ: 0, lagMs: 75 },
    reason: submitted.reason,
  });

  await applyStepAction({ ...f.options, step: headPhysicsStep, section: 'nine-axis', action: 'retry' });
  assert.equal((await readStep(f.output)).status, 'absent');
  await assert.rejects(readFile(headCouplingFile(f.output)), { code: 'ENOENT' });
});

test('edit_head_coupling previews custom X-Y trajectories and keyframes via Studio renderer without overwriting saved coupling.json', async t => {
  const f = await fixture(t);
  await mkdir(f.output, { recursive: true });
  const browser = await chromium.launch({ args: browserArgs });
  t.after(() => browser.close());
  const built = await f.materialize(f.rollDir, { doc: f.doc, textures: new Map() }, signal, 'studio');
  const tool = createEditHeadCouplingTool(f.task, f.output, f.physicsDir, f.doc, async () => built, browser);

  const initial = { headXYToZ: 0.7, curve: 0.9, headXToZ: 0.1, lagMs: 40, reason: '活泼元气初稿' };
  await tool.execute(initial, signal);

  // Preview custom X-Y swing trajectory with candidate override (does not overwrite coupling.json).
  const trajA = await tool.execute({
    headXYToZ: 0.9,
    lagMs: 90,
    preview: {
      trajectory: [
        { x: -24, y: 20, durationMs: 0, label: '左上' },
        { x: 24, y: -20, durationMs: 360, holdMs: 120, label: '右下' },
      ],
      sampleCount: 6,
      scale: 1,
    },
  }, signal);
  const payloadA = JSON.parse(trajA.contentItems[0].text!);
  assert.equal(payloadA.saved, false);
  assert.equal(payloadA.candidate.headXYToZ, 0.9);
  assert.equal(payloadA.candidate.curve, 0.9);
  assert.equal(payloadA.preview.mode, 'trajectory');
  assert.equal(payloadA.preview.frames.length, 6);
  assert.equal(payloadA.preview.frames[0].timeMs, 0);
  assert.ok(payloadA.preview.frames.at(-1).timeMs >= 460);
  assert.ok(payloadA.preview.frames.some((frame: any) => Math.abs(frame.lagDeg) > 0.5), 'custom trajectory should show lagMs smoothing');

  // Compare rendered sheet against zero coupling to confirm real visual deformation difference.
  const trajZero = await tool.execute({
    headXYToZ: 0,
    headXToZ: 0,
    preview: {
      trajectory: [
        { x: -24, y: 20, durationMs: 0, label: '左上' },
        { x: 24, y: -20, durationMs: 360, holdMs: 120, label: '右下' },
      ],
      sampleCount: 6,
      scale: 1,
    },
  }, signal);
  const imgA = trajA.contentItems[1];
  const imgZero = trajZero.contentItems[1];
  assert.equal(imgA.type, 'inputImage');
  assert.equal(imgZero.type, 'inputImage');
  assert.notEqual(imgA.imageUrl, imgZero.imageUrl);

  // Preview discrete keyframes using saved coupling.json.
  const keyframes = await tool.execute({
    preview: {
      frames: [
        { x: -27, y: 0, label: '纯左' },
        { x: 0, y: 0, label: '正面' },
        { x: 27, y: 22, label: '右上' },
      ],
      scale: 1,
    },
  }, signal);
  const kfPayload = JSON.parse(keyframes.contentItems[0].text!);
  assert.equal(kfPayload.saved, false);
  assert.equal(kfPayload.preview.mode, 'keyframes');
  assert.equal(kfPayload.preview.frames.length, 3);
  assert.ok(kfPayload.preview.frames[0].z < 0, 'positive headXToZ should induce negative Z when looking left');
  assert.equal(kfPayload.preview.frames[1].z, 0);
  assert.ok(kfPayload.preview.frames[2].z < 0, 'looking top-right induces negative Z');

  // Requested 8000ms trajectory (4 x 2000ms) is accepted without frame-quantization overshoot error.
  const fullBudget = await tool.execute({
    preview: {
      trajectory: [
        { x: -24, y: 20, durationMs: 2000 },
        { x: 24, y: -20, durationMs: 2000 },
        { x: -24, y: -20, durationMs: 2000 },
        { x: 0, y: 0, durationMs: 2000 },
      ],
      sampleCount: 4,
      scale: 1,
    },
  }, signal);
  assert.equal(JSON.parse(fullBudget.contentItems[0].text!).preview.frames.length, 4);

  // Single zero-duration waypoint still applies its requested pose instead of staying at neutral.
  const singleInstant = await tool.execute({
    preview: {
      trajectory: [{ x: 24, y: -20, durationMs: 0, holdMs: 0, label: '瞬移' }],
      sampleCount: 2,
      scale: 1,
    },
  }, signal);
  const instantPayload = JSON.parse(singleInstant.contentItems[0].text!);
  assert.equal(instantPayload.preview.frames.at(-1).x, 24);
  assert.equal(instantPayload.preview.frames.at(-1).y, -20);

  // Failed preview on submit must preserve the previously saved coupling.json.
  await assert.rejects(() => tool.execute({
    headXYToZ: 0.2, curve: 1.5, headXToZ: 0, lagMs: 90, reason: '不应覆写',
    preview: { mode: 'keyframes' },
  }, signal), /frames/);

  // Saved coupling.json must remain unchanged after preview-only or failed submit calls.
  assert.deepEqual(await readHeadCoupling(f.output), {
    version: 1,
    kind: 'head-coupling',
    secondaryCoupling: { headXYToZ: 0.7, curve: 0.9, headXToZ: 0.1, lagMs: 40 },
    reason: '活泼元气初稿',
  });
});
