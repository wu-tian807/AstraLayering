import { t, parameterName } from '../i18n.js';
// Dedicated Studio panel for the 「动画」 workspace.
// Renders static motion descriptors once on snapshot/graph change, and syncs live
// playback/enabled state incrementally without rebuilding DOM cards every frame.

import { hotkeyFile, triggerFile } from './deformer/motion.js';

const $ = (selector) => document.querySelector(selector);

const makeChip = (text, cls = '') => {
  const span = document.createElement('span');
  span.className = cls ? `param-chip ${cls}` : 'param-chip';
  span.textContent = text;
  return span;
};

const formatDuration = seconds => `${+(seconds || 0).toFixed(2)}s`;

const displayKey = key => key.replace(/^N(\d)$/, '$1');
const keyboardKey = code => code.replace(/^Digit(\d)$/, 'N$1').replace(/^Key([A-Z])$/, '$1')
  .replace(/^Shift(Left|Right)$/, '$1Shift');

// Bind only local preview actions. Host commands such as loading other models,
// sounds or files never run in Studio.
function bindingsFor(rig) {
  const targets = new Map(), chords = new Map(), notes = [];
  for (const d of rig.motionDescriptors()) if (d.role === 'trigger') {
    targets.set(triggerFile(d.id).toLowerCase(), { ...d, action: 'TriggerAnimation' });
  }
  for (const ref of rig.snapshot.expressions?.expressions ?? []) {
    targets.set(ref.id.toLowerCase() + '.exp3.json', { ...ref, name: ref.name || ref.id, action: 'ToggleExpression' });
  }
  const bindings = rig.snapshot.vtube?.Hotkeys;
  for (const key of Array.isArray(bindings) ? bindings : []) {
    if (!key || key.IsActive === false) continue;
    const file = typeof key.File === 'string' ? hotkeyFile(key.File) : '';
    const target = key.Action === 'RemoveAllExpressions'
      ? { name: t('rigControls.clearExpressions'), action: key.Action } : targets.get(file.toLowerCase());
    if (!target || target.action !== key.Action) {
      notes.push(t('motionPanel.unmatched') + (file || key.Name || key.Action));
      continue;
    }
    const buttons = [key.Triggers?.Trigger1, key.Triggers?.Trigger2, key.Triggers?.Trigger3]
      .filter(k => typeof k === 'string' && k && k !== 'None');
    if (!buttons.length) continue;
    if (buttons.some(k => !/^(?:[A-Z]|N\d|LeftShift|RightShift|Space|F\d{1,2}|Enter|Arrow(?:Up|Down|Left|Right))$/.test(k))) {
      notes.push(t('motionPanel.skipped') + buttons.join(' + '));
      continue;
    }
    const signature = [...buttons].sort().join('+');
    if (!chords.has(signature)) chords.set(signature, { buttons, actions: [] });
    const { actions } = chords.get(signature);
    if (actions.some(a => a.action === target.action && a.id === target.id)) continue;
    if (target.action === 'TriggerAnimation' && actions.some(a => a.action === target.action)) {
      notes.push(buttons.join(' + ') + t('motionPanel.overlap'));
    }
    actions.push({ ...target, key });
  }
  return { chords: [...chords.values()], notes };
}

class PreviewKeys {
  constructor(rig, signal) {
    this.rig = rig;
    this.chords = [];
    this.pressed = new Set();
    this.releases = new Map();
    window.addEventListener('keydown', e => {
      if (!this.enabled || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
          document.querySelector('dialog[open]') || e.target.closest?.('textarea,input,select,[contenteditable]') ||
          (['Enter', 'Space', 'Tab'].includes(e.code) && e.target.closest?.('button,summary,a'))) return;
      const button = keyboardKey(e.code);
      if (this.pressed.has(button)) return;
      this.pressed.add(button);
      const chord = this.chords.find(c => c.buttons.length === this.pressed.size &&
        c.buttons.every(b => this.pressed.has(b)));
      if (!chord) return;
      e.preventDefault();
      for (const target of chord.actions) this.run(target, chord);
    }, { signal });
    window.addEventListener('keyup', e => this.release(keyboardKey(e.code)), { signal });
    window.addEventListener('blur', () => this.release(), { signal });
  }

