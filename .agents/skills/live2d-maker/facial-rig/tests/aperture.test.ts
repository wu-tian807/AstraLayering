import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { Bbox, NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { facialBindingsForStage, seedFacialRig } from '../../shared/facial-rig.ts';
import { createEditFormTool } from '../../shared/tools/edit_form/index.ts';
import { readRig, type RigToolContext } from '../../shared/tools/rig-context.ts';
import { createFitFacialApertureTool } from '../aperture.ts';
import { outerSpur, retractSpur, smileCorrection } from '../eye-shape.ts';
import { rigGeometry, resolveGroup } from '../../shared/deformer/mutate.js';
import { facialEditScope } from '../scope.ts';
import { verifyFacialRig } from '../verify.ts';
import { checkEyeContact, createFacialReview, facialMeasurements, highlightDiagnostics, rejectContactRegression } from '../visual-review.ts';

const signal = new AbortController().signal;

async function fixture(t: TestContext) {
  const taskRoot = await mkdtemp(join(tmpdir(), 'facial-aperture-'));
  t.after(() => rm(taskRoot, { recursive: true, force: true }));
  const stepDir = 'facial-rig/step02_eyes';
  const layers: Record<string, { name: string; color: string; bbox: Bbox }> = {
    brow: { name: 'eyebrow_left', color: '#141219', bbox: [90, 20, 140, 26] },
    eye: { name: 'eyeWhite', color: '#fff', bbox: [20, 42, 72, 62] },
    lid: { name: 'upper_eyelid', color: '#141219', bbox: [20, 36, 72, 43] },
    iris: { name: 'iris', color: '#8e1220', bbox: [35, 41, 57, 62] },
    glint: { name: 'highlight_1', color: '#fff', bbox: [39, 44, 43, 48] },
    other_eye: { name: 'sclera', color: '#fff', bbox: [92, 42, 144, 62] },
    other_lid: { name: 'upper_eyelid', color: '#141219', bbox: [92, 36, 144, 43] },
  };
  const layerXML = Object.entries(layers).map(([id, layer]) => `<layer uuid="{${id}}" name="${layer.name}" nodetype="paintlayer"/>`).join('');
  const xml = `<DOC><IMAGE width="165" height="100"><layers>${layerXML}</layers></IMAGE></DOC>`;
  await mkdir(join(taskRoot, stepDir), { recursive: true });
  await writeFile(join(taskRoot, stepDir, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml) }));
  const context: RigToolContext = { taskRoot, stepDir, async exporter(_document, cache, entries) {
    return Promise.all(entries.map(async ({ uuid }) => {
      const { color, bbox } = layers[uuid];
      const [left, top, right, bottom] = bbox;
      const file = join(cache, `${uuid}.png`);
      await sharp({ create: { width: right - left, height: bottom - top, channels: 4, background: color } }).png().toFile(file);
      return { uuid, bbox, file };
    }));
  } };
  const rig = await readRig(context);
  const base: StepSnapshot = seedFacialRig(rig.snapshot);
  await saveStepSnapshot(taskRoot, stepDir, base);
  const plans = facialBindingsForStage('eyes').filter(plan => plan.id === 'eye-l-open');
  const ids = new Set(['eye', 'lid', 'iris', 'glint']);
  return { plans, ids, context: { ...context, upstream: base, ...facialEditScope(base, plans, ids) } };
}

test('brow review flags weak or reversed inner travel and accepts a readable angle change', async t => {  for (const distance of [2, -5, 5]) {
    const { context } = await fixture(t);
    const rig = await readRig(context);
    const plans = facialBindingsForStage('brows').filter(plan => plan.id === 'brow-l-angle');
    const ids = new Set(['brow']);
    const scope = { ...context, ...facialEditScope(rig.snapshot, plans, ids) };
    const editor = createEditFormTool(scope);
    const result = await editor.execute({ revision: rig.revision, source: plans[0].source,
      poses: plans[0].poses.map((pose, i) => ({ pose, operations: [
        { op: 'transform', targetId: 'brow', translate: [0, i ? -distance : distance] },
      ] })),
    }, signal);
    assert.ok(result.success);
    const issues = await facialMeasurements(await readRig(scope), plans, ids);
    assert.deepEqual(issues.map(issue => issue.code), distance === 5 ? [] : ['BROW_INNER_TRAVEL']);
  }
});

