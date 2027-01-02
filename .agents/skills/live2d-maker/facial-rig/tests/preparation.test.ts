import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { resolvePaintLayers } from '../../shared/deformer/paint.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import type { KraLayerSnapshot } from '../../shared/deformer/types.js';
import { initialAngleSnapshot } from '../../nine-axis/tests/head-fixture.ts';
import {
  auditFacialParts, discoverFacialUpstream, facialCandidates, readFacialModel, writeFacialManifest,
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

  const snapshot = await readFacialModel(root);
  const manifest = await writeFacialManifest(root, upstream, snapshot);
  assert.deepEqual(snapshot.parameters, upSnap.parameters);
  assert.deepEqual(await readFile(join(root, kraTaskPaths.characterAssembled)), await readFile(contourKra));
  assert.equal(manifest.step, upstream);

  // 再次准备保留已有画稿与来源记录，清单一致。
  await rm(join(root, 'facial_parts_manifest.json'));
  await writeFacialManifest(root, upstream, await readFacialModel(root));
  assert.deepEqual(JSON.parse(await readFile(join(root, 'facial_parts_manifest.json'), 'utf8')), manifest);
});

function layer(uuid: string, name: string, order: number, parentUuid: string | null = null): KraLayerSnapshot {
  return {
    uuid, name, nodeType: 'paintlayer', order, visible: true, opacity: 1,
    effectiveVisible: true, effectiveOpacity: 1, parentUuid, bbox: [10, 10, 80, 80],
    blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [],
  };
}

test('开口审计沿用合成范围，只报告实际生效且已测全空的组蒙版', () => {
  const group = { ...layer('g', 'mouth', 1), nodeType: 'grouplayer' };
  const child = { ...layer('inner', 'nested', 2, 'g'), nodeType: 'grouplayer' };
  const mask = { ...layer('m', '裁切', 3, 'g'), nodeType: 'transparencymask' };
  const audit = (changes: Partial<KraLayerSnapshot>, parent = {}, nested = {}) => {
    const layers = resolvePaintLayers([
      { ...group, ...parent }, { ...child, ...nested }, { ...mask, ...changes },
      layer('paint', 'mouth_interior', 4, 'inner'), layer('teeth', 'teeth', 5, 'inner'),
      { ...layer('hidden', 'tongue', 6, 'inner'), visible: false },
      { ...layer('eye', 'sclera', 7), maskBounds: null },
      { ...mask, uuid: 'direct', parentUuid: 'eye', maskBounds: null },
    ]);
    return auditFacialParts(facialCandidates(layers), layers).emptyMasks;
  };
  assert.deepEqual(audit({ maskBounds: null }), [{ uuid: 'm', name: '裁切', affected: ['paint', 'teeth'] }]);
  assert.deepEqual(audit({}), []);
  assert.deepEqual(audit({ maskBounds: [4, 5, 5, 6] }), []);
  assert.deepEqual(audit({ maskBounds: null, visible: false }), []);
  assert.deepEqual(audit({ maskBounds: null }, { passThrough: true }), []);
  assert.deepEqual(audit({ maskBounds: null }, { visible: false }), []);
  assert.deepEqual(audit({ maskBounds: null }, {}, { opacity: 0 }), []);
});

test('全空组蒙版只列出受影响的五官候选，保留同组其他画层', () => {
  const layers = resolvePaintLayers([
    { ...layer('g', '细节', 1), nodeType: 'grouplayer' },
    layer('white', 'sclera', 2, 'g'), layer('tuft', 'hair', 3, 'g'),
    { ...layer('m', '裁切', 4, 'g'), nodeType: 'transparencymask', maskBounds: null },
  ]);
  assert.deepEqual(auditFacialParts(facialCandidates(layers), layers).emptyMasks,
    [{ uuid: 'm', name: '裁切', affected: ['white'] }]);
});

test('step01 识别特殊表情图案，同时不误伤常驻底妆腮红和头饰', () => {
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
  assert.deepEqual(groups.special.map(item => [item.uuid, item.kind]), [
    ['blush-l', 'blush'],
    ['blush-r', 'blush'],
    ['sweat', 'sweat'],
  ]);
  const audit = auditFacialParts(groups, layers);
  assert.equal(audit.complete, true);
  assert.deepEqual(audit.upperEye, {
    left: { eyelid: true, lashes: true, crease: true },
    right: { eyelid: true, lashes: true, crease: true },
  });

  const kraHiddenStar: KraLayerSnapshot = {
    ...layer('star-eye', 'face/eyes/eye_left/星星眼', 18),
    visible: false,
    effectiveVisible: false,
  };
  const starGroups = facialCandidates([...layers, kraHiddenStar]);
  assert.equal(starGroups.special.find(item => item.uuid === 'star-eye')?.kind, 'specialEye');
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

  const audit = auditFacialParts(groups, layers);
  assert.equal(audit.complete, false);
  assert.deepEqual(audit.missing, [
    { region: 'eye', side: 'left', part: 'iris', replacedBySpecial: true },
    { region: 'eye', side: 'left', part: 'highlight', replacedBySpecial: true },
  ]);
});

test('在画稿补齐缺失部件后重新解析并刷新审计清单', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-finalize-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const upstream = 'nine-axis/step02_angles';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(join(root, 'character-assembly/step01'), { recursive: true });
  await copyFile(contourKra, join(root, kraTaskPaths.characterAssembled));
  const { canvas, layers } = parseKraCatalog(await readFile(contourKra));
  await saveStepSnapshot(root, '.', initialAngleSnapshot(canvas, layers));

  const prepared = await writeFacialManifest(root, upstream, await readFacialModel(root));
  assert.equal(prepared.audit.complete, false);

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
  await writeFile(join(root, kraTaskPaths.characterAssembled), zipSync({ 'maindoc.xml': strToU8(xml) }));

  const finalized = await writeFacialManifest(root, upstream, await readFacialModel(root));
  assert.notDeepEqual(finalized.groups, prepared.groups);
  assert.equal(finalized.audit.complete, true);
  assert.deepEqual(finalized.audit.upperEye.left, { eyelid: true, lashes: true, crease: true });
  assert.deepEqual(finalized.groups.special.map(s => s.kind), ['specialEye']);
});
