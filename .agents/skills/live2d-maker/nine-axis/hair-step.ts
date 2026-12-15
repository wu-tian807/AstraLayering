import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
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
import { hairBindingId, hairSource, headAngleSource, headModels, headHairStep } from '../shared/nine-axis.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { hairRoundLabel, hairRounds, isYawRound, readHairState, type HairRound } from './hair-progress.ts';
import { headPoseNames } from './angles-step.ts';

export function initialHeadXY(upstream: StepSnapshot, bindingId: string, source: string): StepSnapshot {
  const head = upstream.parameters.bindings.find(binding => binding.id === 'headXY' && binding.mode === 'primary');
  if (!head) throw Error('上游缺少 headXY。');
  const axes = [POSE_AXES.head.X.id, POSE_AXES.head.Y.id].map(parameterId => {
    const axis = head.axes.find(a => a.parameterId === parameterId);
    const spec = upstream.parameters.parameters.find(p => p.id === parameterId);
    if (!axis || !spec) throw Error('上游缺少头部参数 ' + parameterId);
    return { ...axis, keys: [spec.min, spec.default, spec.max] };
  });
  const poses = Object.fromEntries(Object.values(headPoseNames).filter(p => p !== 'rest').map(p => [p, {}]));
  return {
    ...upstream,
    parameters: {
      ...upstream.parameters,
      bindings: [...upstream.parameters.bindings, {
        id: bindingId, source, mode: 'primary',
        axes, keyforms: { ...headPoseNames },
      }],
    },
    forms: new Map([...upstream.forms, [source, createFormGroup(source, poses)]]),
  };
}

