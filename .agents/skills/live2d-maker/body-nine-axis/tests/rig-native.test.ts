import { createFormGroup } from '../../shared/deformer/mutate.js';
import '../../shared/tests/ignore-local-env.ts';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { bodyTurnStep } from '../../shared/body-nine-axis.ts';
import { createKritaRigExporter } from '../../shared/deformer/materials.ts';
import { SectionKrita } from '../../shared/krita/section-krita.ts';
import { editRig, readRig } from '../../shared/tools/rig-context.ts';
import { createViewRigTool } from '../../shared/tools/view_rig/index.ts';
import { drivers, finishBodyPose, seedBodyPose } from '../body-poses.ts';

test('native Body X previews saved KRA layers through the current pose and view tools',
  { skip: !process.env.ASTRA_TEST_KRITA, timeout: 300_000 }, async t => {
    const taskRoot = await mkdtemp(join(tmpdir(), 'body-x-native-'));
    const stepDir = join(taskRoot, 'body-nine-axis', bodyTurnStep);
    const krita = new SectionKrita({
      section: stepDir, krita: process.env.ASTRA_TEST_KRITA!,
      readyTimeoutMs: process.platform === 'win32' ? 240_000 : undefined,
      env: { ...process.env, krita_max_instances: '1' },
      slotsDirectory: join(tmpdir(), 'astra-test-krita-slots'),
    });
    t.after(async () => { await krita.release(); await rm(taskRoot, { recursive: true, force: true, maxRetries: 3 }); });
    await mkdir(stepDir, { recursive: true });
    const kraPath = join(taskRoot, 'fixture.kra');
    await copyFile(new URL('../../nine-axis/tests/fixtures/paint-stack.kra', import.meta.url), kraPath);
    const exporter = createKritaRigExporter(taskRoot, () => process.env.ASTRA_TEST_KRITA, () => {}, krita);
    const context = { taskRoot, stepDir, kraPath, exporter };
    const initial = await readRig(context);
    const target = initial.layers.find(layer => layer.name === 'face/face_base')!;
    assert.ok(initial.textures.has(target.uuid));
    const changed = await editRig(context, initial.revision, t.signal, ({ snapshot }) => {
      const draft = seedBodyPose(snapshot, bodyTurnStep);
      assert.equal(draft.parameters.version, 2);
      const group = createFormGroup('bodyX', { left: {}, right: {} });
      draft.forms.set(group.id, group);
      draft.parameters.objects[target.uuid] = { grid: { source: group.id,
        axes: [{ parameterId: drivers.x, keys: [-10, 0, 10] }], keyforms: { 0: 'left', 1: 'rest', 2: 'right' } } };
      const { poses } = group;
      assert.ok(target.bbox);
      const [l, top, r, bottom] = target.bbox;
      for (const [key, x] of [['left', -1], ['right', 1]] as const) {
        poses[key][target.uuid] = { cols: 1, rows: 1,
          points: [[l + x, top], [r + x, top], [l + x, bottom], [r + x, bottom]] };
      }
      return { snapshot: finishBodyPose(draft, bodyTurnStep), result: {} };
    });
    const result = await createViewRigTool(context).execute({
      frames: [-10, 10].map(x => ({ params: { [drivers.x]: x } })), only: [target.uuid], size: [128, 64],
    }, t.signal);
    const [text, image] = result.contentItems;
    assert.ok(text.type === 'inputText' && image.type === 'inputImage');
    const preview = JSON.parse(text.text);
    assert.equal(preview.revision, changed.revision);
    const cell = (left: number) => sharp(preview.savedPath).extract({ left, top: 24, width: 128, height: 64 }).raw().toBuffer();
    assert.notDeepEqual(await cell(0), await cell(128));
  });
