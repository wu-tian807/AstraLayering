import { createRigEvaluator, validateDeformerTree, validateFormGroup, validateParameters } from './deformer/index.js';
import { createShadowVisibility } from './deformer/shadow-visibility.js';
import { RigRenderer, createRigBitmap } from './rig-renderer.js';
import { applyBaseLayersToSnapshot, normalizeLayerUuid, rigPaintLayers } from './layer-model.js';
import { constrainHeadPoint, headPointerPosition, headRollInputBlocked } from '../head-motion.js';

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

const HEAD_PARAM_ORDER = [
  'ParamAngleX', 'ParamAngleY', 'ParamAngleZ',
  'ParamHeadInputX', 'ParamHeadInputY', 'ParamHeadInputZ',
];
const BODY_PARAM_ORDER = [
  'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ',
  'ParamBodyPosX', 'ParamBodyPosY', 'ParamBodyDistance',
  'ParamBodyInputX', 'ParamBodyInputY', 'ParamBodyInputZ',
  'ParamBodyPosInputX', 'ParamBodyPosInputY', 'ParamBodyDistanceInput',
  'ParamBreath',
];
const FACE_PARAM_ORDER = [
  'ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile',
  'ParamEyeBallX', 'ParamEyeBallY',
  'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle', 'ParamBrowLForm', 'ParamBrowRForm',
  'ParamMouthOpenY', 'ParamMouthForm', 'ParamTongue',
];
const HEAD_ANGLE_PARAM_IDS = HEAD_PARAM_ORDER;
const HEAD_PARAM_SET = new Set(HEAD_PARAM_ORDER);
const BODY_PARAM_SET = new Set(BODY_PARAM_ORDER);
const FACE_PARAM_IDS = new Set(FACE_PARAM_ORDER);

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

function classifyParam(id, isPhysicsOutput) {
  if (HEAD_PARAM_SET.has(id)) return 'head';
  if (BODY_PARAM_SET.has(id) || id.startsWith('ParamBody')) return 'body';
  if (FACE_PARAM_IDS.has(id)) return 'face';
  if (isPhysicsOutput) return 'physics';
  return 'other';
}

