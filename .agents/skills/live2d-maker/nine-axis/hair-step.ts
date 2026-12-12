import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { parseKraCatalog, readShadowBindings } from '../shared/deformer/materials.ts';
import { assertStepPolicy, createFormGroup, equalJson } from '../shared/deformer/mutate.js';
import { shadowRelations, shadowUuid } from '../shared/deformer/shadow-visibility.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { loadStepSnapshot, readStepForm, readStepTable, stepFormSource, STEP_FILES } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { verifyHeadMouseMapping } from './mouse-mapping.ts';
import { hasFile } from '../shared/step-section.ts';
import { layerPaths, readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { hairSource, headAngleSource, headModels, headHairStep } from '../shared/nine-axis.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { hairRoundLabel, hairRounds, type HairRound } from './hair-progress.ts';

const hairBindingId = 'hairX';

function initialHairSnapshot(upstream: StepSnapshot): StepSnapshot {
  const head = upstream.parameters.bindings.find(binding => binding.id === 'headXY' && binding.mode === 'primary');
  const xAxis = head?.axes.find(axis => axis.parameterId === 'ParamAngleX');
  const spec = upstream.parameters.parameters.find(p => p.id === xAxis?.parameterId);
  if (!xAxis || !spec || !upstream.vtube) throw Error('Step04 缺少 headXY 的 X 轴或鼠标映射。');
  return {
    ...upstream,
    parameters: {
      ...upstream.parameters,
      bindings: [...upstream.parameters.bindings, {
        id: hairBindingId, source: hairSource, mode: 'primary',
        axes: [{ ...xAxis, keys: [spec.min, spec.default, spec.max] }],
        keyforms: { '0': 'left', '1': 'rest', '2': 'right' },
      }],
    },
    forms: new Map([...upstream.forms, [hairSource, createFormGroup(hairSource, { left: {}, right: {} })]]),
  };
}

// The only mutable artwork is the stage's own KRA. Opening a saved step
// must never replace that document, its local poses or the session.
export async function prepareHairSnapshot(taskRoot: string, mapping: StepSnapshot, artwork: string,
  mode: 'start' | 'resume' | 'verify') {
  const stage = headModels.stage(headHairStep), stepDir = join(taskRoot, stage.path);
  const { base, check, seed, repairTables } = await openSnapshotStage(taskRoot, stage, mapping,
    saved => verifyHeadMouseMapping(saved, mapping));
  const expected = initialHairSnapshot(base);
  const assertEdit = (next: StepSnapshot) => {
    check(next);
    if (!equalJson(next.parameters, expected.parameters)) throw Error('Step07 须沿用上游参数和左右绑定。');
  };
  const kraPath = join(taskRoot, stage.artwork!);
  const saved = await readStepTable(taskRoot, stage.path, 'deformers') !== undefined;
  if (!saved && mode !== 'start') throw Error('头发累计模型缺少 deformers.json，请恢复文件。');
  if (!await hasFile(kraPath)) {
    if (saved || await hasFile(join(stepDir, STEP_FILES.parameters))) throw Error('头发累计模型缺少对应的 KRA，请恢复画稿。');
    await writeAtomic(kraPath, await readFile(artwork));
  }
  const { canvas, layers } = parseKraCatalog(await readFile(await safeTaskPath(taskRoot, stage.artwork!)));
  const context: RigToolContext = { taskRoot, stepDir, kraPath, writableForms: stage.writableForms, assertEdit };
  if (!saved) {
    await seed({ ...expected, canvas, layers });
    return context;
  }
  const current = await loadStepSnapshot(taskRoot, stage.path, layers, { canvas });
  const duplicate = await readStepForm(taskRoot, stage.path, headAngleSource);
  if (mode === 'verify') {
    if (duplicate) throw Error('Step07 不应另存上游的 forms/head-xy.json。');
    assertEdit(current);
    return context;
  }

  // First-generation native hair copied the head group and omitted vtube.
  // A crash after changing the binding can also leave a loose duplicate.
  const head = base.parameters.bindings.find(binding => binding.id === 'headXY')!;
  if (duplicate && !equalJson(duplicate, base.forms.get(head.source))) {
    throw Error('Step07 的 forms/head-xy.json 与上游不一致，已保留原文件。');
  }
  const forms = new Map(current.forms);
  const bindings = current.parameters.bindings.map(binding => {
    if (binding.id !== head.id || !duplicate ||
        stepFormSource(stage.path, binding.source) !== stepFormSource(stage.path, headAngleSource)) return binding;
    forms.delete(binding.source);
    forms.set(head.source, duplicate);
    return { ...binding, source: head.source };
  });
  const next = { ...current, forms, parameters: { ...current.parameters, bindings },
    vtube: current.vtube ?? base.vtube, physics: current.physics ?? base.physics };
  assertEdit(next);
  if (duplicate || !current.vtube || (!current.physics && base.physics)) {
    assertEdit(await repairTables(next));
    if (duplicate) {
      if (!equalJson(await readStepForm(taskRoot, stage.path, headAngleSource), duplicate)) {
        throw Error('修复期间 Step07 的 forms/head-xy.json 已变化，停止清理。');
      }
      await unlink(join(stepDir, STEP_FILES.formsDir, headAngleSource + '.json'));
    }
  }
  return context;
}

function hairRegion(path: string): HairRound | undefined {
  const segments = path.toLowerCase().split('/').map(segment => segment.trim().replace(/^\d+(?:\.\d+)?\s+/, ''));
  const index = segments.indexOf('hair');
  if (index < 0) return;
  switch (segments[index + 1]?.trim()) {
    case 'bangs': case 'front_hair': case 'front_side_hair': return 'front';
    case 'side_hair': return 'side';
    case 'back_hair': return 'back';
    default: return 'remaining';
  }
}

export function hairRoundScopes(snapshot: StepSnapshot, round: HairRound, shadows: unknown) {
  const paths = layerPaths(snapshot), layers = snapshot.layers;
  const required = new Set<string>(), editable = new Set<string>(), shown = new Set<string>();
  const currentIndex = hairRounds.indexOf(round);
  for (const layer of layers) {
    if (layer.nodeType !== 'paintlayer') continue;
    const path = paths.get(layer.uuid)!;
    const region = hairRegion(path);
    if (!region) {
      if (path.split('/').some(segment => /^(?:\d+(?:\.\d+)?\s+)?face$/i.test(segment.trim()))) shown.add(layer.uuid);
      continue;
    }
    if (hairRounds.indexOf(region) > currentIndex) continue;
    if (layer.effectiveVisible) required.add(layer.uuid);
    shown.add(layer.uuid);
    if (region === round || currentIndex >= hairRounds.indexOf('back')) editable.add(layer.uuid);
  }

  const byId = new Map(layers.map(l => [l.uuid, l]));
  function includes(group: string, target: string) {
    for (let id: string | null = target; id; id = byId.get(id)?.parentUuid ?? null) {
      if (id === group) return true;
    }
    return false;
  }
  const touches = (ends: string[] | undefined, group: Set<string>) =>
    ends?.some(id => [...group].some(target => includes(shadowUuid(id), target)));
  for (const relation of shadowRelations(shadows)) {
    const caster = relation.casterLayerUuids, receiver = relation.receiverLayerUuids;
    if (!touches(caster, shown) || !touches(receiver, shown) ||
      !(touches(caster, editable) || touches(receiver, editable))) continue;
    editable.add(shadowUuid(relation.shadowLayerUuid));
  }
  return { required, shown, protectedIds: layers.filter(layer => !editable.has(layer.uuid)).map(layer => layer.uuid) };
}

export async function prepareHairRound(context: RigToolContext, round: HairRound) {
  const [{ snapshot }, shadows] = await Promise.all([readRig(context), readShadowBindings(context.taskRoot)]);
  const { required, shown, protectedIds } = hairRoundScopes(snapshot, round, shadows);
  const policy = { protectedTargetIds: protectedIds, protectedFormSources: [...snapshot.forms.keys()].filter(source => source !== hairSource) };
  const scoped: RigToolContext = { ...context, upstream: snapshot, policy };
  return { scope: scoped, shown, async verify() {
    const { snapshot: output } = await readRig(scoped);
    scoped.assertEdit?.(output);
    assertStepPolicy(snapshot, output, policy);
    if ((await readFile(join(context.stepDir, 'notes.md'), 'utf8')).trim() === '') throw Error('notes.md 缺少制作记录');
    const evaluator = createRigEvaluator(output);
    const spec = output.parameters.parameters.find(p => p.id === 'ParamAngleX')!;
    const [rest, left, right] = [spec.default, spec.min, spec.max].map(value =>
      new Map(evaluator.evaluate({ [spec.id]: value }, { includeHiddenGeometry: true }).drawables.map(drawable => [drawable.id, drawable.positions])));
    const moved = (id: string, pose: typeof rest) => {
      const neutral = rest.get(id);
      return !!neutral && pose.get(id)?.some((coordinate, i) => Math.abs(coordinate - neutral[i]) > 0.01);
    };
    for (const id of required) {
      if (!moved(id, left) && !moved(id, right)) {
        throw Error(`${hairRoundLabel(round)}的发片缺少实际左右形变：${snapshot.layers.find(layer => layer.uuid === id)?.name ?? id}`);
      }
    }
    for (const [pose, label] of [[left, '左转'], [right, '右转']] as const) {
      if (required.size && ![...required].some(id => moved(id, pose))) throw Error(`头发缺少${label}形变。`);
    }
  } };
}
