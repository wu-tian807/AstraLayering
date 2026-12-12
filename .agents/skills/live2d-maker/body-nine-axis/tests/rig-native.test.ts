import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { BODY_Y_KEYS, MIN_BODY_JACOBIAN, bodyRigBindings, type BodyRig, type BodyRigDiagnostics } from '../solver/index.js';
import { createBodyPointDeformer, evaluateHeadMountPose } from '../../shared/body-nine-axis-model.js';
import { SectionKrita } from '../../shared/krita/section-krita.ts';
import { BodyKraMaterials, nativeMaterialExport } from '../kra-materials.ts';
import { resolveBodyInput } from '../materials.ts';
import { prepareBodyNeutral } from '../preparation.ts';
import { createBodyRigTool, readBodyDraft } from '../rig-tool.ts';
import { createBodyYTool, verifyBodyYDelivery } from '../y-tool.ts';
import { createBodyViewTool } from '../view-tool.ts';

const demos = fileURLToPath(new URL('../../../../../demos/', import.meta.url));
const inputs = [
  'nine-axis/step09_head-accessories/character-nine-axis.kra',
  'nine-axis/step12_head-roll/.completed',
  'nine-axis/step12_head-roll/deformers.json',
  'shadow/step01_mask/shadows.json',
  'part-layering/groups.json',
  'clothing-part-layering/groups.json',
];

test('native Body Y solves and renders the saved Pink Doll and Tanuki Girl KRA files',
  { skip: !process.env.ASTRA_TEST_KRITA, timeout: 240_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'body-y-demos-'));
    const krita = new SectionKrita({
      section: root, krita: process.env.ASTRA_TEST_KRITA!,
      env: { ...process.env, krita_max_instances: '1' },
      slotsDirectory: join(tmpdir(), 'astra-test-krita-slots'),
    });
    t.after(async () => { await krita.release(); await rm(root, { recursive: true, force: true }); });

    for (const name of ['pink-doll', 'tanuki-girl']) {
      if (!inputs.every(path => existsSync(join(demos, name, path)))) continue;
      await t.test(name, async t => {
      const task = join(root, name);
      const upstream = join(task, 'body-nine-axis', 'step01_preparation');
      const step = join(task, 'body-nine-axis', 'step02_body-y');
      for (const path of inputs) {
        const dst = join(task, path.replace('step12_head-roll/', 'step08_head-roll/'));
        await mkdir(dirname(dst), { recursive: true });
        await cp(join(demos, name, path), dst);
      }
      const source = await resolveBodyInput(task);
      assert.ok(source.upstreamHeadModel);
      const neutral = await prepareBodyNeutral(upstream, source, krita, undefined, t.signal, task);
      const rigTool = createBodyRigTool(step, upstream, { taskRoot: task });
      const yTool = createBodyYTool(step, upstream, { taskRoot: task });
      const execute = async (tool: { execute: Function }, args: object) => {
        const item = (await tool.execute(args, t.signal)).contentItems[0];
        assert.equal(item.type, 'inputText');
        return JSON.parse(item.text) as { revision: string; rig: BodyRig; diagnostics: BodyRigDiagnostics; unassigned: string[]; parts: { id: string; assignment: { region: string } | null }[] };
      };
      const initial = await execute(rigTool, {});
      if (name === 'pink-doll') {
        assert.equal(initial.parts.find(p => p.id === '底色校正｜裙下大腿残影')?.assignment?.region, 'legs');
      }
      const assignments: BodyRig['assignments'] = Object.fromEntries(initial.unassigned.map(id => [
        id,
        id.startsWith('skirt_') ? { region: 'skirt' as const }
          : id === 'waistband' || id === 'tail' ? { region: 'pelvis' as const }
          : { region: 'upper_body' as const },
      ]));
      const span = initial.rig.pelvis[1] - initial.rig.neckBase[1];
      await execute(rigTool, { revision: initial.revision, rig: { ...initial.rig, assignments } });
      const yInit = await execute(yTool, {});
      const solved = await execute(yTool, {
        revision: yInit.revision,
        solveY: {
          down: { pelvisDrop: span * .035, upperPitch: 2 },
          up: { pelvisDrop: -span * .012, upperPitch: -1 },
          kneeInward: { kneeInwardPx: Math.round(span * .045) },
        },
      });
      await verifyBodyYDelivery(step);
      const doc = await readBodyDraft(step, upstream);
      assert.deepEqual(doc.parts.map(p => p.uuid), neutral.doc.parts.map(p => p.uuid));
      for (const side of ['down', 'up'] as const) {
        const d = solved.diagnostics.y[side]!;
        assert.ok(d.minJacobian >= MIN_BODY_JACOBIAN);
        assert.ok(d.anchorErrorPx < .5);
        assert.ok(d.legClearancePx !== null && d.legClearancePx > 0);
      }
      const { rig } = solved;
      assert.equal(rig.framing, 'full-body');
      assert.ok(rig.legs);
      t.diagnostic(JSON.stringify({ framing: rig.framing, diagnostics: solved.diagnostics }));
      const bindings = bodyRigBindings(doc, rig);
      for (const [side, leg] of Object.entries(rig.legs)) {
        const footParts = doc.parts.filter(p => bindings[p.id]?.region === 'leg_' + side && !p.shadow && p.keyformsY && p.rows >= 8 &&
          p.bbox[0] <= leg.contact[0] && p.bbox[2] >= leg.contact[0] && p.bbox[1] <= leg.contact[1] && p.bbox[3] >= leg.contact[1]);
        assert.ok(footParts.length, `${side} contact intersects a subdivided mesh`);
        for (const y of BODY_Y_KEYS) for (const part of footParts) {
          const contact = Float32Array.from(leg.contact);
          const actual = createBodyPointDeformer(doc, 0, y)(part, contact);
          const before = createBodyPointDeformer(doc)(part, contact);
          assert.ok(Math.hypot(actual[0] - before[0], actual[1] - before[1]) < .5, `${part.id} Y=${y}`);
        }
      }
      const materials = new BodyKraMaterials(task, nativeMaterialExport(async () => krita));
      const built = await materials.materialize({ doc, textures: new Map() }, t.signal);
      assert.ok(built.headDoc?.parts.length);
      assert.ok(built.headTextures?.size);
      const preview = createBodyViewTool(step, join(step, 'observations'), async () => built);
      const result = await preview.execute({ frames: BODY_Y_KEYS.map(y => ({ y })), showRig: true, scale: .28 }, t.signal);
      const [info, picture] = result.contentItems;
      assert.equal(info.type, 'inputText');
      assert.equal(picture.type, 'inputImage');
      const image = await sharp(Buffer.from(picture.imageUrl.split(',')[1], 'base64')).stats();
      assert.ok(image.channels.some(channel => channel.stdev > 25));
      const frames = JSON.parse(info.text).frames;
      assert.equal(frames.length, 5);
      for (const [i, frame] of frames.entries()) {
        assert.equal(frame.showHead, true);
        assert.equal(frame.y, BODY_Y_KEYS[i]);
        const mount = evaluateHeadMountPose(doc, 0, frame.y)!;
        const [x, y] = mount.transformPoints(Float32Array.from(rig.headPivot));
        assert.ok(Math.hypot(x - frame.rig.headPivot[0], y - frame.rig.headPivot[1]) < .01);
      }
      });
    }
  });
