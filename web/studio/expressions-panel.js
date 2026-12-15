const $ = (selector) => document.querySelector(selector);
/** 判断事件目标是否在可输入区域，快捷键不得截获。 */
function editingTarget(target) {
  const element = target instanceof Element ? target : null;
  if (!element) return false;
  return !!element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    || !!document.querySelector('dialog[open]');
}

export class ExpressionsPanel {
  constructor({ rig, onStatus }) {
    this.rig = rig;
    this.onStatus = onStatus;
    this.expressions = null;
    this.active = new Map();
    this.uiAbort = new AbortController();
    this.bindUI();
  }

  bindUI() {
    const { signal } = this.uiAbort;
    $('#expressions-reset')?.addEventListener('click', () => this.reset(), { signal });
    document.addEventListener('keydown', event => this.onKeydown(event), { signal });
  }

  load(expressions, overview = null, projectName = '') {
    this.reset();
    this.expressions = expressions;
    this.overview = overview;
    this.projectName = projectName;
    this.build();
  }

  /** 清空项目数据；切换任务时调用。 */
  clear() {
    this.load(null);
  }

  build() {
    const status = $('#expressions-status');
    if (!status) return;
    const overviewLink = $('#expressions-overview');
    if (overviewLink) {
      overviewLink.hidden = !this.overview;
      if (this.overview) overviewLink.href = this.overview;
    }
    if (!this.expressions) {
      status.textContent = '完成 expressions/step04_verify 后在此预览表情差分';
      $('#expressions-controls').hidden = true;
      return;
    }
    const presets = Array.isArray(this.expressions.presets) ? this.expressions.presets : [];
    const available = presets.filter(item => item.available).length;
    status.textContent = `表情 ${available}/${presets.length} · 再按一次关闭，Esc 全部关闭`;
    $('#expressions-controls').hidden = !presets.length;
    const expressionList = $('#expression-list');
    expressionList.replaceChildren();
    for (const preset of presets) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'expression-button';
      button.dataset.expression = preset.id;
      button.disabled = !preset.available;
      button.title = preset.available ? `快捷键 ${preset.hotkey || '—'}` : (preset.missing || []).join('、');
      button.textContent = preset.label;
      button.addEventListener('click', () => this.applyPreset(preset));
      expressionList.append(button);
    }
    this.syncButtons();
  }

  syncButtons() {
    for (const button of document.querySelectorAll('#expression-list [data-expression]')) {
      button.setAttribute('aria-pressed', String(this.active.has(button.dataset.expression)));
    }
  }

  reset() {
    this.active.clear();
    this.rig.setExpressionParams(null);
    this.syncButtons();
  }

  applyPreset(preset) {
    if (!this.active.delete(preset.id)) {
      for (const group of this.expressions.groups ?? []) {
        if (group.mode === 'exclusive' && group.members.includes(preset.id)) {
          for (const id of group.members) this.active.delete(id);
        }
      }
      this.active.set(preset.id, preset.params);
    }
    this.rig.setExpressionParams(this.active.size ? Object.assign({}, ...this.active.values()) : null);
    this.syncButtons();
  }

  onKeydown(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || editingTarget(event.target)) return;
    if ($('#expressions-workspace')?.hidden) return;
    if (event.repeat || event.isComposing || document.hidden) return;
    const code = (event.shiftKey ? 'Shift+' : '') + event.code;
    const expression = Object.entries(this.expressions?.hotkeys ?? {}).find(([key]) => key === code)?.[1];
    if (expression) {
      const preset = this.expressions.presets.find(item => item.id === expression);
      if (preset?.available) { event.preventDefault(); this.applyPreset(preset); }
      return;
    }
    if (code === 'Escape') { event.preventDefault(); this.reset(); }
  }

  dispose() {
    this.rig.setExpressionParams(null);
    this.uiAbort.abort();
  }
}
