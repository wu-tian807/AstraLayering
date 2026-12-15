import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { kraTaskPaths } from '../../shared/kra-paths.ts';
import { parseKraCatalog } from '../../shared/deformer/materials.ts';
import { resolveGroup } from '../../shared/deformer/mutate.js';
import { buildRestLattice } from '../../shared/deformer/uv-grid.js';
import { saveStepSnapshot } from '../../shared/deformer/snapshot.js';
import { initialAngleSnapshot } from '../../nine-axis/angles-step.ts';
import { stepContentVersion } from '../../facial-rig/preparation.ts';
import { facialRigSteps, seedFacialRig, seedFacialMouth, seedFacialBrows } from '../../shared/facial-rig.ts';
import { outerTongueUuid } from '../../facial-rig/tongue.ts';
import { authorFacialTonguePoses } from '../../facial-rig/tests/tongue-fixture.ts';
import {
  expressionBindingPlans, expressionFormGroups, type ExpressionDiagnostic,
} from '../../shared/expressions.ts';
import type { NodePoseForm } from '../../shared/deformer/types.js';
import type { AgentResult, AgentTask } from '../../shared/agents/dispatcher.ts';
import { readExpressionsSnapshot } from '../preparation.ts';
import { readExpressionsRuntime, registerRuntime } from '../export.ts';
import { readCubismSources } from '../../cubism-export/sources.ts';
import { validateExpressionsUpstream, validateFacialUpstream } from '../upstream.ts';
import { runWorkflow } from '../run.ts';

/** 外舌副本使用与程序一致的稳定 UUID。 */
const nativeOuterTongue = outerTongueUuid('native-tongue');

/** 原生图层定义；原始图层与上游 KRA 完全一致（外舌副本默认隐藏）。 */
const originalLayers = [
  ['native-tongue', 'face/mouth/tongue'],
  [nativeOuterTongue, 'face/mouth/tongue_outer'],
  ['native-upper-lip', 'face/mouth/upper_lip'],
  ['native-lower-lip', 'face/mouth/lower_lip'],
  ['eye', 'face/eye'], ['brow', 'face/brow'], ['mouth', 'face/mouth'], ['cheek', 'face/cheek'],
  ['hand-right', 'hand/hand-right'], ['hand-left', 'hand/hand-left'],
  ['arm-right', 'arm/arm-right'], ['arm-left', 'arm/arm-left'],
  ['sleeve-right', 'sleeve/sleeve-right'], ['sleeve-left', 'sleeve/sleeve-left'],
] as const;

/** 差分画稿新增图层；名称覆盖所有必需素材类别。 */
const drawnLayers = [
  ['drawn-cheek', 'expression/cheek'],
  ['drawn-tear-hold', 'expression/tear-hold'],
  ['drawn-tear-flow', 'expression/tear-flow'],
  ['drawn-anger', 'expression/anger-mark'],
  ['drawn-sweat', 'expression/sweat'],
  ['drawn-question', 'expression/question'],
  ['drawn-dark', 'expression/dark-face'],
  ['drawn-star-sparkle', 'expression/star-sparkle'],
  ['drawn-star-pupil', 'expression/star-pupil'],
  ['drawn-money', 'eye/eye-style-money'],
  ['drawn-dollar', 'eye/eye-style-dollar'],
  ['drawn-heart-eye', 'eye/eye-style-heart'],
  ['drawn-dizzy', 'eye/eye-style-dizzy'],
  ['drawn-comic', 'eye/eye-style-comic-tear'],
] as const;

/** 生成 KRA 的 maindoc.xml。 */
function kraXml(layers: readonly (readonly [string, string])[], visible: (uuid: string) => boolean) {
  const entries = layers.map(([uuid, name]) =>
    `<layer uuid="{${uuid}}" name="${name}" nodetype="paintlayer" visible="${visible(uuid) ? 1 : 0}" opacity="255" compositeop="normal" x="0" y="0"/>`);
  return `<DOC><IMAGE width="128" height="128"><layers>${entries.join('')}</layers></IMAGE></DOC>`;
}

/** 生成带合成图的最小 KRA。 */
async function kraBytes(layers: readonly (readonly [string, string])[], merged: Buffer,
  visible = (uuid: string) => !uuid.startsWith('drawn-') && uuid !== nativeOuterTongue) {
  return zipSync({ 'maindoc.xml': strToU8(kraXml(layers, visible)), 'mergedimage.png': merged });
}

/** 生成带原生图层像素文件的最小 KRA，供外舌副本迁移读取原舌像素。 */
function kraWithPixels(layers: readonly (readonly [string, string])[], merged: Buffer) {
  const entries = layers.map(([uuid, name], index) => {
    const visible = !uuid.startsWith('drawn-') && uuid !== nativeOuterTongue;
    return `<layer uuid="{${uuid}}" name="${name}" nodetype="paintlayer" visible="${visible ? 1 : 0}" opacity="255" compositeop="normal" filename="layer${index}" x="0" y="0"/>`;
  });
  const newline = String.fromCharCode(10);
  const files: Record<string, Uint8Array> = {
    'maindoc.xml': strToU8(`<DOC>${newline}<IMAGE width="128" height="128">${newline}<layers>${newline}${entries.join(newline)}${newline}</layers>${newline}</IMAGE>${newline}</DOC>`),
    'mergedimage.png': new Uint8Array(merged),
  };
  layers.forEach((_, index) => { files[`layers/layer${index}`] = new Uint8Array([0]); });
  return zipSync(files);
}

