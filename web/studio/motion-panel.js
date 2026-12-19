// Dedicated Studio panel for the 「动画」 workspace.
// Renders static motion descriptors once on snapshot/graph change, and syncs live
// playback/enabled state incrementally without rebuilding DOM cards every frame.

const $ = (selector) => document.querySelector(selector);

const makeChip = (text, cls = '') => {
  const span = document.createElement('span');
  span.className = cls ? `param-chip ${cls}` : 'param-chip';
  span.textContent = text;
  return span;
};

const formatDuration = seconds => `${+(seconds || 0).toFixed(2)}s`;

export class MotionPanel {
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.onGraphChanged = options.onGraphChanged ?? null;
    this.graph = null;
    this.idleCards = new Map();
    this.triggerCards = new Map();
    this.uiAbort = new AbortController();
    this.bindUI();
  }

  bindUI() {
    const { signal } = this.uiAbort;
    $('#effect-idle')?.addEventListener('change', e => {
      this.runtime.setIdleEnabled(e.target.checked);
      this.sync();
    }, { signal });
    $('#motions-reset-idle')?.addEventListener('click', () => {
      this.runtime.restartIdle();
      this.sync();
    }, { signal });
    $('#motions-clear-dropped')?.addEventListener('click', () => {
      this.runtime.clearDroppedMotion();
      this.mount();
    }, { signal });
  }

  setDriveGraph(graph) {
    this.graph = graph;
    this.mount();
  }

  mount() {
    const controls = $('#motions-controls');
    const status = $('#motions-status');
    const idlePanel = $('#motions-idle-panel');
    const idleList = $('#motions-idle-list');
    const triggerPanel = $('#rig-motions');
    const triggerList = $('#rig-triggers');
    const triggerCount = $('#motions-trigger-count');
    const droppedPanel = $('#motions-dropped-panel');
    const droppedList = $('#motions-dropped-list');
    const empty = $('#motions-empty');
    const hint = $('#motions-hint');
    const resetBtn = $('#motions-reset-idle');
    if (!controls || !status) return;

    this.idleCards.clear();
    this.triggerCards.clear();

    const idleToggle = $('#effect-idle');
    if (!this.runtime.hasSnapshot) {
      controls.hidden = true;
      status.textContent = '打开含模型数据的项目后可查看待机与触发动画';
      if (resetBtn) resetBtn.disabled = true;
      if (idleToggle) {
        idleToggle.checked = false;
        idleToggle.parentElement.hidden = true;
      }
      idleList?.replaceChildren();
      triggerList?.replaceChildren();
      droppedList?.replaceChildren();
      return;
    }

    controls.hidden = false;
    const descriptors = this.runtime.motionDescriptors();
    const idleDescs = descriptors.filter(d => d.role === 'idle');
    const triggerDescs = descriptors.filter(d => d.role === 'trigger');
    const dropped = this.runtime.droppedMotionInfo();

    if (idleToggle) {
      idleToggle.checked = this.runtime.isIdleEnabled() && idleDescs.length > 0;
      idleToggle.parentElement.hidden = idleDescs.length === 0;
    }
    if (resetBtn) resetBtn.disabled = idleDescs.length === 0;

    const summary = [];
    if (idleDescs.length) summary.push(`待机循环 (idle) ${idleDescs.length} 条`);
    if (triggerDescs.length) summary.push(`触发动画 (trigger) ${triggerDescs.length} 条`);
    if (dropped) summary.push('临时试播 1 条');
    status.textContent = summary.length ? summary.join(' · ') : '当前模型尚未配置动画轨（motions.json）';

    const appendPhysicsChip = (meta, linked, isTrigger = false) => {
      if (!linked?.all?.length) return;
      const names = linked.all.slice(0, 2).map(g => g.name).join('、');
      const extra = linked.all.length > 2 ? ` 等 ${linked.all.length} 组` : '';
      const prefix = isTrigger ? '触发联动物理：' : '驱动物理：';
      const detail = linked.downstream.length
        ? `${prefix}${names}${extra}（含级联）`
        : `${prefix}${names}${extra}`;
      meta.append(makeChip(detail, isTrigger ? 'chip-trigger' : 'chip-active'));
    };

    idleList.replaceChildren();
    idlePanel.hidden = idleDescs.length === 0;
    for (const desc of idleDescs) {
      const card = document.createElement('div');
      card.className = 'motion-card';
      card.dataset.motionId = desc.id;
      card.dataset.motionRole = 'idle';

      const head = document.createElement('div');
      head.className = 'motion-card-head';
      const label = document.createElement('label');
      label.className = 'motion-card-title';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', `启用待机动画 ${desc.name}`);
      box.onchange = () => {
        this.runtime.setIdleTrackEnabled(desc.id, box.checked);
        this.sync();
      };
      const titleSpan = document.createElement('span');
      titleSpan.textContent = desc.name;
      label.append(box, titleSpan);
      head.append(label, makeChip('idle · 待机循环', 'chip-idle'));

      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(
        makeChip(`周期 ${formatDuration(desc.duration)}`),
        makeChip(desc.blend === 'add' ? '叠加 (add)' : '覆盖 (override)'),
      );
      for (const paramId of desc.params.slice(0, 6)) meta.append(makeChip(paramId));
      if (desc.params.length > 6) meta.append(makeChip(`+${desc.params.length - 6} 参`));
      appendPhysicsChip(meta, this.graph?.groupsOfMotion(desc.id), false);

      card.append(head, meta);
      idleList.append(card);
      this.idleCards.set(desc.id, { card, box });
    }

    triggerList.replaceChildren();
    triggerPanel.hidden = triggerDescs.length === 0;
    if (triggerCount) triggerCount.textContent = `${triggerDescs.length} 条`;
    for (const desc of triggerDescs) {
      const card = document.createElement('div');
      card.className = 'motion-card';
      card.dataset.motionId = desc.id;
      card.dataset.motionRole = 'trigger';

      const head = document.createElement('div');
      head.className = 'motion-card-head';
      const title = document.createElement('strong');
      title.textContent = desc.name;
      const badge = makeChip(desc.hold ? '保持末帧' : 'trigger · 触发', 'chip-trigger');
      head.append(title, badge);

      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(makeChip(`时长 ${formatDuration(desc.duration)}`));
      for (const paramId of desc.params.slice(0, 6)) meta.append(makeChip(paramId));
      appendPhysicsChip(meta, this.graph?.groupsOfMotion(desc.id), true);

      const actions = document.createElement('div');
      actions.className = 'motion-card-actions';
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.textContent = desc.name;
      playBtn.title = desc.hold ? '再按一次取消，切换时按动作配置过渡' : `触发播放 ${desc.name}`;
      playBtn.onclick = () => {
        this.runtime.triggerMotion(desc.id);
        this.sync();
      };
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.textContent = '停止';
      stopBtn.onclick = () => {
        this.runtime.stopMotion(desc.id);
        this.sync();
      };
      actions.append(playBtn, stopBtn);

      card.append(head, meta, actions);
      triggerList.append(card);
      this.triggerCards.set(desc.id, { card, stopBtn, playBtn, badge, hold: desc.hold });
    }

    droppedList.replaceChildren();
    droppedPanel.hidden = !dropped;
    if (dropped) {
      const card = document.createElement('div');
      card.className = 'motion-card';
      const head = document.createElement('div');
      head.className = 'motion-card-head';
      const title = document.createElement('strong');
      title.textContent = dropped.name;
      head.append(title, makeChip('外部试播', 'chip-trigger'));
      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(makeChip(`时长 ${formatDuration(dropped.duration)}`), makeChip(`匹配 ${dropped.params.length} 参`));
      appendPhysicsChip(meta, this.graph?.groupsForParams(dropped.params), true);
      const actions = document.createElement('div');
      actions.className = 'motion-card-actions';
      const replayBtn = document.createElement('button');
      replayBtn.id = 'rig-drop-trigger';
      replayBtn.type = 'button';
      replayBtn.textContent = dropped.name;
      replayBtn.onclick = () => {
        this.runtime.replayDroppedMotion();
        this.sync();
      };
      actions.append(replayBtn);
      card.append(head, meta, actions);
      droppedList.append(card);
    }

    const hasAny = idleDescs.length > 0 || triggerDescs.length > 0 || !!dropped;
    if (empty) empty.hidden = hasAny;
    if (hint) hint.hidden = !hasAny;
    this.sync();
  }

  sync() {
    if (!this.runtime.hasSnapshot) return;
    const states = this.runtime.motionState();
    const globalIdle = this.runtime.isIdleEnabled();
    const idleToggle = $('#effect-idle');
    if (idleToggle && !idleToggle.parentElement.hidden) idleToggle.checked = globalIdle;

    let activeIdle = 0;
    let totalIdle = 0;
    for (const s of states) {
      if (s.role === 'idle') {
        totalIdle++;
        const entry = this.idleCards.get(s.id);
        if (entry) {
          entry.box.checked = s.enabled;
          const effectivelyOn = globalIdle && s.enabled;
          entry.card.classList.toggle('is-muted', !effectivelyOn);
          if (effectivelyOn) activeIdle++;
        }
      } else {
        const entry = this.triggerCards.get(s.id);
        if (entry) {
          entry.stopBtn.disabled = !s.playing;
          if (entry.hold) {
            entry.playBtn.setAttribute('aria-pressed', String(s.playing));
            const label = s.held ? '保持中' : s.playing ? '播放中' : '保持末帧';
            if (entry.badge.textContent !== label) entry.badge.textContent = label;
          }
        }
      }
    }
    const idleCount = $('#motions-idle-count');
    if (idleCount) idleCount.textContent = `${activeIdle}/${totalIdle} 启用`;
  }

  dispose() {
    this.uiAbort.abort();
  }
}
