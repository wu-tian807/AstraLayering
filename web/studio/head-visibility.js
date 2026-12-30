import { findFormGroup, gridEntries } from '../parameter-catalog.js';
import { t, escapeHtml } from '../i18n.js';
import { normalizeLayerUuid } from './layer-model.js';

export const HEAD_VISIBILITY_COMPONENTS = ['face', 'hair', 'head_accessories'];

export const HEAD_COMPONENT_LABELS = {
  get face() { return t('headVisibility.face'); },
  get hair() { return t('headVisibility.hair'); },
  get head_accessories() { return t('headVisibility.accessories'); },
};

export const HEAD_VISIBILITY_PRESETS = [
  { id: 'face', get label() { return t('headVisibility.faceOnly'); }, components: ['face'] },
  { id: 'face-hair', get label() { return t('headVisibility.withHair'); }, components: ['face', 'hair'] },
  {
    id: 'face-hair-accessories',
    get label() { return t('headVisibility.withAccessories'); },
    components: ['face', 'hair', 'head_accessories'],
  },
];

const COMPONENT_SET = new Set(HEAD_VISIBILITY_COMPONENTS);
const presetIndex = id => HEAD_VISIBILITY_PRESETS.findIndex(preset => preset.id === id);

function authoredHair(snapshot) {
  if (!snapshot) return null;
  const rest = snapshot.parameters.parameters.find(spec => spec.id === 'ParamAngleY')?.default;
  const targets = new Set();
  let fullTurn = false;
  for (const [id, grid] of gridEntries(snapshot.parameters)) {
    if (!/^(?:hair-xy?|(?:.*\/)?forms\/hair-xy?\.json)$/.test(grid.source)) continue;
    const group = findFormGroup(snapshot.forms, grid.source);
    const index = grid.axes.findIndex(axis => axis.parameterId === 'ParamAngleY');
    for (const [slot, name] of Object.entries(grid.keyforms)) {
      const pose = group?.poses[name];
      if (!pose || (id !== undefined && !Object.hasOwn(pose, id))) continue;
      for (const target of id === undefined ? Object.keys(pose) : [id]) {
        targets.add(target);
        if (index >= 0 && grid.axes[index].keys[Number(slot.split(',')[index])] !== rest) fullTurn = true;
      }
    }
  }
  if (!targets.size) return null;
  const parents = new Map(snapshot.deformers.deformers.map(deformer => [deformer.id, deformer.parent]));
  const ids = new Set(snapshot.layers.filter(layer => {
    for (let id = layer.uuid; id; id = parents.get(id) ?? snapshot.deformers.parents?.[id]) {
      if (targets.has(id)) return true;
    }
    return false;
  }).map(layer => normalizeLayerUuid(layer.uuid)));
  const pitch = fullTurn ? undefined : rest;
  return { ids, pitch };
}

export function headVisibilityButtons(compact = false) {
  const labels = [t('headVisibility.features'), t('headVisibility.addHair'), t('headVisibility.addAccessories')];
  return HEAD_VISIBILITY_PRESETS.map(({ id, label }, index) =>
    `<button type="button" class="head-visibility-btn" data-head-visibility="${id}" aria-pressed="false" disabled>${escapeHtml(compact ? labels[index] : label)}</button>`).join('');
}

// Both previews apply the same selection. The saved model step supplies the
// automatic default because the KRA already contains artwork for later steps.
export class HeadVisibility {
  constructor() {
    this.reset();
  }

  reset() {
    this.layers = null;
    this.presets = [];
    this.activeId = null;
    this.automaticId = null;
    this.snapshot = null;
    this.hair = null;
    this.readyHair = new Set();
  }

  update(layers, stepDir, snapshot = null, focusHead = false) {
    if (this.layers !== layers || this.snapshot !== snapshot) {
      this.snapshot = snapshot;
      this.hair = authoredHair(snapshot);
      this.layers = layers;
      const analyzed = analyzeHeadVisibility(layers, this.hair?.ids);
      this.presets = analyzed.presets;
      this.readyHair = analyzed.byComponent.get('hair');
    }
    const step = Number(/^nine-axis\/step(\d\d)_/.exec(stepDir)?.[1]);
    // Historical step05_angle-xy and step07_hair share numbers with unrelated new stages.
    // Studio needs the neck and collar for jaw edits. Flow thumbnails stay focused on the head.
    let limit = step >= 2 && !/\/step02_frames$/.test(stepDir) ? 0 : -1;
    if (/\/step\d{2}_(head-roll|head-physics|jaw-line)$/.test(stepDir)) limit = focusHead ? 2 : -1;
    else if (/\/step\d{2}_hair$/.test(stepDir)) limit = 1;
    else if (/\/step\d{2}_head-accessories$/.test(stepDir) || step >= 7) limit = 2;
    const latest = this.presets.findLast((preset, index) => preset.available && index <= limit)?.id ?? null;
    const previous = this.automaticId;
    const lostSelection = this.activeId && !this.presets.some(preset => preset.available && preset.id === this.activeId);
    if (presetIndex(latest) > presetIndex(previous) || lostSelection || (this.activeId === previous && latest !== previous)) {
      this.activeId = latest;
    }
    this.automaticId = latest;
  }

  select(id) {
    if (id !== null && !this.presets.some(preset => preset.available && preset.id === id)) return false;
    this.activeId = id;
    return true;
  }

  toggle(id) {
    return this.select(id === this.activeId ? null : id);
  }

  locksParameter(id) {
    if (id !== 'ParamAngleY' || this.hair?.pitch === undefined || this.activeId === 'face') return false;
    return this.layers.some(layer => layer.visible !== false && this.readyHair.has(layer.id));
  }

  constrainPose(params) {
    return this.locksParameter('ParamAngleY') ? { ...params, ParamAngleY: this.hair.pitch } : params;
  }

  visibilityMap(baseline = null) {
    const preset = this.presets.find(item => item.id === this.activeId);
    return preset?.available ? buildPresetVisibilityMap(this.layers, preset, baseline) : null;
  }

  syncButtons(root, enabled, toggle) {
    if (!root) return;
    const byId = new Map(this.presets.map(preset => [preset.id, preset]));
    for (const button of root.querySelectorAll('[data-head-visibility]')) {
      const preset = byId.get(button.dataset.headVisibility);
      const active = !!preset?.available && this.activeId === preset.id;
      button.disabled = !enabled || !preset?.available;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
      button.title = !preset ? '' : preset.available
        ? active ? t('headVisibility.restore') : HEAD_VISIBILITY_PRESETS[presetIndex(preset.id)].label
        : t('headVisibility.missing', { value: preset.missing.map(c => HEAD_COMPONENT_LABELS[c]).join(t('common.separator')) });
      button.onclick = () => toggle(button.dataset.headVisibility);
    }
  }
}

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
 * purely by part-layering naming convention (face / hair / head_accessories).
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
export function analyzeHeadVisibility(layers = [], authoredHairIds) {
  const list = Array.isArray(layers) ? layers : [];
  const byId = new Map(list.map(layer => [layer.id, layer]));
  const byComponent = new Map(HEAD_VISIBILITY_COMPONENTS.map(comp => [comp, new Set()]));
  for (const layer of list) {
    const comp = classifyHeadComponent(layer, byId);
    if (comp && (comp !== 'hair' || !authoredHairIds || authoredHairIds.has(layerVisibilityKey(layer)))) byComponent.get(comp).add(layer.id);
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
function buildPresetVisibilityMap(layers, preset, baselineByKey) {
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
