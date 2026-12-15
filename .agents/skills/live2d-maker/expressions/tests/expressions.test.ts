import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExpressionCatalog, expressionBindingPlans, expressionDocument, expressionParameterSpecs,
  expressionPresets, expressionsSteps, seedExpressions, validateExpressionCatalog, presetAvailability,
} from '../../shared/expressions.ts';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { resolveGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { strToU8, zipSync } from 'fflate';
import { expressionsEditScope } from '../scope.ts';
import { attachReplacements } from '../follow.ts';
import { galleryFrames } from '../gallery.ts';
import { preserveOriginalEyes } from '../reuse.ts';
import { verifyBindingStep } from '../verify.ts';
import {
  facialBindingPlans, facialParameterSpecs, seedFacialRig,
} from '../../shared/facial-rig.ts';
import { authorFacialTonguePoses } from '../../facial-rig/tests/tongue-fixture.ts';
import type { KraLayerSnapshot } from '../../shared/deformer/types.js';

test('吐舌由五官参数驱动，表情契约不再重复注册原舌绑定', () => {
  assert.ok(facialParameterSpecs.some(spec => spec.id === 'ParamTongue'));
  assert.ok(facialBindingPlans.some(plan => plan.id === 'mouth-tongue'));
  assert.equal(expressionParameterSpecs.some(spec => spec.id === 'ParamTongue'), false);
  assert.equal(expressionBindingPlans.some(plan => plan.id === 'tongue'), false);
  const seeded = seedExpressions(restSnapshot());
  assert.equal(Object.hasOwn(seeded.forms.get('expression-face')!.poses, 'tongue'), false);
});

test('缺少原舌或五官吐舌关键形时吐舌不可用，补齐后可用', () => {
  const tonguePreset = expressionPresets.find(item => item.id === 'tongue-out')!;
  const withoutTongue = seedExpressions(restSnapshot());
  const missing = presetAvailability(withoutTongue, tonguePreset);
  assert.equal(missing.available, false);
  assert.ok(missing.missing.some(reason => reason.includes('原舌')));

  const base = restSnapshot();
  base.layers.push(
    { ...base.layers[0], uuid: 'tongue-source', name: 'face/mouth/tongue', order: 10 },
    { ...base.layers[0], uuid: 'tongue-outer', name: 'face/mouth/tongue_outer', order: 11, visible: false, effectiveVisible: false },
  );
  let ready = authorFacialTonguePoses(seedFacialRig(base));
  ready = seedExpressions(ready);
  const state = presetAvailability(ready, tonguePreset);
  assert.equal(state.available, true, state.missing.join('、'));
});

/** 生成最小原生图层目录，供参数与绑定契约测试。 */
function restSnapshot() {
  const entries = ['eye', 'brow', 'mouth', 'hand-right', 'hand-left', 'cheek']
    .map(id => `<layer uuid="{${id}}" name="${id}" nodetype="paintlayer"/>`);
  const kra = zipSync({ 'maindoc.xml': strToU8(`<DOC><IMAGE width="64" height="64"><layers>${entries.join('')}</layers></IMAGE></DOC>`) });
  const { canvas, layers } = parseKraCatalog(kra);
  return initialAngleSnapshot(canvas, layers);
}

test('替换眼继承原虹膜的挂载与位移，但不复制原虹膜的隐藏状态', () => {
  const snapshot = seedExpressions(restSnapshot());
  const iris = snapshot.layers.find(l => l.uuid === 'eye')!;
  iris.name = 'face/iris';
  iris.bbox = [10, 10, 30, 30];
  snapshot.layers.find(l => l.uuid === 'cheek')!.bbox = [11, 11, 29, 29];
  snapshot.deformers.parents = { eye: 'eye-parent' };
  const eyes = resolveGroup(snapshot.forms, 'expression-eye-style');
  eyes.poses['eye-style-heart'] = { eye: { visible: false }, cheek: { visible: true } };
  const binding = snapshot.parameters.bindings[0];
  const bindingId = binding.id;
  const group = resolveGroup(snapshot.forms, binding.source);
  const key = Object.values(binding.keyforms).find(name => name !== 'rest')!;
  group.poses[key] = { eye: { cols: 1, rows: 1, points: [[12, 10], [32, 10], [12, 30], [32, 30]], visible: false } };
  const [source] = attachReplacements(snapshot);
  assert.equal(snapshot.deformers.parents.cheek, 'eye-parent');
  const follow = snapshot.parameters.bindings.find(binding => binding.id === 'expression-follow-' + bindingId)!;
  const slot = Object.entries(binding.keyforms).find(([, name]) => name === key)?.[0]!;
  const moved = resolveGroup(snapshot.forms, source).poses[follow.keyforms[slot]].cheek;
  assert.deepEqual(moved.points, [13, 11, 31, 11, 13, 29, 31, 29]);
  assert.equal(moved.visible, undefined);
});

test('预览张嘴不写回吐舌开关，组合和复位均保留默认值', () => {
  const catalog = buildExpressionCatalog(seedExpressions(restSnapshot()));
  for (const item of catalog.presets) item.available = true;
  const defaults = { ParamMouthOpenY: 0, ParamAngleX: 0 };
  const { portraits, checks } = galleryFrames(catalog, defaults);
  assert.equal(portraits.length, 16);
  assert.deepEqual(catalog.presets.find(p => p.id === 'tongue-out')!.params, { ParamTongue: 1 });
  assert.deepEqual(checks.at(-1)!.params, defaults);
  assert.deepEqual(checks[1].params, { ...defaults, ParamStar: 1, ParamEyeStyle: 5 });
});

test('缺少原舌时对照帧跳过吐舌组合，其余 14 项照常生成', () => {
  const catalog = buildExpressionCatalog(seedExpressions(seedFacialRig(restSnapshot())));
  for (const item of catalog.presets) if (item.id !== 'tongue-out') item.available = true;
  const defaults = { ParamMouthOpenY: 0 };
  const { portraits, checks } = galleryFrames(catalog, defaults);
  assert.equal(portraits.length, 15);
  assert.ok(!portraits.some(item => item.id === 'tongue-out'));
  assert.ok(!checks.some(item => item.id.includes('tongue') || item.id === 'closed-mouth'));
  assert.ok(checks.some(item => item.id === 'blush-heart'));
  assert.deepEqual(checks.at(-1)!.params, defaults);
});

test('旧漫画泪目迁移后保留原虹膜，泪珠和泪光独立叠加', () => {
  const snapshot = seedExpressions(restSnapshot());
  const eyes = resolveGroup(snapshot.forms, 'expression-eye-style').poses;
  const face = resolveGroup(snapshot.forms, 'expression-face').poses;
  eyes['eye-style-comic-tear'] = { eye: { visible: false } };
  face['tear-hold'] = { cheek: { visible: true } };
  face['tear-flow'] = { brow: { visible: true } };
  assert.ok(verifyBindingStep(snapshot).diagnostics.some(d => d.code === 'TEARS_HIDE_EYES'));
  preserveOriginalEyes(snapshot);
  const wet = eyes['eye-style-comic-tear'];
  assert.equal(wet.eye, undefined);
  assert.equal(wet.cheek.visible, true);
  assert.equal(wet.brow.visible, true);
  assert.ok(!verifyBindingStep(snapshot).diagnostics.some(d => d.code === 'TEARS_HIDE_EYES'));
});

test('差分绑定不允许修改上游挂载或接缝', () => {
  const base = seedExpressions(restSnapshot());
  const scope = expressionsEditScope(base, new Set(['hand-right']));
  scope.assertEdit(structuredClone(base));
  const moved = structuredClone(base);
  moved.deformers.parents = { 'hand-right': 'other-parent' };
  assert.throws(() => scope.assertEdit(moved));
  const glued = structuredClone(base);
  Object.assign(glued.deformers, { glues: [{ id: 'added' }] });
  assert.throws(() => scope.assertEdit(glued));
});

test('准备阶段写入 9 个表情参数和差分绑定且可重复执行', () => {
  const snapshot = restSnapshot();
  const seeded = seedExpressions(snapshot);
  assert.equal(seeded.parameters.parameters.filter(spec => expressionParameterSpecs.some(template => template.id === spec.id)).length,
    expressionParameterSpecs.length);
  for (const id of ['cheek', 'eye-style']) {
    assert.ok(seeded.parameters.bindings.some(binding => binding.id === id), id);
  }
  const again = seedExpressions(seeded);
  assert.deepEqual(again.parameters, seeded.parameters);
});

test('表情目录按素材可用性标记', () => {
  const snapshot = seedExpressions(restSnapshot());
  const expressions = buildExpressionCatalog(snapshot);
  assert.equal(expressions.presets.length, 15);
  assert.ok(expressions.presets.every(item => item.available === false));
  assert.equal(Object.keys(expressions.hotkeys).length, 15);
  assert.ok(expressions.groups.find(g => g.id === 'eye-style')?.members.includes('star-eyes'));
  assert.ok(expressions.presets.every(item => Object.keys(item.params)
    .every(id => id === 'ParamTongue' || expressionParameterSpecs.some(p => p.id === id))));
});

test('表情导出为 exp3 参数覆盖', () => {
  const preset = buildExpressionCatalog(restSnapshot()).presets.find(item => item.id === 'blush')!;
  assert.deepEqual(expressionDocument(preset).Parameters, [{ Id: 'ParamCheek', Value: 1, Blend: 'Add' }]);
});

test('步骤顺序固定在五官之后', () => {
  assert.deepEqual(expressionsSteps, [
    'step01_preparation', 'step02_artwork', 'step03_binding', 'step04_verify',
  ]);
});

test('快捷键冲突与失效引用会阻断验收', () => {
  const snapshot = seedExpressions(restSnapshot());
  const expressions = buildExpressionCatalog(snapshot);
  expressions.presets[0] = { ...expressions.presets[0], hotkey: 'KeyQ' };
  const conflict = validateExpressionCatalog(snapshot, expressions).filter(item => item.code === 'HOTKEY_CONFLICT');
  assert.equal(conflict.length, 0, '同一目录内只有一个预设占用 KeyQ');
  const broken = { ...expressions, hotkeys: { KeyZ: 'missing' } };
  assert.ok(validateExpressionCatalog(snapshot, broken).some(item => item.code === 'HOTKEY_TARGET'));
});

test('仅保留五种虹膜替换和泪目叠层', () => {
  const presets = buildExpressionCatalog(seedExpressions(restSnapshot())).presets;
  assert.equal(presets.find(item => item.id === 'money-eyes')?.eyeStyle?.replacement, 'iris');
  assert.equal(presets.filter(p => p.eyeStyle?.replacement === 'iris').length, 5);
  assert.deepEqual(presets.filter(p => p.category === 'eye').map(p => p.params.ParamEyeStyle).sort(), [1, 2, 3, 4, 5, 6]);
});

test('可用性要求全部必需姿势，共享组中未被绑定引用的姿势不算完成', () => {
  const snapshot = seedExpressions(restSnapshot());
  const face = resolveGroup(snapshot.forms, 'expression-face');
  const layer = snapshot.layers.find(item => item.name === 'cheek')!;
  const pose = () => ({ cols: 2, rows: 2, points: Array.from(buildRestLattice(layer.bbox!, 2, 2), (value, index) => value + (index % 2 ? 2 : 0)) });
  const eyes = resolveGroup(snapshot.forms, 'expression-eye-style');
  snapshot.forms.set('expression-eye-style', { ...eyes, poses: { ...eyes.poses, 'star-pupil': { [layer.uuid]: pose() } } });
  let catalog = buildExpressionCatalog(snapshot);
  assert.equal(catalog.presets.find(item => item.id === 'star-eyes')?.available, true);
  assert.equal(catalog.presets.find(item => item.id === 'star-sparkle')?.available, false);

  // 在共享组里塞入未绑定 keyform 的姿势，不能被算作已制作。
  const withPupil = resolveGroup(snapshot.forms, 'expression-face');
  snapshot.forms.set('expression-face', {
    ...withPupil,
    poses: { ...withPupil.poses, 'star-sparkle': { [layer.uuid]: pose() }, orphan: { [layer.uuid]: pose() } },
  });
  catalog = buildExpressionCatalog(snapshot);
  assert.equal(catalog.presets.find(item => item.id === 'star-sparkle')?.available, true);
  assert.equal(catalog.presets.find(item => item.id === 'star-eyes')?.available, true);
});

test('未绑定的 14 个必需表情阻断交付，吐舌按能力启用', () => {
  const snapshot = seedExpressions(restSnapshot());
  const expressions = buildExpressionCatalog(snapshot);
  const errors = validateExpressionCatalog(snapshot, expressions).filter(item => item.severity === 'error');
  assert.equal(errors.filter(item => item.code === 'REQUIRED_EXPRESSION_MISSING').length, 14);
  assert.ok(errors.some(item => item.code === 'REQUIRED_ASSET_MISSING'));
});

test('缺少原舌时只有吐舌标记不可用并给出警告', () => {
  const snapshot = seedExpressions(seedFacialRig(restSnapshot()));
  const catalog = buildExpressionCatalog(snapshot);
  const tongue = catalog.presets.find(item => item.id === 'tongue-out')!;
  assert.equal(tongue.available, false);
  assert.ok((tongue.missing ?? []).includes('缺少原舌'));
  const diagnostics = validateExpressionCatalog(snapshot, catalog);
  assert.ok(diagnostics.some(item => item.objectId === 'tongue-out'
    && item.severity === 'warning' && item.code === 'TONGUE_UNAVAILABLE'));
  assert.equal(diagnostics.some(item => item.objectId === 'tongue-out'
    && item.severity === 'error' && item.code === 'REQUIRED_EXPRESSION_MISSING'), false);
});