  load(snapshot) {
    this.pressed.clear();
    this.releases.clear();
    this.refreshLanguage(snapshot);
  }

  refreshLanguage(snapshot) {
    const { chords, notes } = snapshot ? bindingsFor(this.rig) : { chords: [], notes: [] };
    this.chords = chords;
    $('#playback-keys').textContent = chords.map(c =>
      c.buttons.map(displayKey).join(' + ') + '　' + c.actions.map(a => a.name).join(t('common.separator'))).join('\n');
    $('#playback-notes').hidden = !notes.length;
    $('#playback-notes').textContent = notes.join('\n');
  }

  run(target, chord) {
    const { id, action, key, loop } = target;
    const rig = this.rig;
    if (action === 'RemoveAllExpressions') return rig.clearExpressions();
    const expression = action === 'ToggleExpression';
    const active = () => expression ? rig.expressionPlayer.activeIds.includes(id)
      : rig.motionState().some(s => s.id === id && s.playing);
    const stop = () => {
      if (!active()) return;
      if (expression) rig.toggleExpression('model:' + id);
      else rig.stopMotion(id);
    };
    if (expression) rig.toggleExpression('model:' + id);
    else if (loop && active()) stop();
    else rig.triggerMotion(id);
    if (!active()) return;
    const seconds = key.DeactivateAfterSecondsAmount;
    const timed = key.DeactivateAfterSeconds && Number.isFinite(seconds) && seconds > 0;
    if (key.DeactivateAfterKeyUp || timed) {
      this.releases.set(action + ':' + id, { stop, buttons: key.DeactivateAfterKeyUp ? chord.buttons : [],
        left: timed ? seconds : Infinity });
    }
  }

  release(button) {
    if (button) this.pressed.delete(button);
    else this.pressed.clear();
    for (const [id, entry] of this.releases) {
      if (!entry.buttons.length || (button && !entry.buttons.includes(button))) continue;
      this.releases.delete(id);
      entry.stop();
    }
  }

  step(dt) {
    for (const [id, entry] of this.releases) {
      entry.left -= dt;
      if (entry.left > 1e-9) continue;
      this.releases.delete(id);
      entry.stop();
    }
  }
}

// Keep only recently presented poses. Revisiting one must not seek a live
// physics solver backwards or deliver animation events a second time.
class PlaybackDebug {
  constructor(rig, signal) {
    this.rig = rig;
    this.keys = new PreviewKeys(rig, signal);
    this.root = $('#playback-debug');
    this.frames = [];
    this.previous = $('#playback-prev');
    this.pause = $('#playback-pause');
    this.speed = $('#playback-speed');
    this.param = $('#playback-param');
    this.pause.onclick = () => {
      this.paused = !this.paused;
      this.last = undefined;
      this.refresh();
    };
    this.previous.onclick = () => {
      if (this.back + 1 >= this.frames.length) return;
      this.paused = true;
      this.back++;
      this.remainder = 0;
      this.refresh();
    };
    $('#playback-next').onclick = () => {
      this.paused = true;
      if (this.back) this.back--;
      else this.advance = true;
      this.refresh();
    };
    this.speed.onchange = () => { this.speed.blur(); this.refresh(); };
    this.param.onchange = () => { this.param.blur(); this.inspect(); };
    $('#playback-details').ontoggle = () => this.inspect();
    document.addEventListener('astra:motion-event', ({ detail }) => {
      if (!this.enabled) return;
      this.event = detail.id + ' · ' + formatDuration(detail.time) + ' · ' + detail.value;
    }, { signal });
  }

