import { assertStepPolicy, equalJson, resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { assertFacialContract, facialMouthRest, type FacialBindingPlan } from '../shared/facial-rig.ts';
import { checkLattice } from '../shared/tools/rig-form-state.ts';
import { smileCorrection } from './eye-shape.ts';

/** Use the same scope for tool edits, round recovery and final disk checks. */
export function facialEditScope(base: StepSnapshot, plans: readonly FacialBindingPlan[], layerIds: ReadonlySet<string>,
  fixedMeshIds: ReadonlySet<string> = new Set()) {
  const sources = new Set(plans.map(plan => plan.source));
  const bindings = new Set(plans.map(plan => plan.id));
  const corrections = plans.filter(p => p.stage === 'smile').map(p => smileCorrection(p.id === 'eye-l-smile'));
  for (const correction of corrections) bindings.add(correction.id);
  const aperture = plans.some(plan => plan.id === 'eye-l-open' || plan.id === 'eye-r-open')
    ? /sclera|eye.white|眼白/i : plans.some(plan => plan.stage === 'mouth') ? /mouth.interior|oral.cavity|口腔/i : undefined;
  const latticeJacobianFloors = new Map(base.layers.filter(layer => layerIds.has(layer.uuid) && aperture?.test(layer.name))
    .map(layer => [layer.uuid, 0.02]));
  const policy = {
    allowedParameters: [...plans, ...corrections].flatMap(plan => plan.axes.map(axis => axis.parameterId)),
    protectedBindingIds: base.parameters.bindings.filter(binding => !bindings.has(binding.id)).map(binding => binding.id),
    protectedFormSources: [...base.forms.keys()].filter(source => !sources.has(resolveGroup(base.forms, source).id)),
  };
  const originalDeformers = new Map(base.deformers.deformers.map(node => [node.id, node]));
  const { axis, parents, glues } = base.deformers;
  const descendants = new Map<string, string[]>();
  for (const layer of base.layers) {
    if (layer.nodeType !== 'paintlayer') continue;
    let parent = parents?.[layer.uuid];
    while (parent) {
      const members = descendants.get(parent) ?? [];
      members.push(layer.uuid);
      descendants.set(parent, members);
      parent = originalDeformers.get(parent)?.parent ?? undefined;
    }
  }
  const targets = new Set([...layerIds, ...[...descendants].filter(([, assets]) =>
    assets.every(id => layerIds.has(id))).map(([id]) => id)]);
  const beforeOverrides = base.deformers.layerOverrides ?? {};
  const beforeForms = new Set([...base.forms.values()].map(group => group.id));
  return {
    writableForms: [...sources], policy, latticeJacobianFloors,
    assertEdit(next: StepSnapshot) {
      assertStepPolicy(base, next, policy);
      assertFacialContract(next, facialMouthRest(base));
      const kept = next.deformers.deformers.filter(node => originalDeformers.has(node.id));
      if (kept.length !== originalDeformers.size || kept.some(node => !equalJson(originalDeformers.get(node.id), node))
        || !equalJson(next.deformers.parents ?? {}, parents ?? {}) || !equalJson(next.deformers.glues ?? [], glues ?? [])
        || next.deformers.axis !== axis || !plans.length && next.deformers.deformers.length !== kept.length) {
        throw Error('五官制作不能改写上游变形器、图层挂载或接缝');
      }
      if (!equalJson(base.physics, next.physics) || !equalJson(base.vtube, next.vtube)) {
        throw Error('五官制作不能改写上游物理或 VTube 参数设置');
      }
      for (const correction of corrections) {
        const actual = next.parameters.bindings.find(b => b.id === correction.id);
        const original = base.parameters.bindings.find(b => b.id === correction.id);
        const legacy = { ...correction, axes: [{ ...correction.axes[0], keys: [0, 0.06, 0.5, 1] }, correction.axes[1]],
          keyforms: { '0,0': 'rest', '0,1': correction.id, '1,0': 'rest', '1,1': correction.id,
            '2,0': 'rest', '2,1': 'rest', '3,0': 'rest', '3,1': 'rest' } };
        if ((actual || original) && !equalJson(actual, correction) && !equalJson(actual, legacy)) throw Error('不能改写笑眼修正轴');
        const open = correction.axes[0].parameterId;
        if (!equalJson(base.parameters.parameters.find(p => p.id === open), next.parameters.parameters.find(p => p.id === open))) {
          throw Error('笑眼修正不能改写开合参数');
        }
      }
      if (next.parameters.bindings.some(binding => !base.parameters.bindings.some(item => item.id === binding.id)
        && !corrections.some(c => c.id === binding.id))) {
        throw Error('五官制作不能新增绑定');
      }
      const overrides = next.deformers.layerOverrides ?? {};
      for (const id of new Set([...Object.keys(beforeOverrides), ...Object.keys(overrides)])) {
        if ((!layerIds.has(id) || fixedMeshIds.has(id)) && !equalJson(beforeOverrides[id], overrides[id])) {
          throw Error('不能改写本轮范围外的图层覆盖：' + id);
        }
      }
      for (const group of new Set(next.forms.values())) {
        if (!beforeForms.has(group.id)) throw Error('不能增加五官契约以外的 form group：' + group.id);
        if (!sources.has(group.id)) continue;
        const oldGroup = resolveGroup(base.forms, group.id);
        const owned = new Set(next.parameters.bindings.filter(binding => bindings.has(binding.id) && binding.source === group.id)
          .flatMap(binding => Object.values(binding.keyforms)));
        owned.delete('rest');
        for (const pose of new Set([...Object.keys(oldGroup.poses), ...Object.keys(group.poses)])) {
          if (!owned.has(pose) && !equalJson(oldGroup.poses[pose], group.poses[pose])) {
            throw Error('不能改写本轮范围外的姿势：' + group.id + '/' + pose);
          }
          if (!owned.has(pose) || !layerIds.size) continue;
          const oldTargets = oldGroup.poses[pose] ?? {}, nextTargets = group.poses[pose] ?? {};
          for (const id of new Set([...Object.keys(oldTargets), ...Object.keys(nextTargets)])) {
            if (equalJson(oldTargets[id], nextTargets[id])) continue;
            if (!targets.has(id)) {
              throw Error('五官姿势不能改写该部位之外的目标：' + group.id + '/' + pose + '/' + id);
            }
            if (nextTargets[id]) checkLattice(next, id, nextTargets[id], latticeJacobianFloors.get(id));
          }
        }
      }
    },
  };
}
