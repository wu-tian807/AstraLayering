import { buildParameterCatalog, clampParameter, FACE_PARAM_IDS, POSE_AXES } from '../parameter-catalog.js';
import { isTrackingPointer, presetMouseAxis, pointerSignal } from './nine-axis-follow.js';
import { vtuberEditor } from './vtuber-panel.js';
import { createMotionPlayer, validateMotion3Document, createVTubeMapper, evaluateVTubeMapping, createPaintEvaluator, validateDeformerTree, validateFormGroup, validateParameters } from './deformer/index.js';
import { createShadowVisibility } from './deformer/shadow-visibility.js';
import { RigRenderer, createRigBitmap } from './rig-renderer.js';
import { applyBaseLayersToSnapshot, normalizeLayerUuid } from './layer-model.js';
import { headPointerPosition, headRollInputBlocked } from '../head-motion.js';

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

const HEAD_ANGLE_PARAM_IDS = Object.values(POSE_AXES.head).flatMap(axis => [axis.id, axis.driver]);

const LINKED_PAIRS_STORAGE_KEY = 'astra-studio-linked-param-pairs';

function loadLinkedPairs() {
  try {
    const raw = localStorage.getItem(LINKED_PAIRS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter(v => typeof v === 'string' && v.includes('|'))) : new Set();
  } catch {
    return new Set();
  }
}

function saveLinkedPairs(set) {
  try {
    localStorage.setItem(LINKED_PAIRS_STORAGE_KEY, JSON.stringify([...set]));
  } catch {}
}

function parameterBadges(entry) {
  const badges = [];
  if (entry.role) badges.push(`<span class="param-chip">${esc(entry.role)}</span>`);
  if (entry.mappings.length) badges.push('<span class="param-chip chip-vtube"></span>');
  if (entry.physicsInput) badges.push('<span class="param-chip chip-input">物理输入</span>');
  if (entry.reason) {
    badges.push(`<span class="param-chip">${esc(entry.reason)}</span>`);
  }
  return badges;
}

