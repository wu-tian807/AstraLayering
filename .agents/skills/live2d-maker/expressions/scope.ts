import { assertStepPolicy, equalJson, resolveGroup } from '../shared/deformer/mutate.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import {
  assertExpressionsContract, expressionBindingPlans, expressionFormGroups, expressionParameterIds,
} from '../shared/expressions.ts';
import { facialTongueLayers } from '../shared/facial-rig.ts';
import { checkLattice } from '../shared/tools/rig-form-state.ts';

/**
 * 生成表情绑定步骤的写入范围。
 * 只开放表情 form 与目标素材图层；上游五官、九轴、物理和 VTube 保持只读。
 * @param base 继承的上游快照
 * @param layerIds 允许改写的素材图层 UUID
 */
export function expressionsEditScope(base: StepSnapshot, layerIds: ReadonlySet<string>,
  options: { latticeChecks?: boolean } = {}) {
  const sources = new Set<string>(Object.values(expressionFormGroups));
  const bindings = new Set(expressionBindingPlans.map(plan => plan.id));
  const policy = {
    allowedParameters: [...expressionParameterIds],
    protectedBindingIds: base.parameters.bindings.filter(binding => !bindings.has(binding.id)).map(binding => binding.id),
    protectedFormSources: [...base.forms.entries()]
      .filter(([, group]) => !sources.has(group.id)).map(([source]) => source),
  };
  const originalDeformers = new Map(base.deformers.deformers.map(node => [node.id, node]));
  const { parents } = base.deformers;
  const tongue = facialTongueLayers(base.layers);
  const tongueIds = new Set([tongue.source?.uuid, tongue.outer?.uuid].filter(Boolean) as string[]);
  const allowedLayers = new Set([...layerIds].filter(id => !tongueIds.has(id)));
  // 素材图层及其祖先变形器可以承载姿势；舌层与上游其他节点保持只读。
  const targets = new Set(allowedLayers);
  for (const layer of base.layers) {
    if (!allowedLayers.has(layer.uuid)) continue;
    let parent = parents?.[layer.uuid] ?? layer.parentUuid ?? undefined;
    while (parent) {
      targets.add(parent);
      parent = originalDeformers.get(parent)?.parent ?? undefined;
    }
  }
  const beforeOverrides = base.deformers.layerOverrides ?? {};
  const beforeForms = new Set([...base.forms.values()].map(group => group.id));
  return {
    writableForms: [...sources],
    policy,
    targets,
    assertEdit(next: StepSnapshot) {
      assertStepPolicy(base, next, policy);
      assertExpressionsContract(next);
      if (!equalJson(base.parameters.parameters, next.parameters.parameters)) throw Error('表情制作不能改写参数定义');
      for (const plan of expressionBindingPlans) {
        const before = base.parameters.bindings.find(binding => binding.id === plan.id)!;
        const after = next.parameters.bindings.find(binding => binding.id === plan.id)!;
        if (!equalJson(before, after)) throw Error('表情制作不能改写绑定轴或边界键：' + plan.id);
      }
      if (!equalJson(base.deformers.deformers, next.deformers.deformers)
        || !equalJson(parents ?? {}, next.deformers.parents ?? {})
        || !equalJson(base.deformers.glues ?? [], next.deformers.glues ?? [])) {
        throw Error('表情制作不能改写上游变形器、挂载或接缝');
      }
      if (!equalJson(base.physics, next.physics) || !equalJson(base.vtube, next.vtube)) {
        throw Error('表情制作不能改写上游物理或 VTube 参数设置');
      }
      const overrides = next.deformers.layerOverrides ?? {};
      for (const id of new Set([...Object.keys(beforeOverrides), ...Object.keys(overrides)])) {
        if (!allowedLayers.has(id) && !equalJson(beforeOverrides[id], overrides[id])) {
          throw Error('不能改写范围外的图层覆盖：' + id);
        }
      }
      for (const group of new Set(next.forms.values())) {
        if (!beforeForms.has(group.id)) throw Error('不能增加表情契约以外的 form group：' + group.id);
        if (!sources.has(group.id)) continue;
        const oldGroup = resolveGroup(base.forms, group.id);
        const owned = new Set(next.parameters.bindings.filter(binding => bindings.has(binding.id) && binding.source === group.id)
          .flatMap(binding => Object.values(binding.keyforms)));
        owned.delete('rest');
        for (const pose of new Set([...Object.keys(oldGroup.poses), ...Object.keys(group.poses)])) {
          if (!owned.has(pose) && !equalJson(oldGroup.poses[pose], group.poses[pose])) {
            throw Error('不能改写表情范围外的姿势：' + group.id + '/' + pose);
          }
          if (!owned.has(pose)) continue;
          const oldTargets = oldGroup.poses[pose] ?? {}, nextTargets = group.poses[pose] ?? {};
          for (const id of new Set([...Object.keys(oldTargets), ...Object.keys(nextTargets)])) {
            if (equalJson(oldTargets[id], nextTargets[id])) continue;
            if (!targets.has(id)) {
              throw Error('表情姿势不能改写该部位之外的目标：' + group.id + '/' + pose + '/' + id);
            }
            if (nextTargets[id] && options.latticeChecks !== false) checkLattice(next, id, nextTargets[id]);
          }
        }
      }
    },
  };
}
