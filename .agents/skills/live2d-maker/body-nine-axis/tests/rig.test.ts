import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { bodyKeyformAt, createBodyPointDeformer, evaluateBodyPoints, lattice, validateBodyNineAxis } from '../../shared/body-nine-axis-model.js';
import { BODY_Y_KEYS, MIN_BODY_JACOBIAN, bodyRigBindings, bodyRigPose, guessBodyRig, solveBodyY, type BodyRig } from '../../shared/body-nine-axis-rig.js';
import { kraLayers } from '../../shadow/delivery.ts';
import { kraInheritedAttachments } from '../kra-materials.ts';
import { readStepSession } from '../../shared/agents/step-session.ts';
import type { AgentTask } from '../../shared/agents/dispatcher.ts';
import type { FunctionTool } from '../../shared/codex/function-tools.ts';
import { bodyStepFiles } from '../../shared/body-nine-axis.ts';
import { readBodyProgress } from '../body-progress.ts';
import { createBodyRigTool, verifyBodyYDelivery } from '../rig-tool.ts';
import { runWorkflow } from '../run.ts';

const close = (a: ArrayLike<number>, b: ArrayLike<number>, tolerance = .001) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < tolerance, `${a[i]} ≈ ${b[i]}`);
};
const points = (coords: Float32Array) => Array.from({ length: coords.length / 2 }, (_, i) => [coords[2 * i], coords[2 * i + 1]]);
const makePart = (id: string, bbox: number[], partId = id) => {
  const [x, y, right, bottom] = bbox;
  const grid = { bbox, cols: 2, rows: 2 };
  return { ...grid, id, partId, level: 'body' as const, texture: 'layers/' + id + '.png', textureBounds: [x, y, right - x, bottom - y],
    interpolation: 'smooth' as const, keyforms: { '0': points(lattice(grid)) } };
};
const doc = () => validateBodyNineAxis({
  version: 2, kind: 'body-nine-axis', canvas: [200, 240], axis: 100,
  guides: { framing: 'full-body', bodyBounds: [48, 21, 152, 228], neckBounds: [92, 20, 108, 43], waistY: 110, axis: 100 },
  headMount: { nodeId: 'head_mount', pivot: [100, 29] },
  levels: [{ id: 'body', includes: ['body'] }], deformers: [],
  parts: [
    makePart('torso', [64, 35, 136, 112]),
    makePart('front_panel', [75, 55, 125, 94]),
    makePart('back_panel', [75, 55, 125, 94]),
    makePart('neck', [92, 20, 108, 43]),
    makePart('leg_left', [48, 109, 85, 228], 'legs/left'),
    makePart('leg_right', [115, 109, 152, 228], 'legs/right'),
    makePart('skirt', [57, 88, 143, 160]),
    { ...makePart('head_mount', [86, 14, 114, 43]), role: 'head_mount', material: 'transparent' },
  ],
});
const rig: BodyRig = {
  framing: 'full-body', pelvis: [100, 110], chest: [100, 66], neckBase: [100, 43], headPivot: [100, 29],
  legs: {
    left: { hip: [79, 110], knee: [59, 162], ankle: [69, 218], contact: [72, 227] },
    right: { hip: [121, 110], knee: [141, 162], ankle: [131, 218], contact: [128, 227] },
  },
  assignments: {
    front_panel: { region: 'upper_body', depth: 'front' },
    back_panel: { region: 'upper_body', depth: 'back' },
    skirt: { region: 'skirt' },
  },
};
const solveY = { down: { pelvisDrop: 8, upperPitch: 5, shoulderShift: 1 }, up: { pelvisDrop: -2, upperPitch: -3 } };