/**
 * 建立有效的新版八步五官验收上游：九轴快照、画稿继承、五官来源、链式继承记录与 step08 验证据。
 * 表情 section 只接受这一条上游，不再回退九轴或自动识别旧六步工程。
 */
async function prepareFacialUpstream(root: string, includeTongue = true): Promise<void> {
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(dirname(join(root, kraTaskPaths.characterAssembled)), { recursive: true });
  const merged = await sharp({ create: { width: 128, height: 128, channels: 4, background: '#ffddcc' } }).png().toBuffer();
  const layers = includeTongue
    ? originalLayers
    : originalLayers.filter(([uuid]) => !uuid.startsWith('native-tongue'));
  const kra = await kraBytes(layers, merged);
  await writeFile(join(root, kraTaskPaths.characterAssembled), kra);
  const { canvas } = parseKraCatalog(kra);
  const baseLayers = parseKraCatalog(kra).layers;
  const base = initialAngleSnapshot(canvas, baseLayers);
  await saveStepSnapshot(root, upstream, base);
  await writeFile(join(root, upstream, '.completed'), '');

  const artworkDoc = 'facial-rig/step01_artwork/character-facial.kra';
  const cleanDoc = 'facial-rig/step02_clean-overlays/character-facial.kra';
  for (const [step, document] of [['facial-rig/step01_artwork', artworkDoc], ['facial-rig/step02_clean-overlays', cleanDoc]] as const) {
    await mkdir(join(root, step), { recursive: true });
    await writeFile(join(root, document), kra);
    await saveStepSnapshot(root, step, base);
    await writeFile(join(root, step, '.completed'), '');
  }
  await writeFile(join(root, 'facial-rig/step01_artwork/source.json'), JSON.stringify({
    version: 1, step: upstream, document: artworkDoc, upstreamDocument: kraTaskPaths.characterAssembled, canvas,
  }) + '\n');
  await writeFile(join(root, 'facial-rig/step02_clean-overlays/source.json'), JSON.stringify({
    version: 1, step: upstream, document: cleanDoc, upstreamDocument: kraTaskPaths.characterAssembled, canvas,
  }) + '\n');
  const prepared = authorFacialTonguePoses(seedFacialRig(base, 0));
  for (const id of facialRigSteps.slice(2)) {
    const step = 'facial-rig/' + id;
    await mkdir(join(root, step), { recursive: true });
    await saveStepSnapshot(root, step, prepared);
    await writeFile(join(root, step, '.completed'), '');
    if (id === 'step91_legacy-preparation') {
      await writeFile(join(root, step, 'source.json'), JSON.stringify({
        version: 1, step: upstream, document: cleanDoc, upstreamDocument: kraTaskPaths.characterAssembled, canvas,
      }) + '\n');
    }
  }
  const facialStep = 'facial-rig/step95_legacy-verify';
  await writeFile(join(root, facialStep, 'validation.json'), JSON.stringify({
    stage: 'all', diagnostics: [],
  }) + '\n');
}

/** 读取 step02 副本并写入全部差分图层，模拟 Krita 保存。 */
async function drawArtwork(task: string, includeTongue = true): Promise<void> {
  const step = join(task, 'expressions/step02_artwork');
  const copyPath = join(step, 'character.kra');
  const entries = unzipSync(await readFile(copyPath));
  const merged = Buffer.from(entries['mergedimage.png']);
  // 原始图层必须逐项保留；新增图层在默认状态隐藏。
  const original = includeTongue ? originalLayers : originalLayers.filter(([uuid]) => !uuid.startsWith('native-tongue'));
  const all = [...original, ...drawnLayers];
  await writeFile(copyPath, await kraBytes(all, merged));
  await mkdir(join(step, 'layers'), { recursive: true });
  for (const [uuid] of all) await writeFile(join(step, 'layers', uuid + '.png'), merged);
  await writeFile(join(step, 'notes.md'), '已补绘 15 项差分');
}

/** 把姿势名映射到 step02 新增的实际图层名。 */
function targetLayer(pose: string): string {
  if (pose === 'tongue') return 'face/mouth/tongue';
  if (pose.startsWith('eye-style')) return 'eye/' + pose;
  return 'expression/' + pose;
}

/** 在绑定步骤写入全部契约姿势；每个姿势都产生可见顶点位移。 */
async function authorAllPoses(task: string, delta = 4) {
  const step = 'expressions/step03_binding';
  const document = 'expressions/step02_artwork/character.kra';
  const { snapshot } = await readExpressionsSnapshot(task, step, document);
  const byName = new Map(snapshot.layers.map(layer => [layer.name, layer]));
  const pose = (layerName: string): NodePoseForm => {
    const layer = byName.get(layerName);
    assert.ok(layer?.bbox, '缺少姿势目标图层：' + layerName);
    const points = Array.from(buildRestLattice(layer.bbox!, 2, 2), (value, index) => value + (index % 2 ? delta : -delta));
    return { cols: 2, rows: 2, points };
  };
  for (const plan of expressionBindingPlans) {
    const group = resolveGroup(snapshot.forms, plan.source);
    const poses = { ...group.poses };
    for (const [index, name] of (plan.requiredPoses ?? plan.poses).entries()) {
      const layerName = targetLayer(name);
      const layer = byName.get(layerName);
      assert.ok(layer, '缺少姿势目标图层：' + layerName);
      poses[name] = { [layer.uuid]: pose(layerName) };
    }
    snapshot.forms.set(plan.source, { ...group, poses });
  }
  await saveStepSnapshot(task, step, snapshot);
  await writeFile(join(task, step, 'notes.md'),
    '已完成 15 个表情，含 5 种虹膜替换和泪目叠层。\n');
}