function mappingText(m) {
  return `[${formatValue(m.InputRangeLower)}, ${formatValue(m.InputRangeUpper)}] → [${formatValue(m.OutputRangeLower)}, ${formatValue(m.OutputRangeUpper)}] · 平滑 ${m.Smoothing ?? 0}`;
}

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
    this.configureMotions();
    this.catalog = null;
    this.setVTubeSource(null);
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
    this.paramBindings = new Map();
    this.signalBindings = new Map();
    this.mouseMap = new Map();
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.customMouseSmoothing = 15;
    this.customMouseSensitivity = 1;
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
    this.signalControls = new Map();
    this.paramFilter = 'inputs';
    this.groupOpen = new Map();
    this.linkedPairs = loadLinkedPairs();
    this.linkedPads = [];
    this.bodyFlips = new Set();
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
    $('#effect-idle').addEventListener('change', e => {
      if (!this.player) return;
      this.player.idleEnabled = e.target.checked;
      this.motionTime = undefined;
      this.syncControlValues();
      this.requestDraw();
    }, { signal });
    $('#rig-pose-reset').addEventListener('click', () => this.resetPose(), { signal });
    $('#vtube-restore').addEventListener('click', () => this.restoreVTube(), { signal });
    $('#rig-mouse-preset-nine-axis')?.addEventListener('click', () => this.applyNineAxisMousePreset(), { signal });
    $('#rig-mouse-clear')?.addEventListener('click', () => this.clearMouseMap(), { signal });
    $('#rig-body-x-flip')?.addEventListener('click', () => this.toggleBodyFlip('X'), { signal });
    $('#rig-body-z-flip')?.addEventListener('click', () => this.toggleBodyFlip('Z'), { signal });
    $('#rig-mouse-smoothing')?.addEventListener('input', event => {
      const value = event.target.valueAsNumber;
      this.customMouseSmoothing = Number.isFinite(value) ? value : 15;
      const out = $('#rig-mouse-smoothing-val');
      if (out) out.value = String(Math.round(this.customMouseSmoothing));
      event.target.style.setProperty('--fill', `${this.customMouseSmoothing}%`);
    }, { signal });
    $('#rig-mouse-sensitivity')?.addEventListener('input', event => {
      const value = event.target.valueAsNumber;
      this.customMouseSensitivity = Number.isFinite(value) ? value : 1;
      const out = $('#rig-mouse-sensitivity-val');
      if (out) out.value = this.customMouseSensitivity.toFixed(1) + '×';
      event.target.style.setProperty('--fill', `${((this.customMouseSensitivity - 0.5) / 2.5) * 100}%`);
    }, { signal });
    document.addEventListener('pointermove', event => this.handleCustomMouseMove(event), { passive: true, signal });
    $('#rig-wireframe')?.addEventListener('change', (e) => {
      this.showWireframe = e.target.checked;
      this.renderOverlay();
    }, { signal });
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
    this.configureMotions();
    this.catalog = null;
    this.setVTubeSource(null);
    this.loadError = null;
    this.baseParams = {};
    this.mappedParams = null;
    this.paramBindings.clear();
    this.signalBindings.clear();
    this.mouseMap.clear();
    this.mouseMappers = new Map();
    this.mousePoint = null;
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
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
    this.linkedPads = [];
    this.bodyFlips.clear();
    this.selectedDeformer = null;
    this.paramControls.clear();
    this.paramFilter = 'inputs';
    this.groupOpen.clear();
    this.paramViews?.clear();
    this.signalControls.clear();
    $('#rig-signals').hidden = true;
    $('#rig-signals').open = false;
    $('#rig-signals .rig-category-body').replaceChildren();
    this.syncMouseMapUI();
    $('#vtube-controls').replaceChildren();
    $('#vtube-status').textContent = '打开含面捕映射的模型后试调';
    $('#vtube-status').hidden = false;
    $('#vtube-restore').disabled = true;
    this.renderer.disposeMeshes();
    this.layers?.setRigLayerStates(null);
    $('#rig-controls').hidden = true;
    $('#rig-status').textContent = '打开含 Cubism v3 模型数据的项目后预览';
    $('#rig-meta').textContent = '';
    $('#rig-param-filter').replaceChildren();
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
        motions: data.motions,
        animations: new Map(Object.entries(data.animations ?? {})),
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
      this.configureMotions();
      this.wantMaskGeometry = Object.values(deformers.layerOverrides ?? {}).some(o => o.clip)
        || snapshot.layers.some(layer => layer.nodeType === 'transparencymask');
      this.renderer.setTextures(snapshot.canvas, new Map(decoded), snapshot.layers);
      handedOff = true;

      this.setVTubeSource(null);
      this.buildControls(buildParameterCatalog(snapshot));
      this.buildDeformerTree();
      $('#rig-controls').hidden = false;
      $('#rig-status').textContent = `只读预览 · ${entry.stepDir}`;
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

  // 单轴和矩阵中的每个参数共用同一套身份标记与模拟绑定。
  buildParameterTools(spec, wrap, info) {
    const entry = this.catalog.byId.get(spec.id);
    wrap.classList.toggle('physics-input', !!entry.physicsInput);
    wrap.classList.toggle('physics-output', this.catalog.outputs.has(spec.id));
    const badges = parameterBadges(entry);
    if (FACE_PARAM_IDS.has(spec.id)) badges.push('<span class="param-chip chip-face" title="五官绑定参数，与头部姿态叠加">五官</span>');
    if (info?.modes.has('step')) badges.push('<span class="param-chip chip-step" title="该轴含阶跃突变关键帧">突变</span>');
    if (info?.modes.has('linear') && info?.modes.has('step')) badges.push('<span class="param-chip">混合</span>');
    if (info?.outOfRange.has('disable')) badges.push('<span class="param-chip chip-oor" title="超出关键帧范围自动隐藏绑定目标">范围外隐藏</span>');
    if (spec.repeat) badges.push('<span class="param-chip" title="循环参数">循环</span>');

    const tools = document.createElement('div');
    tools.className = 'rig-param-tools';
    tools.innerHTML = badges.join('');
    wrap.append(tools);
    if (entry.reason) return;

    const buttons = this.buildMouseButtons(tools, spec.id, 'param');
    buttons.badge = tools.querySelector('.chip-vtube');
    return buttons;
  }

  buildMouseButtons(container, id, kind) {
    const pills = document.createElement('span');
    pills.className = 'rig-mouse-pills';
    const buttons = {};
    for (const axis of ['x', 'y']) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'rig-mouse-pill';
      pill.dataset.mouseAxis = axis;
      if (kind === 'signal') pill.dataset.mouseSignal = id;
      else pill.dataset.mouseParam = id;
      pill.title = `${id} · 鼠标 ${axis.toUpperCase()}，依次绑定、反向、取消`;
      pill.setAttribute('aria-label', `${id} 鼠标 ${axis.toUpperCase()}`);
      pill.addEventListener('click', () => this.toggleMouseAxis(kind, id, axis));
      buttons[axis] = pill;
      pills.append(pill);
    }
    container.append(pills);
    return buttons;
  }

  buildValueRow(spec, kind, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'body-axis rig-param-row';
    if (kind === 'signal') wrap.dataset.signalId = spec.id;
    else wrap.dataset.paramId = spec.id;

    const head = document.createElement('div');
    head.className = 'rig-param-heading';
    const label = document.createElement('label');
    const inputId = 'rig-' + kind + '-' + spec.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    label.htmlFor = inputId;
    label.innerHTML = `<span class="rig-param-name" title="${esc(spec.id)}">${esc(spec.name || spec.id)}</span>`;

    const range = document.createElement('input');
    range.id = inputId;
    range.type = 'range';
    const initial = kind === 'signal' ? spec.default : this.baseParams[spec.id] ?? spec.default;
    range.min = String(spec.min);
    range.max = String(spec.max);
    range.step = 'any';
    range.value = String(initial);

    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'axis-value-input';
    num.min = String(spec.min);
    num.max = String(spec.max);
    num.step = 'any';
    num.value = formatValue(initial);
    num.setAttribute('aria-label', `${spec.name || spec.id} 数值`);

    range.addEventListener('input', () => onChange(range.valueAsNumber));
    range.addEventListener('dblclick', () => onChange(spec.default));
    num.addEventListener('change', () => {
      if (!Number.isFinite(num.valueAsNumber)) {
        num.value = formatValue(range.valueAsNumber);
        return;
      }
      onChange(Math.max(spec.min, Math.min(spec.max, num.valueAsNumber)));
    });
    head.append(label, num);
    wrap.append(head);
    return { wrap, head, range, num };
  }

  buildSignalControls() {
    const box = $('#rig-signals');
    const body = box.querySelector('.rig-category-body');
    body.replaceChildren();
    this.signalControls.clear();
    const { signals } = this.catalog;
    for (const id of this.trialSignals.keys()) if (!signals.has(id)) this.trialSignals.delete(id);
    box.hidden = !signals.size;
    box.querySelector('summary').textContent = `面捕信号（${signals.size}）`;
    for (const [id, settings] of signals) {
      const spec = this.signalSpec(id);
      const { wrap, head, range, num } = this.buildValueRow(spec, 'signal', value => this.previewSignal(id, value));
      const buttons = this.buildMouseButtons(head, id, 'signal');
      const override = document.createElement('span');
      override.className = 'rig-signal-override';
      wrap.append(range, override);
      body.append(wrap);
      this.signalControls.set(id, { spec, settings, buttons, override, range, num });
    }
  }

  signalSpec(id) {
    const endpoints = this.catalog.signals.get(id).flatMap(s => [s.InputRangeLower, s.InputRangeUpper]);
    return { id, min: Math.min(0, ...endpoints), max: Math.max(0, ...endpoints), default: 0 };
  }

  previewSignal(id, value) {
    const { min, max } = this.signalControls.get(id).spec;
    value = Math.max(min, Math.min(max, value));
    this.liveSignals.delete(id);
    this.trialSignals.set(id, value);
    const settings = this.catalog.signals.get(id).filter(s => !this.customMouseFollow || !this.paramBindings.has(s.OutputLive2D));
    const pose = evaluateVTubeMapping({ ParameterSettings: settings }, { [id]: value });
    this.setManualParams(pose, true);
  }

  buildSingleParamRow(spec, info) {
    const { wrap, range, num } = this.buildValueRow(spec, 'param', value => this.setManualParams({ [spec.id]: value }, true));
    const mouseButtons = this.buildParameterTools(spec, wrap, info);
    wrap.append(range);

    const keyButtons = [];
    const keys = [...(info?.keys ?? [spec.default])].sort((a, b) => a - b);
    if (keys.length > 1) {
      const keyBar = document.createElement('div');
      keyBar.className = 'nine-keys';
      const inner = document.createElement('div');
      for (const k of keys) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = formatValue(k);
        btn.dataset.key = String(k);
        btn.addEventListener('click', () => this.setManualParams({ [spec.id]: k }, true));
        keyButtons.push({ btn, key: k });
        inner.append(btn);
      }
      keyBar.append(inner);
      wrap.append(keyBar);
    }
    this.paramControls.set(spec.id, { spec, range, num, keyButtons, mouseButtons });
    return wrap;
  }

  buildLinkedPairCard(px, py) {
    const pairKey = `${px.id}|${py.id}`;
    const card = document.createElement('div');
    card.className = 'rig-linked-pair';
    card.dataset.linkedPair = pairKey;

    const head = document.createElement('div');
    head.className = 'rig-linked-head';
    const title = document.createElement('span');
    title.className = 'rig-linked-title';
    title.textContent = '二维矩阵';
    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'rig-link-btn';
    unlink.dataset.pair = pairKey;
    unlink.setAttribute('aria-pressed', 'true');
    unlink.title = '取消链接，恢复为两条独立滑块';
    unlink.textContent = '🔗';
    unlink.addEventListener('click', () => this.toggleLinkedPair(pairKey));
    head.append(title, unlink);
    card.append(head);
    const makeNum = (spec, axisLabel) => {
      const field = document.createElement('div');
      field.dataset.paramId = spec.id;
      field.className = 'body-axis rig-linked-num-field';
      const text = document.createElement('span');
      text.textContent = `${axisLabel} · ${spec.name || spec.id}`;
      text.title = spec.id;
      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'axis-value-input';
      num.min = String(spec.min);
      num.max = String(spec.max);
      num.step = 'any';
      num.value = formatValue(this.baseParams[spec.id] ?? spec.default);
      num.setAttribute('aria-label', `${spec.name || spec.id} 数值`);
      num.addEventListener('change', () => {
        if (!Number.isFinite(num.valueAsNumber)) return;
        const clamped = Math.max(spec.min, Math.min(spec.max, num.valueAsNumber));
        this.setManualParams({ [this.paramDriver(spec.id)]: clamped }, true);
      });
      field.append(text, num);
      const mouseButtons = this.buildParameterTools(spec, field);
      card.append(field);
      this.paramControls.set(spec.id, { spec, range: null, num, keyButtons: [], mouseButtons });
      return num;
    };
    makeNum(px, 'X');
    makeNum(py, 'Y');

    const pad = document.createElement('div');
    pad.className = 'rig-pad';
    pad.tabIndex = 0;
    pad.setAttribute('role', 'group');
    pad.setAttribute('aria-label', `${px.name || px.id} / ${py.name || py.id} 二维矩阵`);
    const crossH = document.createElement('span');
    crossH.className = 'rig-pad-cross-h';
    crossH.setAttribute('aria-hidden', 'true');
    const crossV = document.createElement('span');
    crossV.className = 'rig-pad-cross-v';
    crossV.setAttribute('aria-hidden', 'true');
    const handle = document.createElement('span');
    handle.className = 'rig-pad-handle';
    handle.setAttribute('aria-hidden', 'true');
    pad.append(crossH, crossV, handle);

    const readout = document.createElement('output');
    readout.className = 'muted rig-linked-readout';

    let dragging = false;
    const applyPointer = (event) => {
      if (!this.snapshot) return;
      const rect = pad.getBoundingClientRect();
      const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, 1 - ((event.clientY - rect.top) / Math.max(1, rect.height)) * 2));
      const vx = px.min + ((nx + 1) / 2) * (px.max - px.min);
      const vy = py.min + ((ny + 1) / 2) * (py.max - py.min);
      this.setManualParams({ [this.paramDriver(px.id)]: vx, [this.paramDriver(py.id)]: vy }, true);
    };
    pad.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      dragging = true;
      this.padDrag = true;
      pad.setPointerCapture?.(event.pointerId);
      applyPointer(event);
    });
    pad.addEventListener('pointermove', (event) => {
      if (dragging) applyPointer(event);
    });
    const endDrag = () => {
      dragging = false;
      this.padDrag = false;
    };
    pad.addEventListener('pointerup', endDrag);
    pad.addEventListener('pointercancel', endDrag);
    pad.addEventListener('dblclick', () => {
      this.setManualParams({ [this.paramDriver(px.id)]: px.default, [this.paramDriver(py.id)]: py.default }, true);
    });

    card.append(pad, readout);
    this.linkedPads.push({ px, py, handle, readout, pad });
    return card;
  }

  toggleLinkedPair(pairKey) {
    if (this.linkedPairs.has(pairKey)) {
      this.linkedPairs.delete(pairKey);
    } else {
      const [idX, idY] = pairKey.split('|');
      for (const existing of [...this.linkedPairs]) {
        const [a, b] = existing.split('|');
        if (a === idX || a === idY || b === idX || b === idY) this.linkedPairs.delete(existing);
      }
      this.linkedPairs.add(pairKey);
    }
    saveLinkedPairs(this.linkedPairs);
    this.renderParameters();
  }

  setVTubeSource(doc) {
    this.vtubeSource = doc;
    this.vtubeDoc = doc ? structuredClone(doc) : null;
    this.vtubeEdited = false;
    this.trialSignals = new Map();
    this.liveSignals = new Map();
    this.openSignals = new Set();
  }

  restoreVTube() {
    this.vtubeDoc = structuredClone(this.vtubeSource);
    this.vtubeEdited = false;
    this.buildControls();
    for (const [id, value] of this.trialSignals) this.previewSignal(id, value);
    this.requestDraw?.();
  }

  applyVTubeEdit(id) {
    this.vtubeEdited = true;
    $('#vtube-restore').disabled = false;
    this.configureMappings();
    this.rebuildMouseMap();
    const ctrl = this.signalControls.get(id);
    const spec = ctrl.spec = this.signalSpec(id);
    ctrl.value = undefined;
    ctrl.range.min = ctrl.num.min = String(spec.min);
    ctrl.range.max = ctrl.num.max = String(spec.max);
    this.syncMouseMapUI();
    if (this.trialSignals.has(id)) this.previewSignal(id, this.trialSignals.get(id));
    else this.syncControlValues();
    this.requestDraw?.();
  }

  configureMappings() {
    const { settings } = this.catalog;
    this.onMappingsChanged?.(settings.length ? { ...this.vtubeDoc, ParameterSettings: settings } : null);
    this.mouseMappers = new Map();
    for (const setting of settings) {
      // Each target can use a different mouse axis, including targets sharing a signal.
      const mapper = createVTubeMapper({ ParameterSettings: [setting] });
      mapper.map({ [setting.Input]: 0 });
      this.mouseMappers.set(setting, mapper);
    }
  }

  parameterCatalog() {
    const { parameters } = this.snapshot;
    const locked = parameters.parameters.filter(p => this.headVisibility?.locksParameter(p.id));
    return buildParameterCatalog({ parameters, physics: this.physics?.config, vtube: this.vtubeDoc }, locked.map(p => p.id));
  }

  refreshLocks() {
    if (!this.catalog || !this.snapshot) return;
    const changed = this.snapshot.parameters.parameters.some(({ id }) =>
      !this.catalog.outputs.has(id) && !!this.headVisibility?.locksParameter(id) !== !!this.catalog.byId.get(id)?.reason);
    if (!changed) return;
    this.buildControls();
    if (this.physics?.config) this.physics.preview.configure(this.catalog);
  }

  buildControls(catalog) {
    if (!this.snapshot) return;
    catalog ??= this.parameterCatalog();
    const previous = this.catalog?.settings;
    this.catalog = catalog;
    if (!previous || previous.length !== catalog.settings.length || previous.some((s, i) => s !== catalog.settings[i])) {
      this.configureMappings();
    }
    this.rebuildMouseMap();
    this.buildSignalControls();
    $('#vtube-controls').replaceChildren(vtuberEditor(catalog, this.openSignals, input => this.applyVTubeEdit(input)));
    $('#vtube-restore').disabled = !this.vtubeEdited;
    $('#vtube-status').hidden = catalog.settings.length > 0;
    $('#vtube-status').textContent = '当前快照没有可用的面捕信号。可到「模型参数」单独绑定鼠标。';
    const views = [
      { key: 'inputs', label: '可控输入', items: catalog.inputs },
      { key: 'outputs', label: '物理输出', items: [...catalog.byId.values()].filter(entry => catalog.outputs.has(entry.spec.id)) },
      { key: 'all', label: '全部', items: [...catalog.byId.values()] },
    ];
    this.paramViews = new Map(views.map(({ key, items }) => [key, new Set(items)]));
    const filterBar = $('#rig-param-filter');
    filterBar.replaceChildren();
    for (const { key, label, items } of views) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.paramFilter = key;
      button.textContent = `${label} ${items.length}`;
      button.addEventListener('click', () => {
        if (this.paramFilter === key) return;
        this.paramFilter = key;
        this.renderParameters();
      });
      filterBar.append(button);
    }
    this.renderParameters();
  }

  // 筛选只换可见控件，已绑定但暂时隐藏的参数仍由完整目录驱动。
  renderParameters() {
    const { catalog } = this;
    const visible = this.paramViews.get(this.paramFilter);
    for (const button of $('#rig-param-filter').children) {
      button.setAttribute('aria-pressed', String(button.dataset.paramFilter === this.paramFilter));
    }
    const { parameters } = this.snapshot;
    const meta = axisMetadata(parameters.parameters, parameters.bindings);
    this.paramControls.clear();
    this.linkedPads = [];
    const container = $('#rig-params-list');
    for (const details of container.querySelectorAll('details[data-category]')) {
      this.groupOpen.set(details.dataset.category, details.open);
    }
    container.replaceChildren();

    if (!visible.size) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = '当前分组没有参数。';
      container.append(note);
    }
    for (const { key, label, items } of catalog.groups) {
      const specs = items.filter(entry => visible.has(entry)).map(entry => entry.spec);
      if (!specs.length) continue;
      const details = document.createElement('details');
      details.className = 'rig-category';
      details.dataset.category = key;
      details.open = this.groupOpen.get(key) ?? true;
      const summary = document.createElement('summary');
      summary.textContent = `${label}（${specs.length}）`;
      details.append(summary);

      const body = document.createElement('div');
      body.className = 'rig-category-body';

      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        const nextSpec = specs[i + 1];
        const pairKey = nextSpec ? `${spec.id}|${nextSpec.id}` : null;

        if (pairKey && this.linkedPairs.has(pairKey)) {
          body.append(this.buildLinkedPairCard(spec, nextSpec));
          i++;
          continue;
        }

        body.append(this.buildSingleParamRow(spec, meta.get(spec.id)));

        if (nextSpec) {
          const nextNextSpec = specs[i + 2];
          const nextIsLinked = nextNextSpec && this.linkedPairs.has(`${nextSpec.id}|${nextNextSpec.id}`);
          if (!nextIsLinked) {
            const linkRow = document.createElement('div');
            linkRow.className = 'rig-link-row';
            const linkBtn = document.createElement('button');
            linkBtn.type = 'button';
            linkBtn.className = 'rig-link-btn';
            linkBtn.dataset.pair = pairKey;
            linkBtn.setAttribute('aria-pressed', 'false');
            linkBtn.title = `将「${spec.name || spec.id}」与「${nextSpec.name || nextSpec.id}」链接为二维矩阵`;
            linkBtn.textContent = '🔗';
            linkBtn.addEventListener('click', () => this.toggleLinkedPair(pairKey));
            linkRow.append(linkBtn);
            body.append(linkRow);
          }
        }
      }
      details.append(body);
      container.append(details);
    }

    this.syncMouseMapUI();
    this.resetBtn = $('#rig-pose-reset');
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
      this.baseParams[id] = clampParameter(spec, value);
      if (this.mappedParams) delete this.mappedParams[id];
      if (this.customMouseParams) delete this.customMouseParams[id];
      if (this.customMouseTarget) delete this.customMouseTarget[id];
    }
    this.manualPoseChanged?.();
    this.syncControlValues();
    if (!this.active || hadPose !== this.hasPose) this.toolbarChanged?.();
    this.requestDraw?.();
  }

  receiveFollowParams(params, signals) {
    if (!this.snapshot) return;
    if (signals) this.liveSignals = new Map(Object.entries(signals));
    this.mappedParams = params ? { ...params } : null;
  }

  isInput(id) {
    const entry = this.catalog?.byId.get(id);
    return !!entry && !entry.reason;
  }

  // Expand signals first. A direct binding replaces only its own target and
  // leaves the source intact, so removing the override restores the route.
  resolveMouseMap(signals, params) {
    const result = new Map();
    for (const setting of this.catalog?.settings ?? []) {
      const binding = signals.get(setting.Input);
      if (binding) result.set(setting.OutputLive2D, { ...binding, signal: setting.Input, setting });
    }
    for (const [id, binding] of params) {
      const setting = this.catalog.byId.get(id).mappings.at(-1);
      result.set(id, { ...binding, setting });
    }
    return result;
  }

  rebuildMouseMap() {
    for (const id of this.paramBindings.keys()) if (!this.isInput(id)) this.paramBindings.delete(id);
    for (const input of this.signalBindings.keys()) {
      if (!this.catalog.signals.has(input)) this.signalBindings.delete(input);
    }
    this.mouseMap = this.resolveMouseMap(this.signalBindings, this.paramBindings);
    this.liveSignals.clear();
    if (!this.mouseMap.size) this.customMouseFollow = false;
    this.customMouseTarget = this.customMouseParams = null;
    this.customMouseLastTime = undefined;
    if (this.customMouseFollow && this.mousePoint) this.updateMouseTarget(this.mousePoint);
  }

  bodyParamId(axis) {
    const { id, driver } = POSE_AXES.body[axis];
    for (const candidate of [driver, id]) {
      if (this.isInput(candidate)) return candidate;
    }
    return null;
  }

  mouseInverted(id, entry) {
    const axis = id && ['X', 'Z'].find(key => this.bodyParamId(key) === id);
    return !!entry?.reverse !== this.bodyFlips.has(axis);
  }

  reverseDirection(id, entry) {
    const s = entry?.setting ?? this.catalog?.byId.get(id)?.mappings.at(-1);
    const reversed = !!s && ((s.InputRangeLower > s.InputRangeUpper) !== (s.OutputRangeLower > s.OutputRangeUpper));
    return reversed !== this.mouseInverted(id, entry);
  }

  toggleBodyFlip(axis) {
    if (!this.bodyParamId(axis)) return;
    if (this.bodyFlips.has(axis)) this.bodyFlips.delete(axis);
    else this.bodyFlips.add(axis);
    this.syncMouseMapUI();
    this.syncControlValues();
    this.requestDraw?.();
  }

  syncBodyFlipUI() {
    const bar = $('#rig-body-flips');
    const idX = this.bodyParamId('X');
    const idZ = this.bodyParamId('Z');
    if (bar) bar.hidden = !(idX || idZ);
    const btnX = $('#rig-body-x-flip');
    if (btnX) {
      btnX.hidden = !idX;
      const inv = this.reverseDirection(idX, this.mouseMap.get(idX));
      btnX.setAttribute('aria-pressed', String(inv));
      btnX.textContent = inv ? '身体 X 反绑' : '身体 X 正绑';
    }
    const btnZ = $('#rig-body-z-flip');
    if (btnZ) {
      btnZ.hidden = !idZ;
      const inv = this.reverseDirection(idZ, this.mouseMap.get(idZ));
      btnZ.setAttribute('aria-pressed', String(inv));
      btnZ.textContent = inv ? '身体 Z 反绑' : '身体 Z 正绑';
    }
  }

  presetSignals() {
    const signals = new Map();
    for (const input of this.catalog?.signals.keys() ?? []) {
      const axis = presetMouseAxis(input);
      if (axis) signals.set(input, { axis });
    }
    return signals;
  }

  nineAxisPresetEntries() {
    const signals = this.presetSignals();
    if (signals.size) return this.resolveMouseMap(signals, []);
    const entries = new Map();
    for (const axis of ['X', 'Y']) {
      const head = POSE_AXES.head[axis];
      const ids = [this.isInput(head.driver) ? head.driver : head.id, this.bodyParamId(axis), 'ParamEyeBall' + axis];
      for (const id of ids) if (this.isInput(id)) entries.set(id, { axis: axis.toLowerCase() });
    }
    return entries;
  }

  toggleMouseAxis(kind, id, axis) {
    if (this.following && !this.customMouseFollow) {
      this.signalBindings = this.presetSignals();
      this.customMouseFollow = true;
      this.onCustomMouseFollow?.('custom');
    }
    const bindings = kind === 'signal' ? this.signalBindings : this.paramBindings;
    const current = bindings.get(id);
    if (current?.axis !== axis) bindings.set(id, { axis });
    else if (!current.reverse) bindings.set(id, { axis, reverse: true });
    else bindings.delete(id);
    this.rebuildMouseMap();
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  applyNineAxisMousePreset() {
    if (!this.snapshot) return;
    this.paramBindings.clear();
    this.signalBindings.clear();
    const useSignals = this.presetSignals().size > 0;
    if (!useSignals) this.paramBindings = this.nineAxisPresetEntries();
    this.mousePoint = null;
    this.rebuildMouseMap();
    this.customMouseFollow = !useSignals && this.mouseMap.size > 0;
    this.onCustomMouseFollow?.(useSignals ? 'nine-axis' : 'custom');
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  setCustomMouseFollow(enabled) {
    if (!enabled && this.following) {
      this.onCustomMouseFollow?.('off');
    }
    const next = !!(enabled && this.mouseMap.size > 0 && this.snapshot);
    if (this.customMouseFollow === next && !this.following) return;
    this.customMouseFollow = next;
    if (!next) {
      this.mousePoint = null;
      this.liveSignals.clear();
      this.customMouseParams = null;
      this.customMouseTarget = null;
      this.customMouseLastTime = undefined;
    }
    if (next) this.onCustomMouseFollow?.('custom');
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  clearMouseMap() {
    if (this.following) this.onCustomMouseFollow?.('off');
    this.paramBindings.clear();
    this.signalBindings.clear();
    this.mousePoint = null;
    this.rebuildMouseMap();
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  syncMouseButtons(buttons, binding, reverse) {
    for (const axis of ['x', 'y']) {
      const pill = buttons[axis];
      const active = binding?.axis === axis;
      pill.setAttribute('aria-pressed', String(active));
      pill.dataset.sign = active && reverse ? '-1' : '1';
      pill.textContent = (active && reverse ? '−' : '') + axis.toUpperCase();
    }
  }

  syncMouseMapUI() {
    const presetActive = this.following && !this.customMouseFollow;
    const signals = presetActive ? this.presetSignals() : this.signalBindings;
    const displayedMap = presetActive ? this.resolveMouseMap(signals, []) : this.mouseMap;
    for (const [id, ctrl] of this.signalControls) {
      const binding = signals.get(id);
      this.syncMouseButtons(ctrl.buttons, binding, binding?.reverse);
      const overrides = ctrl.settings.filter(s => this.paramBindings.has(s.OutputLive2D));
      ctrl.override.textContent = binding && overrides.length
        ? overrides.map(s => s.OutputLive2D + ' 已单独绑定').join('、') : '';
    }
    let xCount = 0, yCount = 0;
    for (const entry of displayedMap.values()) {
      if (entry.axis === 'x') xCount++;
      else if (entry.axis === 'y') yCount++;
    }
    for (const [id, { mouseButtons }] of this.paramControls) {
      if (!mouseButtons) continue;
      const entry = displayedMap.get(id);
      const reverse = this.reverseDirection(id, entry);
      this.syncMouseButtons(mouseButtons, entry?.signal ? null : entry, reverse);
      const badge = mouseButtons.badge;
      if (badge) {
        const mappings = this.catalog.byId.get(id).mappings;
        badge.title = mappings.map(m => `${m.Input} ${mappingText(m)}`).join('\n');
        badge.toggleAttribute('data-following', !!entry?.signal);
        badge.textContent = entry?.signal
          ? `${entry.signal} · ${reverse ? '−' : ''}${entry.axis.toUpperCase()}`
          : mappings.map(m => m.Input).join(' / ');
      }
    }
    this.syncBodyFlipUI();
    const preset = $('#rig-mouse-preset-nine-axis');
    if (preset) preset.disabled = !this.nineAxisPresetEntries().size;
    const clear = $('#rig-mouse-clear');
    if (clear) clear.disabled = displayedMap.size === 0;
    const summary = $('#rig-mouse-summary');
    if (summary) {
      const mode = this.following ? '预设' : this.customMouseFollow ? '随动中' : '待机';
      summary.textContent = `${mode} · X ${xCount} / Y ${yCount}`;
    }
  }

  get customMousePending() {
    return !!(this.customMouseFollow && this.customMouseTarget && !this.physics?.inspecting);
  }

  handleCustomMouseMove(event) {
    if (!this.customMouseFollow || !this.snapshot || !this.mouseMap.size) return;
    if (this.physics?.inspecting) return;
    if (!isTrackingPointer(event) || event.buttons || headRollInputBlocked(event.target)) return;
    const width = window.innerWidth, height = window.innerHeight;
    if (!width || !height) return;
    this.mousePoint = headPointerPosition(event.clientX, event.clientY, width, height);
    this.updateMouseTarget(this.mousePoint);
  }

  updateMouseTarget(position) {
    const point = { ...position };
    for (const axis of ['x', 'y']) point[axis] = Math.max(-1, Math.min(1, point[axis] * this.customMouseSensitivity));
    const target = {};
    for (const [input, binding] of this.signalBindings) {
      const settings = this.catalog.signals.get(input);
      this.liveSignals.set(input, pointerSignal(settings, binding.axis, point, binding.reverse));
    }
    for (const [id, binding] of this.mouseMap) {
      const { axis, setting, signal } = binding;
      if (signal) {
        target[id] = this.liveSignals.get(signal);
      } else if (setting) {
        target[id] = pointerSignal([setting], axis, point);
      } else {
        const { min, max, default: rest } = this.catalog.byId.get(id).spec;
        const t = point[axis] * (this.mouseInverted(id, binding) ? -1 : 1);
        target[id] = t >= 0 ? rest + t * (max - rest) : rest + t * (rest - min);
      }
    }
    this.customMouseTarget = target;
    this.requestDraw?.();
  }

  tickCustomMouse(now) {
    if (!this.customMousePending) return false;
    const dt = this.customMouseLastTime === undefined ? 1 / 60 : Math.min(0.1, Math.max(0.001, (now - this.customMouseLastTime) / 1000));
    this.customMouseLastTime = now;
    const prev = this.customMouseParams ?? {};
    const next = {};
    let moved = false;
    for (const [id, target] of Object.entries(this.customMouseTarget)) {
      const entry = this.mouseMap.get(id);
      if (!entry) continue;
      const { spec } = this.catalog.byId.get(id);
      const current = prev[id] ?? this.baseParams[id] ?? spec.default;
      const { setting } = entry;
      let value;
      if (setting) {
        // The same VTube mapper as the preset owns the ranges, clamps and smoothing.
        value = this.mouseMappers.get(setting).map({ [setting.Input]: target }, { dt })[id];
      } else {
        const alpha = this.customMouseSmoothing ? -Math.expm1(-dt / (this.customMouseSmoothing / 240)) : 1;
        value = Math.abs(target - current) < (spec.max - spec.min) * 1e-4 ? target : current + (target - current) * alpha;
      }
      // Signal reversal has already happened before mapping. Body flips are per target.
      if (setting && this.mouseInverted(id, entry.signal ? null : entry)) {
        value = setting.OutputRangeLower + setting.OutputRangeUpper - value;
      }
      value = clampParameter(spec, value);
      next[id] = value;
      if (Math.abs(value - current) > 1e-6) moved = true;
    }
    this.customMouseParams = next;
    if (!moved) {
      this.customMouseTarget = null;
      this.customMouseLastTime = undefined;
      return false;
    }
    this.syncControlValues();
    return true;
  }

  resetPose() {
    if (!this.snapshot) return;
    this.mappedParams = null;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.mousePoint = null;
    this.trialSignals.clear();
    this.liveSignals.clear();
    for (const spec of this.snapshot.parameters.parameters) {
      this.baseParams[spec.id] = spec.default;
    }
    this.manualPoseChanged?.();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  paramDriver(id) {
    if (!this.physics?.activeRuntime) return id;
    const mapped = this.catalog?.byId.get(id)?.driver;
    return mapped && this.isInput(mapped) ? mapped : id;
  }

  headDriver(id) {
    return this.paramDriver(id);
  }

  resetHeadPose() {
    if (!this.snapshot) return;
    const patch = {};
    for (const spec of this.snapshot.parameters.parameters) {
      if (HEAD_ANGLE_PARAM_IDS.includes(spec.id)) patch[spec.id] = spec.default;
    }
    if (Object.keys(patch).length) this.setManualParams(patch, true);
  }

  configureMotions() {
    this.motionTime = undefined;
    this.droppedPlayer = null;
    const { motions, animations, parameters } = this.snapshot ?? {};
    this.motionDefaults = Object.fromEntries((parameters?.parameters ?? []).map(p => [p.id, p.default]));
    this.player = motions?.motions.length ? createMotionPlayer(motions, animations) : null;
    const idle = $('#effect-idle');
    idle.checked = !!motions?.motions.some(ref => ref.role === 'idle');
    idle.parentElement.hidden = !idle.checked;
    $('#rig-triggers').replaceChildren();
    $('#rig-motions').hidden = true;
    for (const ref of motions?.motions ?? []) {
      if (ref.role === 'trigger') this.addTrigger(ref.name || ref.id, this.player, ref.id);
    }
  }

  addTrigger(name, player, id) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.onclick = () => {
      if (!this.animating) this.motionTime = undefined;
      player.trigger(id);
      this.requestDraw();
    };
    $('#rig-triggers').append(button);
    $('#rig-motions').hidden = false;
    return button;
  }

  previewMotion(name, raw) {
    const doc = validateMotion3Document(raw);
    const tracks = doc.Curves.filter(c => c.Target === 'Parameter' && Object.hasOwn(this.motionDefaults, c.Id));
    if (!tracks.length) throw Error('动画与当前模型没有同名参数');
    const ref = { id: 'preview', role: 'trigger', source: 'preview' };
    const preview = { ...doc, Curves: tracks };
    this.droppedPlayer = createMotionPlayer({ version: 1, kind: 'motions', motions: [ref] }, new Map([['preview', preview]]));
    $('#rig-drop-trigger')?.remove();
    const button = this.addTrigger(name, this.droppedPlayer, ref.id);
    button.id = 'rig-drop-trigger';
    button.click();
    return tracks.length;
  }

  get animating() {
    return this.player?.playing || this.droppedPlayer?.playing;
  }

  tickMotions(now) {
    if (!this.animating || !this.active) {
      this.motionTime = undefined;
      return false;
    }
    const dt = Math.min(0.1, Math.max(0, (now - (this.motionTime ?? now)) / 1000));
    this.motionTime = now;
    this.player?.step(dt);
    this.droppedPlayer?.step(dt);
    return true;
  }

  // PhysicsPanel passes this animated pose to runtime.step before rendering.
  effectiveParams() {
    const out = this.inputParams();
    this.player?.apply(out, this.motionDefaults);
    this.droppedPlayer?.apply(out, this.motionDefaults);
    return this.headVisibility?.constrainPose(out) ?? out;
  }

  inputParams() {
    const out = { ...this.baseParams };
    if (this.following && this.mappedParams) {
      for (const [id, value] of Object.entries(this.mappedParams)) {
        if (!Number.isFinite(value)) continue;
        const setting = this.catalog?.byId.get(id)?.mappings.at(-1);
        const spec = this.catalog?.byId.get(id)?.spec;
        const result = setting && this.mouseInverted(id)
          ? setting.OutputRangeLower + setting.OutputRangeUpper - value : value;
        out[id] = spec ? clampParameter(spec, result) : result;
      }
    }
    if (this.customMouseFollow && this.customMouseParams && !this.physics?.inspecting) {
      for (const [id, value] of Object.entries(this.customMouseParams)) {
        if (Number.isFinite(value)) out[id] = value;
      }
    }
    this.physics?.preview?.applyInputs(out);
    return out;
  }

  syncValueRow(ctrl, val) {
    if (ctrl.value === val && ctrl.num.value === formatValue(val)) return false;
    ctrl.value = val;
    if (ctrl.range) {
      ctrl.range.value = String(val);
      const span = ctrl.spec.max - ctrl.spec.min;
      ctrl.range.style.setProperty('--fill', `${span > 0 ? ((ctrl.range.valueAsNumber - ctrl.spec.min) / span) * 100 : 0}%`);
    }
    if (document.activeElement !== ctrl.num) ctrl.num.value = formatValue(val);
    return true;
  }

  syncControlValues() {
    const pose = this.effectiveParams();
    this.body?.sync(pose);
    const active = this.physics?.outputParams(pose) ?? pose;
    for (const [id, ctrl] of this.signalControls) {
      const live = this.following || this.customMouseFollow ? this.liveSignals.get(id) : undefined;
      this.syncValueRow(ctrl, live ?? this.trialSignals.get(id) ?? 0);
    }
    const simulating = !!this.physics?.activeRuntime;
    $('#rig-simulation-note').hidden = !simulating || !['all', 'outputs'].includes(this.paramFilter);
    for (const [id, ctrl] of this.paramControls) {
      const output = this.catalog?.outputs.has(id) ?? false;
      const disabled = (simulating && output) || (this.headVisibility?.locksParameter(id) ?? false);
      if (ctrl.num.disabled !== disabled) {
        if (ctrl.range) ctrl.range.disabled = disabled;
        ctrl.num.disabled = disabled;
        for (const { btn } of ctrl.keyButtons) btn.disabled = disabled;
      }
      const val = active[id] ?? ctrl.spec.default;
      if (!this.syncValueRow(ctrl, val)) continue;
      for (const { btn, key } of ctrl.keyButtons) {
        btn.classList.toggle('active', Math.abs(key - val) <= 1e-4);
      }
    }
    for (const { px, py, handle, readout } of this.linkedPads) {
      const vx = active[px.id] ?? px.default;
      const vy = active[py.id] ?? py.default;
      const tx = px.max > px.min ? ((vx - px.min) / (px.max - px.min)) : 0.5;
      const ty = py.max > py.min ? (1 - (vy - py.min) / (py.max - py.min)) : 0.5;
      const lx = `${tx * 100}%`, ly = `${ty * 100}%`;
      if (handle.style.left !== lx) handle.style.left = lx;
      if (handle.style.top !== ly) handle.style.top = ly;
      const text = `${px.name || px.id}: ${formatValue(vx)} · ${py.name || py.id}: ${formatValue(vy)}`;
      if (readout.textContent !== text) readout.textContent = text;
    }
    const resetBtn = this.resetBtn;
    if (resetBtn) {
      const disabled = !this.hasPose && !this.trialSignals.size;
      if (resetBtn.disabled !== disabled) resetBtn.disabled = disabled;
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
      this.evaluator = createPaintEvaluator({ ...this.snapshot, layers: baseLayers });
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
