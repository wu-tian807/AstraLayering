import { readShadowTable } from './deformer/shadow-visibility.js';
import { inheritsAlpha, type kraLayers, normalizeKraUuid as uuid } from './kra-catalog.ts';

export function validateMaskStructure(layers: ReturnType<typeof kraLayers>, original: Map<string, Record<string,string>>, parts: Set<string>, bindings: any) {
  for (const [id, node] of original) {
    const retained = layers.get(id);
    if (retained?.nodetype !== node.nodetype) throw new Error('原有部件或蒙版被删除或合并：' + node.name);
    if (node.nodetype.endsWith('mask')) {
      if (node.parent !== undefined && retained.parent !== node.parent) throw new Error('原有蒙版脱离原部件：' + node.name);
      for (const key of ['visible', 'x', 'y', 'opacity', 'compositeop', 'channelflags', 'alphainherit']) {
        if (node[key] !== undefined && retained[key] !== node[key]) throw new Error('原有蒙版状态改变（' + key + '）：' + node.name);
      }
    }
  }
  validateProjectionLayers(layers, bindings, parts);
}

// A rig may be opened without the original grouping files. Its native layer
// identities, compositing and clipping must still agree with the active KRA.
export function validateProjectionLayers(layers: ReturnType<typeof kraLayers>, bindings: any, parts?: Set<string>) {
  readShadowTable(bindings);
  const ids = new Set<string>(), shadowLayers = new Set<string>();
  for (const relation of bindings.shadows) {
    const key = relation.id ?? relation.shadowLayerUuid;
    const shadowId = uuid(relation.shadowLayerUuid), shadow = layers.get(shadowId);
    if (bindings.version !== 3) {
      if (typeof relation.id !== 'string' || !relation.id || ids.has(relation.id)) throw new Error('阴影关系 ID 缺失或重复');
      ids.add(relation.id);
      const receivers = relation.receiverPartIds ?? [relation.receiverPartId];
      if (typeof relation.casterPartId !== 'string' || (parts && !parts.has(relation.casterPartId)) || !receivers.length
        || receivers.some((id: string) => parts && !parts.has(id))
        || new Set(receivers).size !== receivers.length
        || relation.receiverPartIds !== undefined && relation.receiverPartId !== undefined
        || relation.follow !== 'caster') throw new Error('投影关系必须引用真实 part，记录投影运动来源与全部受影部件：' + key);
      if (typeof relation.clipBaseLayerUuid !== 'string') throw Error('缺少受影裁切图层 UUID：' + key);
      const allowed = relation.blendMode === 'normal' ? ['normal'] : relation.blendMode === 'multiply' ? ['multiply', 'mul'] : [];
      if (shadow && !allowed.includes(shadow.compositeop)) throw Error('阴影混合模式与工程不一致：' + key);
    }
    for (const list of [relation.casterLayerUuids, relation.receiverLayerUuids]) {
      if (!list?.length || list.some((id: string) => !layers.has(uuid(id)))) throw Error('投影关系引用不存在的图层：' + key);
    }
    const parent = shadow && layers.get(shadow.parent);
    if (!shadow || shadow.nodetype !== 'paintlayer' || !inheritsAlpha(shadow)
      || parent?.nodetype !== 'grouplayer' || parent.passthrough === '1') throw new Error('阴影必须使用隔离组内的原生透明度继承裁切：' + key);
    validateClipBase(layers, relation);
    if (shadowLayers.has(shadowId)) throw new Error('不同运动关系需要独立阴影图层：' + key);
    shadowLayers.add(shadowId);
  }
}

export function validateClipBase(layers: ReturnType<typeof kraLayers>, relation: any) {
  const key = relation.id ?? relation.shadowLayerUuid;
  const shadow = layers.get(uuid(relation.shadowLayerUuid));
  if (!shadow) throw Error('找不到影层：' + key);
  // A receiver can be nested inside a shared clipping group.
  let baseId = uuid(relation.receiverLayerUuids[0]);
  while (layers.get(baseId)?.parent && layers.get(baseId)!.parent !== shadow.parent) baseId = layers.get(baseId)!.parent;
  const base = layers.get(baseId);
  if (!base || base.parent !== shadow.parent || Number(base.order) <= Number(shadow.order)
    || relation.clipBaseLayerUuid && uuid(relation.clipBaseLayerUuid) !== baseId) throw Error('受影裁切底层必须在阴影下方：' + key);
  const writers = [...layers].filter(([, n]) => n.parent === shadow.parent && Number(n.order) > Number(shadow.order)
    && !n.nodetype.endsWith('mask') && n.visible !== '0' && n.opacity !== '0' && !inheritsAlpha(n));
  if (writers.some(([id]) => id !== baseId)) throw new Error('阴影下方混入了非受影的 alpha 来源，请整理隔离组：' + key);
  for (const id of relation.receiverLayerUuids) {
    let current = uuid(id); const visited = new Set<string>();
    while (current !== baseId && layers.has(current) && !visited.has(current)) { visited.add(current); current = layers.get(current)!.parent; }
    if (current !== baseId) throw new Error('受影图层不属于实际裁切底层：' + key);
  }
}