/** 收集验收错误。 */
const errorsOf = (diagnostics: ExpressionDiagnostic[]) =>
  diagnostics.filter(item => item.severity === 'error');

const success = { text: '{"error":null}', harness: 'claude' } as AgentResult;
const galleryFixture = async (_context: unknown, _catalog: unknown, dir: string) => {
  for (const file of ['expressions-overview.png', 'expressions-checks.png']) await writeFile(join(dir, file), 'fixture');
  await writeFile(join(dir, 'gallery.json'), '{"frames":[]}\n');
};
const runFixture = (task: string, root: string) => ({
  version: 1 as const, from: 'nine-axis' as const, to: 'nine-axis' as const, jobs: 1, status: 'completed' as const,
  createdAt: '', updatedAt: '', sections: {},
});
/** 驱动夹具完成准备、画稿、绑定与验收。 */
async function completeExpressionsFixture(task: string, root: string, includeTongue = true) {
  await prepareFacialUpstream(task, includeTongue);
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() { await drawArtwork(task, includeTongue); return success; } },
  });
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_binding' }, {
    agents: { async run() { await authorAllPoses(task); return success; } },
  });
  await runWorkflow({ name: 'demo', dir: root, step: 'step04_verify' }, { gallery: galleryFixture });
}

test('自由口型和眉毛可直接交付表情，保留自定义轴、姿势名并拦截过期继承', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-modern-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task, false);
  for (const id of facialRigSteps.slice(4)) await rm(join(task, 'facial-rig', id), { recursive: true });
  const upstream = 'nine-axis/step03_angles/model';
  const art = 'facial-rig/step01_artwork', clean = 'facial-rig/step02_clean-overlays';
  const mouth = 'facial-rig/step03_mouth', brows = 'facial-rig/step04_brows';
  const doc = clean + '/character-facial.kra';
  for (const [step, prev, kra] of [[art, upstream, kraTaskPaths.characterAssembled], [clean, art, art + '/character-facial.kra']]) {
    const path = join(task, step, 'source.json');
    const source = JSON.parse(await readFile(path, 'utf8'));
    source.inputVersion = await stepContentVersion(task, prev, kra);
    await writeFile(path, JSON.stringify(source));
  }
  const { snapshot } = await readExpressionsSnapshot(task, clean, doc);
  const model = seedFacialMouth(snapshot, 0.25);
  const binding = model.parameters.bindings.find(entry => entry.id === 'mouth-shape')!;
  binding.axes.reverse();
  const group = resolveGroup(model.forms, binding.source);
  const old = binding.keyforms['3,2'];
  group.poses.custom = { mouth: { cols: 1, rows: 1, points: [[0, 0], [128, 0], [0, 130], [128, 130]] } };
  binding.keyforms = Object.fromEntries(Object.entries(binding.keyforms)
    .map(([slot, name]) => [slot.split(',').reverse().join(','), name === old ? 'custom' : name]));
  await rm(join(task, brows), { recursive: true });
  for (const [step, previous, rig] of [[mouth, clean, model], [brows, mouth, seedFacialBrows(model)]] as const) {
    await saveStepSnapshot(task, step, rig);
    await writeFile(join(task, step, '.completed'), '');
    await writeFile(join(task, step, 'validation.json'), JSON.stringify({ stage: step.split('_').at(-1), authoredPoses: ['custom'] }));
    await writeFile(join(task, step, 'inheritance.json'), JSON.stringify({ version: await stepContentVersion(task, previous) }));
    assert.equal((await validateFacialUpstream(task)).step, step);
    const exported = await readCubismSources(task, runFixture(task, root));
    assert.equal(exported.rig?.parameters.bindings.find(entry => entry.id === 'mouth-shape')?.keyforms['2,3'], 'custom');
  }
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() { await drawArtwork(task, false); return success; } },
  });
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_binding' }, {
    agents: { async run() { await authorAllPoses(task); return success; } },
  });
  await runWorkflow({ name: 'demo', dir: root, step: 'step04_verify' }, { gallery: galleryFixture });
  const result = await readCubismSources(task, runFixture(task, root));
  assert.equal(Object.keys(result.expressionsRuntime!.files).length, 14);
  assert.equal(result.rig!.parameters.bindings.find(entry => entry.id === 'mouth-shape')!.keyforms['2,3'], 'custom');
  await writeFile(join(task, brows, 'inheritance.json'), JSON.stringify({ version: '0'.repeat(64) }));
  await assert.rejects(validateFacialUpstream(task), /继承记录已失效/);
  const stale = await readCubismSources(task, runFixture(task, root));
  assert.equal(stale.expressionsRuntime, undefined);
  assert.ok(stale.diagnostics.some(item => item.code === 'EXPRESSIONS_SOURCE_STALE'));
});

