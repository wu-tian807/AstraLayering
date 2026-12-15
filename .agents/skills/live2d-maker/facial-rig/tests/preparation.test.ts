import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRigEvaluator } from '../../shared/deformer/evaluate.js';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { KraLayerSnapshot } from '../../shared/deformer/types.js';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { facialBindingsForStage, seedFacialRig, seedFacialSpecialOverlays } from '../../shared/facial-rig.ts';
import { auditFacialParts, discoverFacialUpstream, facialCandidates, prepareFacialRig } from '../preparation.ts';
import { facialEditScope } from '../scope.ts';
import { verifyFacialRig } from '../verify.ts';

test('准备步骤发现上游九轴模型并写入参数、来源和候选清单', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));

  await assert.rejects(() => discoverFacialUpstream(root), /尚未完成/);
  await writeFile(join(root, 'nine-axis/step03_angles/.completed'), '');
  assert.equal(await discoverFacialUpstream(root), upstream);

  const step = 'facial-rig/step01_preparation';
  const snapshot = await prepareFacialRig(root, step, upstream);
  assert.equal(snapshot.parameters.parameters.length, 18);
  assert.equal(snapshot.parameters.bindings.length, 16);
  assert.doesNotThrow(() => verifyFacialRig(snapshot, 'preparation'));

  const source = JSON.parse(await readFile(join(root, step, 'source.json'), 'utf8'));
  assert.equal(source.step, upstream);
  assert.equal(source.document, kraTaskPaths.characterAssembled);
  assert.match(source.inputVersion, /^[a-f0-9]{64}$/);
  const manifest = JSON.parse(await readFile(join(root, step, 'facial_parts_manifest.json'), 'utf8'));
  assert.equal(manifest.step, upstream);

  // 再次执行保留已有快照且不重复追加参数。
  await rm(join(root, step, 'facial_parts_manifest.json'));
  const repeated = await prepareFacialRig(root, step, upstream);
  assert.deepEqual(JSON.parse(await readFile(join(root, step, 'facial_parts_manifest.json'), 'utf8')), manifest);
  assert.equal(repeated.parameters.parameters.length, 18);
  assert.deepEqual(seedFacialRig(repeated), repeated);
});

function layer(uuid: string, name: string, order: number, parentUuid: string | null = null): KraLayerSnapshot {
  return {
    uuid, name, nodeType: 'paintlayer', order, visible: true, opacity: 1,
    effectiveVisible: true, effectiveOpacity: 1, parentUuid, bbox: [10, 10, 80, 80],
    blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [],
  };
}

