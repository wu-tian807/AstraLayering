import { authorFacialTonguePoses } from './tongue-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { rigGeometry, validateSnapshot } from '../../shared/deformer/mutate.js';
import { putPose } from '../../shared/tools/rig-form-state.ts';
import {
  facialBindingsForStage, facialTongueBinding, facialTongueLayers, seedFacialRig, seedFacialMouth,
} from '../../shared/facial-rig.ts';
import type { KraLayerSnapshot, NodePoseForm, StepSnapshot } from '../../shared/deformer/types.js';
import { ensureOuterTongueInKra, outerTongueIssues, outerTongueUuid } from '../tongue.ts';
import { verifyFacialRig } from '../verify.ts';

/** 构造带口腔蒙版、原舌与下唇的最小 KRA 字节。 */
function kraFixture() {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<DOC><IMAGE width="64" height="64"><layers>
  <layer uuid="{lip-u}" name="face/mouth/upper_lip" filename="layer1" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer uuid="{lip-l}" name="face/mouth/lower_lip" filename="layer2" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="0" y="0"/>
  <layer uuid="{mouth-group}" name="face/mouth | 开合组" filename="layer4" nodetype="grouplayer" visible="1" opacity="255" compositeop="normal" x="0" y="0">
    <layers>
      <mask uuid="{mouth-mask}" name="face/mouth | 参考开口" filename="mask3" nodetype="transparencymask" visible="1" x="0" y="0"/>
      <layer uuid="{tongue}" name="face/mouth/tongue" filename="layer3" nodetype="paintlayer" visible="1" opacity="255" compositeop="normal" x="5" y="7"/>
    </layers>
  </layer>
</layers></IMAGE></DOC>`;
  const pixels = strToU8('tongue-pixels');
  return zipSync({
    'maindoc.xml': strToU8(xml),
    'doc | depth/layers/layer3': pixels,
    'doc | depth/layers/layer3.defaultpixel': strToU8('default'),
  });
}

test('外舌副本复制原舌像素与坐标到蒙版外下唇上方，默认隐藏且重复运行不重复创建', async t => {
  const root = await mkdtemp(join(tmpdir(), 'outer-tongue-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'character.kra');
  await writeFile(path, kraFixture());

  const first = await ensureOuterTongueInKra(path);
  assert.ok(first);
  assert.equal(first.created, true);
  assert.equal(first.source, 'tongue');
  assert.equal(first.outer, outerTongueUuid('tongue'));
  assert.match(first.outer, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  const bytes = new Uint8Array(await readFile(path));
  const { layers } = parseKraCatalog(bytes);
  const pair = facialTongueLayers(layers);
  const outer = pair.outer!, source = pair.source!;
  assert.equal(outer.name, 'face/mouth/tongue_outer');
  assert.equal(outer.visible, false);
  assert.equal(outer.effectiveVisible, false);
  assert.equal(outer.parentUuid, null, '外舌副本不能位于口腔蒙版组内');
  const lowerLip = layers.find(layer => layer.name.endsWith('lower_lip'))!;
  assert.ok(outer.order > lowerLip.order, '外舌副本应绘制在下唇上方');
  assert.deepEqual(outerTongueIssues(layers), []);

  const entries = unzipSync(bytes);
  const xml = strFromU8(entries['maindoc.xml']);
  assert.match(xml, new RegExp(`uuid="\\{${first.outer}\\}"[^>]*filename="layer5"`));
  assert.match(xml, /name="face\/mouth\/tongue_outer"[^>]*visible="0"/);
  assert.match(xml, /name="face\/mouth\/tongue_outer"[^>]*x="5" y="7"/);
  assert.equal(strFromU8(entries['doc | depth/layers/layer5']), strFromU8(entries['doc | depth/layers/layer3']));
  assert.ok(entries['doc | depth/layers/layer5.defaultpixel']);
  assert.equal(source.uuid, 'tongue');

  const second = await ensureOuterTongueInKra(path);
  assert.equal(second?.created, false);
  assert.equal(second?.outer, first.outer);
  const after = parseKraCatalog(new Uint8Array(await readFile(path))).layers;
  assert.equal(after.filter(layer => layer.name === 'face/mouth/tongue_outer').length, 1);
});

test('缺少原舌时跳过外舌副本准备', async t => {
  const root = await mkdtemp(join(tmpdir(), 'outer-tongue-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'character.kra');
  const xml = '<DOC><IMAGE width="16" height="16"><layers>'
    + '<layer uuid="{lip}" name="face/mouth/lower_lip" nodetype="paintlayer" visible="1"/></layers></IMAGE></DOC>';
  await writeFile(path, zipSync({ 'maindoc.xml': strToU8(xml) }));
  assert.equal(await ensureOuterTongueInKra(path), undefined);
});

/** 生成包含原舌、外舌与唇部的最小可形变快照。 */
function tongueSnapshot() {
  const layer = (uuid: string, name: string, order: number, visible = true,
    bbox: [number, number, number, number] = [20, 30, 60, 50]): KraLayerSnapshot => ({
    uuid, name, nodeType: 'paintlayer', parentUuid: null, order, visible, effectiveVisible: visible,
    opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox,
  });
  return validateSnapshot({
    canvas: [100, 100],
    layers: [
      layer('lip-u', 'face/mouth/upper_lip', 1, true, [10, 20, 70, 28]),
      layer('lip-l', 'face/mouth/lower_lip', 2, true, [10, 31, 70, 52]),
      layer('tongue', 'face/mouth/tongue', 3, true, [20, 34, 60, 50]),
      layer('tongue-outer', 'face/mouth/tongue_outer', 4, false, [20, 34, 60, 50]),
    ],
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {}, layerOverrides: {} },
    parameters: { version: 1, kind: 'parameters', parameters: [], bindings: [] },
    forms: new Map(),
  });
}

test('吐舌联合关键形使用内外舌同源几何、互补显隐，并保持闭口复位', () => {
  let snapshot: StepSnapshot = seedFacialMouth(tongueSnapshot(), 0.5);
  const shape = facialBindingsForStage('mouth', 0.5).find(plan => plan.id === 'mouth-shape')!;
  const lip = snapshot.layers.find(layer => layer.uuid === 'lip-l')!;
  for (const pose of shape.poses) {
    const [left, top, right, bottom] = lip.bbox!;
    const points: [number, number][] = [[left + 1, top + 1], [right + 1, top + 1], [left + 1, bottom + 1], [right + 1, bottom + 1]];
    snapshot = putPose(snapshot, shape.source, pose, lip.uuid,
      { cols: 1, rows: 1, points } as NodePoseForm);
  }
  const authored = authorFacialTonguePoses(snapshot);
  assert.equal(authorFacialTonguePoses(authored), authored, '重复交付保留已有吐舌稿');
  const report = verifyFacialRig(authored, 'mouth');
  assert.equal(report.diagnostics.some(item => item.severity === 'error'), false);
  assert.equal(report.bindings.length, 2);
  const plan = facialTongueBinding(0.5);
  assert.deepEqual(plan.axes.map(axis => axis.parameterId), ['ParamTongue', 'ParamMouthOpenY']);
  assert.deepEqual(plan.axes[1].keys, [0, 0.25, 0.5, 0.7, 1]);
  const group = [...authored.forms.values()].find(doc => doc.id === 'facial-mouth')!;
  for (const pose of plan.poses) {
    const inner = group.poses[pose].tongue, outer = group.poses[pose]['tongue-outer'];
    assert.ok(inner.points?.length && outer.points?.length);
    assert.deepEqual(inner.points, outer.points, '内外舌必须使用同源控制点');
    assert.equal(inner.visible, false);
    assert.equal(outer.visible, true);
  }

  // 下唇在非默认口型向下移动 1 px，舌尖应跟随实际下唇而非静止包围盒。
  for (const open of [0.25, 0.5, 0.7, 1]) {
    for (const strength of [0.5, 1]) {
      const geometry = rigGeometry(authored, { ParamMouthOpenY: open, ParamTongue: strength });
      const edge = geometry.point('lip-l', [40, 52])[1];
      const tip = geometry.point('tongue-outer', [40, 50])[1];
      assert.ok(Math.abs(tip - edge - 10 * Math.min(1, open * 2) * strength) < 0.01, String([open, strength, edge, tip]));
    }
  }

  // 破坏互补显隐或同源几何时应阻断验收。
  const broken = structuredClone(authored);
  const brokenGroup = [...broken.forms.values()].find(doc => doc.id === 'facial-mouth')!;
  brokenGroup.poses['mouth-tongue-full-0_5'].tongue = {
    ...brokenGroup.poses['mouth-tongue-full-0_5'].tongue, visible: true, opacity: 1,
  };
  assert.throws(() => verifyFacialRig(broken, 'mouth'), /隐藏口内原舌/);
  const drifted = structuredClone(authored);
  const driftedGroup = [...drifted.forms.values()].find(doc => doc.id === 'facial-mouth')!;
  const outer = driftedGroup.poses['mouth-tongue-full-0_5']['tongue-outer'];
  outer.points = (outer.points as number[][]).map(([x, y]) => [x + 2, y] as [number, number]);
  assert.throws(() => verifyFacialRig(drifted, 'mouth'), /几何不一致/);
});

test('缺少原舌素材时仅报告吐舌不可用，普通嘴形仍通过验收', () => {
  const base = tongueSnapshot();
  base.layers = base.layers.filter(layer => !/tongue/.test(layer.name));
  let snapshot = seedFacialRig(base, 0);
  const shape = facialBindingsForStage('mouth').find(plan => plan.id === 'mouth-shape')!;
  const lip = snapshot.layers.find(layer => layer.uuid === 'lip-l')!;
  for (const pose of shape.poses) {
    const [left, top, right, bottom] = lip.bbox!;
    const points: [number, number][] = [[left + 1, top + 1], [right + 1, top + 1], [left + 1, bottom + 1], [right + 1, bottom + 1]];
    snapshot = putPose(snapshot, shape.source, pose, lip.uuid, { cols: 1, rows: 1, points });
  }
  const report = verifyFacialRig(snapshot, 'mouth');
  assert.equal(report.bindings.length, 1);
  assert.ok(report.diagnostics.some(item => item.severity === 'warning' && item.code === 'TONGUE_ASSET_MISSING'));
  assert.equal(report.diagnostics.some(item => item.severity === 'error'), false);
});