test('画稿可仅登记已有的非标准命名差分，按 UUID 核对像素并进入绑定清单', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-reuse-native-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);
  const path = join(task, 'facial-rig/step02_clean-overlays/character-facial.kra');
  const merged = Buffer.from(unzipSync(await readFile(path))['mergedimage.png']);
  await writeFile(path, await kraBytes([...originalLayers, ['drawn-native', '表情/特效 A']], merged));
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  const dir = join(task, 'expressions/step02_artwork');
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() {
      await mkdir(join(dir, 'layers'), { recursive: true });
      for (const [id] of [...originalLayers, ['drawn-native']]) await writeFile(join(dir, 'layers', id + '.png'), merged);
      await writeFile(join(dir, 'notes.md'), '复用已有差分');
      return { ...success, text: JSON.stringify({ error: null, reused: ['drawn-native'] }) };
    } },
  });
  const report = JSON.parse(await readFile(join(dir, 'artwork.json'), 'utf8'));
  assert.equal(report.layers.added, 0);
  assert.deepEqual(report.assetIds, ['drawn-native']);
  const manifest = JSON.parse(await readFile(join(dir, 'expressions_parts_manifest.json'), 'utf8'));
  assert.ok(manifest.groups.face.some((layer: { uuid: string }) => layer.uuid === 'drawn-native'));
});