// The only mutable artwork is the stage's own KRA. Opening a saved step
// must never replace that document, its local poses or the session.
export async function prepareHairSnapshot(taskRoot: string, mapping: StepSnapshot, artwork: string,
  mode: 'start' | 'resume' | 'verify') {
  const stage = headModels.stage(headHairStep), stepDir = join(taskRoot, stage.path);
  const { base, check, seed, repairTables, seedUpgrade } = await openSnapshotStage(taskRoot, stage, mapping,
    saved => verifyHeadMouseMapping(saved, mapping));
  const expected = initialHeadXY(base, hairBindingId, hairSource);
  const assertEdit = (next: StepSnapshot) => {
    check(next);
    if (!equalJson(next.parameters.parameters, expected.parameters.parameters)) {
      throw Error('Step05 须沿用上游参数定义。');
    }
    const upstreamBindings = expected.parameters.bindings.filter(b => b.id !== hairBindingId);
    const nextUpstream = next.parameters.bindings.filter(b => b.id !== hairBindingId);
    if (!equalJson(nextUpstream, upstreamBindings)) {
      throw Error('Step05 不能改动上游绑定。');
    }
    const hairBinding = next.parameters.bindings.find(b => b.id === hairBindingId);
    const expectedHair = expected.parameters.bindings.find(b => b.id === hairBindingId)!;
    if (!hairBinding || hairBinding.source !== expectedHair.source || hairBinding.mode !== 'primary'
        || hairBinding.axes.length !== 2
        || hairBinding.axes.some((axis, i) => axis.parameterId !== expectedHair.axes[i].parameterId
          || axis.keys[0] !== expectedHair.axes[i].keys[0]
          || axis.keys.at(-1) !== expectedHair.axes[i].keys.at(-1)
          || !axis.keys.includes(0))) {
      throw Error('Step05 的 hairXY 须保留 ParamAngleX / ParamAngleY 的端点与零点。');
    }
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
  const progress = (await readHairState(stepDir))?.progress;
  if (progress?.completed.includes('xy') && hairRoundScopes(current, 'xy', undefined).required.size) {
    const poses = current.forms.get(hairSource)?.poses;
    for (const name of Object.keys(expected.forms.get(hairSource)!.poses)) {
      if (!Object.keys(poses?.[name] ?? {}).length) throw Error('已完成的头发缺少关键形 ' + name);
    }
  }
  const duplicate = await readStepForm(taskRoot, stage.path, headAngleSource);
  if (mode === 'verify') {
    if (duplicate) throw Error('Step05 不应另存上游的 forms/head-xy.json。');
    assertEdit(current);
    return context;
  }

  // First-generation native hair copied the head group and omitted vtube.
  // A crash after changing the binding can also leave a loose duplicate.
  const head = base.parameters.bindings.find(binding => binding.id === 'headXY')!;
  if (duplicate && !equalJson(duplicate, base.forms.get(head.source))) {
    throw Error('Step05 的 forms/head-xy.json 与上游不一致，已保留原文件。');
  }
  const forms = new Map(current.forms);
  const bindings = current.parameters.bindings.map(binding => {
    if (binding.id !== head.id || !duplicate ||
        stepFormSource(stage.path, binding.source) !== stepFormSource(stage.path, headAngleSource)) return binding;
    forms.delete(binding.source);
    forms.set(head.source, duplicate);
    return { ...binding, source: head.source };
  });
  // Promote the original horizontal group once. Never infer a new pose from missing data.
  const old = await readStepForm(taskRoot, stage.path, 'hair-x');
  const oldIndex = bindings.findIndex(binding => binding.id === 'hairX');
  if (oldIndex >= 0) {
    const target = expected.parameters.bindings.at(-1)!;
    if (!old || !equalJson(bindings[oldIndex], { id: 'hairX', source: 'hair-x', mode: 'primary',
      axes: [target.axes[0]], keyforms: { '0': 'left', '1': 'rest', '2': 'right' } }) ||
      !equalJson(Object.keys(old.poses).sort(), ['left', 'right'])) throw Error('旧头发左右绑定异常，已保留原模型。');
    const promoted = createFormGroup(hairSource, { ...expected.forms.get(hairSource)!.poses, ...old.poses });
    const existing = await readStepForm(taskRoot, stage.path, hairSource);
    if (existing && !equalJson(existing, promoted)) throw Error('头发关键形冲突，已保留两个文件。');
    forms.delete('hair-x');
    forms.set(hairSource, promoted);
    bindings[oldIndex] = target;
  }
  const next = { ...current, forms, parameters: { ...current.parameters, bindings },
    vtube: current.vtube ?? base.vtube, physics: current.physics ?? base.physics };
  assertEdit(next);
  if (old || duplicate || (!current.vtube && base.vtube) || (!current.physics && base.physics)) {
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
        throw Error('修复期间 Step05 的 forms/head-xy.json 已变化，停止清理。');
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
  const allowedFor = (snap: StepSnapshot) => {
    const binding = snap.parameters.bindings.find(b => b.id === hairBindingId);
    if (!binding) return new Set(isYawRound(round) ? ['left', 'right'] : round === 'xy' ? ['left-up', 'right-up', 'left-down', 'right-down'] : [round]);
    const [xAxis, yAxis] = binding.axes;
    const names = new Set<string>();
    for (const [slot, name] of Object.entries(binding.keyforms)) {
      if (name === 'rest') continue;
      const [i, j] = slot.split(',').map(Number);
      const x = xAxis.keys[i], y = yAxis.keys[j];
      const matches = isYawRound(round) ? y === 0 && x !== 0
        : round === 'up' ? x === 0 && y > 0
          : round === 'down' ? x === 0 && y < 0
            : x !== 0 && y !== 0;
      if (matches) names.add(name);
    }
    return names;
  };
  const allowed = isYawRound(round) ? ['left', 'right'] : round === 'xy'
    ? ['left-up', 'right-up', 'left-down', 'right-down'] : [round];
  const assertEdit = (next: StepSnapshot) => {
    context.assertEdit?.(next);
    const dynamicAllowed = allowedFor(next);
    const before = snapshot.forms.get(hairSource)!.poses, after = next.forms.get(hairSource)!.poses;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!dynamicAllowed.has(key) && !equalJson(before[key], after[key])) throw Error('本轮不能修改头发姿势 ' + key);
    }
    if (!isYawRound(round) && !equalJson(snapshot.deformers, next.deformers)) throw Error('上下和斜角沿用左右轮的绑定与层级。');
  };
  const scoped: RigToolContext = { ...context, upstream: snapshot, policy, assertEdit };
  return { scope: scoped, canvas: snapshot.canvas, shown, async verify() {
    const { snapshot: output } = await readRig(scoped);
    assertEdit(output);
    assertStepPolicy(snapshot, output, policy);
    if ((await readFile(join(context.stepDir, 'notes.md'), 'utf8')).trim() === '') throw Error('notes.md 缺少制作记录');
    verifyHairPoses(output, required, round === 'xy' ? Object.values(headPoseNames).filter(p => p !== 'rest') : allowed,
      hairRoundLabel(round));
  } };
}

export function verifyHairPoses(snapshot: StepSnapshot, required: Set<string>, poses: string[], label: string) {
  if (!required.size) return;
  const evaluator = createRigEvaluator(snapshot);
  const binding = snapshot.parameters.bindings.find(b => b.id === hairBindingId)!;
  const sample = (pose: string) => {
    const slot = Object.entries(binding.keyforms).find(([, name]) => name === pose)![0].split(',');
    const params = Object.fromEntries(binding.axes.map((axis, i) => [axis.parameterId, axis.keys[Number(slot[i])]]));
    return new Map(evaluator.evaluate(params, { includeHiddenGeometry: true, applyPhysics: false }).drawables
      .filter(d => required.has(d.id)).map(d => [d.id, d.positions]));
  };
  const rest = sample('rest');
  for (const pose of poses) {
    const result = sample(pose);
    const different = (a: typeof rest, id: string) => {
      const prev = a.get(id);
      return prev && result.get(id)?.some((v, i) => Math.abs(v - prev[i]) > 0.01);
    };
    for (const id of required) {
      if (!different(rest, id)) throw Error(`${label}缺少 ${pose} 形变：${snapshot.layers.find(l => l.uuid === id)?.name ?? id}`);
    }
    if (pose.includes('-')) for (const single of pose.split('-')) {
      const axis = sample(single);
      if (![...required].some(id => different(axis, id))) throw Error(`头发 ${pose} 与 ${single} 完全相同，请核对斜角。`);
    }
  }
}