test('one aperture fit creates neutral-preserving blink forms and validates contact and clipping', async t => {
  const { context, ids, plans } = await fixture(t);
  const tool = createFitFacialApertureTool(context, 'eye-l-open', ids, async () => ({ success: true, contentItems: [] }));
  const fit = await tool.execute({}, signal);
  assert.ok(fit.success);
  const rig = await readRig(context);
  assert.deepEqual(rig.snapshot.parameters.bindings.find(binding => binding.id === 'eye-l-open')!.axes[0].keys, [0, 0.06, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(rig.snapshot.deformers.layerOverrides?.iris?.clip, { by: ['eye'] });
  assert.deepEqual(rig.snapshot.deformers.layerOverrides?.glint?.clip, { by: ['eye'] });
  const half = rigGeometry(rig.snapshot, { ParamEyeLOpen: 0.5 });
  assert.ok(half.point('glint', [41, 46])[1] > 48);
  assert.deepEqual(half.point('iris', [46, 52]), [46, 52]);
  assert.deepEqual(rigGeometry(rig.snapshot, {}).point('glint', [41, 46]), [41, 46]);
  assert.equal(rig.snapshot.deformers.layerOverrides?.other_eye, undefined);
  assert.deepEqual(verifyFacialRig(rig.snapshot, 'eyes', plans).diagnostics, []);
  assert.deepEqual(await checkEyeContact(rig, plans[0], ids), []);
  await assert.rejects(() => tool.execute({}, signal), /已有关键形/);

  const editor = createEditFormTool({ ...context, reviewEdit: (current, next) => rejectContactRegression(current, next, plans, ids) });
  const binding = rig.snapshot.parameters.bindings.find(entry => entry.id === 'eye-l-open')!;
  await assert.rejects(() => editor.execute({ revision: rig.revision, source: binding.source,
    pose: binding.keyforms['2'], operations: [{ op: 'transform', targetId: 'lid', translate: [0, -15] }],
  }, signal), /睫毛与开口间留出/);
  await assert.rejects(() => editor.execute({ revision: rig.revision, source: binding.source,
    pose: binding.keyforms['2'], operations: [{ op: 'transform', targetId: 'lid', translate: [0, 15] }],
  }, signal), /开口向睫毛上方漏出/);
  assert.equal((await readRig(context)).revision, rig.revision);
});

test('manual blink interpolation fills only the current side and preserves authored poses on repeat', async t => {
  const { context, plans } = await fixture(t);
  const ids = new Set(['lid']);
  const tool = createFitFacialApertureTool(context, 'eye-l-open', ids, async () => ({ success: true, contentItems: [] }));
  const initial = await readRig(context);
  const interpolate = (revision: string) => tool.execute({ revision, blinkSource: 'poses' }, signal);
  await assert.rejects(interpolate(initial.revision), /闭眼形/);
  const edit = createEditFormTool(context);
  const source = plans[0].source;
  const move = (revision: string, pose: string, dy: number) => edit.execute({ revision, source, pose,
    operations: [{ op: 'transform', targetId: 'lid', translate: [0, dy] }] }, signal);
  await move(initial.revision, 'eye-l-closed', 12);
  const closed = await readRig(context);
  await assert.rejects(interpolate(initial.revision), /Stale rig revision/);
  await assert.rejects(tool.execute({ blinkSource: 'poses' }, signal), /revision/);
  const result = await interpolate(closed.revision);
  const item = result.contentItems[0];
  assert.equal(item.type, 'inputText');
  const { poses, revision } = JSON.parse(item.text);
  const middle = await readRig(context);
  assert.equal(middle.revision, revision);
  assert.deepEqual(middle.snapshot.parameters.bindings.find(b => b.id === 'eye-l-open')!.axes[0].keys,
    [0, 0.06, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(middle.snapshot.deformers, closed.snapshot.deformers);
  assert.deepEqual(middle.snapshot.forms.get('facial-eye-right'), closed.snapshot.forms.get('facial-eye-right'));
  assert.deepEqual(middle.snapshot.parameters.bindings.filter(b => b.id !== 'eye-l-open'),
    closed.snapshot.parameters.bindings.filter(b => b.id !== 'eye-l-open'));
  for (const open of [0, 0.06, 0.25, 0.5, 0.75, 1]) {
    const point = (snapshot: StepSnapshot) => rigGeometry(snapshot, { ParamEyeLOpen: open }).point('lid', [46, 39]);
    assert.ok(Math.abs(point(middle.snapshot)[1] - point(closed.snapshot)[1]) < 1e-5);
  }
  await move(revision, poses['0.5'], 1);
  const refined = await readRig(context);
  await interpolate(refined.revision);
  assert.equal((await readRig(context)).revision, refined.revision);
  const gaze = createFitFacialApertureTool(context, 'gaze', ids, async () => ({ success: true, contentItems: [] }));
  await assert.rejects(gaze.execute({ blinkSource: 'poses', revision: refined.revision }, signal), /开合轮次/);
});

test('highlight checks normalize each eye and detect early loss, asymmetric travel and leaks', () => {
  assert.deepEqual(highlightDiagnostics([[182,105],[186,95],[139,69],[127,73],[0,0]]), []);
  const issues = highlightDiagnostics([[180,100],[16,0],[140,30],[0,0],[5,0]]);
  assert.deepEqual(issues.map(i => i.code), ['HIGHLIGHT_LEAK','HIGHLIGHT_EARLY_LOSS','HIGHLIGHT_ASYMMETRY','HIGHLIGHT_EARLY_LOSS']);
  assert.equal(issues.at(-1)?.severity, 'warning');
});

test('only a pronounced outer spur retracts, mirrored across eyes, without moving its root', () => {
  for (const left of [true, false]) {
    const direction = left ? 1 : -1;
    const edge = (tail: boolean) => {
      const samples = Array.from({length: 101}, (_, x) => ({
        x, upper: 10, lower: tail && direction * (x - 50) > 40 ? 45 : 15,
      }));
      return { samples, at: (x: number) => samples[Math.round(x)] };
    };
    const white = edge(false), lash = edge(true);
    assert.equal(outerSpur(white, lash, !left), undefined);
    assert.equal(outerSpur(white, white, left), undefined);
    const spur = outerSpur(white, lash, left)!;
    const x = spur.tip.x;
    assert.deepEqual(retractSpur(spur, x, 45, 1), [x, 45]);
    assert.deepEqual(retractSpur(spur, x, spur.root, 0), [x, spur.root]);
    assert.deepEqual(retractSpur(spur, 50, 45, 0), [50, 45]);
    const [tx, ty] = retractSpur(spur, x, 45, 0);
    assert.ok((tx - x) * direction > 0 && ty > spur.root && ty < retractSpur(spur, x, 45, 0.25)[1]);
    const heights = [0, 0.25, 0.5, 0.75].map(open => retractSpur(spur, x, 45, open)[1]);
    assert.ok(heights.every((h, i) => !i || h > heights[i - 1]));
    assert.ok(Math.abs(retractSpur(spur, x, 45, 0.375)[1] - (ty + 45) / 2) < 1e-6);
    assert.ok(retractSpur(spur, x, 45, 0.01)[1] - ty < (45 - ty) * 0.001);
  }
});

test('smile tool adds a visible arch on both sides and preserves inherited blink poses', async t => {
  const { context, ids } = await fixture(t);
  const preview = async () => ({ success: true, contentItems: [] });
  await createFitFacialApertureTool(context, 'eye-l-open', ids, preview).execute({}, signal);
  const before = await readRig(context);
  const sides = new Map([['left', ids], ['right', new Set(['other_eye', 'other_lid'])]]);
  const layers = new Set([...ids, ...sides.get('right')!]);
  const plans = facialBindingsForStage('smile');
  const smile = { ...context, upstream: before.snapshot, ...facialEditScope(before.snapshot, plans, layers, layers) };
  assert.equal((await facialMeasurements(before, plans, layers)).length, 2);
  const tool = createFitFacialApertureTool(smile, 'smile', layers, preview, sides);
  await tool.execute({}, signal);
  const after = await readRig(smile);
  assert.deepEqual(await facialMeasurements(after, plans, layers), []);
  const openSmile = rigGeometry(after.snapshot, { ParamEyeLOpen: 1, ParamEyeLSmile: 1 });
  assert.ok(openSmile.point('eye', [46, 42])[1] > 42);
  assert.ok(openSmile.point('eye', [46, 62])[1] < 62);
  assert.ok(Math.abs(openSmile.point('eye', [46, 52])[1] - 52) < 0.8);
  assert.deepEqual(openSmile.point('iris', [46, 51]), rigGeometry(before.snapshot, {}).point('iris', [46, 51]));
  const drifted = structuredClone(after.snapshot);
  for (const p of drifted.forms.get('facial-eye-left')!.poses['eye-l-smile'].eye.points!) {
    assert.ok(Array.isArray(p));
    p[1] -= 5;
  }
  const drift = await facialMeasurements({ ...after, snapshot: drifted }, plans, layers);
  assert.deepEqual(drift.filter(d => d.code === 'SMILE_GAZE_DRIFT').map(d => d.objectId), ['iris']);
  const correction = smileCorrection(true);
  const closedSmile = rigGeometry(after.snapshot, { ParamEyeLOpen: 0, ParamEyeLSmile: 1 });
  const line = Array.from({ length: 13 }, (_, i) => closedSmile.point('lid', [28 + i * 3, 39])[1]);
  for (let i = 1; i < line.length - 1; i++) {
    const bend = line[i - 1] - 2 * line[i] + line[i + 1];
    assert.ok(bend > 0 && bend < 0.5, 'closed smile should curve smoothly without a peak or a reversal');
  }
  const without = structuredClone(after.snapshot);
  without.parameters.bindings = without.parameters.bindings.filter(b => b.id !== correction.id);
  for (const open of [0, 0.06, 0.25, 0.5, 0.75, 1]) {
    for (const strength of [0, 1]) {
      const params = { ParamEyeLOpen: open, ParamEyeLSmile: strength };
      const measure = (snap: StepSnapshot) => rigGeometry(snap, params).point('lid', [46, 39])[1];
      const delta = measure(after.snapshot) - measure(without);
      if (!strength || open === 1) assert.ok(Math.abs(delta) < 1e-6);
      else if (!open) assert.ok(delta < 0);
    }
  }
  for (const x of [36, 46, 56]) {
    let previous = -Infinity;
    for (let i = 20; i >= 0; i--) {
      const g = rigGeometry(after.snapshot, { ParamEyeLOpen: i / 20, ParamEyeLSmile: 1 });
      const y = g.point('lid', [x, 39])[1];
      assert.ok(y >= previous - 1e-6, 'upper lash must not reverse during a smiling blink');
      previous = y;
    }
  }
  const invalid = structuredClone(after.snapshot);
  invalid.parameters.bindings.find(b => b.id === correction.id)!.axes[0].keys[1] = 0.1;
  assert.throws(() => smile.assertEdit(invalid), /修正轴/);
  const weak = structuredClone(after.snapshot);
  const form = weak.forms.get(correction.source)!.poses[correction.id].lid;
  for (const p of form.points!) {
    assert.ok(Array.isArray(p));
    p[1] += 12 * (1 - ((p[0] - 46) / 26) ** 2);
  }
  assert.ok((await facialMeasurements({ ...after, snapshot: weak }, plans, layers)).some(d => d.code === 'SMILE_ARCH_WEAK'));
  const folded = structuredClone(after.snapshot);
  folded.forms.get(correction.source)!.poses[correction.id].lid.points![0] = [80, 36];
  assert.ok((await facialMeasurements({ ...after, snapshot: folded }, plans, layers)).some(d => d.code === 'SMILE_LASH_FOLD'));
  assert.deepEqual(after.snapshot.forms.get('facial-eye-left')!.poses['eye-l-closed'],
    before.snapshot.forms.get('facial-eye-left')!.poses['eye-l-closed']);
  await assert.rejects(tool.execute({}, signal), /已有笑眼/);

  const partial = structuredClone(after.snapshot);
  for (const plan of plans) partial.forms.get(plan.source)!.poses[plan.poses[0]] = {};
  await saveStepSnapshot(context.taskRoot, context.stepDir, partial);
  const revision = (await readRig(smile)).revision;
  await assert.rejects(tool.execute({}, signal), /已有笑眼/);
  assert.equal((await readRig(smile)).revision, revision);
  const review = createFacialReview(smile, plans, layers, 'initial');
  assert.ok((await review.review(signal)).savedPath);
});

test('visual gate rejects a translating lash gap and a wide closed opening that pass the displacement check', async t => {
  const { context, ids, plans } = await fixture(t);
  const tool = createEditFormTool(context);
  await tool.execute({ revision: (await readRig(context)).revision, source: plans[0].source, pose: plans[0].poses[0], operations: [
    { op: 'transform', targetId: 'lid', translate: [0, -8] },
  ] }, signal);
  const rig = await readRig(context);
  assert.deepEqual(verifyFacialRig(rig.snapshot, 'eyes', plans).diagnostics, []);
  const problems = await checkEyeContact(rig, plans[0], ids);
  assert.ok(problems.some(item => item.code === 'BLINK_LASH_GAP'));
  assert.ok(problems.some(item => item.code === 'BLINK_CLOSED_RESIDUAL'));
});

test('mouth fit requires revision when only a mouth-tongue draft exists', async t => {
  const taskRoot = await mkdtemp(join(tmpdir(), 'facial-mouth-guard-'));
  t.after(() => rm(taskRoot, { recursive: true, force: true }));
  const stepDir = 'facial-rig/step06_mouth';
  const layers: Record<string, { name: string; color: string; bbox: Bbox }> = {
    'mouth-in': { name: 'mouth_interior', color: '#3a1418', bbox: [20, 30, 80, 60] },
    'lip-u': { name: 'upper_lip', color: '#7a2634', bbox: [20, 26, 80, 36] },
    'lip-l': { name: 'lower_lip', color: '#7a2634', bbox: [20, 52, 80, 64] },
    'tongue-src': { name: 'face/mouth/tongue', color: '#d06672', bbox: [32, 36, 68, 54] },
    'tongue-outer': { name: 'face/mouth/tongue_outer', color: '#d06672', bbox: [32, 56, 68, 74] },
  };
  const layerXML = Object.entries(layers).map(([id, layer]) =>
    `<layer uuid="{${id}}" name="${layer.name}" nodetype="paintlayer"/>`).join('');
  const xml = `<DOC><IMAGE width="100" height="80"><layers>${layerXML}</layers></IMAGE></DOC>`;
  await mkdir(join(taskRoot, stepDir), { recursive: true });
  await writeFile(join(taskRoot, stepDir, 'character.kra'), zipSync({ 'maindoc.xml': strToU8(xml) }));
  const context: RigToolContext = { taskRoot, stepDir, async exporter(_document, cache, entries) {
    return Promise.all(entries.map(async ({ uuid }) => {
      const { color, bbox } = layers[uuid];
      const [left, top, right, bottom] = bbox;
      const file = join(cache, `${uuid}.png`);
      await sharp({ create: { width: right - left, height: bottom - top, channels: 4, background: color } }).png().toFile(file);
      return { uuid, bbox, file };
    }));
  } };
  const rig = await readRig(context);
  const base: StepSnapshot = seedFacialRig(rig.snapshot);
  const plan = facialBindingsForStage('mouth').find(item => item.id === 'mouth-tongue')!;
  const binding = base.parameters.bindings.find(item => item.id === plan.id)!;
  const slot = Object.entries(binding.keyforms).find(([, pose]) => pose !== 'rest')![0];
  const pose = binding.keyforms[slot];
  const group = resolveGroup(base.forms, binding.source);
  const box = layers['tongue-src'].bbox;
  const lattice: NodePoseForm = { cols: 1, rows: 1, points: [[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]] };
  base.forms.set(binding.source, { ...group, poses: {
    ...group.poses,
    [pose]: {
      'tongue-src': { ...lattice, visible: false, opacity: 0 },
      'tongue-outer': { ...lattice, visible: true, opacity: 1 },
    },
  } });
  await saveStepSnapshot(taskRoot, stepDir, base);
  const scope = { ...context, upstream: base, ...facialEditScope(base, [plan], new Set(['tongue-src', 'tongue-outer'])) };
  const tool = createFitFacialApertureTool(scope, 'mouth-shape', new Set(Object.keys(layers)),
    async () => ({ success: true, contentItems: [] }));
  const before = (await readRig(context)).revision;
  await assert.rejects(tool.execute({}, signal), /mouth-tongue|revision|已有关键形/);
  assert.equal((await readRig(context)).revision, before);
});
