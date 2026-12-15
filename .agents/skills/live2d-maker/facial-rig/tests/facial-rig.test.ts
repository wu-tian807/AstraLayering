import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { insertKeyform, resolveGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { contourKra } from '../../shared/tests/contour-fixture.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import type { DeformerTreeDocument, KraLayerSnapshot, NodePoseForm, StepSnapshot, Vec2 } from '../../shared/deformer/types.js';
import {
  assertFacialContract, facialBindingPlans, facialBindingsForStage, facialParameterSpecs, facialStageScope, seedFacialRig,
} from '../../shared/facial-rig.ts';
import { facialCandidates } from '../preparation.ts';
import { mouthReveal } from '../aperture.ts';
import { prepareMouthKeys } from '../params.ts';
import { facialEditScope } from '../scope.ts';
import { inheritSnapshot } from '../run.ts';
import { facialTracking, verifyFacialRig } from '../verify.ts';
import { evaluateVTubeMapping } from '../../shared/deformer/vtube.js';

test('tracking preserves existing settings and maps independent eyes, gaze, brows and smile', () => {
  const snapshot = seedFacialRig(baseSnapshot(), 0.5);
  const custom = { Input: 'CustomEye', OutputLive2D: 'ParamEyeLOpen', InputRangeLower: 0,
    InputRangeUpper: 1, OutputRangeLower: 0, OutputRangeUpper: 1 };
  snapshot.vtube = { ParameterSettings: [custom] };
  const mapped = facialTracking(snapshot);
  assert.deepEqual(facialTracking({ ...snapshot, vtube: mapped }), mapped);
  assert.deepEqual(snapshot.vtube.ParameterSettings, [custom]);
  assert.deepEqual(evaluateVTubeMapping(mapped, { CustomEye: 0.25, EyeOpenRight: 1, EyeLeftX: -0.6,
    BrowRightY: 0.5, MouthOpen: 0, MouthSmile: 0.8 }, { parameterDoc: snapshot.parameters }), {
    ParamEyeLOpen: 0.25, ParamEyeROpen: 1, ParamEyeBallX: -0.6, ParamBrowRY: 0,
    ParamMouthOpenY: 0, ParamMouthForm: 0.8, ParamEyeLSmile: 0.8, ParamEyeRSmile: 0.8,
  });
});

/** 构造一个只包含原生图层的空快照。 */
function baseSnapshot(): StepSnapshot {
  const layer = (uuid: string, name: string, bbox: [number, number, number, number]): KraLayerSnapshot => ({
    uuid, name, nodeType: 'paintlayer', parentUuid: null, order: 0, visible: true, effectiveVisible: true,
    opacity: 1, effectiveOpacity: 1, blendMode: 'normal', alphaInherit: false, alphaInheritedFrom: [], bbox,
  });
  return validateSnapshot({
    canvas: [200, 200],
    layers: [
      layer('eye-left', 'eye_left', [10, 10, 60, 60]),
      layer('eye-right', 'eye_right', [70, 10, 120, 60]),
      layer('mouth', 'mouth', [40, 80, 110, 120]),
      layer('brow-left', 'brow_left', [10, 0, 60, 9]),
      layer('brow-right', 'brow_right', [70, 0, 120, 9]),
    ],
    deformers: { version: 3, kind: 'deformer-tree', deformers: [], parents: {}, layerOverrides: {} },
    parameters: { version: 1, kind: 'parameters', parameters: [], bindings: [] },
    forms: new Map(),
  });
}

/** 生成覆盖图层 bbox 的 1×1 网格；corner 偏移模拟拖点。 */
function mesh(bbox: [number, number, number, number], corner: Partial<Record<'tl' | 'tr' | 'bl' | 'br', Vec2>> = {}): NodePoseForm {
  const [left, top, right, bottom] = bbox;
  const points: Vec2[] = [[left, top], [right, top], [left, bottom], [right, bottom]];
  const offset = (index: number, key: 'tl' | 'tr' | 'bl' | 'br') => {
    const delta = corner[key];
    if (delta) {
      points[index][0] += delta[0];
      points[index][1] += delta[1];
    }
  };
  offset(0, 'tl'); offset(1, 'tr'); offset(2, 'bl'); offset(3, 'br');
  return { cols: 1, rows: 1, points: points.flat() };
}

/** 在指定 form group 的姿势上写入一个目标。 */
function author(snapshot: StepSnapshot, source: string, pose: string, target: string, form: NodePoseForm): StepSnapshot {
  const group = resolveGroup(snapshot.forms, source);
  const poses = { ...group.poses, [pose]: { ...(group.poses[pose] ?? {}), [target]: form } };
  const forms = new Map(snapshot.forms).set(source, { ...group, poses });
  return validateSnapshot({ ...snapshot, forms });
}

test('准备步骤写入 15 个参数与完整空绑定，重复执行保持幂等', () => {
  const seeded = seedFacialRig(baseSnapshot());
  assert.equal(seeded.parameters.parameters.length, facialParameterSpecs.length);
  assert.equal(seeded.parameters.bindings.length, facialBindingPlans.length);
  assert.equal(seeded.forms.size, 6);
  assert.deepEqual(seedFacialRig(seeded), seeded);
  assert.doesNotThrow(() => assertFacialContract(seeded));
  assert.deepEqual(verifyFacialRig(seeded, 'preparation').bindings, []);
});

test('未制作几何的绑定不能通过阶段验收', () => {
  const seeded = seedFacialRig(baseSnapshot());
  assert.throws(() => verifyFacialRig(seeded, 'eyes'), /缺少几何关键形/);
});

test('眼部四个绑定制作后通过验收并记录位移', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  snapshot = author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 12], tr: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-right', 'eye-r-closed', 'eye-right', mesh([70, 10, 120, 60], { tl: [0, 12], tr: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-left', 'eye-left', mesh([10, 10, 60, 60], { tl: [-3, 0], bl: [-3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-right', 'eye-left', mesh([10, 10, 60, 60], { tl: [3, 0], bl: [3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-down', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 2], tr: [0, 2] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-up', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, -2], tr: [0, -2] }));
  const report = verifyFacialRig(snapshot, 'eyes');
  assert.equal(report.bindings.length, 4);
  for (const binding of report.bindings) {
    assert.equal(binding.authored.length, binding.poses.length);
    for (const delta of Object.values(binding.effects)) assert.ok(delta > 1e-3, `${binding.id} 的位移过小`);
  }
});

test('静止关键形被判为无有效形变', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  snapshot = author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60]));
  snapshot = author(snapshot, 'facial-eye-right', 'eye-r-closed', 'eye-right', mesh([70, 10, 120, 60], { tl: [0, 12] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-left', 'eye-left', mesh([10, 10, 60, 60], { tl: [-3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-right', 'eye-left', mesh([10, 10, 60, 60], { tl: [3, 0] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-down', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 2] }));
  snapshot = author(snapshot, 'facial-eye-ball', 'eye-ball-up', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, -2] }));
  assert.throws(() => verifyFacialRig(snapshot, 'eyes'), /没有可测量的形变/);
});