test('表情差分 section 贯通全部差分并生成运行包', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);

  const preparation = await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  assert.match(preparation, /step01_preparation/);
  const step01 = join(task, 'expressions/step01_preparation');
  for (const name of ['deformers.json', 'parameters.json', 'source.json', 'expressions_parts_manifest.json', 'notes.md']) {
    assert.ok((await stat(join(step01, name))).size > 0, name);
  }
  const parameters = JSON.parse(await readFile(join(step01, 'parameters.json'), 'utf8'));
  assert.equal(parameters.parameters.some((spec: { id: string }) => spec.id.startsWith('ParamHand')), false);

  let artworkCalls = 0;
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run(agent: AgentTask) {
      artworkCalls++;
      assert.equal(agent.step, 'expressions_artwork');
      assert.ok(agent.tools!.some(tool => tool.name === 'inspect_paramaters'));
      assert.ok(agent.prompt.includes('差分画稿'));
      await drawArtwork(task);
      return success;
    } },
  });
  assert.equal(artworkCalls, 1);
  const step02 = join(task, 'expressions/step02_artwork');
  assert.ok((await stat(join(step02, 'character.kra'))).size > 0);
  const artwork = JSON.parse(await readFile(join(step02, 'artwork.json'), 'utf8'));
  assert.equal(artwork.neutralPreserved, true);
  assert.equal(errorsOf(artwork.diagnostics).length, 0);
  assert.ok(artwork.layers.added >= drawnLayers.length);
  const manifest = JSON.parse(await readFile(join(step02, 'expressions_parts_manifest.json'), 'utf8'));
  assert.ok(manifest.groups.face.some((layer: { uuid: string }) => layer.uuid === 'drawn-cheek'));

  let calls = 0;
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_binding' }, { agents: { async run(agent: AgentTask) {
    calls++;
    assert.equal(agent.step, 'expressions_binding');
    assert.ok(agent.tools!.some(tool => tool.name === 'inspect_paramaters'));
    assert.ok(agent.prompt.length > 0);
    assert.ok(agent.tools!.some(tool => tool.name === 'edit_form'));
    await authorAllPoses(task);
    return success;
  } } });
  assert.equal(calls, 1);
  const binding = JSON.parse(await readFile(join(task, 'expressions/step03_binding/validation.json'), 'utf8'));
  assert.equal(errorsOf(binding.diagnostics).length, 0);

  const step03 = join(task, 'expressions/step03_binding');
  // 表情阶段不再生成内容哈希、版本摘要或继承收据。
  for (const path of [
    'expressions/step01_preparation/inheritance.json',
    'expressions/step02_artwork/inheritance.json',
    'expressions/step03_binding/inheritance.json',
    'expressions/step02_artwork/upstream-artwork.sha256',
    'expressions/step04_verify/library.sha256',
  ]) await assert.rejects(stat(join(task, path)), { code: 'ENOENT' });
  const source01 = JSON.parse(await readFile(join(task, 'expressions/step01_preparation/source.json'), 'utf8'));
  assert.equal('inputVersion' in source01, false);
  assert.equal('artworkVersion' in source01, false);
  // 关键形按归属保存：准备/画稿步骤不复制可编辑组，绑定步骤拥有显隐组，验收步骤只拥有跟随组。
  await assert.rejects(stat(join(task, 'expressions/step01_preparation/forms/expression-face.json')), { code: 'ENOENT' });
  await assert.rejects(stat(join(task, 'expressions/step02_artwork/forms/expression-face.json')), { code: 'ENOENT' });
  assert.ok((await stat(join(step03, 'forms/expression-face.json'))).size > 0);
  assert.ok((await stat(join(step03, 'forms/expression-eye-style.json'))).size > 0);
  const ownerSnapshot = await readExpressionsSnapshot(task, 'expressions/step03_binding');
  const cheekBinding = ownerSnapshot.snapshot.parameters.bindings.find(binding => binding.id === 'cheek')!;
  assert.equal(cheekBinding.source, 'expression-face');

  const gallery = async (_context: unknown, _catalog: unknown, dir: string) => {
    for (const file of ['expressions-overview.png', 'expressions-checks.png', 'gallery.json']) await writeFile(join(dir, file), 'fixture');
  };
  const summary = await runWorkflow({ name: 'demo', dir: root, step: 'step04_verify' }, { gallery });
  assert.match(summary, /step04_verify/);
  const step04 = join(task, 'expressions/step04_verify');
  for (const name of ['expressions.json', 'validation.json', 'vtube.json', 'expressions-overview.svg']) {
    assert.ok((await stat(join(step04, name))).size > 0, name);
  }
  const expressions = JSON.parse(await readFile(join(step04, 'expressions.json'), 'utf8'));
  assert.equal(expressions.presets.find((item: { id: string }) => item.id === 'blush').available, true);
  assert.equal(expressions.presets.find((item: { id: string }) => item.id === 'money-eyes').available, true);
  assert.equal(expressions.presets.find((item: { id: string }) => item.id === 'dollar-eyes').available, true);
  const validation = JSON.parse(await readFile(join(step04, 'validation.json'), 'utf8'));
  assert.equal(errorsOf(validation.diagnostics).length, 0);
  assert.equal(validation.expressions.available, 15);
  const vtube = JSON.parse(await readFile(join(step04, 'vtube.json'), 'utf8'));
  for (const [id, limit] of [['ParamEyeStyle', 6], ['ParamStar', 1]]) {
    const mapping = vtube.ParameterSettings.find((setting: { OutputLive2D: string }) => setting.OutputLive2D === id);
    assert.equal(mapping.OutputRangeUpper, limit);
    assert.equal(mapping.InputRangeUpper, limit);
  }

  // 修改已验收的目录后必须拒绝导出。
  const { snapshot } = await readExpressionsSnapshot(task, 'expressions/step04_verify');
  const faceGroup = resolveGroup(snapshot.forms, 'expression-face');
  assert.equal(Object.hasOwn(faceGroup.poses, 'tongue'), false, '表情阶段不再重复制作吐舌姿势');
  assert.equal(snapshot.parameters.bindings.some(b => b.id === 'expression-tongue-retract'), false);
  const tongueBinding = snapshot.parameters.bindings.find(b => b.id === 'mouth-tongue');
  assert.deepEqual(tongueBinding?.axes.map(axis => axis.parameterId), ['ParamTongue', 'ParamMouthOpenY']);
  assert.ok(snapshot.layers.some(layer => layer.name === 'face/mouth/tongue_outer' && !layer.visible));
  const runtime = await readExpressionsRuntime(task, snapshot);
  const run = { version: 1, from: 'nine-axis', to: 'nine-axis', jobs: 1, status: 'completed',
    createdAt: '', updatedAt: '', sections: {} } as const;
  const sources = await readCubismSources(task, run);
  assert.equal(sources.document, join(step02, 'character.kra'));
  assert.equal(Object.keys(sources.expressionsRuntime?.files ?? {}).length, 15);
  assert.ok(runtime.runtime?.files['expressions/blush.exp3.json']);
  const metadata = { FileReferences: {} as { Motions?: Record<string, { File: string }[]> } };
  registerRuntime(metadata, runtime.runtime!);
  assert.equal(metadata.FileReferences.Motions, undefined);
  // A second task can reuse artwork and bindings without dispatch or motion assets.
  const second = join(root, 'reuse');
  // Preserve the exact KRA bytes, including ZIP timestamps, and the matching facial receipts.
  for (const directory of ['nine-axis', 'facial-rig', 'character-assembly']) {
    await cp(join(task, directory), join(second, directory), { recursive: true });
  }
  await cp(join(step02, 'character.kra'), join(second, 'expressions/step02_artwork/character.kra'));
  await cp(join(step02, 'layers'), join(second, 'expressions/step02_artwork/layers'), { recursive: true });
  const options = { name: 'reuse', dir: root, reuseFrom: 'demo' };
  await assert.rejects(runWorkflow(options, { gallery: async () => { throw Error('WebGL unavailable'); } }), /WebGL unavailable/);
  await assert.rejects(stat(join(second, 'expressions/step04_verify/.completed')), { code: 'ENOENT' });
  await runWorkflow(options, { gallery });
  const reused = JSON.parse(await readFile(join(second, 'expressions/step04_verify/validation.json'), 'utf8'));
  assert.equal(reused.expressions.available, 15);
  for (const key of ['outputVersion', 'catalogVersion', 'artworkVersion']) assert.equal(key in reused, false);
  const reuseStep04 = await readExpressionsSnapshot(second, 'expressions/step04_verify');
  assert.ok(JSON.parse(await readFile(join(second, 'expressions/step04_verify/forms/expression-follow.json'), 'utf8')).poses);
  assert.equal(reuseStep04.snapshot.parameters.bindings.find(binding => binding.id === 'cheek')!.source,
    'expressions/step03_binding/forms/expression-face.json');
  assert.equal(runtime.runtime?.files['expressions/money-eyes.exp3.json'] &&
    (runtime.runtime.files['expressions/money-eyes.exp3.json'] as { Parameters: { Blend: string }[] }).Parameters[0].Blend, 'Overwrite');
  // 修改目录内容（表情参数越界）后实际校验阻断验收与导出。
  const broken = structuredClone(expressions);
  broken.presets[0].params = { ParamCheek: 5 };
  await writeFile(join(step04, 'expressions.json'), JSON.stringify(broken, null, 2) + '\n');
  const stale = await readExpressionsRuntime(task, snapshot);
  assert.ok(stale.diagnostics.some(item => item.severity === 'error' && item.code === 'PARAMETER_RANGE'));
  const blocked = await readCubismSources(task, run);
  assert.equal(blocked.expressionsRuntime, undefined);
  assert.ok(blocked.diagnostics.some(item => item.severity === 'blocker' && item.code === 'EXPRESSIONS_SOURCE_STALE'));

  // 已完成步骤在重复调用时复用，不再启动 agent。
  calls = 0;
  await runWorkflow({ name: 'demo', dir: root }, { gallery, agents: { async run() { calls++; return success; } } });
  assert.equal(calls, 0);
  await assert.rejects(stat(join(step04, 'forms/expression-face.json')), { code: 'ENOENT' });
  for (const path of ['inheritance.json', 'library.sha256']) await assert.rejects(stat(join(step04, path)), { code: 'ENOENT' });
});