test('Body Y bakes both full-body endpoints and midpoints, preserves rest and other axes, and plants the mesh of both feet', () => {
  const source = doc();
  const torso = source.parts[0];
  const shift = (x: number, y: number) => torso.keyforms['0'].map(([px, py]) => [px + x, py + y]);
  torso.keyforms['10'] = shift(4, 0);
  torso.keyformsZ = { '10': shift(-3, 0) };
  torso.keyformsXZ = { '10,10': shift(2, 1) };
  torso.keyformsY = { '10': shift(0, -1) };
  torso.keyformsXY = { '10,10': shift(7, -1) };
  const oldLeg = source.parts.find(p => p.id === 'leg_left')!;
  oldLeg.keyforms['10'] = oldLeg.keyforms['0'].map(([x, y]) => [x + y * .025, y - 2]);
  const before = structuredClone(source);
  const result = solveBodyY(source, rig, solveY);
  assert.deepEqual(source, before);
  assert.deepEqual(solveBodyY(source, rig, solveY), result);
  const { doc: out, diagnostics, poses } = result;
  assert.deepEqual(out.parameters?.find(p => p.id === 'ParamBodyAngleY')?.keys, BODY_Y_KEYS);
  for (const part of out.parts) {
    assert.deepEqual(Object.keys(part.keyformsY!).map(Number).sort((a,b) => a-b), [-10, -5, 5, 10]);
    const base = source.parts.find(p => p.id === part.id)!;
    const original = createBodyPointDeformer(source)(base, lattice(part));
    close(evaluateBodyPoints(out, part), original);
  }
  for (const id of ['leg_left', 'leg_right', 'skirt']) assert.ok(out.parts.find(p => p.id === id)!.rows >= 8);
  const leg = out.parts.find(p => p.id === oldLeg.id)!;
  const samples = Float32Array.from([68, 116.5, 52, 140.8, 61.4, 163.2, 80.7, 211]);
  close(createBodyPointDeformer(out, 10)(leg, samples), createBodyPointDeformer(source, 10)(oldLeg, samples));
  for (const key of ['keyforms', 'keyformsZ', 'keyformsXZ'] as const) assert.deepEqual(out.parts[0][key], before.parts[0][key]);
  assert.equal(bodyKeyformAt(out.parts[0], 10, 10)[0] - bodyKeyformAt(out.parts[0], 0, 10)[0], 7);
  for (const direction of ['down', 'up'] as const) {
    assert.ok(diagnostics.y[direction]!.minJacobian >= MIN_BODY_JACOBIAN);
    assert.ok(diagnostics.y[direction]!.anchorErrorPx < .5);
    assert.ok(diagnostics.y[direction]!.legClearancePx! > 0);
  }
  for (const y of BODY_Y_KEYS) {
    const pose = bodyRigPose(rig, poses, diagnostics, y);
    const map = createBodyPointDeformer(out, 0, y);
    close(map(out.parts[3], Float32Array.from(rig.headPivot)), pose.headPivot);
    for (const side of ['left', 'right'] as const) {
      const rest = rig.legs![side], leg = pose.legs![side];
      assert.equal(leg.locked, true);
      close(leg.contact, rest.contact);
      close(map(out.parts.find(p => p.id === 'leg_' + side)!, Float32Array.from(rest.contact)), rest.contact, .5);
      const length = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
      close([length(leg.hip, leg.knee), length(leg.knee, leg.ankle)], [length(rest.hip, rest.knee), length(rest.knee, rest.ankle)]);
    }
  }
  const kneeAt = (y: number) => bodyRigPose(rig, poses, diagnostics, y).legs!.left.knee[0];
  assert.ok(Math.abs(kneeAt(-5) - (kneeAt(-10) + kneeAt(0)) / 2) > .05);
});

test('Body Y limits unreachable extent, supports single-foot lock, and uses rigid motion with depth on a cropped character', () => {
  const limited = solveBodyY(doc(), rig, { up: { pelvisDrop: -100 } });
  assert.equal(limited.diagnostics.y.up!.clamped, true);
  assert.equal(limited.diagnostics.y.up!.limitReason, 'foot-unreachable');
  assert.ok(limited.diagnostics.y.up!.factor > 0);
  const narrow = structuredClone(rig);
  narrow.legs!.left.knee[0] = 85;
  narrow.legs!.right.knee[0] = 115;
  const collision = solveBodyY(doc(), narrow, { down: { pelvisDrop: 22 } });
  assert.equal(collision.diagnostics.y.down!.limitReason, 'leg-clearance');
  assert.ok(collision.diagnostics.y.down!.factor > 0 && collision.diagnostics.y.down!.factor < 1);
  const half = solveBodyY(doc(), rig, { down: { pelvisDrop: 8, footLock: 'left' } });
  const frame = bodyRigPose(rig, half.poses, half.diagnostics, -10);
  assert.deepEqual(frame.legs!.left.contact, rig.legs!.left.contact);
  assert.equal(frame.legs!.right.locked, false);
  assert.ok(frame.legs!.right.contact[1] > rig.legs!.right.contact[1]);

  for (const framing of ['half-body', 'bust'] as const) {
    const cropped = { ...rig, framing, assignments: {
      front_panel: { region: 'upper_body', depth: 'front' }, back_panel: { region: 'upper_body', depth: 'back' },
      skirt: { region: 'skirt' },
    } } as const;
    const source = doc();
    const solved = solveBodyY(source, cropped, { down: { pelvisDrop: 8, upperPitch: 10 } });
    const { doc: baked, poses, diagnostics } = solved;
    assert.equal(poses.down!.footLock, 'none');
    assert.equal(diagnostics.y.down!.legClearancePx, null);
    assert.equal(bodyRigPose(cropped, poses, diagnostics, -10).legs, undefined);
    const apply = createBodyPointDeformer(baked, 0, -10);
    const sample = Float32Array.from([100, 75]);
    assert.ok(apply(baked.parts[1], sample)[1] < 83);
    assert.ok(apply(baked.parts[2], sample)[1] > 83);
    close(evaluateBodyPoints(baked, baked.parts[0], 0, -10),
      Float32Array.from(lattice(source.parts[0]), (n, i) => n + (i % 2 ? 8 : 0)));
  }
  const swapped = doc();
  for (const part of swapped.parts) {
    if (part.id === 'leg_left' || part.id === 'leg_right') part.partId = 'legs/' + (part.id === 'leg_left' ? 'right' : 'left');
  }
  const suggestion = guessBodyRig(swapped);
  assert.equal(suggestion.framing, 'full-body');
  assert.ok(suggestion.legs!.left.knee[0] > suggestion.legs!.left.hip[0]);
  assert.ok(suggestion.legs!.right.knee[0] < suggestion.legs!.right.hip[0]);
});