test('中间键修复半闭不透明度后仍需检查更接近闭合的眼口', () => {
  const base = baseSnapshot();
  const snapshot = seedFacialRig({ ...base, layers: base.layers.map(layer =>
    layer.uuid === 'eye-left' ? { ...layer, name: 'eye_left/iris' } : layer) });
  const closing = mesh([10, 10, 60, 60], { tl: [0, 12], tr: [0, 12] });
  const scope = facialBindingsForStage('eyes').filter(plan => plan.id === 'eye-l-open');
  const fade = author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left', { ...closing, opacity: 0 });
  const middle = insertKeyform(fade, 'eye-l-open', 0, 0.5);
  const half = resolveGroup(middle.forms, 'facial-eye-left').poses['eye-l-open_key_1']['eye-left'];
  const halfOpaque = author(middle, 'facial-eye-left', 'eye-l-open_key_1', 'eye-left', { ...half, opacity: 1 });
  assert.throws(() => verifyFacialRig(halfOpaque, 'eyes', scope), /0\.25.*淡出/);
  assert.doesNotThrow(() => verifyFacialRig(author(snapshot, 'facial-eye-left', 'eye-l-closed', 'eye-left',
    closing), 'eyes', scope));
});

test('嘴部六形齐全时通过，二维组合不再触发单轴近似告警', () => {
  let snapshot = seedFacialRig(baseSnapshot());
  const bbox: [number, number, number, number] = [40, 80, 110, 120];
  snapshot = author(snapshot, 'facial-mouth', 'mouth-closed-frown', 'mouth', mesh(bbox, { tl: [-4, 0] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-closed-smile', 'mouth', mesh(bbox, { tr: [4, 0] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-natural', 'mouth', mesh(bbox, { bl: [0, -8], br: [0, -8] }));
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-frown', 'mouth', mesh(bbox, { bl: [-4, -8], br: [0, -8] }));
  // 微笑张嘴单独塑形，与两个单轴线性相加不同，属于正常作者姿势。
  snapshot = author(snapshot, 'facial-mouth', 'mouth-open-smile', 'mouth', mesh(bbox, { bl: [4, -14], br: [4, -8] }));
  const report = verifyFacialRig(snapshot, 'mouth');
  assert.equal(report.bindings.length, 1);
  assert.equal(report.bindings[0].authored.length, 5);
  assert.ok(report.diagnostics.some(item => item.severity === 'warning' && item.code === 'TONGUE_ASSET_MISSING'));
  assert.equal(report.diagnostics.some(item => item.severity === 'error'), false);
});

test('已有口缝的原画保留中性开合，闭口另有形状', () => {
  const neutral = 0.5;
  let snapshot = seedFacialRig(baseSnapshot(), neutral);
  const [mouth] = facialBindingsForStage('mouth', neutral);
  assert.equal(mouth.keyforms['1,1'], 'rest');
  assert.equal(mouth.keyforms['0,1'], 'mouth-closed-neutral');
  assert.deepEqual(seedFacialRig(snapshot), snapshot);
  for (const pose of mouth.poses) {
    snapshot = author(snapshot, 'facial-mouth', pose, 'mouth', mesh([40, 80, 110, 120], { tl: [0, 3] }));
  }
  assert.ok(verifyFacialRig(snapshot, 'mouth').bindings[0].effects['mouth-closed-neutral'] > 1e-3);
});

test('契约被改写时拒绝验收', () => {
  const seeded = structuredClone(seedFacialRig(baseSnapshot()));
  const spec = seeded.parameters.parameters.find(item => item.id === 'ParamEyeLOpen')!;
  spec.max = 2;
  assert.throws(() => assertFacialContract(seeded), /范围被改写/);
});

test('口腔由微张到中性逐渐露出舌头，保留中性原画', () => {
  for (const rest of [0.05, 0.3, 0.5, 0.8]) {
    const samples = Array.from({ length: 101 }, (_, i) => mouthReveal(i / 100, rest));
    assert.equal(samples[0], 0);
    assert.equal(mouthReveal(rest, rest), 1);
    assert.ok(samples.every((v, i) => v >= (samples[i - 1] ?? 0) && v <= 1));
  }
  assert.equal(mouthReveal(0.06, 0.5), 0);
  assert.ok(mouthReveal(0.14, 0.5) > 0 && mouthReveal(0.14, 0.5) < mouthReveal(0.25, 0.5));
});

test('按图层路径归类五官候选', () => {
  const layers = [
    { uuid: 'a', name: 'upper_eyelash', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'b', name: 'brow_left', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'c', name: 'teeth', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'd', name: 'hair', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'e', name: 'eyebrow_right', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'f', name: '投影 / 中央细发 → 眉心', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'g', name: '投影 / 上眼睑 → 眼白与虹膜 left', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'h', name: 'eyeWhite', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
    { uuid: 'i', name: 'MouthInterior', parentUuid: null, nodeType: 'paintlayer', bbox: [0, 0, 1, 1] },
  ] as KraLayerSnapshot[];
  const groups = facialCandidates(layers);
  assert.deepEqual(groups.eye.map(item => item.uuid), ['a', 'h']);
  assert.deepEqual(groups.brow.map(item => item.uuid), ['b', 'e'], 'eyebrow 必须归入眉部');
  assert.deepEqual(groups.mouth.map(item => item.uuid), ['c', 'i']);
});

test('候选清单带出包围盒、父级变形器、裁切来源与网格密度', () => {
  const layers = [
    {
      uuid: 'eye-1', name: 'eye_left', parentUuid: null, nodeType: 'paintlayer', bbox: [1, 2, 30, 40],
      alphaInheritedFrom: ['mask-fallback'],
    },
  ] as KraLayerSnapshot[];
  const tree = {
    version: 3, kind: 'deformer-tree', deformers: [],
    parents: { 'eye-1': 'warp-eye-left' },
    layerOverrides: { 'eye-1': { mesh: [4, 6], clip: { by: ['mask-1'] } } },
  } as DeformerTreeDocument;
  const [candidate] = facialCandidates(layers, tree).eye;
  assert.deepEqual(candidate.bbox, [1, 2, 30, 40]);
  assert.equal(candidate.parentDeformer, 'warp-eye-left');
  assert.deepEqual(candidate.clipBy, ['mask-1']);
  assert.deepEqual(candidate.mesh, [4, 6]);
});

test('阶段写入范围只开放本阶段的 form 与参数', () => {
  const seeded = seedFacialRig(baseSnapshot());
  const eyes = facialStageScope(seeded, 'eyes');
  assert.deepEqual([...eyes.writableForms].sort(), ['facial-eye-ball', 'facial-eye-left', 'facial-eye-right']);
  assert.deepEqual([...eyes.allowedParameters].sort(), ['ParamEyeBallX', 'ParamEyeBallY', 'ParamEyeLOpen', 'ParamEyeROpen']);
  assert.ok(eyes.protectedBindingIds.includes('brow-l-height'), '其他阶段绑定必须冻结');
  assert.ok(!eyes.protectedBindingIds.includes('eye-l-open'));
  assert.ok(eyes.protectedFormSources.includes('facial-mouth'));
  assert.ok(!eyes.protectedFormSources.includes('facial-eye-left'));

  const smile = facialStageScope(seeded, 'smile');
  assert.deepEqual([...smile.allowedParameters].sort(), ['ParamEyeLSmile', 'ParamEyeRSmile']);
  assert.ok(smile.protectedBindingIds.includes('eye-l-open'), '笑眼阶段不能改写开合绑定');
  assert.deepEqual([...smile.writableForms].sort(), ['facial-eye-left', 'facial-eye-right']);
});

test('本轮没有候选时不能把动作写到其他部位，笑眼不能借中间键接管闭眼姿势', () => {
  const base = seedFacialRig(baseSnapshot());
  const right = facialBindingsForStage('eyes').filter(plan => plan.id === 'eye-r-open');
  const wrong = author(base, 'facial-eye-right', 'eye-r-closed', 'mouth', mesh([40, 80, 110, 120], { tl: [0, 8] }));
  assert.throws(() => facialEditScope(base, right, new Set()).assertEdit(wrong), /之外的目标/);

  const closed = author(base, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 3] }));
  const scope = facialEditScope(closed, facialBindingsForStage('smile'), new Set(['eye-left']));
  const changed = author(closed, 'facial-eye-left', 'eye-l-closed', 'eye-left', mesh([10, 10, 60, 60], { tl: [0, 9] }));
  const alias = insertKeyform(changed, 'eye-l-smile', 0, 0.5);
  alias.parameters.bindings.find(b => b.id === 'eye-l-smile')!.keyforms['1'] = 'eye-l-closed';
  assert.throws(() => scope.assertEdit(validateSnapshot(alias)), /bindings.eye-l-smile/);
  const blink = facialBindingsForStage('eyes').filter(plan => plan.id === 'eye-l-open');
  const reverse = insertKeyform(closed, 'eye-l-open', 0, 0.5);
  reverse.parameters.bindings.find(b => b.id === 'eye-l-open')!.keyforms['1'] = 'eye-l-smile';
  assert.throws(() => facialEditScope(base, blink, new Set(['eye-left'])).assertEdit(validateSnapshot(reverse)), /其他绑定/);
});