test('step02 缺少新增差分图层时拒绝完成并保留可续跑状态', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-artwork-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });

  let calls = 0;
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() {
      calls++;
      await writeFile(join(task, 'expressions/step02_artwork/notes.md'), '只复制，未补绘\n');
      return success;
    } },
  }), /没有新增任何图层|缺少新增素材图层/);
  assert.equal(calls, 3, '程序会按 checkedTurn 返修两次');
  await assert.rejects(stat(join(task, 'expressions/step02_artwork/.completed')), { code: 'ENOENT' });
  assert.ok((await stat(join(task, 'expressions/step02_artwork/character.kra'))).size > 0, '画稿副本保留供续跑');

  const empty = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#00000000' } }).png().toBuffer();
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() {
      await drawArtwork(task);
      await writeFile(join(task, 'expressions/step02_artwork/layers/drawn-cheek.png'), empty);
      return success;
    } },
  }), /没有可见像素.*drawn-cheek/);
  await assert.rejects(stat(join(task, 'expressions/step02_artwork/.completed')), { code: 'ENOENT' });
  // 中断后继续：同一份副本上补绘即可完成。
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() { await drawArtwork(task); return success; } },
  });
  assert.ok((await stat(join(task, 'expressions/step02_artwork/.completed'))).size >= 0);
});

test('step03 缺少必需绑定姿势时拒绝完成', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-binding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() { await drawArtwork(task); return success; } },
  });
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step03_binding' }, {
    agents: { async run() {
      await writeFile(join(task, 'expressions/step03_binding/notes.md'), 'fixture notes\n');
      return success;
    } },
  }), /最小样例缺少|缺少必需姿势|缺少.*姿势/);
  await assert.rejects(stat(join(task, 'expressions/step03_binding/.completed')), { code: 'ENOENT' });
});

test('缺少有效五官验收时不再回退九轴', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-no-facial-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  // 只建立九轴快照，没有 facial-rig/step06_verify。
  const upstream = 'nine-axis/step03_angles/model';
  await mkdir(join(root, upstream), { recursive: true });
  await mkdir(dirname(join(root, kraTaskPaths.characterAssembled)), { recursive: true });
  const merged = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const kra = await kraBytes(originalLayers, merged);
  await writeFile(join(root, kraTaskPaths.characterAssembled), kra);
  const { canvas, layers } = parseKraCatalog(kra);
  await saveStepSnapshot(root, upstream, initialAngleSnapshot(canvas, layers));
  await writeFile(join(root, upstream, '.completed'), '');
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' }),
    /facial-rig\/step03_mouth/);
});

test('五官验收记录失效时拒绝开始表情制作', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-stale-facial-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);
  await writeFile(join(task, 'facial-rig/step95_legacy-verify/validation.json'),
    JSON.stringify({ stage: 'all', diagnostics: [{ severity: 'error', code: 'BROKEN', message: '失败' }] }) + '\n');
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' }), /验收记录仍包含错误/);
});

test('旧六步五官工程不会自动识别，也不会伪造新步骤完成标记', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-legacy-six-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  for (const id of ['step01_preparation', 'step02_eyes', 'step03_brows', 'step04_mouth', 'step05_smile', 'step06_verify']) {
    await mkdir(join(task, 'facial-rig', id), { recursive: true });
    await writeFile(join(task, 'facial-rig', id, '.completed'), '');
  }
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' }),
    /step95_legacy-verify[\s\S]*旧六步/);
  await assert.rejects(stat(join(task, 'facial-rig/step95_legacy-verify')), { code: 'ENOENT' });
});

test('缺少原舌时其余 14 项正常验收、预览与导出', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-no-tongue-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await completeExpressionsFixture(task, root, false);
  const step04 = join(task, 'expressions/step04_verify');
  const expressions = JSON.parse(await readFile(join(step04, 'expressions.json'), 'utf8'));
  const tongue = expressions.presets.find((item: { id: string }) => item.id === 'tongue-out');
  assert.equal(tongue.available, false);
  assert.ok(tongue.missing.includes('缺少原舌'));
  assert.equal(expressions.presets.filter((item: { available: boolean }) => item.available).length, 14);
  const validation = JSON.parse(await readFile(join(step04, 'validation.json'), 'utf8'));
  assert.equal(errorsOf(validation.diagnostics).length, 0);
  assert.equal(validation.expressions.available, 14);
  assert.ok(validation.diagnostics.some((item: { code: string }) => item.code === 'TONGUE_UNAVAILABLE'));
  await assert.rejects(stat(join(step04, 'expressions-tongue.png')), { code: 'ENOENT' });
  await assert.rejects(stat(join(step04, 'portraits/tongue-out.png')), { code: 'ENOENT' });
  assert.ok(JSON.parse(await readFile(join(step04, 'gallery.json'), 'utf8')).frames.every((frame: { id: string }) =>
    !frame.id.includes('tongue') && frame.id !== 'closed-mouth'));
  const { snapshot } = await readExpressionsSnapshot(task, 'expressions/step04_verify');
  const runtime = await readExpressionsRuntime(task, snapshot);
  assert.equal(Object.keys(runtime.runtime?.files ?? {}).length, 14);
  assert.equal(runtime.runtime?.files['expressions/tongue-out.exp3.json'], undefined);
  const sources = await readCubismSources(task, runFixture(task, root));
  assert.equal(Object.keys(sources.expressionsRuntime?.files ?? {}).length, 14);
  assert.equal(sources.diagnostics.some(item => item.severity === 'blocker'), false);
});

