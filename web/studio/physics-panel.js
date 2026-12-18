import { createPhysicsRuntime, validatePhysics } from './deformer/index.js';
import { artifactResponse } from './project-discovery.js';

const $ = (selector) => document.querySelector(selector);
const svg = (tag, attributes) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
};

const axes = { x: '左键 X', y: '左键 Y', z: '右键 X', vertical: '右键 Y', off: '未设置' };
const PHYSICS_KIND_META = {
  passive: { short: '无源', label: '无源物理（头身/五官驱动）', chip: 'chip-passive' },
  active: { short: '有源', label: '有源物理（呼吸/动画驱动）', chip: 'chip-active' },
  mixed: { short: '混合', label: '无源 + 有源混合', chip: 'chip-mixed' },
};

function classifyPhysicsGroups(config, snapshot) {
  const activeParams = new Set(['ParamBreath']);
  const paramSources = new Map([['ParamBreath', ['呼吸']]]);
  const motions = snapshot?.motions?.motions ?? [];
  const animations = snapshot?.animations;
  if (animations instanceof Map) {
    for (const ref of motions) {
      const doc = animations.get(ref.source);
      if (!doc?.Curves) continue;
      const tag = `${ref.name || ref.id}(${ref.role === 'idle' ? 'idle' : 'trigger'})`;
      for (const curve of doc.Curves) {
        if (curve.Target !== 'Parameter') continue;
        activeParams.add(curve.Id);
        const list = paramSources.get(curve.Id) ?? [];
        if (!list.includes(tag)) list.push(tag);
        paramSources.set(curve.Id, list);
      }
    }
  }
  const groupKinds = new Map();
  const groupInputsKind = new Map();
  const outputOwner = new Map();
  const groups = config?.groups ?? [];
  for (const g of groups) {
    for (const out of g.outputs ?? []) outputOwner.set(out.param, g.id);
  }
  const state = new Map(groups.map(g => [g.id, { passive: false, active: false }]));
  for (let pass = 0; pass <= groups.length; pass++) {
    let changed = false;
    for (const g of groups) {
      const flags = state.get(g.id);
      const prevP = flags.passive, prevA = flags.active;
      for (const inp of g.inputs ?? []) {
        const owner = outputOwner.get(inp.param);
        if (owner && owner !== g.id) {
          const upstream = state.get(owner);
          if (upstream?.passive) flags.passive = true;
          if (upstream?.active) flags.active = true;
        } else if (activeParams.has(inp.param)) {
          flags.active = true;
        } else {
          flags.passive = true;
        }
      }
      if (flags.passive !== prevP || flags.active !== prevA) changed = true;
    }
    if (!changed) break;
  }
  for (const g of groups) {
    const flags = state.get(g.id);
    const kind = flags.active && flags.passive ? 'mixed' : flags.active ? 'active' : 'passive';
    groupKinds.set(g.id, kind);
    groupInputsKind.set(g.id, (g.inputs ?? []).map(inp => {
      const owner = outputOwner.get(inp.param);
      if (owner && owner !== g.id) {
        const up = state.get(owner);
        const upKind = up?.active && up?.passive ? 'mixed' : up?.active ? 'active' : 'passive';
        return { param: inp.param, kind: upKind, sources: [`上游 ${owner}`] };
      }
      if (activeParams.has(inp.param)) {
        return { param: inp.param, kind: 'active', sources: paramSources.get(inp.param) ?? ['动画'] };
      }
      return { param: inp.param, kind: 'passive', sources: [] };
    }));
  }
  return { groupKinds, groupInputsKind };
}
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const fillTrack = input => input.style.setProperty('--fill',
  (input.valueAsNumber - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100 + '%');

// Preview values sit on top of the user's pose. Never feed a solved output
// back as a driver, including intermediate outputs of chained simulations.
class PhysicsPreview {
  constructor(panel) {
    this.panel = panel;
    this.rows = new Map();
    $('#physics-default-routes').onclick = () => this.configure();
    $('#physics-neutral').onclick = () => {
      this.clearMotion();
      for (const row of this.rows.values()) row.value = row.target = row.spec.default;
      this.panel.reset();
    };
    $('#physics-calm').onclick = () => this.clearForces();
    const updateForces = () => {
      const a = $('#physics-gravity').valueAsNumber * Math.PI / 180;
      const wx = $('#physics-wind').valueAsNumber;
      const wy = $('#physics-wind-y')?.valueAsNumber ?? 0;
      const { gravity: [x, y], wind } = panel.config;
      this.forces = a || wx || wy ? {
        gravity: [x * Math.cos(a) + y * Math.sin(a), y * Math.cos(a) - x * Math.sin(a)],
        wind: [wind[0] + wx, wind[1] + wy],
      } : undefined;
    };
    for (const id of ['gravity', 'wind', 'wind-y']) {
      const input = $('#physics-' + id);
      if (!input) continue;
      input.oninput = () => {
        fillTrack(input);
        input.nextElementSibling.value = input.value + (id === 'gravity' ? '°' : '');
        updateForces();
      };
    }
  }

  get enabled() { return !!(this.panel.inspecting && this.panel.activeRuntime); }

  configure(catalog = this.panel.rig.parameterCatalog()) {
    this.clearMotion();
    this.rows.clear();
    $('#physics-drivers').replaceChildren();
    $('#physics-routes').replaceChildren();
    for (const { spec, physicsInput: inputType } of catalog.inputs) {
      if (!inputType) continue;
      const id = spec.id;
      const axis = /X$/.test(id) ? 'x' : /Y$/.test(id) ? 'y' : /Z$/.test(id) ? 'z'
        : inputType === 'angle' ? 'z' : inputType;
      const label = spec.name || id;
      const control = document.createElement('label');
      control.className = 'driver-row';
      control.title = id;
      control.innerHTML = '<span></span><input type="range" step="any"><output></output>';
      control.firstChild.textContent = label;
      const slider = control.querySelector('input');
      Object.assign(slider, { min: spec.min, max: spec.max, value: spec.default });
      slider.dataset.driver = id;
      slider.setAttribute('aria-label', label);
      const map = document.createElement('div');
      map.className = 'driver-map';
      map.title = id;
      map.innerHTML = '<span></span><select></select><input type="number" min="0" value="100"><input type="checkbox">';
      map.firstChild.textContent = label;
      const [, route, gain, invert] = map.children;
      route.replaceChildren(...Object.entries(axes).map(([key, title]) => new Option(title, key)));
      route.value = Object.hasOwn(axes, axis) ? axis : 'off';
      route.setAttribute('aria-label', label + ' 方向');
      gain.setAttribute('aria-label', label + ' 影响度');
      invert.setAttribute('aria-label', label + ' 反转');
      const row = { spec, slider, control, route, gain, invert, label };
      slider.oninput = () => {
        row.target = slider.valueAsNumber;
        fillTrack(slider);
      };
      slider.ondblclick = () => {
        row.target = spec.default;
        slider.value = String(spec.default);
        fillTrack(slider);
      };
      map.onchange = () => this.hint();
      this.rows.set(id, row);
      $('#physics-drivers').append(control);
      $('#physics-routes').append(map);
    }
    this.hint();
    this.updateControls();
  }

  hint() {
    const active = [...this.rows.values()];
    const gesture = (key, ids) => {
      const labels = active.filter(row => ids.includes(row.route.value)).map(row => row.label);
      return labels.length ? key + '拖动 ' + [...new Set(labels)].slice(0, 4).join(' / ') : '';
    };
    $('#physics-gesture-help').textContent = !this.enabled ? '启用物理效果后可直接拖动滑杆或画布，纯模拟 physics.json 输入。'
      : [gesture('左键', ['x', 'y']), gesture('右键', ['z', 'vertical']),
        '松手回位，空格拖动平移画布。'].filter(Boolean).join(' · ');
  }

  clearForces() {
    this.forces = undefined;
    for (const id of ['gravity', 'wind', 'wind-y']) {
      const input = $('#physics-' + id);
      if (!input) continue;
      input.value = '0';
      fillTrack(input);
      input.nextElementSibling.value = id === 'gravity' ? '0°' : '0';
    }
  }

  clearMotion() {
    this.drag = null;
    for (const row of this.rows.values()) row.target = row.value = undefined;
  }

  begin(event) {
    const right = event.button === 2;
    const allowed = right ? ['z', 'vertical'] : ['x', 'y'];
    if (!this.enabled || ![0, 2].includes(event.button) ||
      ![...this.rows.values()].some(r => !r.control.hidden && allowed.includes(r.route.value))) return false;
    const rect = event.currentTarget.getBoundingClientRect();
    this.drag = { x: event.clientX, y: event.clientY, right, scale: Math.max(1, Math.min(rect.width, rect.height) * .32), axes: {} };
    return true;
  }

  move(event) {
    const d = this.drag;
    if (!d) return;
    const x = (event.clientX - d.x) / d.scale, y = (d.y - event.clientY) / d.scale;
    d.axes = d.right ? { z: x, vertical: y } : { x, y };
    d.pending = true;
  }

  release(completed) {
    // A quick flick can end between two rendered frames. Sample it once.
    if (completed && this.drag?.pending) this.drag.released = true;
    else this.drag = null;
  }

  applyInputs(params) {
    if (this.enabled) for (const [id, row] of this.rows) {
      if (row.value !== undefined) params[id] = row.value;
    }
  }

  tick(dt) {
    if (!this.enabled) return false;
    let moved = false;
    for (const [id, row] of this.rows) {
      const { min, max, default: neutral } = row.spec;
      const base = this.panel.rig.baseParams[id] ?? neutral;
      const delta = this.drag?.axes[row.route.value];
      let target = row.target ?? base;
      if (delta !== undefined && !row.control.hidden) {
        const fraction = delta * Math.max(0, row.gain.valueAsNumber || 0) / 100 * (row.invert.checked ? -1 : 1);
        target = clamp(target + fraction * (fraction > 0 ? max - neutral : neutral - min), min, max);
      }
      const previous = row.value ?? base;
      // Filter pointer steps in time, so both a slow pull and a flick remain readable.
      const alpha = 1 - Math.exp(-dt / (this.drag ? .045 : .075));
      row.value = Math.abs(target - previous) < (max - min) * .0001 ? target : previous + (target - previous) * alpha;
      moved ||= previous !== row.value;
    }
    if (this.drag?.released) this.drag = null;
    else if (this.drag) this.drag.pending = false;
    this.updateControls();
    return moved;
  }

  updateControls() {
    const values = this.panel.driverParams();
    for (const [id, row] of this.rows) {
      const value = values[id] ?? row.spec.default;
      if (value === row.displayed) continue;
      row.displayed = value;
      row.slider.value = String(this.drag ? value : row.target ?? value);
      fillTrack(row.slider);
      row.slider.nextElementSibling.value = String(+value.toFixed(2));
    }
  }
}

export class PhysicsPanel {
  constructor(rig, changed) {
    this.rig = rig;
    this.changed = changed;
    this.requested = true;
    this.epoch = 0;
    this.folder = null;
    this.loaded = null;
    this.delivered = null;
    this.config = null;
    this.runtime = null;
    this.active = false;
    this.inspecting = false;
    this.canStart = false;
    this.time = undefined;
    this.trace = [];
    this.peaks = new Map();
    this.kindFilter = 'all';
    this.groupKinds = new Map();
    this.groupInputsKind = new Map();
    this.preview = new PhysicsPreview(this);

    this.groupSelect = $('#physics-group');
    this.enabled = $('#effect-physics');

    this.enabled.onchange = () => {
      if (this.rig.body?.active) return this.rig.body.setDynamic(this.enabled.checked);
      this.requested = this.enabled.checked;
      this.time = undefined;
      if (this.requested && this.runtime) {
        this.lastOutput = this.runtime.stabilize(this.driverParams());
        this.lastRenderedOutput = null;
      }
      this.changed();
    };
    $('#physics-reset').onclick = () => this.reset();
    $('#physics-restore').onclick = () => {
      if (this.delivered) this.install(structuredClone(this.delivered));
    };
    this.groupSelect.onchange = () => this.selectGroup();
  }

  pauseClock() { this.time = undefined; }

  get runnable() { return !!this.runtime && !!this.config?.groups?.length; }
  get wantsMesh() { return (this.rig?.body?.active ? this.rig.body.dynamic : this.requested) && this.runnable; }
  get activeRuntime() { return this.active && this.wantsMesh && this.runtime ? this.runtime : null; }
  get ticking() { return !!this.activeRuntime; }

  driverParams() {
    return this.rig?.effectiveParams?.() ?? {};
  }

  setPresentation(active, inspecting, canStart) {
    if (this.active !== active) this.time = undefined;
    const opened = inspecting && !this.inspecting;
    Object.assign(this, { active, inspecting, canStart });
    if (!this.preview.enabled && this.preview.wasEnabled) {
      this.preview.clearMotion();
      this.preview.clearForces();
      if (this.runtime) {
        this.lastOutput = this.runtime.stabilize(this.driverParams());
        this.lastRenderedOutput = null;
        this.rig.requestDraw?.();
      }
    }
    this.preview.wasEnabled = this.preview.enabled;
    if (this.rig.inspecting) this.rig.syncControlValues();
    $('#physics-drive').disabled = $('#physics-neutral').disabled = !this.preview.enabled;
    $('#stage').classList.toggle('physics-drive', this.preview.enabled);
    this.preview.hint();
    this.syncEnabled();
    if (opened && this.runtime) this.updateDiagnostics();
  }

  syncEnabled() {
    this.enabled.disabled = (this.rig?.body?.active && !this.rig.body.hasDrives) || !this.runnable || !(this.active || this.canStart);
    this.enabled.checked = !!this.wantsMesh;
  }

  clear() {
    this.epoch++;
    this.preview.wasEnabled = false;
    this.preview.clearMotion();
    this.preview.clearForces();
    this.preview.rows.clear();
    this.loaded = this.delivered = this.runtime = this.config = null;
    this.time = undefined;
    this.lastOutput = null;
    this.lastRenderedOutput = null;
    this.trace = [];
    this.peaks.clear();
    this.kindFilter = 'all';
    this.groupKinds.clear();
    this.groupInputsKind.clear();
    $('#physics-kind-filter')?.replaceChildren();
    const kindBadge = $('#physics-group-kind');
    if (kindBadge) kindBadge.hidden = true;
    this.enabled.checked = false;
    this.enabled.disabled = true;
    $('#physics-controls').hidden = true;
    $('#physics-fps').textContent = '';
    $('#physics-status').textContent = '当前项目尚未生成物理数据（physics.json v2 / physics3）。';
  }

  async load(project, snapshot, entry = project?.physics) {
    const rigKey = snapshot ? `${this.rig?.stepDir ?? ''}:${this.rig?.version ?? ''}` : null;
    if (entry?.available && snapshot && this.loaded?.version === entry.version && this.loaded?.folder === project.folder && this.loaded?.rigKey === rigKey) {
      return;
    }
    if (this.folder !== project?.folder) {
      this.folder = project?.folder;
      this.requested = true;
    }
    this.clear();
    if (!entry?.available) return;
    if (!snapshot) {
      $('#physics-status').textContent = '加载模型快照后可预览物理。';
      return;
    }
    const epoch = this.epoch;
    $('#physics-status').textContent = '正在读取物理数据…';
    try {
      const response = await artifactResponse(project.folder, entry);
      const raw = await response.json();
      if (epoch !== this.epoch) return;
      this.delivered = validatePhysics(raw, snapshot.parameters);
      this.install(structuredClone(this.delivered));
      this.loaded = { version: entry.version, folder: project.folder, rigKey };
    } catch (error) {
      if (epoch === this.epoch) {
        this.clear();
        $('#physics-status').textContent = error.message;
        throw error;
      }
    }
  }

  install(config) {
    this.config = config;
    this.preview.configure();
    this.preview.clearForces();
    this.rebuildRuntime();
    this.refreshClassification();
    $('#physics-controls').hidden = !config.groups.length;
    $('#physics-fps').textContent = config.fps === 0 ? '随帧步长' : `${config.fps} FPS`;
    $('#physics-status').textContent = config.groups.length ? '只读预览 · Cubism physics3' : '物理文件尚未配置分组。';
    this.rig?.renderMotionsWorkspace?.();
    this.changed();
  }

  refreshClassification() {
    if (!this.config) return;
    const { groupKinds, groupInputsKind } = classifyPhysicsGroups(this.config, this.rig?.snapshot);
    this.groupKinds = groupKinds;
    this.groupInputsKind = groupInputsKind;
    this.renderGroupFilterAndOptions();
  }

  renderGroupFilterAndOptions() {
    if (!this.config) return;
    const groups = this.config.groups ?? [];
    const counts = { all: groups.length, passive: 0, active: 0, mixed: 0 };
    for (const g of groups) {
      const kind = this.groupKinds.get(g.id) ?? 'passive';
      counts[kind]++;
    }
    const filterEl = $('#physics-kind-filter');
    if (filterEl) {
      const defs = [
        ['all', `全部 ${counts.all}`],
        ['passive', `无源 ${counts.passive}`],
        ['active', `有源 ${counts.active}`],
        ['mixed', `混合 ${counts.mixed}`],
      ];
      if (this.kindFilter !== 'all' && counts[this.kindFilter] === 0) this.kindFilter = 'all';
      filterEl.replaceChildren(...defs.map(([id, text]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.physicsKind = id;
        btn.textContent = text;
        btn.setAttribute('aria-pressed', String(this.kindFilter === id));
        btn.disabled = id !== 'all' && counts[id] === 0;
        btn.onclick = () => {
          this.kindFilter = id;
          this.renderGroupFilterAndOptions();
        };
        return btn;
      }));
    }
    const selected = this.groupSelect.value;
    const visible = this.kindFilter === 'all'
      ? groups
      : groups.filter(g => (this.groupKinds.get(g.id) ?? 'passive') === this.kindFilter);
    this.groupSelect.replaceChildren(...visible.map(g => {
      const kind = this.groupKinds.get(g.id) ?? 'passive';
      const prefix = `[${PHYSICS_KIND_META[kind].short}] `;
      return new Option(prefix + (g.name || g.id), g.id);
    }));
    if (visible.some(g => g.id === selected)) this.groupSelect.value = selected;
    else if (visible.length) this.groupSelect.value = visible[0].id;
    this.selectGroup();
  }

  rebuildRuntime() {
    this.runtime = createPhysicsRuntime(this.config, this.rig?.snapshot?.parameters);
    this.lastOutput = this.runtime.stabilize(this.driverParams());
    this.lastRenderedOutput = null;
    this.time = undefined;
    this.trace = [];
    this.peaks.clear();
  }

  reset() {
    if (!this.runtime) return;
    this.lastOutput = this.runtime.stabilize(this.driverParams());
    this.lastRenderedOutput = null;
    this.time = undefined;
    this.trace = [];
    this.peaks.clear();
    if (this.inspecting) this.updateDiagnostics();
    this.changed();
  }

  selectGroup() {
    const groupIndex = this.config.groups.findIndex(g => g.id === this.groupSelect.value);
    const group = groupIndex >= 0 ? this.config.groups[groupIndex] : null;
    $('#physics-diagnostics').hidden = $('#physics-tuning').hidden = !group;
    if (!group) return;

    const kind = this.groupKinds.get(group.id) ?? 'passive';
    const meta = PHYSICS_KIND_META[kind];
    const kindBadge = $('#physics-group-kind');
    if (kindBadge) {
      kindBadge.hidden = false;
      kindBadge.className = `param-chip ${meta.chip}`;
      kindBadge.textContent = meta.label;
    }

    const labels = { x: '位置 X', y: '位置 Y', angle: '倾角' };
    const inputKinds = this.groupInputsKind.get(group.id) ?? [];
    $('#physics-inputs').textContent = group.inputs.map((input, idx) => {
      const info = inputKinds[idx];
      const tag = info?.kind === 'active'
        ? `（有源·${info.sources.join('/')}）`
        : info?.kind === 'mixed'
          ? '（混合上游）'
          : '（无源）';
      return `${input.param}${tag} ${labels[input.type] ?? input.type} ${Math.round(input.weight)}%${input.reflect ? ' 反转' : ''}`;
    }).join(' · ') || '无输入参数';

    const bindingsList = $('#physics-bindings');
    bindingsList.replaceChildren(...group.outputs.map(out => {
      const li = document.createElement('li');
      li.textContent = `${out.param} ← 质点 #${out.vertexIndex} · 倍率 ${+out.scale.toFixed(3)} · 权重 ${Math.round(out.weight)}%${out.reflect ? ' 反转' : ''}`;
      return li;
    }));

    this.polyline = svg('polyline', {});
    this.trail = svg('polyline', { class: 'physics-trail' });
    this.dots = Array.from({ length: group.vertices.length }, () => svg('circle', { r: 3 }));
    $('#physics-pendulum').replaceChildren(this.trail, this.polyline, ...this.dots);
    this.trace = [];

    const tbody = $('#physics-outputs');
    tbody.replaceChildren();
    this.outputCells = group.outputs.map(o => {
      const row = tbody.insertRow();
      row.insertCell().textContent = o.param;
      return { param: o.param, value: row.insertCell(), peak: row.insertCell() };
    });

    const field = (object, key, label, min, max, step) => {
      const row = document.createElement('label');
      row.className = 'nine-param';
      const input = document.createElement('input');
      const name = document.createElement('span');
      const value = document.createElement('output');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(object[key]);
      fillTrack(input);
      name.textContent = label;
      value.value = String(object[key]);
      input.oninput = () => {
        object[key] = input.valueAsNumber;
        fillTrack(input);
        value.value = String(Math.round(object[key] * 100) / 100);
        this.rebuildRuntime();
        this.updateDiagnostics();
        this.changed();
      };
      row.append(name, input, value);
      return row;
    };

    const fields = group.vertices.slice(1).map((vertex, i) => {
      const set = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = `摆节 #${i + 1}`;
      set.append(
        legend,
        field(vertex, 'mobility', '摇摆度', 0, 1, 0.01),
        field(vertex, 'delay', '延迟', 0, 10, 0.05),
        field(vertex, 'acceleration', '加速度', 0, 10, 0.05),
      );
      return set;
    });
    for (const out of group.outputs) {
      fields.push(field(out, 'scale', `${out.param} 倍率`, 0, Math.max(4, Math.abs(out.scale) * 2), 0.05));
    }
    $('#physics-tuning-fields').replaceChildren(...fields);
    this.updateDiagnostics();
  }

  outputParams(drivers) {
    if (!this.activeRuntime || !this.lastOutput) return drivers;
    const values = { ...drivers };
    for (const group of this.config.groups) {
      for (const { param } of group.outputs) values[param] = this.lastOutput[param];
    }
    return values;
  }

  tick(now) {
    if (!this.activeRuntime) return false;
    const dt = this.time === undefined ? 0 : Math.min(0.1, Math.max(0, (now - this.time) / 1000));
    this.time = now;
    if (dt <= 0) return false;
    const ref = this.lastRenderedOutput;
    const posed = this.preview?.tick(dt);
    const output = this.runtime.step(this.driverParams(), dt, this.preview?.forces);
    this.lastOutput = output;
    let moved = !ref;
    if (!moved) {
      for (const group of this.config.groups) {
        for (const { param } of group.outputs) {
          if (Math.abs((output[param] ?? 0) - (ref[param] ?? 0)) > 1e-5) {
            moved = true;
            break;
          }
        }
        if (moved) break;
      }
    }
    if (moved) {
      this.lastRenderedOutput = output;
      if (this.inspecting) this.updateDiagnostics(output);
    }
    return moved || !!posed;
  }

  updateDiagnostics(output = this.lastOutput) {
    if (!this.config || !this.runtime) return;
    const index = this.config.groups.findIndex(g => g.id === this.groupSelect.value);
    if (index < 0) return;
    const state = this.runtime.snapshot()?.groups?.[index];
    if (state?.particles?.length && this.polyline && this.dots) {
      const pts = state.particles;
      const root = pts[0].position;
      let maxR = 1;
      for (const p of pts) {
        maxR = Math.max(maxR, Math.hypot(p.position[0] - root[0], p.position[1] - root[1]));
      }
      const scale = 42 / maxR;
      const mapped = pts.map(p => [
        90 + (p.position[0] - root[0]) * scale,
        24 + (p.position[1] - root[1]) * scale,
      ]);
      this.polyline.setAttribute('points', mapped.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
      mapped.forEach(([x, y], i) => {
        if (this.dots[i]) {
          this.dots[i].setAttribute('cx', x.toFixed(1));
          this.dots[i].setAttribute('cy', y.toFixed(1));
        }
      });
      const tip = mapped.at(-1);
      if (tip) {
        this.trace.push(tip);
        if (this.trace.length > 48) this.trace.shift();
        this.trail.setAttribute('points', this.trace.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '));
      }
    }
    if (this.outputCells && output) {
      for (const cell of this.outputCells) {
        const v = output[cell.param] ?? 0;
        const peak = Math.max(this.peaks.get(cell.param) ?? 0, Math.abs(v));
        this.peaks.set(cell.param, peak);
        cell.value.textContent = (Math.round(v * 100) / 100).toFixed(2);
        cell.peak.textContent = (Math.round(peak * 100) / 100).toFixed(2);
      }
    }
  }

  diagnostics() {
    return {
      loaded: !!this.config,
      runnable: this.runnable,
      active: !!this.activeRuntime,
      requested: this.requested,
      fps: this.config?.fps ?? null,
      groups: this.config?.groups?.map(g => g.id) ?? [],
      groupKinds: Object.fromEntries(this.groupKinds),
      output: this.lastOutput ? { ...this.lastOutput } : null,
    };
  }
}
