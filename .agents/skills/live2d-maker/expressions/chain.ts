import { defineSnapshotChain, type SnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { stepFormSource } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { expressionBindingPlans } from '../shared/expressions.ts';

/** 验收步骤拥有的差分跟随组名。 */
export const expressionFollowForm = 'expression-follow';

/** 表情绑定 ID 到本管线的关键形组；由绑定步骤拥有。 */
export const expressionBindingForms = Object.fromEntries(
  expressionBindingPlans.map(plan => [plan.id, plan.source]),
);

/**
 * 生成表情差分累计快照链声明。
 * 准备阶段只登记表情参数；绑定步骤拥有可编辑的显隐关键形；验收步骤仅拥有自己的跟随组。
 * @param predecessor 已验收的五官末步快照阶段
 */
export function expressionModels(predecessor?: SnapshotStage) {
  return defineSnapshotChain('expressions', [
    { id: 'step01_preparation' },
    { id: 'step02_artwork', artwork: 'character.kra' },
    { id: 'step03_binding', forms: expressionBindingForms, sharedTargets: true },
    { id: 'step04_verify', blendForm: expressionFollowForm, writes: ['vtube'], sharedTargets: true },
  ], predecessor);
}

/**
 * 从已验收的五官快照构造表情链的前驱阶段。
 * 关键形来源按五官快照当前绑定的真实归属路径记录，避免复制上游关键形。
 * @param snapshot 已验收的五官累计快照
 * @param document 表情继承使用的五官画稿相对路径
 */
export function facialPredecessorStage(snapshot: StepSnapshot, document: string,
  path = 'facial-rig/step95_legacy-verify'): SnapshotStage {
  const sources = new Map(snapshot.parameters.bindings.map(binding =>
    [binding.id, stepFormSource(path, binding.source)]));
  return { path, sources, writableForms: [], writes: [], required: [], artwork: document };
}
