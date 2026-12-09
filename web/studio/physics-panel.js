import { artifactResponse } from './project-discovery.js';
import { PhysicsSimulation, resolvePhysicsOutput, validatePhysics } from './physics.js';

const $ = selector => document.querySelector(selector);
const list = (selector, values) => $(selector).replaceChildren(...values.map(value => {
  const item = document.createElement('li'); item.textContent = value; return item;
}));
const svg = (tag, attributes) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
  return el;
};

export class PhysicsPanel {
  constructor(head, changed) {
    this.changed = changed;
    this.requested = true;
    this.head = head;
    this.epoch = 0;
    this.groupSelect = $('#physics-group');
    this.enabled = $('#effect-physics');
    this.anchors = $('#physics-anchors');
    this.enabled.onchange = () => {
      this.requested = this.enabled.checked;
      this.changed();
      this.time = undefined;
      if (this.requested) {
        const { params, motion } = this.driver();
        this.simulation?.reset(params, motion);
      }
      this.head.queuePose();
    };
    this.anchors.onchange = () => this.head.draw({ reuseXY: true });
    $('#physics-reset').onclick = () => this.reset();
    $('#physics-restore').onclick = () => this.install(structuredClone(this.delivered));
    this.groupSelect.onchange = () => this.selectGroup();
  }

  pauseClock() { this.time = undefined; }

  get runnable() { return !!this.simulation && this.config.groups.some(group => group.enabled && group.primitives.length); }
  get wantsMesh() { return this.requested && this.runnable; }

  setPresentation(active, inspecting, canStart) {
    if (this.active !== active) this.time = undefined;
    const opened = inspecting && !this.inspecting;
    Object.assign(this, { active, inspecting, canStart });
    this.syncEnabled();
    if (opened && this.simulation) this.updateDiagnostics();
  }

  syncEnabled() {
    this.enabled.disabled = !this.runnable || !(this.active || this.canStart) || this.head.editingKeyform;
    this.enabled.checked = !!this.evaluator;
  }

  clear() {
    this.epoch++;
    this.loaded = this.delivered = this.simulation = this.config = null;
    this.enabled.checked = false;
    this.enabled.disabled = true;
    this.head.configurePhysicsAnchors([]);
    this.time = undefined;
    $('#physics-controls').hidden = true;
    $('#physics-fps').textContent = '';
    $('#physics-status').textContent = '当前项目尚未生成物理数据，为 Live2D 摆锤物理预留。';
  }