test('口腔过渡键按中性开度与下牙舌头生成，只细分开合轴', () => {
  const base = seedFacialRig(baseSnapshot(), 0.5);
  const scope = facialEditScope(base, facialBindingsForStage('mouth', 0.5), new Set(['mouth']));
  const plain = prepareMouthKeys(base, false);
  assert.deepEqual(plain.binding.axes[0].keys, [0, 0.14, 0.5, 1]);
  const details = prepareMouthKeys(plain.snapshot, true);
  assert.deepEqual(details.binding.axes[0].keys, [0, 0.14, 0.25, 0.5, 1]);
  assert.equal(details.binding.keyforms['3,1'], 'rest');
  scope.assertEdit(details.snapshot);
  assert.equal(prepareMouthKeys(details.snapshot, true).snapshot, details.snapshot);
  assert.throws(() => scope.assertEdit(insertKeyform(base, 'mouth-shape', 1, 0.5)), /只能细分开合轴/);
});

test('契约允许边界之间追加中间关键形，但边界姿势不可改写', () => {
  const seeded = structuredClone(seedFacialRig(baseSnapshot()));
  const binding = seeded.parameters.bindings.find(item => item.id === 'eye-l-open')!;
  binding.axes[0].keys = [0, 0.5, 1];
  binding.keyforms = { '0': 'eye-l-closed', '1': 'eye-half', '2': 'rest' };
  assert.doesNotThrow(() => assertFacialContract(seeded));

  binding.keyforms['0'] = 'rest';
  assert.throws(() => assertFacialContract(seeded), /边界 keyform/);

  binding.keyforms = { '0': 'eye-l-closed', '1': 'rest' };
  binding.axes[0].keys = [0, 1];
  assert.doesNotThrow(() => assertFacialContract(seeded));

  binding.axes[0].keys = [0.5, 1];
  assert.throws(() => assertFacialContract(seeded), /轴 ParamEyeLOpen 被改写/);
});

