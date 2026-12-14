import { createRigEvaluator, validateDeformerTree, validateFormGroup, validateParameters } from './deformer/index.js';
import { createShadowVisibility } from './deformer/shadow-visibility.js';
import { RigRenderer, createRigBitmap } from './rig-renderer.js';
import { applyBaseLayersToSnapshot, normalizeLayerUuid, rigPaintLayers } from './layer-model.js';

const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function formatValue(value) {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function axisMetadata(parameters, bindings) {
  const byParam = new Map();
  for (const spec of parameters) {
    byParam.set(spec.id, {
      spec,
      keys: new Set([spec.default]),
      modes: new Set(),
      outOfRange: new Set(),
      bound: false,
    });
  }
  for (const binding of bindings) {
    for (const axis of binding.axes) {
      const info = byParam.get(axis.parameterId);
      if (!info) continue;
      info.bound = true;
      for (const k of axis.keys) info.keys.add(k);
      info.modes.add(axis.interpolation ?? 'linear');
      if (axis.keys[0] > info.spec.min || axis.keys.at(-1) < info.spec.max) {
        info.outOfRange.add(axis.outOfRange ?? 'disable');
      }
    }
  }
  return byParam;
}

function pickHeadXYPair(parameters) {
  const byId = new Map(parameters.map(p => [p.id, p]));
  if (byId.has('ParamAngleX') && byId.has('ParamAngleY')) {
    return [byId.get('ParamAngleX'), byId.get('ParamAngleY')];
  }
  return null;
}

const HEAD_ANGLE_PARAM_IDS = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamHeadInputX', 'ParamHeadInputY', 'ParamHeadInputZ'];
const FACE_PARAM_IDS = new Set([
  'ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeBallX', 'ParamEyeBallY',
  'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle', 'ParamBrowLForm', 'ParamBrowRForm',
  'ParamMouthOpenY', 'ParamMouthForm', 'ParamEyeLSmile', 'ParamEyeRSmile',
]);

/**
 * Unified read-only Cubism Core Rig panel for Studio.
 * All pose panels share one evaluator and WebGL2 renderer.
 */
export class RigPanel {
  constructor({ stage, layers, headVisibility, toolbarChanged, requestDraw, manualPoseChanged }) {
    this.stage = stage;
    this.layers = layers;
    this.headVisibility = headVisibility;
    this.toolbarChanged = toolbarChanged;
    this.requestDraw = requestDraw;
    this.manualPoseChanged = manualPoseChanged;

    this.renderer = new RigRenderer(stage.canvas, stage.renderer);
    this.epoch = 0;
    this.docId = null;
    this.project = null;
    this.stepDir = null;
    this.version = null;
    this.snapshot = null;
    this.loadError = null;
    this.physics = null;

    this.active = false;
    this.inspecting = false;
    this.following = false;
    this.showWireframe = false;
    this.selectedDeformer = null;

    // Manual parameter values (user sliders). Separate from follow/mapped params.
    this.baseParams = {};
    this.mappedParams = null;
    this.lastFrame = null;
    this.lastEvalEvaluator = null;
    this.lastEvalHidden = false;
    this.lastEvalParams = null;
    this.lastLayerSignature = '';
    this.evaluator = null;
    this.evaluatorLayerKey = '';
    this.evaluatorLayers = null;
    this.evaluatorDirty = true;
    this.evaluatorSourceLayers = null;
    this.evaluatorHiddenByEffect = null;
    this.baseByUuid = null;
    this.paramControls = new Map();
    this.xyPair = null;
    this.uiAbort = new AbortController();

    this.bindUI();
  }

  get doc() { return this.snapshot; }
  get view() { return this.snapshot ? this.renderer : null; }
  get hasPose() {
    if (!this.snapshot) return false;
    const active = this.effectiveParams();
    return this.snapshot.parameters.parameters.some(p => Math.abs((active[p.id] ?? p.default) - p.default) > 1e-4);
  }

  get hasHeadPose() {
    if (!this.snapshot || !this.xyPair) return false;
    const active = this.effectiveParams();
    return this.snapshot.parameters.parameters.some(
      p => HEAD_ANGLE_PARAM_IDS.includes(p.id) && Math.abs((active[p.id] ?? p.default) - p.default) > 1e-4,
    );
  }

  bindUI() {
    const { signal } = this.uiAbort;
    $('#rig-pose-reset')?.addEventListener('click', () => this.resetPose(), { signal });
    $('#head-pose-reset')?.addEventListener('click', () => this.resetHeadPose(), { signal });
    $('#rig-wireframe')?.addEventListener('change', (e) => {
      this.showWireframe = e.target.checked;
      this.renderOverlay();
    }, { signal });
    $('#head-roll')?.addEventListener('input', event => {
      this.setManualParams({ [this.headDriver('ParamAngleZ')]: event.target.valueAsNumber });
    }, { signal });
    const pad = $('#rig-pad');
    if (pad) {
      const applyPointer = (event) => {
        if (!this.xyPair || !this.snapshot) return;
        const rect = pad.getBoundingClientRect();
        const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, 1 - ((event.clientY - rect.top) / Math.max(1, rect.height)) * 2));
        const [px, py] = this.xyPair;
        const vx = px.min + ((nx + 1) / 2) * (px.max - px.min);
        const vy = py.min + ((ny + 1) / 2) * (py.max - py.min);
        this.setManualParams({ [this.headDriver(px.id)]: vx, [this.headDriver(py.id)]: vy });
      };
      pad.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || !this.xyPair) return;
        this.padDrag = true;
        pad.setPointerCapture?.(event.pointerId);
        applyPointer(event);
      }, { signal });
      pad.addEventListener('pointermove', (event) => {
        if (this.padDrag) applyPointer(event);
      }, { signal });
      const endDrag = () => { this.padDrag = false; };
      pad.addEventListener('pointerup', endDrag, { signal });
      pad.addEventListener('pointercancel', endDrag, { signal });
    }
  }

  clear() {
    this.body?.configure(null);
    this.epoch++;
    this.controller?.abort();
    this.controller = null;
    this.docId = null;
    this.project = null;
    this.stepDir = null;
    this.version = null;
    this.snapshot = null;
    this.loadError = null;
    this.baseParams = {};
    this.mappedParams = null;
    this.lastFrame = null;
    this.lastEvalEvaluator = null;
    this.lastEvalHidden = false;
    this.lastEvalParams = null;
    this.lastLayerSignature = '';
    this.evaluator = null;
    this.evaluatorLayerKey = '';
    this.evaluatorLayers = null;
    this.evaluatorDirty = true;
    this.evaluatorSourceLayers = null;
    this.evaluatorHiddenByEffect = null;
    this.baseByUuid = null;
    this.xyPair = null;
    this.selectedDeformer = null;
    this.paramControls.clear();
    this.renderer.disposeMeshes();
    this.layers?.setRigLayerStates(null);
    $('#rig-controls').hidden = true;
    $('#rig-pad-wrap').hidden = true;
    $('#rig-status').textContent = '打开含 Cubism v3 模型数据的项目后预览';
    const headStatus = $('#head-nine-axis-status');
    if (headStatus) headStatus.textContent = '打开含头部九轴参数（ParamAngleX / ParamAngleY）的项目后预览';
    const headReset = $('#head-pose-reset');
    if (headReset) headReset.disabled = true;
    $('#rig-meta').textContent = '';
    $('#rig-params-list').replaceChildren();
    const tree = $('#rig-tree');
    if (tree) {
      tree.onclick = null;
      tree.replaceChildren();
    }
    $('#nine-axis-overlay').replaceChildren();
  }

  dispose() {
    this.clear();
    this.uiAbort.abort();
    this.renderer.dispose();
  }

  async load(project, docId, entry = project?.rig) {
    if (!project || !entry?.available || !entry.stepDir) {
      this.clear();
      if (entry?.status === 'error') {
        this.loadError = Error(entry.error || '模型数据无效');
        $('#rig-status').textContent = this.loadError.message;
      }
      return false;
    }
    if (this.docId === docId && this.stepDir === entry.stepDir && this.version === entry.version && this.snapshot && !this.loadError) {
      return true;
    }
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    const epoch = ++this.epoch;
    this.loadError = null;
    $('#rig-status').textContent = '正在加载模型快照与贴图…';

    const decodedBitmaps = [];
    let handedOff = false;
    let closed = false;
    const trackBitmap = (bitmap) => {
      if (closed) { bitmap?.close?.(); return bitmap; }
      decodedBitmaps.push(bitmap);
      return bitmap;
    };
    try {
      const response = await fetch(
        './api/studio/rig/snapshot?' + new URLSearchParams({ folder: project.folder, step: entry.stepDir }),
        { signal: controller.signal },
      );
      const data = await response.json();
      if (!response.ok) throw Object.assign(Error(data.error || '模型快照读取失败'), { status: response.status });
      if (epoch !== this.epoch) return false;

      const deformers = validateDeformerTree(data.deformers, { layers: data.layers });
      const forms = new Map();
      for (const [key, rawGroup] of Object.entries(data.forms ?? {})) {
        forms.set(key, validateFormGroup(rawGroup));
      }
      const parameters = validateParameters(data.parameters, { deformerTree: deformers, formGroups: forms, layers: data.layers });

      const textureEntries = Object.entries(data.textures ?? {});
      const decoded = await Promise.all(textureEntries.map(async ([uuid, url]) => {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw Error('图层贴图读取失败：' + uuid);
        const bitmap = trackBitmap(await createRigBitmap(await res.blob()));
        return [normalizeLayerUuid(uuid), bitmap];
      }));
      if (epoch !== this.epoch) return false;

      // Keep physics and vtube owned by their independent Studio streams (PhysicsPanel / NineAxisFollow).
      const snapshot = {
        canvas: data.canvas,
        layers: data.layers,
        deformers,
        parameters,
        forms,
      };
      this.lastFrame = null;
      this.lastEvalEvaluator = null;
      this.lastEvalHidden = false;
      this.lastEvalParams = null;
      this.evaluator = null;
      this.evaluatorLayerKey = '';
      this.evaluatorLayers = null;
      this.evaluatorDirty = true;
      this.evaluatorSourceLayers = null;
      this.evaluatorHiddenByEffect = null;
      this.baseByUuid = null;

      const preserved = this.docId === docId ? { ...this.baseParams } : {};
      this.baseParams = {};
      for (const spec of parameters.parameters) {
        const prev = preserved[spec.id];
        this.baseParams[spec.id] = Number.isFinite(prev)
          ? Math.max(spec.min, Math.min(spec.max, prev))
          : spec.default;
      }
      this.mappedParams = null;
      this.docId = docId;
      this.body?.configure(parameters, data.vtube);
      this.project = project;
      this.stepDir = entry.stepDir;
      this.version = data.version;
      this.snapshot = snapshot;
      this.wantMaskGeometry = Object.values(deformers.layerOverrides ?? {}).some(o => o.clip)
        || snapshot.layers.some(layer => layer.nodeType === 'transparencymask');
      this.renderer.setTextures(snapshot.canvas, new Map(decoded), snapshot.layers);
      handedOff = true;

      this.buildControls();
      this.buildDeformerTree();
      $('#rig-controls').hidden = false;
      $('#rig-status').textContent = `只读预览 · ${entry.stepDir}`;
      const headStatus = $('#head-nine-axis-status');
      if (headStatus) {
        headStatus.textContent = this.xyPair
          ? `只读预览 · ${entry.stepDir}`
          : '当前模型未包含 ParamAngleX / ParamAngleY 参数';
      }
      $('#rig-meta').textContent = `${parameters.parameters.length} 参数 · ${deformers.deformers.length} 变形器 · ${snapshot.layers.filter(l => l.nodeType === 'paintlayer').length} 图层`;
      this.toolbarChanged?.();
      this.requestDraw?.();
      return true;
    } catch (error) {
      if (controller.signal.aborted || epoch !== this.epoch) return false;
      this.loadError = error;
      $('#rig-status').textContent = error.message;
      throw error;
    } finally {
      if (!handedOff) {
        closed = true;
        for (const bmp of decodedBitmaps) bmp?.close?.();
        decodedBitmaps.length = 0;
      }
    }
  }

  buildControls() {
    const specs = this.snapshot.parameters.parameters;
    const meta = axisMetadata(specs, this.snapshot.parameters.bindings);
    this.xyPair = pickHeadXYPair(specs);
    $('#rig-pad-wrap').hidden = !this.xyPair;
    if (this.xyPair) {
      const [px, py] = this.xyPair;
      $('#rig-pad-label').textContent = `${px.name || px.id} / ${py.name || py.id}`;
    }

    this.paramControls.clear();
    const container = $('#rig-params-list');
    container.replaceChildren();

    for (const spec of specs) {
      const info = meta.get(spec.id);
      const wrap = document.createElement('div');
      wrap.className = 'body-axis rig-param-row';
      wrap.dataset.paramId = spec.id;

      const badges = [];
      if (FACE_PARAM_IDS.has(spec.id)) badges.push('<span class="param-chip chip-face" title="五官绑定参数，与头部姿态叠加">五官</span>');
      if (info?.modes.has('step')) badges.push('<span class="param-chip chip-step" title="该轴含阶跃突变关键帧">突变</span>');
      if (info?.modes.has('linear') && info?.modes.has('step')) badges.push('<span class="param-chip">混合</span>');
      if (info?.outOfRange.has('disable')) badges.push('<span class="param-chip chip-oor" title="超出关键帧范围自动隐藏绑定目标">范围外隐藏</span>');
      if (spec.repeat) badges.push('<span class="param-chip" title="循环参数">循环</span>');

      const head = document.createElement('div');
      head.className = 'rig-param-heading';
      const label = document.createElement('label');
      const inputId = 'rig-param-' + spec.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      label.htmlFor = inputId;
      label.innerHTML = `${esc(spec.name || spec.id)}${badges.length ? ' ' + badges.join('') : ''}`;

      const range = document.createElement('input');
      range.id = inputId;
      range.type = 'range';
      range.min = String(spec.min);
      range.max = String(spec.max);
      range.step = 'any';
      range.value = String(this.baseParams[spec.id] ?? spec.default);

      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'axis-value-input';
      num.min = String(spec.min);
      num.max = String(spec.max);
      num.step = 'any';
      num.value = formatValue(this.baseParams[spec.id] ?? spec.default);
      num.setAttribute('aria-label', `${spec.name || spec.id} 数值`);

      range.addEventListener('input', () => {
        this.setManualParams({ [spec.id]: range.valueAsNumber });
      });
      num.addEventListener('change', () => {
        if (!Number.isFinite(num.valueAsNumber)) return;
        const clamped = Math.max(spec.min, Math.min(spec.max, num.valueAsNumber));
        this.setManualParams({ [spec.id]: clamped });
      });

      head.append(label, num);
      wrap.append(head, range);

      const keyButtons = [];
      const keys = [...(info?.keys ?? [spec.default])].sort((a, b) => a - b);
      if (keys.length > 0) {
        const keyBar = document.createElement('div');
        keyBar.className = 'nine-keys';
        const inner = document.createElement('div');
        for (const k of keys) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = formatValue(k);
          btn.dataset.key = String(k);
          btn.addEventListener('click', () => this.setManualParams({ [spec.id]: k }));
          keyButtons.push({ btn, key: k });
          inner.append(btn);
        }
        keyBar.append(inner);
        wrap.append(keyBar);
      }

      container.append(wrap);
      this.paramControls.set(spec.id, { spec, range, num, wrap, keyButtons });
    }
    const roll = this.paramControls.get('ParamAngleZ');
    $('#head-roll-control').hidden = !roll;
    if (roll) {
      roll.headRange = $('#head-roll');
      roll.headRange.min = roll.range.min;
      roll.headRange.max = roll.range.max;
      roll.headValue = $('#head-roll-value');
    }
    this.padHandle = $('#rig-pad-handle');
    this.padReadout = $('#rig-pad-readout');
    this.resetBtn = $('#rig-pose-reset');
    this.headResetBtn = $('#head-pose-reset');
    this.syncControlValues();
  }

  buildDeformerTree() {
    const tree = $('#rig-tree');
    if (!tree || !this.snapshot) return;
    const defs = this.snapshot.deformers.deformers;
    const glues = this.snapshot.deformers.glues ?? [];
    if (!defs.length && !glues.length) {
      tree.innerHTML = '<p class="muted">无独立变形器（直接驱动原生图层网格）</p>';
      return;
    }
    const children = new Map();
    for (const def of defs) {
      const parent = def.parent ?? '';
      const list = children.get(parent) ?? [];
      list.push(def);
      children.set(parent, list);
    }
    const rows = [];
    const walk = (parent, depth) => {
      for (const def of children.get(parent) ?? []) {
        const icon = def.kind === 'rotation' ? '↻' : '⊞';
        rows.push(`<button type="button" class="rig-tree-item ${this.selectedDeformer === def.id ? 'selected' : ''}" data-deformer="${esc(def.id)}" style="--depth:${depth}"><span>${icon} ${esc(def.name || def.id)}</span><span class="muted">${def.kind}</span></button>`);
        walk(def.id, depth + 1);
      }
    };
    walk('', 0);
    for (const glue of glues) {
      rows.push(`<div class="rig-tree-item rig-glue-item"><span>⋈ ${esc(glue.id)}</span><span class="muted">glue</span></div>`);
    }
    tree.innerHTML = rows.join('');
    tree.onclick = (e) => {
      const btn = e.target.closest('[data-deformer]');
      if (!btn) return;
      this.selectedDeformer = this.selectedDeformer === btn.dataset.deformer ? null : btn.dataset.deformer;
      this.buildDeformerTree();
      this.renderOverlay();
    };
  }

  setManualParams(patch, preserveTracking = false) {
    if (!this.snapshot) return;
    const hadPose = this.hasPose;
    if (!preserveTracking) this.mappedParams = null;
    for (const [id, value] of Object.entries(patch)) {
      if (!Number.isFinite(value) || this.headVisibility?.locksParameter(id)) continue;
      const spec = this.snapshot.parameters.parameters.find(p => p.id === id);
      if (!spec) continue;
      this.baseParams[id] = Math.max(spec.min, Math.min(spec.max, value));
      if (this.mappedParams && id in this.mappedParams) delete this.mappedParams[id];
    }
    this.manualPoseChanged?.();
    this.syncControlValues();
    if (!this.active || hadPose !== this.hasPose) this.toolbarChanged?.();
    this.requestDraw?.();
  }

  receiveFollowParams(params) {
    if (!this.snapshot) return;
    this.mappedParams = params ? { ...params } : null;
  }

  resetPose() {
    if (!this.snapshot) return;
    if (this.body) this.body.roll = 0;
    this.mappedParams = null;
    for (const spec of this.snapshot.parameters.parameters) {
      this.baseParams[spec.id] = spec.default;
    }
    this.manualPoseChanged?.();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  headDriver(id) {
    const input = id.replace('ParamAngle', 'ParamHeadInput');
    return this.physics?.activeRuntime && this.paramControls.has(input) ? input : id;
  }

  resetHeadPose() {
    if (!this.snapshot) return;
    const patch = {};
    for (const spec of this.snapshot.parameters.parameters) {
      if (HEAD_ANGLE_PARAM_IDS.includes(spec.id)) patch[spec.id] = spec.default;
    }
    if (Object.keys(patch).length) this.setManualParams(patch);
  }

  effectiveParams() {
    const out = { ...this.baseParams };
    if (this.following && this.mappedParams) {
      for (const [id, value] of Object.entries(this.mappedParams)) {
        if (Number.isFinite(value)) out[id] = value;
      }
    }
    this.body?.apply(out);
    this.physics?.preview?.apply(out);
    return this.headVisibility?.constrainPose(out) ?? out;
  }

  syncControlValues() {
    const pose = this.effectiveParams();
    this.body?.sync(pose);
    const active = this.physics?.outputParams(pose) ?? pose;
    const simulating = !!this.physics?.activeRuntime;
    $('#rig-simulation-note').hidden = !simulating;
    for (const [id, ctrl] of this.paramControls) {
      const output = this.physics?.outputs?.has(id) ?? false;
      const input = this.physics?.preview?.rows.has(id) ?? false;
      if (ctrl.output !== output || ctrl.input !== input) {
        ctrl.output = output;
        ctrl.input = input;
        ctrl.wrap.classList.toggle('physics-output', output);
        ctrl.wrap.classList.toggle('physics-input', input);
      }
      const disabled = (simulating && output) || (this.headVisibility?.locksParameter(id) ?? false);
      if (ctrl.range.disabled !== disabled) {
        ctrl.range.disabled = ctrl.num.disabled = disabled;
        if (ctrl.headRange) ctrl.headRange.disabled = disabled && this.headDriver(id) === id;
        for (const { btn } of ctrl.keyButtons) btn.disabled = disabled;
      }
      const val = active[id] ?? ctrl.spec.default;
      if (ctrl.value === val && ctrl.num.value === formatValue(val)) continue;
      ctrl.value = val;
      ctrl.range.value = String(val);
      const span = ctrl.spec.max - ctrl.spec.min;
      ctrl.range.style.setProperty('--fill', `${span > 0 ? ((val - ctrl.spec.min) / span) * 100 : 0}%`);
      if (ctrl.headRange) {
        ctrl.headRange.value = String(val);
        ctrl.headRange.style.setProperty('--fill', `${span > 0 ? ((val - ctrl.spec.min) / span) * 100 : 0}%`);
        ctrl.headValue.textContent = formatValue(val);
      }
      if (document.activeElement !== ctrl.num) ctrl.num.value = formatValue(val);
      for (const { btn, key } of ctrl.keyButtons) {
        btn.classList.toggle('active', Math.abs(key - val) <= 1e-4);
      }
    }
    if (this.xyPair) {
      const [px, py] = this.xyPair;
      const vx = active[px.id] ?? px.default;
      const vy = active[py.id] ?? py.default;
      const tx = px.max > px.min ? ((vx - px.min) / (px.max - px.min)) : 0.5;
      const ty = py.max > py.min ? (1 - (vy - py.min) / (py.max - py.min)) : 0.5;
      const handle = this.padHandle;
      if (handle) {
        const lx = `${tx * 100}%`, ly = `${ty * 100}%`;
        if (handle.style.left !== lx) handle.style.left = lx;
        if (handle.style.top !== ly) handle.style.top = ly;
      }
      const readout = this.padReadout;
      if (readout) {
        const text = `${px.name || px.id}: ${formatValue(vx)} · ${py.name || py.id}: ${formatValue(vy)}`;
        if (readout.textContent !== text) readout.textContent = text;
      }
    }
    const resetBtn = this.resetBtn;
    if (resetBtn) {
      const disabled = !this.hasPose;
      if (resetBtn.disabled !== disabled) resetBtn.disabled = disabled;
    }
    const headResetBtn = this.headResetBtn;
    if (headResetBtn) {
      const disabled = !this.hasHeadPose;
      if (headResetBtn.disabled !== disabled) headResetBtn.disabled = disabled;
    }
  }

  activate(inspecting, active, following) {
    const wasActive = this.active;
    this.inspecting = inspecting;
    this.active = active;
    this.following = following;
    if (!following) this.mappedParams = null;
    if (!active) {
      if (wasActive) this.renderer.disposeTargets();
      this.layers?.setRigLayerStates(null);
      $('#nine-axis-overlay').replaceChildren();
    } else {
      this.syncControlValues();
    }
  }

  updateLayers() {
    this.evaluatorDirty = true;
    if (this.active && this.snapshot) this.requestDraw?.();
  }

  setProjectionState(bindings, enabled) {
    if (this.shadowBindings === bindings && this.shadowsEnabled === enabled) return;
    this.shadowBindings = bindings;
    this.shadowsEnabled = enabled;
    this.lastFrame = null;
    this.updateLayers();
  }

  ensureEvaluator() {
    if (!this.snapshot) return null;
    const sourceLayers = this.layers?.layers ?? null;
    const hiddenByEffect = this.layers?.hiddenByEffect ?? null;
    if (
      this.evaluator &&
      !this.evaluatorDirty &&
      this.evaluatorSourceLayers === sourceLayers &&
      this.evaluatorHiddenByEffect === hiddenByEffect
    ) {
      return { evaluator: this.evaluator, baseLayers: this.evaluatorLayers };
    }
    const baseLayers = applyBaseLayersToSnapshot(
      this.snapshot.layers,
      sourceLayers,
      hiddenByEffect,
    );
    const key = JSON.stringify(baseLayers.map(l => [
      l.uuid, l.visible, l.opacity, l.effectiveVisible, l.nativeBlend, l.passThrough, l.alphaInherit,
    ]));
    if (!this.evaluator || this.evaluatorLayerKey !== key) {
      this.evaluator = createRigEvaluator({ ...this.snapshot, layers: rigPaintLayers(baseLayers) });
      this.evaluatorLayerKey = key;
      this.evaluatorLayers = baseLayers;
      this.baseByUuid = new Map(baseLayers.map(l => [normalizeLayerUuid(l.uuid), l]));
      const hiddenByPreview = baseLayers.some((layer, i) =>
        !layer.effectiveVisible && this.snapshot.layers[i].effectiveVisible);
      this.selectedLayers = hiddenByPreview ? new Set(baseLayers.filter((layer, i) =>
        layer.effectiveVisible || !this.snapshot.layers[i].effectiveVisible).map(layer => layer.uuid)) : undefined;
    }
    if (this.projectionLayers !== this.evaluatorLayers || this.projectionBindings !== this.shadowBindings) {
      this.projections = createShadowVisibility(this.evaluatorLayers, this.shadowBindings);
      this.projectionLayers = this.evaluatorLayers;
      this.projectionBindings = this.shadowBindings;
    }
    this.evaluatorDirty = false;
    this.evaluatorSourceLayers = sourceLayers;
    this.evaluatorHiddenByEffect = hiddenByEffect;
    return { evaluator: this.evaluator, baseLayers: this.evaluatorLayers };
  }

  present() {
    const built = this.ensureEvaluator();
    if (!built) return;
    const params = this.effectiveParams();
    const solved = this.physics?.outputParams(params) ?? params;
    const includeHidden = this.showWireframe || !!this.selectedDeformer || this.wantMaskGeometry;
    let frame = this.lastFrame;
    const paramSpecs = this.snapshot?.parameters?.parameters;
    const sameParams = !!(frame &&
      paramSpecs?.length &&
      this.lastEvalEvaluator === built.evaluator &&
      this.lastEvalHidden === includeHidden &&
      this.lastEvalParams &&
      paramSpecs.every(p => (solved[p.id] ?? p.default) === (this.lastEvalParams[p.id] ?? p.default)));
    if (!sameParams) {
      const evaluated = built.evaluator.evaluate(solved, {
        applyPhysics: false,
        includeHiddenGeometry: includeHidden,
        readonlyBuffers: true,
      });
      frame = this.projections.apply(evaluated, { enabled: this.shadowsEnabled, selected: this.selectedLayers });
      this.lastFrame = frame;
      this.lastEvalEvaluator = built.evaluator;
      this.lastEvalHidden = includeHidden;
      this.lastEvalParams = { ...solved };
      this.syncLayerPanelState(built.baseLayers, evaluated);
    }
    this.renderer.renderFrame(frame, this.stage.canvasFrame(), built.baseLayers, this.snapshot.deformers.layerOverrides);
    this.renderOverlay();
  }

  syncLayerPanelState(baseLayers, frame) {
    if (!this.layers) return;
    const baseByUuid = this.baseByUuid ?? new Map(baseLayers.map(l => [normalizeLayerUuid(l.uuid), l]));
    let states = null;
    let sig = '';
    for (const d of frame.drawables) {
      let base = baseByUuid.get(d.id);
      let uuid = d.id;
      if (!base) {
        uuid = normalizeLayerUuid(d.id);
        base = baseByUuid.get(uuid);
        if (!base) continue;
      }
      const drivenVisible = d.visible !== base.effectiveVisible || !d.enabled;
      const drivenOpacity = Math.abs(d.opacity - base.opacity) > 0.005;
      if (drivenVisible || drivenOpacity) {
        states ??= new Map();
        states.set(uuid, {
          enabled: d.enabled,
          visible: d.visible,
          opacity: d.opacity,
          drivenVisible,
          drivenOpacity,
        });
        sig += (sig ? '|' : '') + `${uuid}:${d.enabled ? 1 : 0}:${d.visible ? 1 : 0}:${Math.round(d.opacity * 100)}`;
      }
    }
    if (sig !== this.lastLayerSignature) {
      this.lastLayerSignature = sig;
      this.layers.setRigLayerStates(states ?? new Map());
    }
  }

  renderOverlay() {
    const svg = $('#nine-axis-overlay');
    if (!svg) return;
    if (!this.active || (!this.showWireframe && !this.selectedDeformer) || !this.lastFrame) {
      svg.replaceChildren();
      return;
    }
    const rect = this.stage.canvasFrame();
    if (!rect || !rect.width || !rect.height) return;
    const [boxW, boxH] = [svg.clientWidth || 1, svg.clientHeight || 1];
    const toScreen = (x, y) => [
      ((x - rect.x0) / rect.width) * boxW,
      ((y - rect.y0) / rect.height) * boxH,
    ];
    const selectedSet = new Set();
    if (this.selectedDeformer && this.snapshot) {
      const defs = this.snapshot.deformers.deformers;
      const parents = this.snapshot.deformers.parents ?? {};
      const subtree = new Set([this.selectedDeformer]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const def of defs) {
          if (def.parent && subtree.has(def.parent) && !subtree.has(def.id)) {
            subtree.add(def.id);
            grew = true;
          }
        }
      }
      for (const [layerId, parentId] of Object.entries(parents)) {
        if (subtree.has(parentId)) selectedSet.add(layerId);
      }
    }
    const parts = [];
    for (const d of this.lastFrame.drawables) {
      const isSelected = selectedSet.has(d.id);
      if (!this.showWireframe && !isSelected) continue;
      if (!d.enabled || !d.visible || !d.positions?.length || !d.indices?.length) continue;
      const segs = [];
      for (let i = 0; i < d.indices.length; i += 3) {
        const i0 = d.indices[i] * 2, i1 = d.indices[i + 1] * 2, i2 = d.indices[i + 2] * 2;
        const [x0, y0] = toScreen(d.positions[i0], d.positions[i0 + 1]);
        const [x1, y1] = toScreen(d.positions[i1], d.positions[i1 + 1]);
        const [x2, y2] = toScreen(d.positions[i2], d.positions[i2 + 1]);
        segs.push(`M${x0.toFixed(1)},${y0.toFixed(1)}L${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}Z`);
      }
      parts.push(`<path class="rig-wireframe ${isSelected ? 'selected' : ''}" d="${segs.join('')}" />`);
    }
    svg.innerHTML = parts.join('');
  }

  endPadDrag() {
    this.padDrag = false;
  }

  diagnostics() {
    return {
      loaded: !!this.snapshot,
      stepDir: this.stepDir,
      version: this.version,
      active: this.active,
      inspecting: this.inspecting,
      following: this.following,
      params: this.effectiveParams(),
      baseParams: { ...this.baseParams },
      drawables: this.lastFrame?.drawables?.map(d => ({
        id: d.id,
        enabled: d.enabled,
        visible: d.visible,
        opacity: d.opacity,
        drawOrder: d.drawOrder,
      })) ?? [],
      error: this.loadError?.message ?? null,
    };
  }
}