  configure(enabled) {
    const snapshot = this.rig.snapshot;
    const changed = this.snapshot !== snapshot;
    if (changed) {
      this.snapshot = snapshot;
      this.keys.load(snapshot);
      this.renderOptions();
    }
    enabled = !!(enabled && snapshot && this.rig.active);
    if (!changed && enabled === this.enabled) return;
    this.enabled = this.keys.enabled = enabled;
    if (!enabled) this.keys.release();
    this.root.hidden = !enabled;
    this.frames.length = 0;
    $('#playback-state').hidden = true;
    this.paused = this.advance = false;
    this.last = this.event = undefined;
    this.back = this.time = this.remainder = 0;
    this.speed.value = '1';
    this.refresh();
  }

  renderOptions() {
    this.param.replaceChildren(...(this.snapshot?.parameters.parameters ?? []).map(p => {
      const name = parameterName(p);
      return new Option(name === p.id ? name : name + ' · ' + p.id, p.id);
    }));
  }

  refreshLanguage() {
    const selected = this.param.value;
    this.renderOptions();
    this.param.value = selected;
    this.keys.refreshLanguage(this.snapshot);
    this.refresh();
    this.inspect();
  }

  refresh() {
    this.pause.textContent = this.paused ? t('motionPanel.resume') : t('controls.pause');
    this.previous.disabled = this.back + 1 >= this.frames.length;
    this.rig.requestDraw();
  }

  get past() { return this.back ? this.frames.at(-1 - this.back) : null; }
  get live() { return !this.enabled || (!this.back && !this.paused); }
  get pending() {
    return !this.paused && (this.back > 0 || [...this.keys.releases.values()].some(r => Number.isFinite(r.left)));
  }

  // An input always targets the live model. Returning to the latest frame
  // prevents a key release from altering a cached pose.
  input(action, id) {
    if (action) this.keys.releases.delete(action + ':' + id);
    if (this.back) this.back = this.remainder = 0;
    if (!this.rig.animating) this.last = undefined;
    this.dirty = true;
  }

  trace(writes) {
    return (id, role, value, name, weight, blend) => {
      let label;
      if (role === 'expression') {
        const expression = this.rig.expressionButtons.get('model:' + name)?.name ?? name;
        label = expression + ' · ' + blend + ' ' + Math.round(weight * 100) + '%';
      } else if (role === 'tracking') label = () => t('motionPanel.tracking');
      else label = () => (role === 'idle' ? t('motionPanel.idle') : t('motionPanel.trigger')) + (name ?? t('motionPanel.fade'));
      if (!writes.has(id)) writes.set(id, []);
      writes.get(id).push([label, value]);
    };
  }

  tick(now) {
    const delta = Math.min(.1, Math.max(0, (now - (this.last ?? now)) / 1000));
    this.last = now;
    let dt = this.enabled ? delta * Number(this.speed.value) : delta;
    if (this.back) {
      if (!this.paused) {
        this.remainder += dt;
        while (this.back) {
          const gap = this.frames.at(-this.back).time - this.past.time;
          if (this.remainder < gap) break;
          this.remainder -= gap;
          this.back--;
        }
        this.rig.requestDraw();
      }
      return null;
    }
    if (this.paused && !this.advance) return null;
    if (this.advance) dt = 1 / 60;
    this.advance = false;
    this.time += dt;
    this.keys.step(dt);
    return this.enabled ? dt : undefined;
  }

  capture(frame) {
    if (!this.enabled) return;
    if (this.frames.at(-1)?.time !== this.time || this.dirty) {
      const states = this.rig.motionState().filter(s => s.playing);
      const active = states.filter(s => s.role === 'trigger').map(s => {
        const d = this.rig.motionDescriptors().find(d => d.id === s.id);
        return () => d.name + (s.held ? t('motionPanel.held') : ' ' + formatDuration(s.time));
      });
      const expressions = this.rig.expressionPlayer?.activeIds ?? [];
      if (expressions.length) active.push(() => (expressions.length > 1 ? t('motionPanel.stack') : '') + expressions.map(id =>
        this.rig.expressionButtons.get('model:' + id)?.name ?? id).join(t('common.separator')));
      this.frames.push({ ...frame, time: this.time, active: () => active.map(label => label()).join(' · '), event: this.event });
      if (this.frames.length > 300) this.frames.shift();
      this.dirty = false;
    }
    this.inspect();
  }

