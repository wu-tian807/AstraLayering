import { createFormGroup, resolveGroup } from '../shared/deformer/mutate.js';
import type { FormGroupDocument, StepSnapshot } from '../shared/deformer/types.js';
import { buildRestLattice } from '../shared/deformer/uv-grid.js';
import { expressionFormGroups } from '../shared/expressions.ts';
import { expressionFollowForm } from './chain.ts';
// 舌层形变与闭口收回由五官阶段的 ParamTongue 联合关键形负责，此处只补差分跟随。

/**
 * 找出每个替换图层对应的原部件，并按需把替换图层挂到相同上游变形器。
 * @param snapshot 累计快照
 * @param mount 是否写入缺失的上游挂载
 * @returns 替换图层到原部件的映射
 */
export function replacementPairs(snapshot: StepSnapshot, mount = true) {
  const layers = new Map(snapshot.layers.map(l => [l.uuid, l]));
  const { deformers, forms } = snapshot;
  const parents = deformers.parents ??= {};
  const pairs = new Map<string, string>();
  const center = (id: string) => {
    const [x, , right] = layers.get(id)!.bbox!;
    return (x + right) / 2;
  };
  const styles = resolveGroup(forms, expressionFormGroups.eyeStyle).poses;
  const face = resolveGroup(forms, expressionFormGroups.face).poses;
  const faceBase = snapshot.layers.find(l => /(?:^|\/)face_base$|脸底$/i.test(l.name) && l.visible);
  for (const [name, pose] of Object.entries({ ...styles, ...face })) {
    const pattern = /iris|虹膜|瞳孔/i;
    const candidates = Object.keys(pose).filter(id => pose[id].visible === false && layers.get(id)?.bbox
      && pattern.test(layers.get(id)!.name));
    for (const [id, patch] of Object.entries(pose)) {
      if (!patch.visible || !layers.get(id)?.bbox || pairs.has(id)) continue;
      const target = candidates.sort((a, b) => Math.abs(center(a) - center(id)) - Math.abs(center(b) - center(id)))[0];
      if (target) {
        if (mount && !parents[id] && parents[target]) parents[id] = parents[target];
        pairs.set(id, target);
      } else if ((name in face || name === 'eye-style-comic-tear') && faceBase && parents[faceBase.uuid]) {
        if (mount && !parents[id]) parents[id] = parents[faceBase.uuid];
      }
    }
  }
  return pairs;
}

/**
 * 把替换图层挂到原部件同一上游变形器，供绑定阶段保存。
 * @param snapshot 待补全挂载的累计快照
 */
export function mountReplacements(snapshot: StepSnapshot) {
  replacementPairs(snapshot, true);
  return snapshot;
}

/**
 * 为替换部件生成唯一的差分跟随组。
 * 只使用原部件的几何与位移，隐藏状态由表情姿势自身控制；所有跟随绑定共享验收步骤拥有的关键形组。
 * @param snapshot 待补齐跟随的累计快照
 * @param options mount 为假时沿用已有挂载，只生成跟随组
 * @returns 新建的跟随关键形来源列表
 */
export function attachReplacements(snapshot: StepSnapshot, options: { mount?: boolean } = {}) {
  const layers = new Map(snapshot.layers.map(l => [l.uuid, l]));
  const { forms, parameters } = snapshot;
  const pairs = replacementPairs(snapshot, options.mount !== false);
  const poses: FormGroupDocument['poses'] = {};
  if (forms.has(expressionFollowForm) || parameters.bindings.some(b => b.id === expressionFollowForm)) {
    throw Error('差分跟随标识冲突 ' + expressionFollowForm);
  }
  for (const binding of [...parameters.bindings]) {
    const ownerGroup = resolveGroup(forms, binding.source);
    if (ownerGroup.id === expressionFormGroups.face || ownerGroup.id === expressionFormGroups.eyeStyle) continue;
    const keyforms: Record<string, string> = {};
    const bindingPoses: FormGroupDocument['poses'] = {};
    let used = false;
    for (const [slot, key] of Object.entries(binding.keyforms)) {
      const poseName = binding.id + ':' + key;
      keyforms[slot] = poseName;
      const targets = ownerGroup.poses[key];
      const pose: FormGroupDocument['poses'][string] = {};
      if (targets) {
        for (const [id, original] of pairs) {
          const form = targets[original];
          if (!form?.points || !form.cols || !form.rows) continue;
          const { cols, rows } = form;
          const from = buildRestLattice(layers.get(original)!.bbox!, cols, rows);
          const to = buildRestLattice(layers.get(id)!.bbox!, cols, rows);
          const points = form.points.flat().map((v, i) => v - from[i] + to[i]);
          pose[id] = { cols, rows, points };
          used = true;
        }
      }
      bindingPoses[poseName] = pose;
    }
    if (!used) continue;
    // 保留原绑定的轴、参数与 keyform 槽位，仅把可跟随姿势映射到本步骤拥有的组合姿势。
    parameters.bindings.push({
      ...binding, id: 'expression-follow-' + binding.id, mode: 'blend',
      keyforms, source: expressionFollowForm,
    });
    for (const [name, pose] of Object.entries(bindingPoses)) poses[name] = pose;
    forms.set(expressionFollowForm, createFormGroup(expressionFollowForm, { ...poses }));
  }
  // 声明了本步骤的跟随组时，即使当前素材没有可跟随目标也保留空组，供快照链交付检查。
  if (!forms.has(expressionFollowForm)) forms.set(expressionFollowForm, createFormGroup(expressionFollowForm, {}));
  return [expressionFollowForm];
}