test('上游退出完成状态、缺失依赖与修改目录都被同一有效性判定阻断', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-upstream-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await completeExpressionsFixture(task, root);
  const run = runFixture(task, root);
  const blocked = async (matcher: RegExp) => {
    await assert.rejects(() => validateExpressionsUpstream(task), matcher);
    let sources;
    try {
      sources = await readCubismSources(task, run);
    } catch (error) {
      assert.match((error as Error).message, matcher);
      return;
    }
    assert.equal(sources.expressionsRuntime, undefined);
    assert.ok(sources.diagnostics.some(item => item.severity === 'blocker' && matcher.test(item.message + item.code)));
    assert.equal(sources.rig?.parameters.parameters.some(spec => spec.id === 'ParamCheek') ?? false, false);
  };

  // 上游退出完成状态：step95_legacy-verify 从 completed 改为 running。
  const marker = join(task, 'facial-rig/step95_legacy-verify/.completed');
  const running = join(task, 'facial-rig/step95_legacy-verify/.running');
  await renamePath(marker, running);
  await blocked(/facial-rig\/step95_legacy-verify/);
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' }),
    /facial-rig\/step95_legacy-verify/);
  // 生产校验失败会把待重跑步骤标记为 running；恢复完成标记以继续其他阻断用例。
  for (const id of ['step01_preparation', 'step02_artwork', 'step03_binding', 'step04_verify']) {
    const runningStep = join(task, 'expressions', id, '.running');
    const completedStep = join(task, 'expressions', id, '.completed');
    if (await stat(runningStep).then(() => true, () => false)) await renamePath(runningStep, completedStep);
  }
  await renamePath(running, marker);

  // 缺失依赖：五官关键形与表情绑定拥有的关键形被移除。
  const facialForm = join(task, 'facial-rig/step95_legacy-verify/forms/facial-mouth.json');
  const facialBytes = await readFile(facialForm);
  await rm(facialForm);
  await blocked(/无法读取|不存在|missing|ENOENT/);
  await writeFile(facialForm, facialBytes);

  const expressionForm = join(task, 'expressions/step03_binding/forms/expression-face.json');
  const expressionBytes = await readFile(expressionForm);
  await rm(expressionForm);
  await blocked(/无法读取|不存在|missing|ENOENT/);
  await writeFile(expressionForm, expressionBytes);

  // 修改目录：KRA 原生图层目录缺少绑定引用的绘制层。
  const artwork = join(task, 'expressions/step02_artwork/character.kra');
  const original = await readFile(artwork);
  const entries = unzipSync(original);
  const merged = Buffer.from(entries['mergedimage.png']);
  const layers = [...originalLayers, ...drawnLayers].filter(([uuid]) => uuid !== 'drawn-cheek');
  await writeFile(artwork, await kraBytes(layers, merged));
  await blocked(/cheek|target|图层|快照/);
  await writeFile(artwork, original);
});

test('绑定步骤中断续跑保留草稿，显式重试重建拥有者关键形', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-resume-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await prepareFacialUpstream(task);
  await runWorkflow({ name: 'demo', dir: root, step: 'step01_preparation' });
  await runWorkflow({ name: 'demo', dir: root, step: 'step02_artwork' }, {
    agents: { async run() { await drawArtwork(task); return success; } },
  });
  let calls = 0;
  await assert.rejects(() => runWorkflow({ name: 'demo', dir: root, step: 'step03_binding' }, {
    agents: { async run() {
      calls++;
      await authorAllPoses(task);
      await rm(join(task, 'expressions/step03_binding/notes.md'));
      return success;
    } },
  }), /notes\.md/);
  assert.equal(calls, 3);
  await assert.rejects(stat(join(task, 'expressions/step03_binding/.completed')), { code: 'ENOENT' });
  const draft = await readExpressionsSnapshot(task, 'expressions/step03_binding');
  assert.ok(Object.values(resolveGroup(draft.snapshot.forms, 'expression-face').poses.cheek).length > 0);
  await writeFile(join(task, 'expressions/step03_binding/notes.md'), '继续已有绑定草稿\n');
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_binding', resume: true }, {
    agents: { async run() { return success; } },
  });
  const continued = await readExpressionsSnapshot(task, 'expressions/step03_binding');
  assert.deepEqual(resolveGroup(continued.snapshot.forms, 'expression-face').poses,
    resolveGroup(draft.snapshot.forms, 'expression-face').poses);
  assert.ok((await stat(join(task, 'expressions/step03_binding/.completed'))).size >= 0);

  // 显式重试归档旧草稿并从画稿前驱重建，仍只由绑定步骤拥有可编辑组。
  await runWorkflow({ name: 'demo', dir: root, step: 'step03_binding', retry: true }, {
    agents: { async run() { await authorAllPoses(task); return success; } },
  });
  const retries = await readdir(join(task, 'expressions/.retries'));
  assert.ok(retries.some(name => name.startsWith('step03_binding-')));
  assert.ok((await stat(join(task, 'expressions/step03_binding/forms/expression-face.json'))).size > 0);
  await assert.rejects(stat(join(task, 'expressions/step03_binding/forms/expression-follow.json')), { code: 'ENOENT' });

  // 验收阶段中断半成品可继续补齐自己的跟随组与报告，不复制绑定步骤拥有的关键形。
  await runWorkflow({ name: 'demo', dir: root, step: 'step04_verify' }, { gallery: galleryFixture });
  const verify = join(task, 'expressions/step04_verify');
  await rm(join(verify, 'forms/expression-follow.json'));
  await rm(join(verify, 'validation.json'));
  await rm(join(verify, '.completed'));
  await writeFile(join(verify, '.running'), '');
  await runWorkflow({ name: 'demo', dir: root, step: 'step04_verify' }, { gallery: galleryFixture });
  await stat(join(verify, '.completed'));
  assert.ok((await stat(join(verify, 'forms/expression-follow.json'))).size > 0);
  assert.ok((await stat(join(verify, 'validation.json'))).size > 0);
  assert.deepEqual((await readdir(join(verify, 'forms'))).sort(), ['expression-follow.json']);
});