  inspect() {
    const frame = this.past ?? this.frames.at(-1);
    if (!frame || !this.enabled) return;
    this.previous.disabled = this.back + 1 >= this.frames.length;
    const status = $('#playback-state');
    const label = [this.back ? t('motionPanel.rewind') + formatDuration(this.time - frame.time) : '', frame.active()].filter(Boolean).join(' · ');
    if (status.textContent !== label) status.textContent = label;
    status.hidden = !label;
    if (!$('#playback-details').open) return;
    const id = this.param.value;
    const rows = [[t('motionPanel.baseline'), frame.base[id]], ...(frame.writes.get(id) ?? [])];
    if (frame.params[id] !== rows.at(-1)[1]) rows.push([t('motionPanel.clamped'), frame.params[id]]);
    if (frame.physics && this.rig.catalog?.outputs.has(id)) rows.push([t('studioView.physics'), frame.solved[id]]);
    const trace = id ? rows.filter(([, value]) => Number.isFinite(value))
      .map(([stage, value]) => (typeof stage === 'function' ? stage() : stage) + '　' + (+value.toFixed(4))).join('\n') : '';
    const output = $('#playback-trace');
    if (output.textContent !== trace) output.textContent = trace;
    const event = $('#playback-event');
    event.hidden = !frame.event;
    if (frame.event && event.textContent !== frame.event) event.textContent = frame.event;
  }
}

export class MotionPanel {
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.onGraphChanged = options.onGraphChanged ?? null;
    this.graph = null;
    this.idleCards = new Map();
    this.triggerCards = new Map();
    this.uiAbort = new AbortController();
    this.debug = runtime.playback = new PlaybackDebug(runtime, this.uiAbort.signal);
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
    const expanded = new Set([...this.triggerCards].filter(([, entry]) =>
      entry.card.querySelector('details')?.open).map(([id]) => id));
    this.triggerCards.clear();

