export const shadowUuid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();

// The current table uses the paint UUID itself as its key. Older deliveries
// may also carry part IDs and copies of the saved artwork's visual settings.
export function readShadowTable(value) {
  const strings = ids => Array.isArray(ids) && ids.every(id => typeof id === 'string');
  if (![1, 2, 3].includes(value?.version) || !Array.isArray(value.shadows) || !value.shadows.every(s =>
    s && typeof s.shadowLayerUuid === 'string' && (value.version === 3
      ? [s.casterLayerUuids, s.receiverLayerUuids].every(ids => strings(ids) && ids.length)
      : strings(s.receiverPartIds ?? [s.receiverPartId]) &&
        [s.casterLayerUuids, s.receiverLayerUuids].every(ids => ids == null || strings(ids))))) {
    throw Error('shadows.json 格式无效');
  }
  return value;
}

export function shadowRelations(document) {
  return Array.isArray(document?.shadows) ? document.shadows : [];
}

export function shadowLayerIds(document) {
  return new Set(shadowRelations(document).map(relation => shadowUuid(relation?.shadowLayerUuid)).filter(Boolean));
}

export function createShadowVisibility(layers, document) {
  const shadowIds = shadowLayerIds(document);
  const byId = new Map(layers.map(layer => [layer.id ?? layer.uuid, layer]));
  const byUuid = new Map(layers.map(layer => [shadowUuid(layer.uuid ?? layer.id), layer]));
  const key = layer => shadowUuid(layer.uuid ?? layer.id);
  const parent = layer => layer.parentUuid ? byUuid.get(shadowUuid(layer.parentUuid)) : byId.get(layer.parentId);
  const children = new Map();
  for (const layer of layers) {
    const p = parent(layer);
    if (!p) continue;
    const items = children.get(p) ?? [];
    items.push(layer);
    children.set(p, items);
  }

  function leaves(layer) {
    if (!layer) return [];
    if (layer.group || (layer.nodeType ?? layer.type) === 'grouplayer') {
      return (children.get(layer) ?? []).flatMap(leaves);
    }
    return layer.mask || (layer.nodeType ?? layer.type ?? '').endsWith('mask') || shadowIds.has(key(layer))
      ? [] : [key(layer)];
  }

  const endpoints = ids => Array.isArray(ids) && ids.length ? ids.flatMap(id => leaves(byUuid.get(shadowUuid(id)))) : null;
  const relations = shadowRelations(document).flatMap(relation => {
    const id = shadowUuid(relation?.shadowLayerUuid);
    if (!id || !byUuid.has(id)) return [];
    return [{
      id,
      caster: endpoints(relation.casterLayerUuids),
      receiver: endpoints(relation.receiverLayerUuids),
      clipBase: relation.clipBaseLayerUuid ? shadowUuid(relation.clipBaseLayerUuid) : null,
    }];
  });

  function hidden(isVisible = () => true, enabled = true) {
    const visibility = new Map();
    function visible(id) {
      if (visibility.has(id)) return visibility.get(id);
      const layer = byUuid.get(id);
      const p = layer && parent(layer);
      const value = !!layer && layer.visible !== false && layer.opacity !== 0 && (!p || visible(key(p)));
      visibility.set(id, value);
      return value;
    }
    const anyVisible = ids => !ids || ids.some(id => visible(id) && isVisible(id));
    const result = new Set();
    for (const { id, caster, receiver, clipBase } of relations) {
      if (!enabled || !anyVisible(caster) || !anyVisible(receiver) || (clipBase && !visible(clipBase))) result.add(id);
    }
    return result;
  }

  function apply(frame, { selected, enabled = true } = {}) {
    if (!relations.length && !selected) return frame;
    const allowed = id => !selected || selected.has(id);
    const drawables = new Map(frame.drawables.map(row => [shadowUuid(row.id), row]));
    const suppressed = hidden(id => {
      const drawable = drawables.get(id);
      return !!(drawable?.visible && drawable.enabled && drawable.opacity > 0 && allowed(drawable.id));
    }, enabled);
    if (!selected && !suppressed.size) return frame;
    return { ...frame, drawables: frame.drawables.map(row =>
      row.visible && (!allowed(row.id) || suppressed.has(shadowUuid(row.id))) ? { ...row, visible: false } : row) };
  }

  return { hidden, apply, casters: new Map(relations.map(({ id, caster }) => [id, [...new Set(caster)]])) };
}

// A component preset selects paint, then lets linked projections join at their
// saved visibility. Only those projections can reopen their native ancestors.
export function includeVisibleShadows(layers, document, visibility, baseline) {
  const ids = shadowLayerIds(document);
  if (!visibility || !ids.size) return visibility;
  const key = layer => shadowUuid(layer.uuid ?? layer.id);
  const selected = layers.map(layer => ({ ...layer, visible: visibility.get(key(layer)) ?? layer.visible }));
  const suppressed = createShadowVisibility(selected, document).hidden();
  const byId = new Map(layers.map(layer => [layer.id ?? layer.uuid, layer]));
  const result = new Map(visibility);
  for (const layer of layers) {
    const id = key(layer);
    if (!ids.has(id)) continue;
    const visible = baseline?.get(id) ?? layer.visible;
    result.set(id, !!visible);
    if (!visible || suppressed.has(id)) continue;
    for (let p = byId.get(layer.parentId ?? layer.parentUuid); p; p = byId.get(p.parentId ?? p.parentUuid)) {
      result.set(key(p), true);
    }
  }
  return result;
}
