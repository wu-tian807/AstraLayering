import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createRigEvaluator } from '../../shared/deformer/evaluate.js';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { KraLayerSnapshot } from '../../shared/deformer/types.js';
import { initialAngleSnapshot } from '../../nine-axis/tests/head-fixture.ts';
import { seedFacialSpecialOverlays } from '../../shared/facial-rig.ts';
import {
auditFacialParts, discoverFacialUpstream, facialArtworkKraName, facialCandidates,
finalizeFacialArtwork, prepareFacialArtwork,
} from '../preparation.ts';

test('step01_artwork 发现上游九轴模型、复用画稿并刷新候选清单，不提前新增五官参数', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step02_angles';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  const upSnap = initialAngleSnapshot(canvas, layers);
  await saveStepSnapshot(root, '.', upSnap);

  await assert.rejects(() => discoverFacialUpstream(root), /先完成九轴/);
  const manager = await (await import('../../shared/tests/managed-task.ts')).managedTask(root);
  await manager.seed('nine-axis', ['character.kra', 'parameters.json', 'deformers.json'], 'step02_angles');
  assert.equal(await discoverFacialUpstream(root), upstream);

  const step = 'facial-rig/step01_artwork';
  const { snapshot, source, manifest } = await prepareFacialArtwork(root, step, upstream);
  assert.equal(snapshot.parameters.parameters.length, upSnap.parameters.parameters.length);
  assert.equal(source.document, facialArtworkKraName);
  assert.deepEqual(await readFile(join(root, source.document)), await readFile(contourKra));
  assert.equal(manifest.step, upstream);

  // 再次准备保留已有画稿与来源记录，清单一致。
  await rm(join(root, 'facial_parts_manifest.json'));
  const repeated = await prepareFacialArtwork(root, step, upstream);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'facial_parts_manifest.json'), 'utf8')), manifest);
  assert.deepEqual(repeated.source, source);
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

  const base = initialAngleSnapshot([512, 512], layers);
  const withSpecial = seedFacialSpecialOverlays(base, groups.special);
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
    initialAngleSnapshot([512, 512], [...layers, kraHiddenStar]),
    starGroups.special,
  );
  const starEval = createRigEvaluator(withStar);
  const starOff = new Map(starEval.evaluate({}, { applyPhysics: false, includeHiddenGeometry: true }).drawables.map(d => [d.id, d]));
  const starOn = new Map(starEval.evaluate({ ParamFacialSpecialEye: 1 }, { applyPhysics: false }).drawables.map(d => [d.id, d]));
  assert.equal(starOff.get('star-eye')?.visible, false);
  assert.equal(starOn.get('star-eye')?.visible, true);
  assert.equal(starOn.get('star-eye')?.opacity, 1);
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

test('finalizeFacialArtwork 在画稿补齐缺失部件后重新解析并刷新审计清单', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-finalize-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step02_angles';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, '.', initialAngleSnapshot(canvas, layers));

  const step = 'facial-rig/step01_artwork';
  const prepared = await prepareFacialArtwork(root, step, upstream);
  assert.equal(prepared.manifest.audit.complete, false);

  // 模拟 Krita agent 在 step01_artwork 中补齐所有基础五官部件并保留星星眼。
  const specs = [
    [layers.find(layer => layer.nodeType === 'paintlayer')!.uuid, 'face/face_base'],
    ['eye-l-lid', 'face/eyes/eye_left/upper_eyelid'],
    ['eye-l-lash', 'face/eyes/eye_left/upper_eyelashes'],
    ['eye-l-crease', 'face/eyes/eye_left/eyelid_crease'],
    ['eye-l-sclera', 'face/eyes/eye_left/sclera'],
    ['eye-l-iris', 'face/eyes/eye_left/iris'],
    ['eye-l-hl', 'face/eyes/eye_left/highlight'],
    ['eye-l-star', 'face/eyes/eye_left/星星眼'],
    ['eye-r-lid', 'face/eyes/eye_right/upper_eyelid'],
    ['eye-r-lash', 'face/eyes/eye_right/upper_eyelashes'],
    ['eye-r-crease', 'face/eyes/eye_right/eyelid_crease'],
    ['eye-r-sclera', 'face/eyes/eye_right/sclera'],
    ['eye-r-iris', 'face/eyes/eye_right/iris'],
    ['brow-l', 'face/eyebrows/eyebrow_left'],
    ['brow-r', 'face/eyebrows/eyebrow_right'],
    ['mouth-in', 'face/mouth/mouth_interior'],
    ['lip-u', 'face/mouth/upper_lip'],
    ['lip-l', 'face/mouth/lower_lip'],
  ];
  const xml = `<DOC><IMAGE width="64" height="64"><layers>${
    specs.map(([id, name]) => `<layer uuid="{${id}}" name="${name}" nodetype="paintlayer"/>`).join('')
  }</layers></IMAGE></DOC>`;
  await writeFile(join(root, facialArtworkKraName), zipSync({ 'maindoc.xml': strToU8(xml) }));

  const finalized = await finalizeFacialArtwork(root, step);
  assert.notDeepEqual(finalized.manifest.groups, prepared.manifest.groups);
  assert.equal(finalized.manifest.audit.complete, true);
  assert.deepEqual(finalized.manifest.audit.upperEye.left, { eyelid: true, lashes: true, crease: true });
  assert.deepEqual(finalized.manifest.groups.special.map(s => s.parameterId), ['ParamFacialSpecialEye']);
});
