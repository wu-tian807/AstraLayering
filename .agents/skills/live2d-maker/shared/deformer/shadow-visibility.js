import { paintHierarchy } from './paint.js';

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
  // An empty masked projection or group contributes no receiver or caster.
  // Layers from the XML-only catalog have no pixel coverage information.
  const groups = layers.some(layer => layer.nodeType === 'transparencymask' && layer.maskBounds === null)
    ? paintHierarchy(layers).groups : null;
  const empty = layer => layer.maskBounds === null || groups?.get(layer.uuid)?.empty;
  const blocked = layer => layer.visible === false || layer.opacity === 0 || empty(layer);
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

  const receivers = new Map(relations.filter(r => r.receiver).map(r => [r.id, new Set(r.receiver)]));

  function hidden(isVisible = () => true, enabled = true, frameVisibility = false) {
    const visibility = new Map();
    function visible(id) {
      if (visibility.has(id)) return visibility.get(id);
      const layer = byUuid.get(id);
      const p = layer && parent(layer);
      const value = !!layer && !blocked(layer) && (!p || visible(key(p)));
      visibility.set(id, value);
      return value;
    }
    const anyVisible = ids => !ids || ids.some(id => (frameVisibility || visible(id)) && isVisible(id));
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
    function shown(id) {
      const drawable = drawables.get(id);
      if (!drawable?.visible || !drawable.enabled || drawable.opacity <= 0 || !allowed(drawable.id)) return false;
      if (empty(byUuid.get(id))) return false;
      // The evaluated leaf already includes animated visibility and opacity.
      // KRA group visibility is applied separately by the paint stack.
      for (let ancestor = parent(byUuid.get(id)); ancestor; ancestor = parent(ancestor)) {
        if (blocked(ancestor)) return false;
      }
      return true;
    }
    const suppressed = hidden(shown, enabled, true);
    // Count each transition once, including a fade authored directly on
    // the shadow. The receiver otherwise contributes through the clip.
    const fades = new Map();
    for (const { id, caster, receiver } of relations) {
      if (!caster || suppressed.has(id)) continue;
      const clip = drawables.get(id)?.clip?.by ?? receiver ?? [];
      const live = clip.map(shadowUuid).filter(shown);
      let strongest = 0;
      for (const source of caster) {
        if (!shown(source)) continue;
        let weight = 1;
        for (const [key, value] of drawables.get(source).opacityFades ?? []) {
          if (drawables.get(id)?.opacityFades?.get(key) === value) continue;
          if (live.length && live.every(raw => drawables.get(raw).opacityFades?.get(key) === value)) continue;
          weight *= value;
        }
        strongest = Math.max(strongest, weight);
        if (strongest === 1) break;
      }
      if (strongest < 1) fades.set(id, strongest);
    }
    const clips = new Map();
    for (const [id, ids] of receivers) {
      const row = drawables.get(id);
      if (!row?.visible || suppressed.has(id)) continue;
      // A shared projection cannot keep a hidden sleeve as a mask. Keep
      // explicitly authored mask-only layers and overrides outside the relation.
      const clip = row.clip;
      const sources = clip?.by ?? [...ids];
      const by = sources.filter(raw => !ids.has(shadowUuid(raw)) || shown(shadowUuid(raw)));
      // When the paint already fades with the receiver, clip by its
      // silhouette. Keep this local to the pair: a different shadow may
      // use the same receiver without sharing its animation.
      const rawMasks = row.opacityFades && by.filter(raw => {
        const key = shadowUuid(raw);
        const weights = drawables.get(key)?.opacityFades;
        return ids.has(key) && weights?.size &&
          [...weights].every(([axis, w]) => row.opacityFades.get(axis) === w);
      });
      if (rawMasks?.length) clips.set(id, { ...clip, by, rawMasks: new Set(rawMasks) });
      else if (!clip || sources.length !== by.length) clips.set(id, { ...clip, by });
    }
    if (!selected && !suppressed.size && !clips.size && !fades.size) return frame;
    return { ...frame, drawables: frame.drawables.map(row => {
      const id = shadowUuid(row.id);
      if (row.visible && (!allowed(row.id) || suppressed.has(id))) return { ...row, visible: false };
      if (fades.has(id)) row = { ...row, opacity: row.opacity * fades.get(id) };
      return clips.has(id) ? { ...row, clip: clips.get(id) } : row;
    }) };
  }

  return { hidden, apply, relations, casters: new Map(relations.map(({ id, caster }) => [id, [...new Set(caster)]])) };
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
