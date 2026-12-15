import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import sharp from 'sharp';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { Bbox, StepSnapshot } from '../../shared/deformer/types.js';
import { facialBindingsForStage, seedFacialRig } from '../../shared/facial-rig.ts';
import { createEditFormTool } from '../../shared/tools/edit_form/index.ts';
import { readRig, type RigToolContext } from '../../shared/tools/rig-context.ts';
import { outerSpur, retractSpur, smileCorrection } from '../eye-shape.ts';
import { rigGeometry } from '../../shared/deformer/mutate.js';
import { facialEditScope } from '../scope.ts';
import { verifyFacialRig } from '../verify.ts';
import { checkEyeContact, facialMeasurements, highlightDiagnostics } from '../visual-review.ts';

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

test('brow review flags weak or reversed inner travel and accepts a readable angle change', async t => {
  for (const distance of [2, -5, 5]) {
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