async function taskFixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'body-y-step-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const section = join(root, 'demo', 'body-nine-axis'), upstream = join(section, 'step01_preparation');
  const step = join(section, 'step02_body-y');
  await mkdir(upstream, { recursive: true });
  for (const file of bodyStepFiles.step01_preparation) {
    await writeFile(join(upstream, file), JSON.stringify(file === 'deformers.json' ? doc() : {}));
  }
  return { root, section, step, upstream };
}

async function invoke(tool: FunctionTool, args: object, signal: AbortSignal) {
  const item = (await tool.execute(args, signal)).contentItems[0];
  assert.equal(item.type, 'inputText');
  return JSON.parse(item.text);
}

test('solve_body_rig inspects without writing, persists calibration, rejects stale revisions and verifies consistent artifacts', async t => {
  const { step, upstream } = await taskFixture(t);
  const tool = createBodyRigTool(step, upstream, { bindKra: false });
  const read = await invoke(tool, {}, t.signal);
  assert.equal(read.suggested, true);
  assert.equal(read.parts.find((part: { id: string }) => part.id === 'leg_left').assignment.region, 'leg_left');
  assert.deepEqual(read.unassigned, ['front_panel', 'back_panel', 'skirt']);
  await assert.rejects(() => invoke(tool, { rig: read.rig, solveY, revision: read.revision }, t.signal), /尚未指定身体归属.*skirt/);
  await assert.rejects(access(step), { code: 'ENOENT' });
  const calibration = await invoke(tool, { rig, revision: read.revision }, t.signal);
  await assert.rejects(() => invoke(tool, { solveY, revision: read.revision }, t.signal), /revision/);
  await invoke(tool, { solveY: { down: solveY.down }, revision: calibration.revision }, t.signal);
  await assert.rejects(() => verifyBodyYDelivery(step), /交付/);
  const update = await invoke(tool, {}, t.signal);
  const saved = await invoke(tool, { solveY: { up: solveY.up }, revision: update.revision }, t.signal);
  assert.ok(saved.diagnostics.y.down && saved.diagnostics.y.up);
  assert.equal((await invoke(tool, {}, t.signal)).revision, saved.revision);
  await verifyBodyYDelivery(step);
  await assert.rejects(access(join(step, 'body.json')), { code: 'ENOENT' });
  await writeFile(join(step, 'deformers.json'), JSON.stringify(doc()) + '\n');
  await assert.rejects(() => verifyBodyYDelivery(step), /一起保存/);
});