test('step01 识别特殊表情图案并默认隐藏，同时不误伤常驻底妆腮红和头饰', () => {
  const layers: KraLayerSnapshot[] = [
    layer('face-base', 'face/face_base', 1),
    layer('base-cheek', 'face/腮红', 2),
    layer('hair-clip', 'head_accessories/hair_clip/heart_clip', 3),
    layer('blush-l', 'face/blush_left', 4),
    layer('blush-r', 'face/blush_right', 5),
    layer('sweat', 'face/汗滴', 6),
    layer('eye-l-lid', 'face/eyes/eye_left/upper_eyelid', 7),
    layer('eye-l-lash', 'face/eyes/eye_left/upper_eyelashes', 7.5),
    layer('eye-l-crease', 'face/eyes/eye_left/eyelid_crease', 7.8),
    layer('eye-l-sclera', 'face/eyes/eye_left/sclera', 8),
    layer('eye-l-iris', 'face/eyes/eye_left/iris', 9),
    layer('eye-r-lid', 'face/eyes/eye_right/upper_eyelid', 10),
    layer('eye-r-lash', 'face/eyes/eye_right/upper_eyelashes', 10.5),
    layer('eye-r-crease', 'face/eyes/eye_right/eyelid_crease', 10.8),
    layer('eye-r-sclera', 'face/eyes/eye_right/sclera', 11),
    layer('eye-r-iris', 'face/eyes/eye_right/iris', 12),
    layer('brow-l', 'face/eyebrows/eyebrow_left', 13),
    layer('brow-r', 'face/eyebrows/eyebrow_right', 14),
    layer('mouth-in', 'face/mouth/mouth_interior', 15),
    layer('lip-u', 'face/mouth/upper_lip', 16),
    layer('lip-l', 'face/mouth/lower_lip', 17),
  ];

  const groups = facialCandidates(layers);
  assert.deepEqual(groups.special.map(item => [item.uuid, item.kind, item.parameterId]), [
    ['blush-l', 'blush', 'ParamFacialBlush'],
    ['blush-r', 'blush', 'ParamFacialBlush'],
    ['sweat', 'sweat', 'ParamFacialSweat'],
  ]);
  const audit = auditFacialParts(groups);
  assert.equal(audit.complete, true);
  assert.deepEqual(audit.upperEye, {
    left: { eyelid: true, lashes: true, crease: true },
    right: { eyelid: true, lashes: true, crease: true },
  });

  const base = seedFacialRig(initialAngleSnapshot([512, 512], layers));
  const withSpecial = seedFacialSpecialOverlays(base, groups.special);
  assert.doesNotThrow(() => verifyFacialRig(withSpecial, 'preparation'));
  assert.deepEqual(seedFacialSpecialOverlays(withSpecial, groups.special), withSpecial);

  const evaluator = createRigEvaluator(withSpecial);
  const atRest = new Map(evaluator.evaluate({}, { applyPhysics: false, includeHiddenGeometry: true }).drawables.map(d => [d.id, d]));
  assert.equal(atRest.get('blush-l')?.opacity, 0);
  assert.equal(atRest.get('blush-l')?.visible, false);
  assert.equal(atRest.get('blush-r')?.visible, false);
  assert.equal(atRest.get('sweat')?.visible, false);
  assert.equal(atRest.get('base-cheek')?.visible, true);
  assert.equal(atRest.get('hair-clip')?.visible, true);

  const shown = new Map(evaluator.evaluate({ ParamFacialBlush: 1, ParamFacialSweat: 1 }, { applyPhysics: false }).drawables.map(d => [d.id, d]));
  assert.equal(shown.get('blush-l')?.visible, true);
  assert.equal(shown.get('blush-l')?.opacity, 1);
  assert.equal(shown.get('sweat')?.visible, true);

  // KRA 中默认隐藏（visible=false）的星星眼，挂上开关后：0 保持隐藏，1 可正常开启并进入导出 animatedVisibility。
  const kraHiddenStar: KraLayerSnapshot = {
    ...layer('star-eye', 'face/eyes/eye_left/星星眼', 18),
    visible: false,
    effectiveVisible: false,
  };
  const starGroups = facialCandidates([...layers, kraHiddenStar]);
  const withStar = seedFacialSpecialOverlays(
    seedFacialRig(initialAngleSnapshot([512, 512], [...layers, kraHiddenStar])),
    starGroups.special,
  );
  const starEval = createRigEvaluator(withStar);
  const starOff = new Map(starEval.evaluate({}, { applyPhysics: false, includeHiddenGeometry: true }).drawables.map(d => [d.id, d]));
  const starOn = new Map(starEval.evaluate({ ParamFacialSpecialEye: 1 }, { applyPhysics: false }).drawables.map(d => [d.id, d]));
  assert.equal(starOff.get('star-eye')?.visible, false);
  assert.equal(starOn.get('star-eye')?.visible, true);
  assert.equal(starOn.get('star-eye')?.opacity, 1);

  // 下游眼部阶段作用域保护特殊表情开关绑定不被改写。
  const eyeScope = facialEditScope(withSpecial, facialBindingsForStage('eyes'), new Set(groups.eye.map(item => item.uuid)));
  assert.ok(eyeScope.policy.protectedBindingIds.includes('special-blush'));
  assert.ok(eyeScope.policy.protectedFormSources.includes('facial-special-overlays'));
});

