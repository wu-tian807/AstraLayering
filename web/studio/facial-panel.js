import { normalizeLayerUuid } from './layer-model.js';

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

/** 五官工作台展示的参数分组，顺序即面板顺序。 */
export const FACE_PARAM_GROUPS = [
  { id: 'eyes', label: '眼部', ids: ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile'] },
  { id: 'gaze', label: '视线', ids: ['ParamEyeBallX', 'ParamEyeBallY'] },
  {
    id: 'brows', label: '眉毛',
    ids: ['ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle', 'ParamBrowLForm', 'ParamBrowRForm'],
  },
  { id: 'mouth', label: '嘴部', ids: ['ParamMouthOpenY', 'ParamMouthForm'] },
];

/** 完整五官参数集合，用于判断当前快照是否已准备五官。 */
export const FACE_PARAM_IDS = new Set(FACE_PARAM_GROUPS.flatMap(group => group.ids));

/** 排查用显隐预设：hide 只隐藏命中图层，isolate 只显示命中图层及其祖先。 */
export const FACIAL_VISIBILITY_PRESETS = [
  { id: 'bangs-hidden', label: '隐藏刘海', mode: 'hide', test: path => /(^|\/)(bangs|front_side_hair)(\/|$)/i.test(path) || /刘海|前发/.test(path) },
  {
    id: 'eyes-only', label: '只看眼部', mode: 'isolate',
    test: path => /eye|眼|eyelash|iris|sclera|pupil|highlight|brow|眉/i.test(path),
  },
  {
    id: 'mouth-only', label: '只看嘴部', mode: 'isolate',
    test: path => /mouth|lip|嘴|唇|口|teeth|牙|tongue|舌/i.test(path),
  },
  { id: 'hide-upper-teeth', label: '隐藏上牙', mode: 'hide', test: path => /upper_teeth|上牙/i.test(path) },
];

/** 由父子关系还原图层可读路径。 */
function layerPath(layer, byId) {
  const parts = [];
  let cursor = layer;
  const seen = new Set();
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    if (cursor.name) parts.unshift(cursor.name);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return parts.join('/');
}

/** 统计每个显隐预设命中的图层，判断是否可用。 */
export function facialVisibilityState(layers = []) {
  const list = Array.isArray(layers) ? layers : [];
  const byId = new Map(list.map(layer => [layer.id, layer]));
  return FACIAL_VISIBILITY_PRESETS.map(preset => {
    const matched = new Set();
    for (const layer of list) {
      if (layer.group || layer.mask || layer.type === 'selectionmask') continue;
      if (preset.test(layerPath(layer, byId))) matched.add(layer.id);
    }
    return { ...preset, matchedIds: matched, available: matched.size > 0 };
  });
}

/** 生成内存显隐映射；baseline 提供预设之外的图层原有显隐。 */
export function buildFacialVisibilityMap(layers = [], presetId, baselineByKey = null) {
  const list = Array.isArray(layers) ? layers : [];
  const state = facialVisibilityState(list).find(preset => preset.id === presetId);
  if (!state?.available) return null;
  const byId = new Map(list.map(layer => [layer.id, layer]));
  const visible = new Set();
  if (state.mode === 'isolate') {
    for (const id of state.matchedIds) {
      visible.add(id);
      let cursor = byId.get(id)?.parentId;
      while (cursor) {
        visible.add(cursor);
        cursor = byId.get(cursor)?.parentId;
      }
    }
  }
  const next = new Map();
  for (const layer of list) {
    if (layer.type === 'selectionmask') continue;
    const key = normalizeLayerUuid(layer.uuid ?? layer.id) || String(layer.id ?? '');
    if (!key) continue;
    // 蒙版跟随基线，保证裁切结构不因临时显隐而破坏。
    const baseline = baselineByKey?.get(key) ?? Boolean(layer.visible);
    if (layer.mask) next.set(key, baseline);
    else if (state.mode === 'hide') next.set(key, baseline && !state.matchedIds.has(layer.id));
    else next.set(key, visible.has(layer.id));
  }
  return next;
}

/** 五官工作台：参数分组与排查显隐。 */
export class FacialPanel {
  constructor({ rig, layers, onVisibilityChange }) {
    this.rig = rig;
    this.layers = layers;
    this.onVisibilityChange = onVisibilityChange;
    this.snapshot = null;
    this.controls = new Map();
    this.activeVisibility = null;
    this.savedVisibility = null;
    this.uiAbort = new AbortController();
    this.bindUI();
  }

  bindUI() {
    const { signal } = this.uiAbort;
    $('#facial-reset')?.addEventListener('click', () => this.reset(), { signal });
    const params = $('#facial-params');
    params?.addEventListener('input', event => {
      const input = event.target.closest('input[type="range"]');
      if (!input) return;
      this.rig.setManualParams({ [input.dataset.param]: input.valueAsNumber }, true);
      this.syncValues();
    }, { signal });
    params?.addEventListener('change', event => {
      const input = event.target.closest('input[type="number"]');
      if (!input) return;
      this.rig.setManualParams({ [input.dataset.param]: input.valueAsNumber }, true);
      this.syncValues();
    }, { signal });
  }

  /** 模型加载或图层变化后刷新面板内容。 */
  sync(progress) {
    const snapshot = this.rig?.snapshot;
    const status = $('#facial-status');
    if (!status) return;
    if (!snapshot) {
      status.textContent = '打开含 Cubism v3 模型数据的项目后预览';
      $('#facial-controls').hidden = true;
      return;
    }
    if (snapshot !== this.snapshot) {
      this.snapshot = snapshot;
      this.build();
    }
    const available = snapshot.parameters.parameters.filter(spec => FACE_PARAM_IDS.has(spec.id));
    status.textContent = available.length === FACE_PARAM_IDS.size
      ? `只读预览 · ${this.rig.stepDir ?? ''}`
      : `当前快照包含 ${available.length}/${FACE_PARAM_IDS.size} 个五官参数（${this.rig.stepDir ?? ''}）。`;
    if (progress && (this.rig.stepDir === 'facial-rig/step92_legacy-eyes' || this.rig.stepDir === 'facial-rig/step04_eyes' || this.rig.stepDir === 'facial-rig/step03_eyes' || this.rig.stepDir === 'facial-rig/step02_eyes')) {
      const labels = { initial: '左眼闭合', right: '右眼闭合', gaze: '双眼视线' };
      const accepted = progress.accepted.map(round => labels[round]).filter(Boolean);
      status.textContent = progress.complete ? '眼部步骤已通过程序验收'
        : accepted.length ? `眼部已验收 ${accepted.length}/3 轮 · ${accepted.join('、')}` : '眼部制作中 · 等待首轮验收';
    }
    $('#facial-controls').hidden = available.length === 0;
    const reset = $('#facial-reset');
    if (reset) reset.disabled = available.length === 0;
    this.syncValues();
    this.syncVisibility();
  }

  build() {
    const specs = new Map(this.snapshot.parameters.parameters.map(spec => [spec.id, spec]));
    const keysByParam = new Map();
    for (const binding of this.snapshot.parameters.bindings ?? []) {
      for (const axis of binding.axes ?? []) {
        let set = keysByParam.get(axis.parameterId);
        if (!set) { set = new Set(); keysByParam.set(axis.parameterId, set); }
        for (const k of axis.keys ?? []) set.add(k);
      }
    }
    const container = $('#facial-params');
    container.replaceChildren();
    this.controls.clear();
    for (const group of FACE_PARAM_GROUPS) {
      const present = group.ids.map(id => specs.get(id)).filter(Boolean);
      if (!present.length) continue;
      const section = document.createElement('div');
      section.className = 'facial-group';
      section.dataset.group = group.id;
      section.innerHTML = `<h4>${esc(group.label)}</h4>`;
      for (const spec of present) section.append(this.paramRow(spec, keysByParam.get(spec.id)));
      container.append(section);
    }
  }

  paramRow(spec, boundKeys) {
    const row = document.createElement('div');
    row.className = 'body-axis rig-param-row facial-param-row';
    row.dataset.paramId = spec.id;
    const inputId = `facial-param-${spec.id}`;
    const head = document.createElement('div');
    head.className = 'rig-param-heading';
    const label = document.createElement('label');
    label.htmlFor = inputId;
    label.textContent = spec.name || spec.id;
    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'axis-value-input';
    num.min = String(spec.min);
    num.max = String(spec.max);
    num.step = 'any';
    num.dataset.param = spec.id;
    num.setAttribute('aria-label', `${spec.name || spec.id} 数值`);
    head.append(label, num);

    const range = document.createElement('input');
    range.id = inputId;
    range.type = 'range';
    range.min = String(spec.min);
    range.max = String(spec.max);
    range.step = 'any';
    range.dataset.param = spec.id;
    range.setAttribute('aria-label', spec.name || spec.id);
    range.addEventListener('dblclick', () => {
      this.rig.setManualParams({ [spec.id]: spec.default }, true);
      this.syncValues();
    });

    const rawKeys = boundKeys?.size ? [...boundKeys] : [spec.min, spec.default, spec.max];
    const sortedKeys = [...new Set(rawKeys)].sort((a, b) => a - b);
    const keyBar = document.createElement('div');
    keyBar.className = 'nine-keys';
    const inner = document.createElement('div');
    const keyButtons = [];
    for (const key of sortedKeys) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = String(Math.round(key * 100) / 100 || 0);
      button.dataset.key = String(key);
      button.addEventListener('click', () => {
        this.rig.setManualParams({ [spec.id]: key }, true);
        this.syncValues();
      });
      keyButtons.push({ button, key });
      inner.append(button);
    }
    keyBar.append(inner);
    row.append(head, range, keyBar);
    this.controls.set(spec.id, { spec, range, num, keyButtons, value: NaN });
    return row;
  }

  syncValues() {
    if (!this.snapshot) return;
    const active = this.rig.effectiveParams();
    for (const [id, control] of this.controls) {
      const value = active[id] ?? control.spec.default;
      const text = String(Math.round(value * 100) / 100 || 0);
      if (control.value === value && control.num.value === text) continue;
      control.value = value;
      if (document.activeElement !== control.range && control.range.value !== String(value)) control.range.value = String(value);
      const span = control.spec.max - control.spec.min;
      control.range.style.setProperty('--fill', `${span > 0 ? ((value - control.spec.min) / span) * 100 : 0}%`);
      if (document.activeElement !== control.num && control.num.value !== text) control.num.value = text;
      for (const { button, key } of control.keyButtons) {
        button.classList.toggle('active', Math.abs(key - value) <= 1e-4);
      }
    }
  }

  reset() {
    if (!this.snapshot) return;
    const patch = {};
    for (const spec of this.snapshot.parameters.parameters) if (FACE_PARAM_IDS.has(spec.id)) patch[spec.id] = spec.default;
    this.rig.setManualParams(patch, true);
    this.syncValues();
  }

  syncVisibility() {
    const container = $('#facial-visibility');
    if (!container) return;
    const state = facialVisibilityState(this.layers?.layers ?? []);
    const canToggle = !!(this.layers?.editable);
    if (this.activeVisibility && !state.find(preset => preset.id === this.activeVisibility)?.available) this.cancelVisibility();
    if (container.dataset.signature !== state.map(preset => preset.id + ':' + preset.available).join('|')) {
      container.dataset.signature = state.map(preset => preset.id + ':' + preset.available).join('|');
      container.replaceChildren();
      for (const preset of state) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'head-visibility-btn';
        button.dataset.facialVisibility = preset.id;
        button.textContent = preset.label;
        button.disabled = !preset.available || !canToggle;
        button.addEventListener('click', () => {
          this.toggleVisibility(preset.id);
          this.syncVisibility();
        });
        container.append(button);
      }
    }
    for (const button of container.querySelectorAll('[data-facial-visibility]')) {
      const preset = state.find(item => item.id === button.dataset.facialVisibility);
      const active = preset?.available && this.activeVisibility === preset.id;
      button.disabled = !preset?.available || !canToggle;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  toggleVisibility(presetId) {
    if (!this.layers?.editable) return;
    if (this.activeVisibility === presetId) {
      this.cancelVisibility();
      return;
    }
    if (!this.savedVisibility) this.savedVisibility = this.layers.captureVisibilityMap();
    const next = buildFacialVisibilityMap(this.layers.layers, presetId, this.savedVisibility);
    if (!next) return;
    this.activeVisibility = presetId;
    this.layers.applyVisibilityMap(next);
    this.onVisibilityChange?.();
  }

  clearVisibility() {
    this.activeVisibility = null;
    this.savedVisibility = null;
  }

  cancelVisibility() {
    const saved = this.savedVisibility;
    this.clearVisibility();
    if (saved) this.layers.applyVisibilityMap(saved);
    this.onVisibilityChange?.();
  }

  dispose() {
    this.uiAbort.abort();
  }
}