  async load(project, doc, entry = project?.physics) {
    if (entry?.available && doc && this.loaded?.version === entry.version && this.loaded?.folder === project.folder && this.loaded?.doc === doc) return;
    if (this.folder !== project?.folder) {
      this.folder = project?.folder;
      this.requested = true;
    }
    this.clear();
    if (!entry?.available) return;
    if (!doc) { $('#physics-status').textContent = '加载头部九轴后可预览物理。'; return; }
    const epoch = this.epoch;
    $('#physics-status').textContent = '正在读取物理数据…';
    try {
      const response = await artifactResponse(project.folder, entry);
      const data = await response.json();
      if (epoch !== this.epoch) return;
      this.delivered = validatePhysics(data, doc);
      this.install(structuredClone(this.delivered));
      this.loaded = { version: entry.version, folder: project.folder, doc };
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
    this.rebuildSimulation();
    this.groupSelect.replaceChildren(...config.groups.map(g => new Option(g.name, g.id)));
    if (config.groups.some(g => g.id === selected)) this.groupSelect.value = selected;
    $('#physics-controls').hidden = !config.groups.length;
    $('#physics-fps').textContent = `${config.fps} FPS`;
    $('#physics-status').textContent = config.groups.length ? '只读预览' : '物理文件尚未配置分组。';
    this.selectGroup();
    this.changed();
  }

  setExternalDriver(driver) { this.externalDriver = driver; }

  driver() {
    const external = this.head.linked ? this.externalDriver?.() : null;
    if (external) return external;
    return { params: { ParamAngleX: this.head.value, ParamAngleY: this.head.valueY, ParamAngleZ: this.head.valueZ }, motion: undefined };
  }

  params() { return this.driver().params; }
  motion() { return this.driver().motion; }

  rebuildSimulation() {
    this.simulation = new PhysicsSimulation(this.config, this.head.doc);
    const { params, motion } = this.driver();
    this.simulation.reset(params, motion);
    this.time = undefined;
    this.trace = [];
    if (this.active) this.head.queuePose();
  }

  reset() {
    this.simulation.resetMotion();
    this.time = undefined;
    this.trace = [];
    if (this.inspecting) this.updateDiagnostics();
    if (this.active) this.head.queuePose();
  }

  selectGroup() {
    const { groups } = this.config;
    const group = groups.find(g => g.id === this.groupSelect.value);
    $('#physics-diagnostics').hidden = $('#physics-tuning').hidden = !group;
    if (!group) {
      this.head.configurePhysicsAnchors([]);
      return;
    }
    const linked = groups.filter(owner => owner !== group && owner.enabled).flatMap(owner => owner.primitives.filter(binding =>
      [binding.outputX, binding.outputY].some(ref => resolvePhysicsOutput(groups, owner, ref)?.group === group)));
    const bindings = [...group.primitives, ...linked];
    this.head.configurePhysicsAnchors(bindings);
    const parts = this.head.doc.parts;
    list('#physics-bindings', bindings.map(binding => {
      const part = parts.find(p => p.id === binding.partId);
      const shadows = binding.followShadows ? [
        ...parts.filter(p => p.shadow?.casters.includes(binding.partId)).map(p => p.id),
        ...this.head.view3.staticLayers.filter(mesh => mesh.userData.caster?.id === binding.partId && mesh.userData.layer.projection)
          .map(mesh => mesh.userData.layer.name ?? mesh.userData.layer.uuid),
      ] : [];
      const coupling = linked.includes(binding) ? ' · 跨组驱动' : '';
      const type = binding.type === 'rigid' ? '刚体摆动' : binding.type === 'jelly' ? '果冻弹性' : '柔性摆动';
      return `${part.name ? part.name + ' · ' : ''}${binding.partId} · ${type}${coupling}${shadows.length ? ' · 随动阴影 ' + shadows.join('、') : ''}`;
    }));
    const labels = { x: '位置 X', y: '位置 Y', angle: '倾角' };
    $('#physics-inputs').textContent = [...group.inputs.map(input => {
      const { min, center, max } = input.normalization;
      const scale = input.scale !== undefined && input.scale !== 1 ? ` ×${input.scale}` : '';
      return `${input.param} ${labels[input.type]} ${Math.round(input.weight * 100)}%${scale}${input.reflect ? ' 反转' : ''} [${min} / ${center} / ${max}]`;
    }), ...(!group.enabled ? ['交付设置为停用'] : [])].join(' · ');
    this.polyline = svg('polyline', {});
    this.trail = svg('polyline', { class: 'physics-trail' });
    this.referenceAxis = svg('line', { class: 'physics-head-axis', 'aria-hidden': 'true' });
    this.dots = Array.from({ length: group.pendulum.length + 1 }, () => svg('circle', { r: 3 }));
    $('#physics-pendulum').replaceChildren(this.referenceAxis, this.trail, this.polyline, ...this.dots);
    this.trace = [];
    const tbody = $('#physics-outputs');
    tbody.replaceChildren();
    this.outputCells = group.outputs.map(({ id }) => {
      const row = tbody.insertRow(); row.insertCell().textContent = id;
      return { id, value: row.insertCell(), peak: row.insertCell() };
    });
    const field = (object, key, label, min, max, step) => {
      const row = document.createElement('label'); row.className = 'nine-param';
      const input = document.createElement('input'), name = document.createElement('span'), value = document.createElement('output');
      input.type = 'range'; input.min = min; input.max = max; input.step = step; input.value = object[key];
      name.textContent = label; value.value = object[key];
      input.oninput = () => {
        object[key] = input.valueAsNumber; value.value = object[key];
        this.rebuildSimulation(); this.showValues(group); this.updateDiagnostics();
      };
      row.append(name, input, value); return row;
    };
    const fields = group.pendulum.map((link, i) => {
      const set = document.createElement('fieldset'), legend = document.createElement('legend');
      legend.textContent = `第 ${i + 1} 段`;
      set.append(legend, field(link, 'length', '摆长', .01, Math.min(1e4, Math.max(32, link.length * 2)), .01),
        field(link, 'mobility', '摇摆度', 0, 1, .01), field(link, 'delay', '延迟', .01, 10, .01),
        field(link, 'acceleration', '加速度', .01, 10, .01));
      return set;
    });
    fields.push(...group.outputs.map(o => field(o, 'scale', `${o.id} 倍率`, 0, Math.min(1e3, Math.max(4, o.scale * 2)), .01)));
    $('#physics-tuning-fields').replaceChildren(...fields);
    this.showValues(group);
    this.updateDiagnostics();
    if (this.active) this.head.queuePose();
  }

  showValues(group) {
    const fmt = n => Number(n.toFixed(2));
    list('#physics-values', [
      ...(group.gravity || group.wind ? [`重力 [${group.gravity ?? this.config.gravity}] · 风力 [${group.wind ?? this.config.wind}]`] : []),
      ...group.primitives.map(p => {
        const span = `${p.maxAngle}° · 纵向 ${p.verticalAmplitude ?? 0} px`;
        if (p.type === 'rigid') return `${p.partId} · 枢轴 ${JSON.stringify(p.anchor)} · ${span}`;
        if (p.type === 'jelly') return `${p.partId} · 结心 ${JSON.stringify(p.anchor)} · 固定核 ${fmt((p.fixedRatio ?? .18) * 100)}% · 挤压 ${fmt(p.squash * 100)}% · ${span}`;
        return `${p.partId} · 锚点 ${JSON.stringify(p.anchor)} · 方向 ${p.direction.join(', ')} · 固定区 ${fmt(p.fixedRatio * 100)}% · ${p.segments} 段 · ${span}`;
      }),
      ...group.pendulum.map((p, i) => `第 ${i + 1} 段 · 摆长 ${p.length} · 摇摆度 ${p.mobility} · 延迟 ${p.delay} · 加速度 ${p.acceleration}`),
      ...group.outputs.map(o => `${o.id} · ${o.type ?? 'angle'} · 倍率 ${fmt(o.scale)}`),
    ]);
  }

  updateDiagnostics() {
    const group = this.config?.groups.find(g => g.id === this.groupSelect.value);
    if (!group) return;
    const state = this.simulation.snapshot().groups.find(g => g.id === group.id);
    const scale = 50 / group.pendulum.reduce((n, link) => n + link.length, 0);
    // Display the chain in world axes, just like the rolled character.
    const { params, motion } = this.driver();
    const z = ((params.ParamAngleZ ?? 0) + (motion?.angle ?? 0)) * Math.PI / 180, cos = Math.cos(z), sin = Math.sin(z);
    const points = state.nodes.map(([x, y], i) => {
      const px = 90 + (cos * x - sin * y) * scale, py = 62 + (sin * x + cos * y) * scale;
      if (i === 0) this.axisRoot = [px, py];
      this.dots[i].setAttribute('cx', px); this.dots[i].setAttribute('cy', py);
      return `${px},${py}`;
    });
    this.updateReferenceAxis();
    this.polyline.setAttribute('points', points.join(' '));
    this.trace.push(points.at(-1));
    if (this.trace.length > 24) this.trace.shift();
    this.trail.setAttribute('points', this.trace.join(' '));
    for (const row of this.outputCells) {
      row.value.textContent = state.outputs[row.id].toFixed(3);
      row.peak.textContent = state.maxOutputPercent[row.id].toFixed(1);
    }
  }

  updateReferenceAxis() {
    if (!this.referenceAxis || !this.axisRoot) return;
    const [x, y] = this.axisRoot, { params, motion } = this.driver();
    const z = ((params.ParamAngleZ ?? 0) + (motion?.angle ?? 0)) * Math.PI / 180;
    const sin = Math.sin(z), cos = Math.cos(z);
    this.referenceAxis.setAttribute('x1', x + 40 * sin);
    this.referenceAxis.setAttribute('y1', y - 40 * cos);
    this.referenceAxis.setAttribute('x2', x - 56 * sin);
    this.referenceAxis.setAttribute('y2', y + 56 * cos);
  }

  get ticking() {
    if (!this.evaluator) return false;
    const { params, motion } = this.driver();
    return this.simulation.needsStep(params, motion);
  }
  get evaluator() {
    return this.active && this.wantsMesh && !this.head.editingKeyform ? this.simulation.evaluator() : undefined;
  }
  tick(now) {
    if (!this.ticking) { this.time = undefined; return false; }
    const previous = this.evaluator, dt = this.time === undefined ? this.simulation.stepDt : (now - this.time) / 1000;
    this.time = now;
    const { params, motion } = this.driver();
    if (this.simulation.step(dt, params, motion) && this.inspecting) this.updateDiagnostics();
    if (!this.ticking) this.time = undefined;
    return previous !== this.evaluator;
  }

  diagnostics() {
    return { available: !!this.simulation, enabled: !!this.evaluator, group: this.groupSelect.value,
      snapshot: this.simulation?.snapshot(), config: this.config ? structuredClone(this.config) : undefined };
  }
}