    const idleToggle = $('#effect-idle');
    if (!this.runtime.hasSnapshot) {
      controls.hidden = true;
      status.textContent = t('rigControls.motionsEmpty');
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
    if (idleDescs.length) summary.push(t('motionPanel.loops', { idleDescs: idleDescs.length }));
    const poses = triggerDescs.filter(d => d.hold).length;
    if (poses) summary.push(t('motionPanel.poses', { poses }));
    if (triggerDescs.length > poses) summary.push(t('motionPanel.actions', { value: triggerDescs.length - poses }));
    if (dropped) summary.push(t('motionPanel.preview'));
    status.textContent = summary.length ? summary.join(' · ') : t('motionPanel.empty');

    const appendPhysicsChip = (meta, linked, isTrigger = false) => {
      if (!linked?.all?.length) return;
      const names = linked.all.slice(0, 2).map(g => g.name).join(t('common.separator'));
      const extra = linked.all.length > 2 ? t('motionPanel.groups', { all: linked.all.length }) : '';
      const prefix = isTrigger ? t('motionPanel.triggerPhysics') : t('motionPanel.drives');
      const detail = linked.downstream.length
        ? t('motionPanel.cascade', { prefix, names, extra })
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
      box.setAttribute('aria-label', t('motionPanel.enable', { value: desc.name }));
      box.onchange = () => {
        this.runtime.setIdleTrackEnabled(desc.id, box.checked);
        this.sync();
      };
      const titleSpan = document.createElement('span');
      titleSpan.textContent = desc.name;
      label.append(box, titleSpan);
      head.append(label, makeChip(t('motionPanel.idleLoop'), 'chip-idle'));

      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(
        makeChip(t('motionPanel.period', { value: formatDuration(desc.duration) })),
        makeChip(desc.blend === 'add' ? t('motionPanel.add') : t('motionPanel.override')),
      );
      for (const paramId of desc.params.slice(0, 6)) meta.append(makeChip(paramId));
      if (desc.params.length > 6) meta.append(makeChip(t('motionPanel.more', { value: desc.params.length - 6 })));
      appendPhysicsChip(meta, this.graph?.groupsOfMotion(desc.id), false);

      card.append(head, meta);
      idleList.append(card);
      this.idleCards.set(desc.id, { card, box });
    }

    triggerList.replaceChildren();
    triggerPanel.hidden = triggerDescs.length === 0;
    if (triggerCount) triggerCount.textContent = t('motionPanel.count', { triggerDescs: triggerDescs.length });
    for (const desc of triggerDescs) {
      const card = document.createElement('div');
      card.className = 'motion-card';
      card.dataset.motionId = desc.id;
      card.dataset.motionRole = 'trigger';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'motion-card-head';
      playBtn.setAttribute('aria-label', desc.name);
      const title = document.createElement('strong');
      title.textContent = desc.name;
      const mode = desc.hold ? t('motionPanel.hold') : desc.loop ? t('motionPanel.loop') : t('motionPanel.once');
      const badge = makeChip(mode, 'chip-trigger');
      playBtn.append(title, badge);
      playBtn.title = desc.hold ? t('motionPanel.holdHint') : desc.loop ? t('motionPanel.loopHint') : t('motionPanel.playHint');
      playBtn.onclick = () => {
        if (desc.loop && playBtn.getAttribute('aria-pressed') === 'true') this.runtime.stopMotion(desc.id);
        else this.runtime.triggerMotion(desc.id);
        this.sync();
      };

      const detail = document.createElement('details');
      detail.open = expanded.has(desc.id);
      const summary = document.createElement('summary');
      summary.textContent = t('motionPanel.transition', { value: formatDuration(desc.fadeIn), total: formatDuration(desc.fadeOut) });
      summary.title = t('motionPanel.transitionHint');
      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(makeChip(t('motionPanel.duration') + formatDuration(desc.duration)));
      for (const paramId of [...desc.params, ...desc.parts]) meta.append(makeChip(paramId));
      appendPhysicsChip(meta, this.graph?.groupsOfMotion(desc.id), true);
      detail.append(summary, meta);
      card.append(playBtn, detail);
      triggerList.append(card);
      this.triggerCards.set(desc.id, { card, playBtn, badge, mode, toggle: desc.hold || desc.loop });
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
      head.append(title, makeChip(t('motionPanel.external'), 'chip-trigger'));
      const meta = document.createElement('div');
      meta.className = 'motion-card-meta';
      meta.append(makeChip(t('motionPanel.length', { value: formatDuration(dropped.duration) })), makeChip(t('motionPanel.matched', { params: dropped.params.length })));
      if (dropped.unmatched?.length) meta.append(makeChip(t('motionPanel.parts') + dropped.unmatched.join(t('common.separator')), 'chip-trigger'));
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
          if (entry.toggle) entry.playBtn.setAttribute('aria-pressed', String(s.playing));
          entry.card.classList.toggle('is-playing', s.playing);
          const label = s.held ? t('motionPanel.holding') : s.playing ? (entry.toggle ? t('motionPanel.playing') : t('motionPanel.replay')) : entry.mode;
          if (entry.badge.textContent !== label) entry.badge.textContent = label;
        }
      }
    }
    const idleCount = $('#motions-idle-count');
    if (idleCount) idleCount.textContent = t('motionPanel.enabled', { activeIdle, totalIdle });
  }

  dispose() {
    this.uiAbort.abort();
  }
}
