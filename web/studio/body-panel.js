const $ = id => document.getElementById(id);
const BODY_AXES = [
  ['ParamBodyAngleX', 'X 转身'],
  ['ParamBodyAngleY', 'Y 起落'],
  ['ParamBodyAngleZ', 'Z 侧倾'],
  ['ParamBodyDistance', '前后倾'],
  ['ParamBodyPosX', 'X 左右平移'],
  ['ParamBodyPosY', 'Y 上下平移'],
];

const formatValue = value => {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};

/**
 * Unified base-value slider panel for body parameters (same interaction model as Facial & Model Parameters).
 */
export class BodyPanel {
  constructor(rig) {
    this.rig = rig;
    this.sliders = new Map();
    this.defaults = {};
    this.active = false;
    this.available = false;
    const resetBtn = $('body-reset');
    if (resetBtn) resetBtn.onclick = () => this.reset();
  }

  configure(parameters) {
    this.sliders.clear();
    this.defaults = {};
    const specs = new Map(parameters?.parameters.map(p => [p.id, p]));
    const bound = new Set(parameters?.bindings.flatMap(b => b.axes.map(a => a.parameterId)));
    const keysByParam = new Map();
    for (const binding of parameters?.bindings ?? []) {
      for (const axis of binding.axes) {
        const set = keysByParam.get(axis.parameterId) ?? new Set();
        for (const key of axis.keys) set.add(key);
        keysByParam.set(axis.parameterId, set);
      }
    }
    const items = BODY_AXES.filter(([id]) => bound.has(id) && specs.has(id));
    this.available = items.length > 0;
    $('body-empty').hidden = this.available;
    $('body-controls').hidden = $('body-reset').disabled = !this.available;
    $('body-axes').replaceChildren();
    if (!this.available) return;
    for (const [id, label] of items) {
      const spec = specs.get(id);
      this.defaults[id] = spec.default;
      const keys = keysByParam.get(id) ?? new Set([spec.min, spec.default, spec.max]);
      keys.add(spec.default);
      this.addSlider(id, label, spec, [...keys].sort((a, b) => a - b));
    }
  }

  addSlider(id, label, spec, keys) {
    const { min, max, default: rest } = spec;
    const wrap = document.createElement('div');
    wrap.className = 'body-axis rig-param-row';
    wrap.dataset.paramId = id;

    const heading = document.createElement('div');
    heading.className = 'rig-param-heading';
    const labelEl = document.createElement('label');
    const inputId = 'body-' + id;
    labelEl.htmlFor = inputId;
    labelEl.textContent = label;
    const output = document.createElement('output');
    output.setAttribute('for', inputId);
    output.value = formatValue(rest);
    heading.append(labelEl, output);

    const input = document.createElement('input');
    Object.assign(input, { type: 'range', id: inputId, min: String(min), max: String(max), step: 'any', value: String(rest) });
    const set = value => {
      this.rig.setManualParams({ [id]: value }, true);
    };
    input.oninput = () => set(input.valueAsNumber);
    input.ondblclick = () => set(rest);

    wrap.append(heading, input);

    const keyButtons = [];
    if (keys.length) {
      const keyBar = document.createElement('div');
      keyBar.className = 'nine-keys';
      const inner = document.createElement('div');
      for (const k of keys) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = formatValue(k);
        btn.dataset.key = String(k);
        btn.onclick = () => set(k);
        keyButtons.push({ btn, key: k });
        inner.append(btn);
      }
      keyBar.append(inner);
      wrap.append(keyBar);
    }

    $('body-axes').append(wrap);
    this.sliders.set(id, { wrap, input, output, spec, keyButtons });
  }

  present(visible) {
    this.active = !!(visible && this.available);
  }

  reset() {
    if (!this.available) return;
    this.rig.setManualParams(this.defaults, true);
  }

  apply() {}

  sync(pose) {
    if (!this.active) return;
    for (const [id, { input, output, spec, keyButtons }] of this.sliders) {
      const value = pose[id] ?? spec.default;
      if (!Number.isFinite(value)) continue;
      input.value = String(value);
      output.value = formatValue(value);
      const span = spec.max - spec.min;
      input.style.setProperty('--fill', `${span > 0 ? ((value - spec.min) / span) * 100 : 0}%`);
      for (const { btn, key } of keyButtons) {
        btn.classList.toggle('active', Math.abs(value - key) < 1e-3);
      }
    }
  }
}