test('上游步骤重跑后，下游继承快照会刷新', async t => {
  const root = await mkdtemp(join(tmpdir(), 'facial-rig-inherit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(task, upstream), { recursive: true });
  await copyFile(contourKra, join(task, upstream, 'character.kra'));
  const { canvas, layers } = parseKraCatalog(await readFile(join(task, upstream, 'character.kra')));
  const base = initialAngleSnapshot(canvas, layers);
  await saveStepSnapshot(task, upstream, base);

  const seeded = seedFacialRig(base);
  await saveStepSnapshot(task, 'facial-rig/step01_preparation', seeded);
  await writeFile(join(task, 'facial-rig/step01_preparation/source.json'), JSON.stringify({
    version: 1, step: upstream, document: `${upstream}/character.kra`, canvas, preparedAt: '',
  }));
  await saveStepSnapshot(task, 'facial-rig/step02_eyes', seeded);

  // 上游（step01）在本步继承之后重跑：追加一个嘴部姿势。
  const target = layers.find(layer => layer.nodeType === 'paintlayer')!.uuid;
  const group = resolveGroup(seeded.forms, 'facial-mouth');
  const poses = { ...group.poses, 'mouth-closed-smile': { [target]: mesh([0, 0, 10, 10], { tl: [1, 0] }) } };
  const updated = validateSnapshot({ ...seeded, forms: new Map(seeded.forms).set('facial-mouth', { ...group, poses }) });
  await saveStepSnapshot(task, 'facial-rig/step01_preparation', updated);

  const merged = await inheritSnapshot(task, 'facial-rig/step02_eyes', 'facial-rig/step01_preparation');
  assert.ok(merged, '应继承上游累计快照');
  assert.ok(merged.forms.get('facial-mouth')?.poses['mouth-closed-smile'], '下游应刷新为最新上游内容');
});