/** 重命名步骤标记，Windows 下通过复制删除避免文件占用差异。 */
async function renamePath(from: string, to: string) {
  await cp(from, to);
  await rm(from);
}

test('旧六步画稿通过显式复用补齐外舌副本并保持幂等与草稿保护', async t => {
  const root = await mkdtemp(join(tmpdir(), 'expressions-legacy-reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = join(root, 'demo');
  await completeExpressionsFixture(task, root);
  const legacy = join(root, 'legacy');
  await mkdir(join(legacy, 'nine-axis/legacy'), { recursive: true });
  await cp(join(task, 'expressions'), join(legacy, 'expressions'), { recursive: true });
  const sourceEntries = unzipSync(await readFile(join(task, 'expressions/step02_artwork/character.kra')));
  const merged = Buffer.from(sourceEntries['mergedimage.png']);
  const legacyBase = originalLayers.filter(([uuid]) => uuid !== nativeOuterTongue);
  const legacyArtworkLayers = [...legacyBase, ...drawnLayers];
  const legacyArtwork = kraWithPixels(legacyArtworkLayers, merged);
  await writeFile(join(legacy, 'expressions/step02_artwork/character.kra'), legacyArtwork);
  const legacyDocument = 'nine-axis/legacy/character.kra';
  await writeFile(join(legacy, legacyDocument), kraWithPixels(legacyBase, merged));
  const { canvas } = parseKraCatalog(legacyArtwork);
  await writeFile(join(legacy, 'expressions/step01_preparation/source.json'), JSON.stringify({
    version: 1, kind: 'expressions-source', step: 'facial-rig/step06_verify',
    document: legacyDocument, canvas, preparedAt: '',
  }) + '\n');

  const target = join(root, 'target');
  for (const directory of ['nine-axis', 'facial-rig', 'character-assembly']) {
    await cp(join(task, directory), join(target, directory), { recursive: true });
  }
  await mkdir(join(target, 'expressions/step02_artwork'), { recursive: true });
  await cp(join(task, 'expressions/step02_artwork/layers'), join(target, 'expressions/step02_artwork/layers'), { recursive: true });
  const future = new Date(Date.now() + 3_600_000);
  for (const name of await readdir(join(target, 'expressions/step02_artwork/layers'))) {
    await utimes(join(target, 'expressions/step02_artwork/layers', name), future, future);
  }
  await runWorkflow({ name: 'target', dir: root, reuseFrom: 'legacy' }, { gallery: galleryFixture });
  const targetArtwork = join(target, 'expressions/step02_artwork/character.kra');
  const migrated = parseKraCatalog(await readFile(targetArtwork));
  const tongues = migrated.layers.filter(layer => layer.name.endsWith('/tongue_outer'));
  assert.equal(tongues.length, 1);
  assert.equal(tongues[0].uuid, nativeOuterTongue);
  assert.equal(tongues[0].visible, false);
  assert.equal(migrated.layers.length, legacyArtworkLayers.length + 1);
  assert.ok((await readFile(join(legacy, 'expressions/step02_artwork/character.kra'))).equals(legacyArtwork));
  const validation = JSON.parse(await readFile(join(target, 'expressions/step04_verify/validation.json'), 'utf8'));
  assert.equal(validation.expressions.available, 15);

  // 幂等：移除完成标记后复用已迁移副本，不重复创建外舌。
  await rm(join(target, 'expressions/step02_artwork/.completed'));
  await runWorkflow({ name: 'target', dir: root, reuseFrom: 'legacy', step: 'step02_artwork' });
  const again = parseKraCatalog(await readFile(targetArtwork));
  assert.equal(again.layers.filter(layer => layer.name.endsWith('/tongue_outer')).length, 1);
  assert.equal(again.layers.length, migrated.layers.length);

  // 草稿保护：出现其他图层改动时拒绝覆盖并保留原文件。
  const extra = kraWithPixels([...legacyArtworkLayers, [nativeOuterTongue, 'face/mouth/tongue_outer'], ['extra-layer', 'expression/extra']], merged);
  await writeFile(targetArtwork, extra);
  await rm(join(target, 'expressions/step02_artwork/.completed'));
  await assert.rejects(() => runWorkflow({ name: 'target', dir: root, reuseFrom: 'legacy', step: 'step02_artwork' }),
    /已有其他修改/);
  assert.ok((await readFile(targetArtwork)).equals(extra));
});