test('Step02 requires preparation, dry-runs without writes, and resumes the persisted agent session after an invalid delivery', async t => {
  const { root, section, step, upstream } = await taskFixture(t);
  const options = { name: 'demo', dir: root, step: 'step02_body-y' };
  await assert.rejects(() => runWorkflow({ ...options, dryRun: true }), /前置步骤 step01_preparation/);
  await writeFile(join(upstream, '.completed'), '');
  const dry = await runWorkflow({ ...options, dryRun: true });
  assert.match(dry, /\[dry-run\].*step02_body-y/);
  assert.match(dry, /solve_body_rig/);
  await assert.rejects(access(step), { code: 'ENOENT' });

  const sessions: (string | null | undefined)[] = [];
  let allowDelivery = false;
  const agents = {
    async run() { throw Error('use persistent session'); },
    createSession(thread?: string | null) {
      sessions.push(thread);
      return {
        async run(task: AgentTask) {
          assert.deepEqual(task.tools?.map(tool => tool.name), ['view_bitmap', 'solve_body_rig', 'view_body_nine_axis']);
          if (allowDelivery) {
            const solver = task.tools![1];
            const input = await invoke(solver, {}, t.signal);
            await invoke(solver, { revision: input.revision, rig, solveY }, t.signal);
          }
          return { text: '{"error":null}', images: [], threadId: 'body-y-session' };
        },
        async close() {},
      };
    },
  };
  await assert.rejects(() => runWorkflow(options, { agents }));
  await access(join(step, '.running'));
  await assert.rejects(access(join(step, '.completed')), { code: 'ENOENT' });
  assert.equal((await readBodyProgress(step))?.next, 'body_y');
  assert.equal((await readStepSession(section, options.step))?.threadId, 'body-y-session');
  allowDelivery = true;
  await runWorkflow(options, { agents });
  await access(join(step, '.completed'));
  assert.deepEqual((await readBodyProgress(step))?.completed, ['body_y']);
  assert.equal((await readBodyProgress(step))?.next, 'done');
  assert.deepEqual(sessions, [undefined, 'body-y-session']);
  await runWorkflow(options, { agents });
  assert.equal(sessions.length, 2);
  assert.equal(JSON.parse(await readFile(join(step, 'rig.json'), 'utf8')).version, 1);
});

test('bindings never guess free-named layers by keywords, inherit KRA alpha-inherit dual-leg bases, and lock dual-leg pixels to each leg IK', () => {
  const source = doc();
  source.parts.push({
    ...makePart('底色校正｜裙下大腿残影', [52, 150, 148, 180], 'character:底色校正｜裙下大腿残影'),
    uuid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  source.parts.find(p => p.id === 'leg_left')!.uuid = '11111111-1111-4111-8111-111111111111';
  source.parts.find(p => p.id === 'leg_right')!.uuid = '22222222-2222-4222-8222-222222222222';
  // Without KRA inheritance or explicit assignment, free-named layers stay unassigned (never guessed as skirt).
  const withoutKra = bodyRigBindings(source, rig);
  assert.equal(withoutKra['底色校正｜裙下大腿残影'], null);
  assert.throws(() => solveBodyY(source, rig, solveY), /尚未指定身体归属.*底色校正｜裙下大腿残影/);

  // With KRA group alpha-inheritance over both legs, it deterministically binds to 'legs' regardless of layer name.
  const xml = `<DOC><IMAGE width="200" height="240"><layers>
    <layer name="grp" uuid="{00000000-0000-4000-8000-000000000001}" nodetype="grouplayer" visible="1"><layers>
      <layer name="under_skirt_leg_fix" uuid="{aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa}" nodetype="paintlayer" visible="1" colorspacename="RGBA" channelflags="1110" compositeop="add"/>
      <layer name="base" uuid="{00000000-0000-4000-8000-000000000002}" nodetype="grouplayer" visible="1"><layers>
        <layer name="leg_right" uuid="{22222222-2222-4222-8222-222222222222}" nodetype="paintlayer" visible="1"/>
        <layer name="leg_left" uuid="{11111111-1111-4111-8111-111111111111}" nodetype="paintlayer" visible="1"/>
      </layers></layer>
    </layers></layer>
  </layers></IMAGE></DOC>`;
  const attachments = kraInheritedAttachments(kraLayers(xml), source);
  assert.deepEqual(attachments['底色校正｜裙下大腿残影']?.sort(), ['leg_left', 'leg_right']);
  const withKra = bodyRigBindings(source, rig, { attachments });
  assert.deepEqual(withKra['底色校正｜裙下大腿残影'], { region: 'legs', depth: 'mid' });

  const solved = solveBodyY(source, rig, solveY, { attachments });
  const fixPart = solved.doc.parts.find(p => p.id === '底色校正｜裙下大腿残影')!;
  const leftLeg = solved.doc.parts.find(p => p.id === 'leg_left')!;
  const rightLeg = solved.doc.parts.find(p => p.id === 'leg_right')!;
  assert.ok(fixPart.cols >= 8 && fixPart.rows >= 8);
  const deform = createBodyPointDeformer(solved.doc, 0, -10);
  // Points on either leg deform identically to that leg's own IK mesh.
  close(deform(fixPart, Float32Array.from([64, 165])), deform(leftLeg, Float32Array.from([64, 165])), 0.25);
  close(deform(fixPart, Float32Array.from([136, 165])), deform(rightLeg, Float32Array.from([136, 165])), 0.25);
});