function sortCategorySpecs(category, list) {
  const order = category === 'head' ? HEAD_PARAM_ORDER
    : category === 'body' ? BODY_PARAM_ORDER
    : category === 'face' ? FACE_PARAM_ORDER
    : null;
  if (!order) return list;
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...list].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : 999;
    const rb = rank.has(b.id) ? rank.get(b.id) : 999;
    return ra - rb;
  });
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
    this.mouseMap = new Map();
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.customMouseSmoothing = 15;
    this.customMouseSensitivity = 1;
    this.customMouseCircular = true;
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
    this.vtubeRows = new Map();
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
    $('#rig-pose-reset')?.addEventListener('click', () => this.resetPose(), { signal });
    $('#rig-mouse-preset-nine-axis')?.addEventListener('click', () => this.applyNineAxisMousePreset(), { signal });
    $('#rig-mouse-clear')?.addEventListener('click', () => this.clearMouseMap(), { signal });
    $('#vtube-body-x-flip')?.addEventListener('click', () => this.toggleBodyFlip('X'), { signal });
    $('#vtube-body-z-flip')?.addEventListener('click', () => this.toggleBodyFlip('Z'), { signal });
    $('#rig-mouse-smoothing')?.addEventListener('input', event => {
      const value = event.target.valueAsNumber;
      this.customMouseSmoothing = Number.isFinite(value) ? value : 15;
      for (const entry of this.mouseMap.values()) entry.smoothing = this.customMouseSmoothing;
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
    $('#rig-mouse-circular')?.addEventListener('change', event => {
      this.customMouseCircular = !!event.target.checked;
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
    this.loadError = null;
    this.baseParams = {};
    this.mappedParams = null;
    this.mouseMap.clear();
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.syncMouseMapUI();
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
    this.vtubeRows.clear();
    this.renderer.disposeMeshes();
    this.layers?.setRigLayerStates(null);
    $('#rig-controls').hidden = true;
    const vtubeControls = $('#vtube-controls');
    if (vtubeControls) vtubeControls.hidden = true;
    const vtubeStatus = $('#vtube-status');
    if (vtubeStatus) vtubeStatus.textContent = '打开含 Cubism v3 模型数据的项目后配置面补与鼠标 2DOF 映射';
    const bodyFlipsEl = $('#vtube-body-flips');
    if (bodyFlipsEl) bodyFlipsEl.hidden = true;
    $('#rig-status').textContent = '打开含 Cubism v3 模型数据的项目后预览';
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

  buildSingleParamRow(spec, info) {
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
    label.innerHTML = `<span class="rig-param-name" title="${esc(spec.id)}">${esc(spec.name || spec.id)}</span>${badges.length ? badges.join('') : ''}`;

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
      this.setManualParams({ [spec.id]: range.valueAsNumber }, true);
    });
    range.addEventListener('dblclick', () => {
      this.setManualParams({ [spec.id]: spec.default }, true);
    });
    num.addEventListener('change', () => {
      if (!Number.isFinite(num.valueAsNumber)) return;
      const clamped = Math.max(spec.min, Math.min(spec.max, num.valueAsNumber));
      this.setManualParams({ [spec.id]: clamped }, true);
    });

    head.append(label, num);
    wrap.append(head, range);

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
    this.paramControls.set(spec.id, { spec, range, num, wrap, keyButtons });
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
    title.textContent = `${px.name || px.id} / ${py.name || py.id}`;
    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'rig-link-btn';
    unlink.dataset.pair = pairKey;
    unlink.setAttribute('aria-pressed', 'true');
    unlink.title = '取消链接，恢复为两条独立滑块';
    unlink.textContent = '🔗';
    unlink.addEventListener('click', () => this.toggleLinkedPair(pairKey));
    head.append(title, unlink);

    const nums = document.createElement('div');
    nums.className = 'rig-linked-nums';
    const makeNum = (spec, axisLabel) => {
      const field = document.createElement('label');
      field.className = 'rig-linked-num-field';
      const text = document.createElement('span');
      text.textContent = axisLabel;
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
      nums.append(field);
      this.paramControls.set(spec.id, { spec, range: null, num, wrap: field, keyButtons: [] });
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

    card.append(head, nums, pad, readout);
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
    this.buildControls();
  }

  buildControls() {
    if (!this.snapshot) return;
    const specs = this.snapshot.parameters.parameters;
    const meta = axisMetadata(specs, this.snapshot.parameters.bindings);

    this.paramControls.clear();
    this.linkedPads = [];
    const container = $('#rig-params-list');
    container.replaceChildren();

    const groups = [
      { key: 'head', label: '头部九轴', items: [] },
      { key: 'body', label: '身体九轴', items: [] },
      { key: 'face', label: '五官', items: [] },
      { key: 'physics', label: '物理输出', items: [] },
      { key: 'other', label: '其他', items: [] },
    ];
    const groupMap = new Map(groups.map(g => [g.key, g]));
    for (const spec of specs) {
      const cat = classifyParam(spec.id, this.isPhysicsOutput(spec.id));
      groupMap.get(cat).items.push(spec);
    }

    for (const group of groups) {
      if (!group.items.length) continue;
      group.items = sortCategorySpecs(group.key, group.items);
      const details = document.createElement('details');
      details.className = 'rig-category';
      details.dataset.category = group.key;
      details.open = group.key !== 'physics' || group.items.length <= 6;
      const summary = document.createElement('summary');
      summary.textContent = `${group.label}（${group.items.length}）`;
      details.append(summary);

      const body = document.createElement('div');
      body.className = 'rig-category-body';

      for (let i = 0; i < group.items.length; i++) {
        const spec = group.items[i];
        const nextSpec = group.items[i + 1];
        const pairKey = nextSpec ? `${spec.id}|${nextSpec.id}` : null;

        if (pairKey && this.linkedPairs.has(pairKey)) {
          body.append(this.buildLinkedPairCard(spec, nextSpec));
          i++;
          continue;
        }

        body.append(this.buildSingleParamRow(spec, meta.get(spec.id)));

        if (nextSpec) {
          const nextNextSpec = group.items[i + 2];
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

    this.buildVTubePanel();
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

  isPhysicsOutput(id) {
    return this.physics?.outputs?.has(id) ?? false;
  }

  buildVTubePanel() {
    const list = $('#vtube-params-list');
    const controls = $('#vtube-controls');
    const status = $('#vtube-status');
    const filterNote = $('#vtube-filter-note');
    if (!list) return;
    this.vtubeRows.clear();
    list.replaceChildren();
    if (!this.snapshot) {
      if (controls) controls.hidden = true;
      return;
    }
    if (controls) controls.hidden = false;
    const settings = (this.vtubeDoc ?? this.snapshot.vtube)?.ParameterSettings ?? [];
    const byOutput = new Map();
    for (const s of settings) {
      const arr = byOutput.get(s.OutputLive2D) ?? [];
      arr.push(s);
      byOutput.set(s.OutputLive2D, arr);
    }
    let excludedCount = 0;
    const configurable = [];
    for (const spec of this.snapshot.parameters.parameters) {
      if (this.isPhysicsOutput(spec.id)) {
        excludedCount++;
        this.mouseMap.delete(spec.id);
        continue;
      }
      configurable.push(spec);
    }
    for (const id of [...this.mouseMap.keys()]) {
      if (!this.paramControls.has(id) || this.isPhysicsOutput(id)) this.mouseMap.delete(id);
    }
    if (this.mouseMap.size === 0) {
      this.customMouseFollow = false;
      this.customMouseParams = null;
      this.customMouseTarget = null;
    }
    if (status) {
      status.textContent = settings.length
        ? `已加载 vtube.json（${settings.length} 条面补映射） · 可配置输入 ${configurable.length} 项`
        : `当前步骤尚未写入 vtube.json · 可配置输入 ${configurable.length} 项`;
    }
    if (filterNote) {
      filterNote.textContent = excludedCount > 0
        ? `已自动过滤 ${excludedCount} 个 physics.json 物理输出参数，仅保留外部可控输入。`
        : '所有参数均可作为外部输入配置。';
    }
    for (const spec of configurable) {
      const row = document.createElement('div');
      row.className = 'vtube-param-row';
      row.dataset.vtubeParam = spec.id;

      const top = document.createElement('div');
      top.className = 'vtube-param-top';
      const name = document.createElement('span');
      name.className = 'vtube-param-name';
      name.title = spec.id;
      const isPhysIn = this.physics?.preview?.rows.has(spec.id) ?? false;
      name.innerHTML = `${esc(spec.name || spec.id)}${isPhysIn ? ' <span class="param-chip">物理输入</span>' : ''}`;

      const pills = document.createElement('div');
      pills.className = 'rig-mouse-pills';
      const mouseButtons = {};
      for (const axis of ['x', 'y']) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'rig-mouse-pill';
        pill.dataset.mouseAxis = axis;
        pill.dataset.mouseParam = spec.id;
        pill.setAttribute('aria-pressed', 'false');
        pill.textContent = axis.toUpperCase();
        pill.title = `勾选映射到鼠标 ${axis.toUpperCase()}（再次点击反转，第三次取消）`;
        pill.addEventListener('click', () => this.toggleMouseAxis(spec.id, axis));
        mouseButtons[axis] = pill;
        pills.append(pill);
      }

      const val = document.createElement('span');
      val.className = 'vtube-param-val';
      val.textContent = formatValue(this.baseParams[spec.id] ?? spec.default);
      top.append(name, pills, val);
      row.append(top);

      const mapped = byOutput.get(spec.id);
      if (mapped?.length) {
        const meta = document.createElement('div');
        meta.className = 'vtube-param-meta';
        meta.textContent = mapped.map(m =>
          `${m.Input} [${formatValue(m.InputRangeLower)}, ${formatValue(m.InputRangeUpper)}] → [${formatValue(m.OutputRangeLower)}, ${formatValue(m.OutputRangeUpper)}] · Smooth ${m.Smoothing ?? 0}`
        ).join('；');
        row.append(meta);
      }

      list.append(row);
      this.vtubeRows.set(spec.id, { spec, row, val, mouseButtons });
    }
    this.syncMouseMapUI();
  }

  bodyParamId(axis) {
    const candidates = [`ParamBodyInput${axis}`, `ParamBodyAngle${axis}`];
    for (const id of candidates) {
      if (this.vtubeRows.has(id)) return id;
    }
    for (const id of candidates) {
      if (this.paramControls.has(id) && !this.isPhysicsOutput(id)) return id;
    }
    return null;
  }

  bodyBaseInverted(axis) {
    const id = this.bodyParamId(axis);
    if (!id) return false;
    const settings = (this.vtubeDoc ?? this.snapshot?.vtube)?.ParameterSettings ?? [];
    const match = settings.find(s => s.OutputLive2D === id);
    return match ? match.OutputRangeLower > match.OutputRangeUpper : false;
  }

  isBodyInverted(axis) {
    const id = this.bodyParamId(axis);
    if (id && this.mouseMap.has(id)) return this.mouseMap.get(id).sign === -1;
    return this.bodyBaseInverted(axis) !== this.bodyFlips.has(axis);
  }

  toggleBodyFlip(axis) {
    if (!this.snapshot) return;
    const id = this.bodyParamId(axis);
    if (!id) return;
    const baseInv = this.bodyBaseInverted(axis);
    if (this.mouseMap.has(id)) {
      const entry = this.mouseMap.get(id);
      const nextSign = entry.sign === -1 ? 1 : -1;
      this.mouseMap.set(id, { ...entry, sign: nextSign });
      const nextInv = nextSign === -1;
      if (nextInv !== baseInv) this.bodyFlips.add(axis);
      else this.bodyFlips.delete(axis);
    } else if (this.bodyFlips.has(axis)) {
      this.bodyFlips.delete(axis);
    } else {
      this.bodyFlips.add(axis);
    }
    this.syncMouseMapUI();
    this.syncControlValues();
    this.requestDraw?.();
  }

  syncBodyFlipUI() {
    const bar = $('#vtube-body-flips');
    const idX = this.bodyParamId('X');
    const idZ = this.bodyParamId('Z');
    if (bar) bar.hidden = !(idX || idZ);
    const btnX = $('#vtube-body-x-flip');
    if (btnX) {
      btnX.hidden = !idX;
      const inv = this.isBodyInverted('X');
      btnX.setAttribute('aria-pressed', String(inv));
      btnX.textContent = inv ? '身体 X 反绑' : '身体 X 正绑';
    }
    const btnZ = $('#vtube-body-z-flip');
    if (btnZ) {
      btnZ.hidden = !idZ;
      const inv = this.isBodyInverted('Z');
      btnZ.setAttribute('aria-pressed', String(inv));
      btnZ.textContent = inv ? '身体 Z 反绑' : '身体 Z 正绑';
    }
  }

  nineAxisPresetEntries() {
    const entries = new Map();
    if (!this.snapshot) return entries;
    const xInputs = new Set(['FaceAngleX', 'MousePositionX', 'EyeLeftX', 'EyeRightX', 'Horizontal']);
    const yInputs = new Set(['FaceAngleY', 'MousePositionY', 'EyeLeftY', 'EyeRightY', 'Vertical']);
    const settings = (this.vtubeDoc ?? this.snapshot.vtube)?.ParameterSettings ?? [];
    for (const s of settings) {
      if (!this.paramControls.has(s.OutputLive2D) || this.isPhysicsOutput(s.OutputLive2D)) continue;
      const axis = xInputs.has(s.Input) ? 'x' : yInputs.has(s.Input) ? 'y' : null;
      if (!axis) continue;
      let sign = s.OutputRangeLower > s.OutputRangeUpper ? -1 : 1;
      if ((s.OutputLive2D === 'ParamBodyInputX' || s.OutputLive2D === 'ParamBodyAngleX') && this.bodyFlips.has('X')) sign = -sign;
      if ((s.OutputLive2D === 'ParamBodyInputZ' || s.OutputLive2D === 'ParamBodyAngleZ') && this.bodyFlips.has('Z')) sign = -sign;
      entries.set(s.OutputLive2D, { axis, sign, smoothing: s.Smoothing ?? 15 });
    }
    if (entries.size === 0) {
      for (const id of ['ParamAngleX', 'ParamBodyInputX', 'ParamBodyAngleX', 'ParamEyeBallX']) {
        if (this.paramControls.has(id) && !this.isPhysicsOutput(id)) {
          const sign = (id === 'ParamBodyInputX' || id === 'ParamBodyAngleX') && this.bodyFlips.has('X') ? -1 : 1;
          entries.set(id, { axis: 'x', sign, smoothing: 15 });
        }
      }
      for (const id of ['ParamAngleY', 'ParamBodyInputY', 'ParamBodyAngleY', 'ParamEyeBallY']) {
        if (this.paramControls.has(id) && !this.isPhysicsOutput(id)) entries.set(id, { axis: 'y', sign: 1, smoothing: 15 });
      }
    }
    return entries;
  }

  defaultSmoothingFor(id) {
    const settings = (this.vtubeDoc ?? this.snapshot?.vtube)?.ParameterSettings ?? [];
    return settings.find(s => s.OutputLive2D === id)?.Smoothing ?? this.customMouseSmoothing;
  }

  toggleMouseAxis(id, axis) {
    if (this.following && !this.customMouseFollow) {
      this.mouseMap = this.nineAxisPresetEntries();
      this.customMouseFollow = true;
      this.onCustomMouseFollow?.('custom');
    }
    const current = this.mouseMap.get(id);
    if (!current || current.axis !== axis) {
      this.mouseMap.set(id, { axis, sign: 1, smoothing: this.defaultSmoothingFor(id) });
    } else if (current.sign === 1) {
      this.mouseMap.set(id, { axis, sign: -1, smoothing: current.smoothing ?? this.defaultSmoothingFor(id) });
    } else {
      this.mouseMap.delete(id);
    }
    if (this.mouseMap.size === 0) {
      this.customMouseFollow = false;
      this.customMouseParams = null;
      this.customMouseTarget = null;
      this.customMouseLastTime = undefined;
    } else {
      if (this.customMouseParams && !this.mouseMap.has(id)) delete this.customMouseParams[id];
      if (this.customMouseTarget && !this.mouseMap.has(id)) delete this.customMouseTarget[id];
    }
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  applyNineAxisMousePreset() {
    if (!this.snapshot) return;
    if (this.vtubeDoc?.ParameterSettings?.length && this.onCustomMouseFollow) {
      this.mouseMap.clear();
      this.customMouseFollow = false;
      this.customMouseParams = null;
      this.customMouseTarget = null;
      this.customMouseLastTime = undefined;
      this.onCustomMouseFollow('nine-axis');
      this.syncMouseMapUI();
      this.syncControlValues();
      this.toolbarChanged?.();
      this.requestDraw?.();
      return;
    }
    this.mouseMap = this.nineAxisPresetEntries();
    if (this.mouseMap.size > 0) {
      this.customMouseFollow = true;
      this.customMouseParams = null;
      this.customMouseTarget = null;
      this.customMouseLastTime = undefined;
      this.onCustomMouseFollow?.('custom');
    }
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
    this.mouseMap.clear();
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  syncMouseMapUI() {
    const displayedMap = this.following && !this.customMouseFollow ? this.nineAxisPresetEntries() : this.mouseMap;
    let xCount = 0, yCount = 0;
    for (const entry of displayedMap.values()) {
      if (entry.axis === 'x') xCount++;
      else if (entry.axis === 'y') yCount++;
    }
    for (const [id, vrow] of this.vtubeRows) {
      const entry = displayedMap.get(id);
      for (const axis of ['x', 'y']) {
        const pill = vrow.mouseButtons?.[axis];
        if (!pill) continue;
        const active = entry?.axis === axis;
        pill.setAttribute('aria-pressed', String(active));
        pill.dataset.sign = active ? String(entry.sign) : '1';
        pill.textContent = active && entry.sign === -1 ? '-' + axis.toUpperCase() : axis.toUpperCase();
      }
    }
    this.syncBodyFlipUI();
    const preset = $('#rig-mouse-preset-nine-axis');
    if (preset) preset.disabled = !this.snapshot;
    const clear = $('#rig-mouse-clear');
    if (clear) clear.disabled = displayedMap.size === 0;
    const summary = $('#rig-mouse-summary');
    if (summary) {
      summary.textContent = this.following
        ? `当前由「九轴预设」驱动（鼠标 X: ${xCount} 项 · 鼠标 Y: ${yCount} 项）；点任意 X/Y 可直接转为自定义微调。`
        : this.mouseMap.size === 0
          ? '勾左栏「鼠标 2DOF 随动」开启追踪：未自定义勾选时默认使用九轴预设，勾选下方 X / Y 后使用自定义设置。'
          : `已自定义映射 鼠标 X: ${xCount} 项 · 鼠标 Y: ${yCount} 项${this.customMouseFollow ? '（鼠标 2DOF 随动实时驱动中）' : '（勾左栏「鼠标 2DOF 随动」开启追踪）'}`;
    }
  }

  get customMousePending() {
    return !!(this.customMouseFollow && this.customMouseTarget && !this.physics?.inspecting);
  }

  handleCustomMouseMove(event) {
    if (!this.customMouseFollow || !this.snapshot || !this.mouseMap.size) return;
    if (this.physics?.inspecting) return;
    if (event.pointerType === 'touch' || event.buttons || headRollInputBlocked(event.target)) return;
    const width = window.innerWidth, height = window.innerHeight;
    if (!width || !height) return;
    const raw = headPointerPosition(event.clientX, event.clientY, width, height);
    const point = this.customMouseCircular ? constrainHeadPoint(raw) : raw;
    const sens = this.customMouseSensitivity;
    const target = {};
    for (const [id, { axis, sign }] of this.mouseMap) {
      const ctrl = this.paramControls.get(id);
      if (!ctrl) continue;
      const { min, max, default: rest } = ctrl.spec;
      const t = Math.max(-1, Math.min(1, (axis === 'x' ? point.x : point.y) * sens * sign));
      target[id] = t >= 0 ? rest + t * (max - rest) : rest + t * (rest - min);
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
      const ctrl = this.paramControls.get(id);
      const entry = this.mouseMap.get(id);
      if (!ctrl || !entry) continue;
      const current = prev[id] ?? this.baseParams[id] ?? ctrl.spec.default;
      const smoothing = entry.smoothing ?? 15;
      const alpha = smoothing > 0 ? 1 - Math.exp(-dt / (smoothing / 240)) : 1;
      const value = Math.abs(target - current) < (ctrl.spec.max - ctrl.spec.min) * 1e-4 ? target : current + (target - current) * alpha;
      next[id] = value;
      if (value !== current) moved = true;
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
    const mapped = id.startsWith('ParamAngle') ? id.replace('ParamAngle', 'ParamHeadInput')
      : id.startsWith('ParamBodyAngle') ? id.replace('ParamBodyAngle', 'ParamBodyInput')
      : id.startsWith('ParamBodyPos') ? id.replace('ParamBodyPos', 'ParamBodyPosInput')
      : id === 'ParamBodyDistance' ? 'ParamBodyDistanceInput'
      : id;
    return this.paramControls.has(mapped) ? mapped : id;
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

  setExpressionParams(patch) {
    this.expressionParams = patch;
    this.syncControlValues();
    this.requestDraw?.();
  }

  effectiveParams() {
    const out = { ...this.baseParams };
    if (this.following && this.mappedParams) {
      for (const [id, value] of Object.entries(this.mappedParams)) {
        if (!Number.isFinite(value)) continue;
        const flipX = this.bodyFlips.has('X') && (id === 'ParamBodyInputX' || id === 'ParamBodyAngleX');
        const flipZ = this.bodyFlips.has('Z') && (id === 'ParamBodyInputZ' || id === 'ParamBodyAngleZ');
        if (flipX || flipZ) {
          const spec = this.paramControls.get(id)?.spec;
          const rest = spec?.default ?? 0;
          const flipped = rest - (value - rest);
          out[id] = spec ? Math.max(spec.min, Math.min(spec.max, flipped)) : flipped;
        } else {
          out[id] = value;
        }
      }
    }
    if (this.customMouseFollow && this.customMouseParams && !this.physics?.inspecting) {
      for (const [id, value] of Object.entries(this.customMouseParams)) {
        if (Number.isFinite(value)) out[id] = value;
      }
    }
    this.physics?.preview?.apply(out);
    Object.assign(out, this.expressionParams);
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
      if (ctrl.num.disabled !== disabled) {
        if (ctrl.range) ctrl.range.disabled = disabled;
        ctrl.num.disabled = disabled;
        for (const { btn } of ctrl.keyButtons) btn.disabled = disabled;
      }
      const val = active[id] ?? ctrl.spec.default;
      if (ctrl.value === val && ctrl.num.value === formatValue(val)) continue;
      ctrl.value = val;
      if (ctrl.range) {
        ctrl.range.value = String(val);
        const span = ctrl.spec.max - ctrl.spec.min;
        ctrl.range.style.setProperty('--fill', `${span > 0 ? ((val - ctrl.spec.min) / span) * 100 : 0}%`);
      }
      const vrow = this.vtubeRows.get(id);
      if (vrow) vrow.val.textContent = formatValue(val);
      if (document.activeElement !== ctrl.num) ctrl.num.value = formatValue(val);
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
      const disabled = !this.hasPose;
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
