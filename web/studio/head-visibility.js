import { normalizeLayerUuid } from './layer-model.js';

export const HEAD_VISIBILITY_COMPONENTS = ['face', 'neck', 'hair', 'head_accessories'];

export const HEAD_COMPONENT_LABELS = {
  face: '脸 (face)',
  neck: '脖子 (neck)',
  hair: '头发 (hair)',
  head_accessories: '头饰 (head_accessories)',
};

export const HEAD_VISIBILITY_PRESETS = [
  { id: 'face-neck', label: '只显示脸 + 脖子', components: ['face', 'neck'] },
  { id: 'face-neck-hair', label: '只显示脸 + 脖子 + 头发', components: ['face', 'neck', 'hair'] },
  {
    id: 'face-neck-hair-accessories',
    label: '只显示脸 + 脖子 + 头发 + 头饰',
    components: ['face', 'neck', 'hair', 'head_accessories'],
  },
];

const COMPONENT_SET = new Set(HEAD_VISIBILITY_COMPONENTS);

function normalizedRoot(name) {
  const cleaned = String(name ?? '').trim().replace(/^\d+(?:\.\d+)?\s+/, '');
  if (!cleaned) return '';
  return cleaned.split(/[\/|｜]/)[0].trim().toLowerCase();
}

function isShadowUtilityName(name) {
  const cleaned = String(name ?? '').trim();
  return /^(投影|受影)/.test(cleaned);
}

export function layerVisibilityKey(layer) {
  return normalizeLayerUuid(layer?.uuid ?? layer?.id) || String(layer?.id ?? '');
}

/**
 * Classify a content layer into one of the standard top-level head components
 * purely by part-layering naming convention (face / neck / hair / head_accessories).
 */
export function classifyHeadComponent(layer, byId = null) {
  if (!layer || layer.group || layer.mask) return null;
  const name = String(layer.name ?? '').trim();
  if (!name || isShadowUtilityName(name)) return null;
  const direct = normalizedRoot(name);
  if (COMPONENT_SET.has(direct)) return direct;
  // Support KRA files where top-level components are nested under a named group
  // (e.g. grouplayer "face" containing paintlayer "face_base").
  if (!name.includes('/') && byId) {
    let cursor = layer.parentId;
    while (cursor) {
      const parent = byId.get(cursor);
      if (!parent) break;
      const parentRoot = normalizedRoot(parent.name);
      if (COMPONENT_SET.has(parentRoot)) return parentRoot;
      cursor = parent.parentId;
    }
  }
  return null;
}

/**
 * Inspect layers and determine which head visibility presets have all required
 * components present. Any preset missing even one required component is disabled.
 */
export function analyzeHeadVisibility(layers = []) {
  const list = Array.isArray(layers) ? layers : [];
  const byId = new Map(list.map(layer => [layer.id, layer]));
  const byComponent = new Map(HEAD_VISIBILITY_COMPONENTS.map(comp => [comp, new Set()]));
  for (const layer of list) {
    const comp = classifyHeadComponent(layer, byId);
    if (comp) byComponent.get(comp).add(layer.id);
  }
  const presets = HEAD_VISIBILITY_PRESETS.map(preset => {
    const missing = preset.components.filter(comp => byComponent.get(comp).size === 0);
    const matchedIds = new Set();
    if (!missing.length) {
      for (const comp of preset.components) {
        for (const id of byComponent.get(comp)) matchedIds.add(id);
      }
    }
    return {
      ...preset,
      available: missing.length === 0,
      missing,
      matchedIds,
    };
  });
  return { byComponent, presets };
}

/**
 * Build an in-memory layer visibility map (keyed by normalized layer UUID/id)
 * showing only the layers belonging to the preset's components and their
 * ancestor groups, while preserving mask visibility so clipping masks stay intact.
 */
export function buildPresetVisibilityMap(layers = [], presetId, baselineByKey = null) {
  const analysis = analyzeHeadVisibility(layers);
  const preset = analysis.presets.find(item => item.id === presetId);
  if (!preset || !preset.available) return null;

  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const visibleIds = new Set(preset.matchedIds);
  for (const id of preset.matchedIds) {
    let cursor = byId.get(id)?.parentId;
    while (cursor) {
      visibleIds.add(cursor);
      cursor = byId.get(cursor)?.parentId;
    }
  }

  const next = new Map();
  for (const layer of layers) {
    if (layer.type === 'selectionmask') continue;
    const key = layerVisibilityKey(layer);
    if (!key) continue;
    if (layer.mask) {
      const prior = baselineByKey?.has(key) ? baselineByKey.get(key) : layer.visible;
      next.set(key, !!prior);
    } else {
      next.set(key, visibleIds.has(layer.id));
    }
  }
  return next;
}
