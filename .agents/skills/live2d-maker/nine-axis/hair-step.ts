import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog, readShadowBindings } from '../shared/deformer/materials.ts';
import { assertStepPolicy, createFormGroup, equalJson } from '../shared/deformer/mutate.js';
import { shadowRelations, shadowUuid } from '../shared/deformer/shadow-visibility.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { loadStepSnapshot, readStepForm, readStepTable, stepFormSource, STEP_FILES } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { checkHeadParameters } from './angles-step.ts';
import { hasFile } from '../shared/step-section.ts';
import { layerPaths, readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { hairBindingId, hairSource, headAngleSource, headModels, headHairStep } from '../shared/nine-axis.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { hairRounds, type HairRound } from './hair-progress.ts';
// Upgrade only a saved horizontal sheet. New work starts without any key layout.
function liftHorizontal(snapshot: StepSnapshot, binding: StepSnapshot['parameters']['bindings'][number]) {
  const spec = snapshot.parameters.parameters.find(p => p.id === POSE_AXES.head.Y.id)!;
  const keys = [...new Set([spec.min, spec.default, spec.max])];
  const keyforms: Record<string, string> = {};
  for (const [i, name] of Object.entries(binding.keyforms)) {
    for (const [j, key] of keys.entries()) {
      const pitch = key < spec.default ? 'down' : 'up';
      keyforms[i + ',' + j] = key === spec.default ? name : name === 'rest' ? pitch : name + '-' + pitch;
    }
  }
  return { ...binding, id: hairBindingId, source: hairSource, keyforms,
    axes: [...binding.axes, { parameterId: spec.id, keys, interpolation: 'linear' as const, outOfRange: 'clamp' as const }] };
}

// The only mutable artwork is the stage's own KRA. Opening a saved step
// must never replace that document, its local poses or the session.
export async function prepareHairSnapshot(taskRoot: string, catalog: Pick<StepSnapshot, 'canvas' | 'layers'>, artwork: string,
  mode: 'start' | 'resume' | 'verify') {
  const stage = headModels.stage(headHairStep), stepDir = join(taskRoot, stage.path);
  const { base, check, seed, repairTables, seedUpgrade } = await openSnapshotStage(taskRoot, stage, catalog, checkHeadParameters);
  const expected = { ...base, forms: new Map(base.forms).set(hairSource, createFormGroup(hairSource)) };
  const assertEdit = (next: StepSnapshot) => {
    check(next);
    if (!equalJson(next.parameters.parameters, base.parameters.parameters)) throw Error('Step04 须沿用上游参数定义。');
  };
  const kraPath = join(taskRoot, stage.artwork!);
  const saved = await readStepTable(taskRoot, stage.path, 'deformers') !== undefined;
  if (!saved && mode !== 'start') throw Error('头发累计模型缺少 deformers.json，请恢复文件。');
  if (!await hasFile(kraPath)) {
    if (saved || await hasFile(join(stepDir, STEP_FILES.parameters))) throw Error('头发累计模型缺少对应的 KRA，请恢复画稿。');
    await writeAtomic(kraPath, await readFile(artwork));
  }
  const { canvas, layers } = parseKraCatalog(await readFile(await safeTaskPath(taskRoot, stage.artwork!)));
  const context: RigToolContext = { taskRoot, stepDir, kraPath, editableParameters: [], writableForms: stage.writableForms, assertEdit };
  if (!saved) {
    await seed({ ...expected, canvas, layers });
    return context;
  }
  const current = await loadStepSnapshot(taskRoot, stage.path, layers, { canvas });
  const duplicate = await readStepForm(taskRoot, stage.path, headAngleSource);
  if (mode === 'verify') {
    if (duplicate) throw Error('Step04 不应另存上游的 forms/head-xy.json。');
    assertEdit(current);
    return context;
  }

  // First-generation native hair copied the head group.
  // A crash after changing the binding can also leave a loose duplicate.
  const head = base.parameters.bindings.find(b => b.source.endsWith('/forms/' + headAngleSource + '.json'));
  if (duplicate && (!head || !equalJson(duplicate, base.forms.get(head.source)))) {
    throw Error('Step04 的 forms/head-xy.json 与上游不一致，已保留原文件。');
  }
  const forms = new Map(current.forms);
  const bindings = current.parameters.bindings.map(binding => {
    if (!head || binding.id !== head.id || !duplicate ||
        stepFormSource(stage.path, binding.source) !== stepFormSource(stage.path, headAngleSource)) return binding;
    forms.delete(binding.source);
    forms.set(head.source, duplicate);
    return { ...binding, source: head.source };
  });
  // Promote the original horizontal group once. Never infer a new pose from missing data.
  const old = await readStepForm(taskRoot, stage.path, 'hair-x');
  const oldIndex = bindings.findIndex(binding => binding.id === 'hairX' && binding.source === 'hair-x');
  if (oldIndex >= 0) {
    const savedBinding = bindings[oldIndex];
    if (!old || savedBinding.axes.length !== 1 || savedBinding.axes[0].parameterId !== POSE_AXES.head.X.id ||
        !equalJson(Object.keys(old.poses).sort(), ['left', 'right'])) throw Error('旧头发左右绑定异常，已保留原模型。');
    const target = liftHorizontal(base, savedBinding);
    const poses = Object.fromEntries(Object.values(target.keyforms).filter(p => p !== 'rest').map(p => [p, {}]));
    const promoted = createFormGroup(hairSource, { ...poses, ...old.poses });
    const existing = await readStepForm(taskRoot, stage.path, hairSource);
    if (existing && !equalJson(existing, promoted)) throw Error('头发关键形冲突，已保留两个文件。');
    forms.delete('hair-x');
    forms.set(hairSource, promoted);
    bindings[oldIndex] = target;
  }
  const next = { ...current, forms, parameters: { ...current.parameters, bindings },
    physics: current.physics ?? base.physics };
  assertEdit(next);
  if (old || duplicate || (!current.physics && base.physics)) {
    const saved = oldIndex >= 0 ? await seedUpgrade(next) : await repairTables(next);
    assertEdit(saved);
    if (old) {
      const promoted = saved.forms.get(hairSource)!;
      if (!equalJson(old.poses, { left: promoted.poses.left, right: promoted.poses.right }) ||
          !equalJson(old, await readStepForm(taskRoot, stage.path, 'hair-x'))) {
        throw Error('旧头发关键形与二维表不一致，已保留文件。');
      }
      await unlink(join(stepDir, STEP_FILES.formsDir, 'hair-x.json'));
    }
    if (duplicate) {
      if (!equalJson(await readStepForm(taskRoot, stage.path, headAngleSource), duplicate)) {
        throw Error('修复期间 Step04 的 forms/head-xy.json 已变化，停止清理。');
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
  return { scope: scoped, canvas: snapshot.canvas, shown, async verify() {
    const { snapshot: output } = await readRig(scoped);
    context.assertEdit?.(output);
    assertStepPolicy(snapshot, output, policy);
    if (!(await readFile(join(context.stepDir, 'notes.md'), 'utf8')).trim()) throw Error('notes.md 缺少制作记录');
    if (round === 'xy' && required.size && !output.parameters.bindings.some(b => b.source === hairSource &&
        Object.values(b.keyforms).some(name => Object.keys(output.forms.get(hairSource)?.poses[name] ?? {}).length))) {
      throw Error('头发缺少已绑定的关键形');
    }
  } };
}