test('step01 审计能发现星星眼替代常规虹膜/高光时的基础部件缺失', () => {
  const layers: KraLayerSnapshot[] = [
    layer('eye-l-lid', 'face/eyes/eye_left/upper_eyelid', 1),
    layer('eye-l-sclera', 'face/eyes/eye_left/sclera', 2),
    layer('eye-l-star', 'face/eyes/eye_left/星星眼', 3),
    layer('eye-r-lid', 'face/eyes/eye_right/upper_eyelid', 4),
    layer('eye-r-sclera', 'face/eyes/eye_right/sclera', 5),
    layer('eye-r-iris', 'face/eyes/eye_right/iris', 6),
    layer('brow-l', 'face/eyebrows/eyebrow_left', 7),
    layer('brow-r', 'face/eyebrows/eyebrow_right', 8),
    layer('mouth-in', 'face/mouth/mouth_interior', 9),
    layer('lip-u', 'face/mouth/upper_lip', 10),
    layer('lip-l', 'face/mouth/lower_lip', 11),
  ];

  const groups = facialCandidates(layers);
  assert.deepEqual(groups.special.map(item => [item.uuid, item.kind]), [['eye-l-star', 'specialEye']]);
  assert.equal(groups.eye.some(item => item.uuid === 'eye-l-star'), false);

  const audit = auditFacialParts(groups);
  assert.equal(audit.complete, false);
  assert.deepEqual(audit.missing, [
    { region: 'eye', side: 'left', part: 'iris', replacedBySpecial: true },
    { region: 'eye', side: 'left', part: 'highlight', replacedBySpecial: true },
  ]);
});

test('step01 部件齐全时不触发补绘，缺失时通过 repair 回调补齐并重新审计', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-repair-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));

  let repairCalls = 0;
  const step = 'facial-rig/step01_preparation';
  await prepareFacialRig(root, step, upstream, {
    async repair({ manifest }) {
      repairCalls++;
      assert.equal(manifest.audit.complete, false);
      return {
        layers: [
          layer('eye-l-lid', 'face/eyes/eye_left/upper_eyelid', 1),
          layer('eye-l-lash', 'face/eyes/eye_left/upper_eyelashes', 2),
          layer('eye-l-crease', 'face/eyes/eye_left/eyelid_crease', 3),
          layer('eye-l-sclera', 'face/eyes/eye_left/sclera', 4),
          layer('eye-l-iris', 'face/eyes/eye_left/iris', 5),
          layer('eye-l-hl', 'face/eyes/eye_left/highlight', 5.5),
          layer('eye-l-star', 'face/eyes/eye_left/星星眼', 6),
          layer('eye-r-lid', 'face/eyes/eye_right/upper_eyelid', 7),
          layer('eye-r-lash', 'face/eyes/eye_right/upper_eyelashes', 8),
          layer('eye-r-crease', 'face/eyes/eye_right/eyelid_crease', 9),
          layer('eye-r-sclera', 'face/eyes/eye_right/sclera', 10),
          layer('eye-r-iris', 'face/eyes/eye_right/iris', 11),
          layer('brow-l', 'face/eyebrows/eyebrow_left', 12),
          layer('brow-r', 'face/eyebrows/eyebrow_right', 13),
          layer('mouth-in', 'face/mouth/mouth_interior', 14),
          layer('lip-u', 'face/mouth/upper_lip', 15),
          layer('lip-l', 'face/mouth/lower_lip', 16),
        ],
      };
    },
  });
  assert.equal(repairCalls, 1);
  const manifest = JSON.parse(await readFile(join(root, step, 'facial_parts_manifest.json'), 'utf8'));
  assert.equal(manifest.audit.complete, true);
  assert.deepEqual(manifest.audit.upperEye.left, { eyelid: true, lashes: true, crease: true });
  assert.deepEqual(manifest.groups.special.map((s: { parameterId: string }) => s.parameterId), ['ParamFacialSpecialEye']);
});
