import { createPhysicsRuntime, validatePhysics } from './deformer/index.js';
import { artifactResponse } from './project-discovery.js';

const $ = (selector) => document.querySelector(selector);
const svg = (tag, attributes) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
};

/**
 * Pure official Cubism physics3 Studio panel built directly on shared/deformer/physics.js.
 * Zero legacy primitives (sway/jelly/rigid/followShadows) or dual-track fallbacks.
 */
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

    this.groupSelect = $('#physics-group');
    this.enabled = $('#effect-physics');

    this.enabled.onchange = () => {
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
  get wantsMesh() { return this.requested && this.runnable; }
  get activeRuntime() { return this.active && this.requested && this.runtime ? this.runtime : null; }
  get ticking() { return !!this.activeRuntime; }

  driverParams() {
    return this.rig?.effectiveParams?.() ?? {};
  }

  setPresentation(active, inspecting, canStart) {
    if (this.active !== active) this.time = undefined;
    const opened = inspecting && !this.inspecting;
    Object.assign(this, { active, inspecting, canStart });
    this.syncEnabled();
    if (opened && this.runtime) this.updateDiagnostics();
  }

  syncEnabled() {
    this.enabled.disabled = !this.runnable || !(this.active || this.canStart);
    this.enabled.checked = !!(this.requested && this.runnable);
  }

  clear() {
    this.epoch++;
    this.loaded = this.delivered = this.runtime = this.config = null;
    this.time = undefined;
    this.lastOutput = null;
    this.lastRenderedOutput = null;
    this.trace = [];
    this.peaks.clear();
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
    const selected = this.groupSelect.value;
    this.config = config;
    this.rebuildRuntime();
    this.groupSelect.replaceChildren(...config.groups.map(g => new Option(g.name || g.id, g.id)));
    if (config.groups.some(g => g.id === selected)) this.groupSelect.value = selected;
    $('#physics-controls').hidden = !config.groups.length;
    $('#physics-fps').textContent = config.fps === 0 ? '随帧步长' : `${config.fps} FPS`;
    $('#physics-status').textContent = config.groups.length ? '只读预览 · Cubism physics3' : '物理文件尚未配置分组。';
    this.selectGroup();
    this.changed();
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

    const labels = { x: '位置 X', y: '位置 Y', angle: '倾角' };
    $('#physics-inputs').textContent = group.inputs.map(input =>
      `${input.param} ${labels[input.type] ?? input.type} ${Math.round(input.weight)}%${input.reflect ? ' 反转' : ''}`,
    ).join(' · ') || '无输入参数';

    const bindingsList = $('#physics-bindings');
    bindingsList.replaceChildren(...group.outputs.map(out => {
      const li = document.createElement('li');
      li.textContent = `${out.param} ← 质点 #${out.vertexIndex} · 倍率 ${out.scale} · 权重 ${Math.round(out.weight)}%${out.reflect ? ' 反转' : ''}`;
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
      name.textContent = label;
      value.value = String(object[key]);
      input.oninput = () => {
        object[key] = input.valueAsNumber;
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
    const output = this.runtime.step(this.driverParams(), dt);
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
    return moved;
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
      output: this.lastOutput ? { ...this.lastOutput } : null,
    };
  }
}
