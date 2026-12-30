import { t, tHtml, parameterName, parameterHint, setText } from '../i18n.js';
import { buildParameterCatalog, clampParameter, POSE_AXES } from '../parameter-catalog.js';
import {
  DEFAULT_MOUSE_SMOOTHING, activeParameterRange, controllable, directMouseTarget, isTrackingPointer, mouseDeltaSeconds,
  nineAxisPresetEntries, pointerSignal, smoothMouseValue,
} from './nine-axis-follow.js';
import { reversedMapping, vtuberEditor } from './vtuber-panel.js';
import { partIdForLayer, applyMotionAppearance, standardParameterGroups, createExpressionPlayer, createMotionPlayer, validateExpression3Document, validateMotion3Document, createVTubeMapper, evaluateVTubeMapping, createPositionMovementMapper, applyPositionMovementRect, createPaintEvaluator, validateDeformerTree, validateFormGroup, validateParameters } from './deformer/index.js';
import { previewFraming } from './deformer/preview-frame.js';
import { createShadowVisibility } from './deformer/shadow-visibility.js';
import { Moc3Compare } from './moc3-compare.js';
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

const keyPosition = (spec, value) => spec.min === spec.max ? 50 : 100 * (value - spec.min) / (spec.max - spec.min);

function defaultStar() {
  const marker = document.createElement('span');
  marker.className = 'rig-default-star';
  marker.textContent = '★';
  marker.setAttribute('role', 'img');
  return marker;
}

function axisMetadata(entry) {
  const { spec, bindings, keys } = entry;
  const modes = new Set(), outOfRange = new Set();
  for (const b of bindings) {
    const axis = b.axes.find(a => a.parameterId === spec.id);
    modes.add(axis.interpolation ?? 'linear');
    if (axis.keys[0] > spec.min || axis.keys.at(-1) < spec.max) outOfRange.add(axis.outOfRange ?? 'disable');
  }
  return { modes, outOfRange, keys };
}

const HEAD_ANGLE_PARAM_IDS = Object.values(POSE_AXES.head).map(axis => axis.id);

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

function parameterBadges(entry, output) {
  const badges = [];
  if (entry.spec.id === 'ParamBreath') badges.push(`<span class="param-chip">${tHtml('catalog.breath')}</span>`);
  if (entry.role) badges.push(`<span class="param-chip">${tHtml('catalog.' + entry.role, { defaultValue: entry.role })}</span>`);
  if (entry.mappings.length) badges.push('<span class="param-chip chip-vtube"></span>');
  if (entry.physicsInput) badges.push(`<span class="param-chip chip-input">${tHtml('rigPanel.physicsInput')}</span>`);
  if (entry.reason) {
    badges.push(`<span class="param-chip">${tHtml(output ? 'catalog.outputs' : 'catalog.locked')}</span>`);
  }
  return badges;
}

function mappingText(m) {
  return t('rigPanel.mapping', {
    inputLow: formatValue(m.InputRangeLower), inputHigh: formatValue(m.InputRangeUpper),
    outputLow: formatValue(m.OutputRangeLower), outputHigh: formatValue(m.OutputRangeUpper),
    smoothing: m.Smoothing ?? 0,
  });
}

/**
 * Unified read-only Cubism Core Rig panel for Studio.
 * All pose panels share one evaluator and WebGL2 renderer.
 */
export class RigPanel {
  constructor({ stage, layers, headVisibility, toolbarChanged, requestDraw, onMotionsChanged, configureCore }) {
    this.stage = stage;
    this.layers = layers;
    this.headVisibility = headVisibility;
    this.toolbarChanged = toolbarChanged;
    this.requestDraw = requestDraw;
    this.configureCore = configureCore;
    this.onMotionsChanged = onMotionsChanged ?? null;

    this.renderer = new RigRenderer(stage.canvas, stage.renderer);
    this.epoch = 0;
    this.docId = null;
    this.project = null;
    this.stepDir = null;
    this.version = null;
    this.snapshot = null;
    this.expressionMode = 'stack';
    this.configureMotions();
    this.configureExpressions();
    this.catalog = null;
    this.setVTubeSource(null);
    this.loadError = null;
    this.physics = null;

    this.active = false;
    this.inspecting = false;
    this.showWireframe = false;
    this.selectedDeformer = null;

    // One editable default pose. Live inputs only change the evaluated frame.
    this.initialParams = {};
    this.baseParams = {};
    this.paramBindings = new Map();
    this.signalBindings = new Map();
    this.mouseMap = new Map();
    this.customMouseFollow = false;
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.customMouseSmoothing = DEFAULT_MOUSE_SMOOTHING;
    this.customMouseSensitivity = 1;
    this.lastFrame = null;
    this.lastEvalEvaluator = null;
    this.lastEvalHidden = false;
    this.lastEvalParams = null;
    this.lastLayerSignature = '';
    this.lastExpressionActiveSig = '';
    this.evaluator = null;
    this.framing = null;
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
    this.uiAbort = new AbortController();
    this.compare = new Moc3Compare(this, this.uiAbort.signal);

    this.bindUI();
  }

  get doc() { return this.snapshot; }
  get view() { return this.snapshot ? this.renderer : null; }
  get hasBasePose() {
    if (!this.snapshot) return false;
    return this.snapshot.parameters.parameters.some(
      p => Math.abs((this.baseParams[p.id] ?? p.default) - p.default) > 1e-4,
    );
  }

  get hasPose() {
    if (!this.snapshot) return false;
    const active = this.effectiveParams();
    return this.snapshot.parameters.parameters.some(p => Math.abs((active[p.id] ?? p.default) - p.default) > 1e-4);
  }

  headControlIds() {
    const ids = new Set(HEAD_ANGLE_PARAM_IDS);
    for (const id of HEAD_ANGLE_PARAM_IDS) {
      const driver = this.catalog?.byId.get(id)?.driver;
      if (driver) ids.add(driver);
    }
    return ids;
  }

  get hasHeadPose() {
    if (!this.snapshot || !this.xyPair) return false;
    const active = this.effectiveParams();
    const headIds = this.headControlIds();
    return this.snapshot.parameters.parameters.some(
      p => headIds.has(p.id) && Math.abs((active[p.id] ?? p.default) - p.default) > 1e-4,
    );
  }

  bindUI() {
    const { signal } = this.uiAbort;
    $('#rig-pose-reset').addEventListener('click', () => this.resetPose(), { signal });
    $('#expressions-reset')?.addEventListener('click', () => this.clearExpressions(), { signal });
    for (const btn of document.querySelectorAll('#expressions-mode [data-expression-mode]')) {
      btn.addEventListener('click', () => this.setExpressionMode(btn.dataset.expressionMode), { signal });
    }
    $('#vtube-restore').addEventListener('click', () => this.restoreVTube(), { signal });
    $('#rig-mouse-preset-nine-axis')?.addEventListener('click', () => this.applyNineAxisMousePreset(), { signal });
    $('#rig-mouse-clear')?.addEventListener('click', () => this.clearMouseMap(), { signal });
    $('#rig-mouse-smoothing')?.addEventListener('input', event => {
      const value = event.target.valueAsNumber;
      this.customMouseSmoothing = Number.isFinite(value) ? value : DEFAULT_MOUSE_SMOOTHING;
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
    this.compare.close();
    $('#moc3-open').hidden = true;
    this.body?.configure(null);
    this.epoch++;
    this.controller?.abort();
    this.controller = null;
    this.docId = null;
    this.project = null;
    this.stepDir = null;
    this.version = null;
    this.snapshot = null;
    this.expressionMode = 'stack';
    this.configureMotions();
    this.configureExpressions();
    this.catalog = null;
    this.setVTubeSource(null);
    this.loadError = null;
    this.initialParams = {};
    this.baseParams = {};
    this.paramBindings.clear();
    this.signalBindings.clear();
    this.mouseMap.clear();
    this.mouseMappers = new Map();
    this.pauseMouseFollow();
    this.lastFrame = null;
    this.lastEvalEvaluator = null;
    this.lastEvalHidden = false;
    this.lastEvalParams = null;
    this.lastLayerSignature = '';
    this.lastExpressionActiveSig = '';
    this.evaluator = null;
    this.framing = null;
    this.evaluatorLayerKey = '';
    this.evaluatorLayers = null;
    this.evaluatorDirty = true;
    this.evaluatorSourceLayers = null;
    this.evaluatorHiddenByEffect = null;
    this.baseByUuid = null;
    this.linkedPads = [];
    this.selectedDeformer = null;
    this.paramControls.clear();
    this.paramFilter = 'inputs';
    this.groupOpen.clear();
    this.signalControls.clear();
    $('#rig-signals').hidden = true;
    $('#rig-signals').open = false;
    $('#rig-signals .rig-category-body').replaceChildren();
    this.syncMouseMapUI();
    $('#vtube-controls').replaceChildren();
    setText($('#vtube-status'), 'rigControls.noVtube');
    $('#vtube-status').hidden = false;
    $('#vtube-restore').disabled = true;
    this.renderer.disposeMeshes();
    this.layers?.setRigLayerStates(null);
    $('#rig-controls').hidden = true;
    setText($('#rig-status'), 'rigControls.rigEmpty');
    setText($('#rig-meta'), null, '');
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
        this.loadError = Error(entry.error || t('rigPanel.invalid'));
        setText($('#rig-status'), null, this.loadError.message);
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
    setText($('#rig-status'), 'rigPanel.loading');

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
      if (!response.ok) throw Object.assign(Error(data.error || t('rigPanel.snapshotFailed')), { status: response.status });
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
        if (!res.ok) throw Error(t('rigPanel.textureFailed') + uuid);
        const bitmap = trackBitmap(await createRigBitmap(await res.blob()));
        return [normalizeLayerUuid(uuid), bitmap];
      }));
      if (epoch !== this.epoch) return false;

      // Physics and VTube mappings arrive separately from the model snapshot.
      const snapshot = {
        canvas: data.canvas,
        layers: data.layers,
        deformers,
        parameters,
        forms,
        vtube: data.vtube,
        motions: data.motions,
        animations: new Map(Object.entries(data.animations ?? {})),
        expressions: data.expressions,
        expressionDocs: new Map(Object.entries(data.expressionDocs ?? {})),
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

      const preserve = this.docId === docId && this.stepDir === entry.stepDir;
      const initial = Object.fromEntries(parameters.parameters.map(p => [p.id, p.default]));
      const defaults = { ...initial };
      if (preserve) for (const spec of parameters.parameters) {
        const prev = this.baseParams[spec.id];
        if (Number.isFinite(prev) && prev !== this.initialParams[spec.id]) defaults[spec.id] = clampParameter(spec, prev);
      }
      this.initialParams = initial;
      this.baseParams = defaults;
      this.docId = docId;
      this.body?.configure(parameters, data.vtube);
      this.project = project;
      this.stepDir = entry.stepDir;
      this.version = data.version;
      this.compare.close();
      this.snapshot = snapshot;
      $('#moc3-open').hidden = !this.active;
      this.configureMotions();
      this.configureExpressions();
      this.wantMaskGeometry = Object.values(deformers.layerOverrides ?? {}).some(o => o.clip)
        || snapshot.layers.some(layer => layer.nodeType === 'transparencymask');
      this.renderer.setTextures(snapshot.canvas, new Map(decoded), snapshot.layers);
      handedOff = true;

      this.setVTubeSource(null);
      this.buildControls(buildParameterCatalog(snapshot));
      this.buildDeformerTree();
      $('#rig-controls').hidden = false;
      setText($('#rig-status'), 'rigPanel.readOnly', { stepDir: entry.stepDir });
      setText($('#rig-meta'), 'rigPanel.meta', { parameters: parameters.parameters.length, deformers: deformers.deformers.length, layers: snapshot.layers.filter(l => l.nodeType === 'paintlayer').length });
      this.syncExpressionUI();
      this.toolbarChanged?.();
      this.requestDraw?.();
      return true;
    } catch (error) {
      if (controller.signal.aborted || epoch !== this.epoch) return false;
      this.loadError = error;
      setText($('#rig-status'), null, error.message);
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
    const label = wrap.querySelector('.rig-param-name, span');
    const description = parameterHint(spec);
    if (label && description) label.title = spec.id + ' · ' + description;
    const badges = parameterBadges(entry, this.catalog.outputs.has(spec.id));
    if (entry.group === 'face') badges.push(`<span class="param-chip chip-face" title="${tHtml('rigPanel.faceHint')}">${tHtml('catalog.face')}</span>`);
    if (info?.modes.has('step')) badges.push(`<span class="param-chip chip-step" title="${tHtml('rigPanel.stepHint')}">${tHtml('rigPanel.step')}</span>`);
    if (info?.modes.has('linear') && info?.modes.has('step')) badges.push(`<span class="param-chip">${tHtml('catalog.mixed')}</span>`);
    if (info?.outOfRange.has('disable')) badges.push(`<span class="param-chip chip-oor" title="${tHtml('rigPanel.hideHint')}">${tHtml('rigPanel.hide')}</span>`);
    if (spec.repeat) badges.push(`<span class="param-chip" title="${tHtml('rigPanel.repeatHint')}">${tHtml('rigPanel.repeat')}</span>`);

    const tools = document.createElement('div');
    tools.className = 'rig-param-tools';
    tools.innerHTML = badges.join('') + '<span class="param-chip chip-exp" hidden></span>';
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
      pill.title = t('rigPanel.bindHint', { id, total: axis.toUpperCase() });
      pill.setAttribute('aria-label', t('rigPanel.bind', { id, total: axis.toUpperCase() }));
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
    label.innerHTML = `<span class="rig-param-name" title="${esc(spec.id)}">${esc(parameterName(spec))}</span>`;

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
    if (!spec.repeat) {
      num.min = String(spec.min);
      num.max = String(spec.max);
    }
    num.step = 'any';
    num.value = formatValue(initial);
    num.setAttribute('aria-label', t('rigPanel.value', { value: parameterName(spec) }));

    range.addEventListener('input', () => onChange(range.valueAsNumber));
    range.addEventListener('dblclick', () => onChange(spec.default));
    num.addEventListener('change', () => {
      if (!Number.isFinite(num.valueAsNumber)) {
        num.value = formatValue(range.valueAsNumber);
        return;
      }
      onChange(clampParameter(spec, num.valueAsNumber));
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
    box.querySelector('summary').textContent = t('rigPanel.signals', { size: signals.size });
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
    const settings = this.catalog.signals.get(id) ?? [];
    if (!settings.length) return { id, min: -10, max: 10, default: 0 };
    const endpoints = settings.flatMap(s => [s.InputRangeLower, s.InputRangeUpper]);
    return { id, min: Math.min(0, ...endpoints), max: Math.max(0, ...endpoints), default: 0 };
  }

  syncTrialHostTransform() {
    if (!this.positionMapper?.active || !this.trialSignals.size) {
      this.hostTransform = { x: 0, y: 0, scale: 1 };
      return;
    }
    this.positionMapper.reset();
    this.hostTransform = this.positionMapper.map(Object.fromEntries(this.trialSignals));
  }

  previewSignal(id, value) {
    const { min, max } = this.signalControls.get(id).spec;
    value = Math.max(min, Math.min(max, value));
    this.liveSignals.delete(id);
    this.trialSignals.set(id, value);
    this.syncTrialHostTransform();
    const settings = this.catalog.signals.get(id).filter(s => !this.customMouseFollow || !this.paramBindings.has(s.OutputLive2D));
    const pose = settings.length ? evaluateVTubeMapping({ ParameterSettings: settings }, { [id]: value }) : {};
    this.setManualParams(pose);
  }

  selectKey(patch) {
    if (Object.keys(patch).some(id => this.headVisibility?.locksParameter(id)
        || (this.physics?.activeRuntime && this.catalog.outputs.has(id)))) return;
    // Like a slider drag, override only these axes until the next pointer move.
    this.setManualParams(patch);
  }

  buildSingleParamRow(spec, info) {
    const { wrap, range, num } = this.buildValueRow(spec, 'param', value => this.setManualParams({ [spec.id]: value }));
    const mouseButtons = this.buildParameterTools(spec, wrap, info);
    wrap.append(range);

    const keyButtons = [];
    const target = this.catalog.views.all.groups.flatMap(g => g.items)
      .find(item => item.driver === spec.id && item.keys.size && this.catalog.outputs.has(item.spec.id));
    if (target) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'rig-key-target';
      link.textContent = t('rigPanel.view') + parameterName(target.spec) + ' · ' + target.keys.size + t('rigPanel.keys');
      link.title = t('rigPanel.outputHint');
      link.addEventListener('click', () => {
        this.groupOpen.set(target.group, true);
        this.paramFilter = 'outputs';
        this.renderParameters();
        const row = this.paramControls.get(target.spec.id)?.num.closest('[data-param-id]');
        if (row) {
          row.closest('details').open = true;
          row.scrollIntoView({ block: 'nearest' });
        }
      });
      wrap.append(link);
    }
    const keys = [...info.keys.keys()].sort((a, b) => a - b);
    const ticks = document.createElement('div');
    ticks.className = 'rig-key-ticks';
    for (const k of keys) {
      const marker = document.createElement('span');
      marker.className = 'rig-key-tick';
      marker.style.left = keyPosition(spec, k) + '%';
      marker.title = k + ' · ' + info.keys.get(k).join(t('common.separator'));
      ticks.append(marker);
    }
    const star = defaultStar();
    ticks.append(star);
    wrap.append(ticks);
    if (keys.length) {
      const keyBar = document.createElement('div');
      keyBar.className = 'nine-keys';
      const inner = document.createElement('div');
      for (const k of keys) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = String(k);
        btn.title = info.keys.get(k).join(t('common.separator'));
        btn.dataset.key = String(k);
        btn.addEventListener('click', () => this.selectKey({ [spec.id]: k }));
        keyButtons.push({ btn, key: k });
        inner.append(btn);
      }
      keyBar.append(inner);
      wrap.append(keyBar);
    }
    const expBadge = wrap.querySelector('.chip-exp');
    this.paramControls.set(spec.id, { spec, range, num, keyButtons, mouseButtons, expBadge, star });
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
    title.textContent = t('rigPanel.matrix');
    const unlink = document.createElement('button');
    unlink.type = 'button';
    unlink.className = 'rig-link-btn';
    unlink.dataset.pair = pairKey;
    unlink.setAttribute('aria-pressed', 'true');
    unlink.title = t('rigPanel.unlink');
    unlink.textContent = '🔗';
    unlink.addEventListener('click', () => this.toggleLinkedPair(pairKey));
    head.append(title, unlink);
    card.append(head);
    const makeNum = (spec, axisLabel) => {
      const field = document.createElement('div');
      field.dataset.paramId = spec.id;
      field.className = 'body-axis rig-linked-num-field';
      const text = document.createElement('span');
      text.textContent = `${axisLabel} · ${parameterName(spec)}`;
      text.title = spec.id;
      const num = document.createElement('input');
      num.type = 'number';
      num.className = 'axis-value-input';
      if (!spec.repeat) {
        num.min = String(spec.min);
        num.max = String(spec.max);
      }
      num.step = 'any';
      num.value = formatValue(this.baseParams[spec.id] ?? spec.default);
      num.setAttribute('aria-label', t('rigPanel.value', { value: parameterName(spec) }));
      num.addEventListener('change', () => {
        if (!Number.isFinite(num.valueAsNumber)) return;
        const normalized = clampParameter(spec, num.valueAsNumber);
        this.setManualParams({ [this.paramDriver(spec.id)]: normalized });
      });
      field.append(text, num);
      const mouseButtons = this.buildParameterTools(spec, field);
      card.append(field);
      const expBadge = field.querySelector('.chip-exp');
      this.paramControls.set(spec.id, { spec, range: null, num, keyButtons: [], mouseButtons, expBadge });
      return num;
    };
    makeNum(px, 'X');
    makeNum(py, 'Y');

    const pad = document.createElement('div');
    pad.className = 'rig-pad';
    pad.tabIndex = 0;
    pad.setAttribute('role', 'group');
    pad.setAttribute('aria-label', t('rigPanel.matrixLabel', { value: parameterName(px), total: parameterName(py) }));
    const crossH = document.createElement('span');
    crossH.className = 'rig-pad-cross-h';
    crossH.setAttribute('aria-hidden', 'true');
    const crossV = document.createElement('span');
    crossV.className = 'rig-pad-cross-v';
    crossV.setAttribute('aria-hidden', 'true');
    const handle = document.createElement('span');
    handle.className = 'rig-pad-handle';
    handle.setAttribute('aria-hidden', 'true');
    const star = defaultStar();
    pad.append(crossH, crossV, handle, star);

    // Project actual slots, never the Cartesian product of unrelated one-axis keys.
    const tracks = this.catalog.byId.get(px.id).bindings.filter(b => b.axes.some(a => a.parameterId === py.id));
    const TRACK_COLORS = ['#62dcff', '#ffcb73', '#abf89a', '#eea9ff', '#ff8da1', '#8ab4ff'];
    const multiTrack = tracks.length > 1;
    const tooltip = document.createElement('div');
    tooltip.className = 'rig-pad-tooltip';
    tooltip.hidden = true;
    pad.append(tooltip);
    const hideTooltip = () => { tooltip.hidden = true; };
    const showTooltip = (leftPct, topPct, coord, items) => {
      tooltip.replaceChildren();
      const headEl = document.createElement('div');
      headEl.className = 'rig-pad-tooltip-coord';
      headEl.textContent = coord;
      tooltip.append(headEl);
      for (const { label, color } of items) {
        const row = document.createElement('div');
        row.className = 'rig-pad-tooltip-row';
        if (color) {
          const swatch = document.createElement('span');
          swatch.className = 'rig-pad-tooltip-swatch';
          swatch.style.background = color;
          row.append(swatch);
        }
        const text = document.createElement('span');
        text.textContent = label;
        row.append(text);
        tooltip.append(row);
      }
      tooltip.dataset.v = topPct < 45 ? 'below' : 'above';
      tooltip.dataset.h = leftPct < 30 ? 'left' : leftPct > 70 ? 'right' : 'center';
      tooltip.style.left = leftPct + '%';
      tooltip.style.top = topPct + '%';
      tooltip.hidden = false;
    };
    const keyButtons = [];
    const positions = new Map();
    for (const [trackIndex, b] of tracks.entries()) {
      const color = multiTrack ? TRACK_COLORS[trackIndex % TRACK_COLORS.length] : null;
      const ix = b.axes.findIndex(a => a.parameterId === px.id);
      const iy = b.axes.findIndex(a => a.parameterId === py.id);
      for (const [slot, pose] of Object.entries(b.keyforms)) {
        const indices = slot.split(',').map(Number);
        const x = b.axes[ix].keys[indices[ix]], y = b.axes[iy].keys[indices[iy]];
        const key = x + ',' + y;
        if (!positions.has(key)) positions.set(key, { x, y, items: [], seen: new Set() });
        const entry = positions.get(key);
        const label = b.id + ' · ' + pose;
        if (!entry.seen.has(label)) {
          entry.seen.add(label);
          entry.items.push({ label, color });
        }
      }
    }
    for (const [key, { x, y, items }] of positions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.key = key;
      btn.className = 'rig-pad-key';
      const leftPct = keyPosition(px, x);
      const topPct = 100 - keyPosition(py, y);
      btn.style.left = leftPct + '%';
      btn.style.top = topPct + '%';
      if (multiTrack) {
        btn.dataset.multiTrack = '1';
        const colors = [...new Set(items.map(item => item.color).filter(Boolean))];
        if (colors.length === 1) {
          btn.style.background = colors[0];
        } else if (colors.length > 1) {
          const step = 100 / colors.length;
          btn.style.background = `conic-gradient(${colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ')})`;
        }
      }
      btn.title = key + ' · ' + items.map(item => item.label).join(t('common.separator'));
      btn.setAttribute('aria-label', btn.title);
      btn.addEventListener('pointerdown', event => event.stopPropagation());
      btn.addEventListener('dblclick', event => event.stopPropagation());
      btn.addEventListener('pointerenter', () => showTooltip(leftPct, topPct, key, items));
      btn.addEventListener('pointerleave', hideTooltip);
      btn.addEventListener('focus', () => showTooltip(leftPct, topPct, key, items));
      btn.addEventListener('blur', hideTooltip);
      btn.addEventListener('click', () => this.selectKey({ [px.id]: x, [py.id]: y }));
      keyButtons.push({ btn, x, y });
      pad.append(btn);
    }

    const readout = document.createElement('output');
    readout.className = 'muted rig-linked-readout';

    let dragging = false;
    const applyPointer = (event) => {
      if (!this.snapshot || [px, py].some(p => this.paramControls.get(p.id)?.num.disabled)) return;
      const rect = pad.getBoundingClientRect();
      const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, 1 - ((event.clientY - rect.top) / Math.max(1, rect.height)) * 2));
      const vx = px.min + ((nx + 1) / 2) * (px.max - px.min);
      const vy = py.min + ((ny + 1) / 2) * (py.max - py.min);
      this.setManualParams({ [this.paramDriver(px.id)]: vx, [this.paramDriver(py.id)]: vy });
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
      this.setManualParams({ [this.paramDriver(px.id)]: px.default, [this.paramDriver(py.id)]: py.default });
    });

    card.append(pad, readout);
    this.linkedPads.push({ px, py, handle, readout, pad, keyButtons, crossH, crossV, star });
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
    this.positionMapper = createPositionMovementMapper(this.vtubeDoc);
    this.hostTransform = { x: 0, y: 0, scale: 1 };
  }

  restoreVTube() {
    this.vtubeDoc = structuredClone(this.vtubeSource);
    this.vtubeEdited = false;
    this.buildControls();
    for (const [id, value] of this.trialSignals) this.previewSignal(id, value);
    this.syncTrialHostTransform();
    this.requestDraw?.();
  }

  applyPositionMovementEdit() {
    this.vtubeEdited = true;
    $('#vtube-restore').disabled = false;
    this.positionMapper = createPositionMovementMapper(this.vtubeDoc);
    this.buildControls();
    this.syncTrialHostTransform();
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
    this.mouseMappers = new Map();
    for (const setting of settings) {
      // Each route has its own output range and smoothing history.
      const mapper = createVTubeMapper({ ParameterSettings: [setting] });
      mapper.map({ [setting.Input]: 0 });
      this.mouseMappers.set(setting, mapper);
    }
    this.positionMapper = createPositionMovementMapper(this.vtubeDoc);
    if (this.positionMapper.active) this.positionMapper.map({});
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
    $('#vtube-controls').replaceChildren(vtuberEditor(
      catalog, this.openSignals, input => this.applyVTubeEdit(input), this.vtubeDoc, () => this.applyPositionMovementEdit(),
    ));
    $('#vtube-restore').disabled = !this.vtubeEdited;
    $('#vtube-status').hidden = catalog.settings.length > 0 || !!catalog.positionMovement?.Use;
    setText($('#vtube-status'), 'rigPanel.noSignals');
    this.renderFilters();
  }

  refreshLanguage() {
    if (this.catalog && this.snapshot) {
      this.buildSignalControls();
      this.renderFilters();
      this.buildDeformerTree();
    }
    this.lastExpressionActiveSig = null;
    this.syncExpressionUI();
  }

  renderFilters() {
    const filterBar = $('#rig-param-filter');
    filterBar.replaceChildren();
    for (const [key, { count }] of Object.entries(this.catalog.views)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.paramFilter = key;
      button.textContent = `${t('catalog.' + key)} ${count}`;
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
    const { groups } = catalog.views[this.paramFilter];
    for (const button of $('#rig-param-filter').children) {
      button.setAttribute('aria-pressed', String(button.dataset.paramFilter === this.paramFilter));
    }

    this.paramControls.clear();
    this.linkedPads = [];
    const container = $('#rig-params-list');
    for (const details of container.querySelectorAll('details[data-category]')) {
      this.groupOpen.set(details.dataset.category, details.open);
    }
    container.replaceChildren();

    if (!groups.length) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = t('rigPanel.empty');
      container.append(note);
    }
    for (const { key, items } of groups) {
      const specs = items.map(entry => entry.spec);
      const details = document.createElement('details');
      details.className = 'rig-category';
      details.dataset.category = key;
      details.open = this.groupOpen.get(key) ?? true;
      const summary = document.createElement('summary');
      summary.textContent = t('catalog.group', { label: t('catalog.' + key), size: specs.length });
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

        body.append(this.buildSingleParamRow(spec, axisMetadata(this.catalog.byId.get(spec.id))));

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
            linkBtn.title = t('rigPanel.link', { value: parameterName(spec), total: parameterName(nextSpec) });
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
    this.syncDefaultMarkers();
    this.syncControlValues();
  }

  buildDeformerTree() {
    const tree = $('#rig-tree');
    if (!tree || !this.snapshot) return;
    const defs = this.snapshot.deformers.deformers;
    const glues = this.snapshot.deformers.glues ?? [];
    if (!defs.length && !glues.length) {
      tree.innerHTML = `<p class="muted">${tHtml('rigPanel.noDeformers')}</p>`;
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
        rows.push(`<button type="button" class="rig-tree-item ${this.selectedDeformer === def.id ? 'selected' : ''}" data-deformer="${esc(def.id)}" style="--depth:${depth}"><span>${icon} ${esc(def.name || def.id)}</span><span class="muted">${tHtml('rigPanel.' + def.kind, { defaultValue: def.kind })}</span></button>`);
        walk(def.id, depth + 1);
      }
    };
    walk('', 0);
    for (const glue of glues) {
      rows.push(`<div class="rig-tree-item rig-glue-item"><span>⋈ ${esc(glue.id)}</span><span class="muted">${tHtml('rigPanel.glue')}</span></div>`);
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

  setManualParams(patch) {
    if (!this.snapshot) return;
    const hadPose = this.hasPose;
    for (const [id, value] of Object.entries(patch)) {
      if (!Number.isFinite(value) || this.headVisibility?.locksParameter(id)) continue;
      const spec = this.snapshot.parameters.parameters.find(p => p.id === id);
      if (!spec) continue;
      this.baseParams[id] = clampParameter(spec, value);
      if (this.customMouseParams) delete this.customMouseParams[id];
      if (this.customMouseTarget) delete this.customMouseTarget[id];
    }
    this.syncDefaultMarkers();
    this.syncControlValues();
    if (!this.active || hadPose !== this.hasPose) this.toolbarChanged?.();
    this.requestDraw?.();
  }

  isInput(id) {
    return controllable(this.catalog, id);
  }

  // Expand signals first. A direct binding replaces only its own target and
  // leaves the source intact, so removing the override restores the route.
  resolveMouseMap(signals, params) {
    const result = new Map();
    for (const setting of this.catalog?.settings ?? []) {
      const binding = signals.get(setting.Input);
      if (binding) result.set(setting.OutputLive2D, { ...binding, signal: setting.Input, setting });
    }
    // A model binding uses its parameter range even if a signal can also drive it.
    for (const [id, binding] of params) result.set(id, binding);
    return result;
  }

  hasPositionSignalBinding() {
    if (!this.positionMapper?.active) return false;
    for (const input of this.signalBindings.keys()) {
      if (input === 'FacePositionX' || input === 'FacePositionY' || input === 'FacePositionZ') return true;
    }
    return false;
  }

  get hasMouseBindings() {
    return this.mouseMap.size > 0 || this.hasPositionSignalBinding();
  }

  rebuildMouseMap() {
    for (const id of this.paramBindings.keys()) if (!this.isInput(id)) this.paramBindings.delete(id);
    for (const input of this.signalBindings.keys()) {
      if (!this.catalog.signals.has(input)) this.signalBindings.delete(input);
    }
    // Editing or restoring a signal must not restart unrelated direct controls at rest.
    if (this.customMouseParams) {
      for (const id of Object.keys(this.customMouseParams)) {
        if (this.mouseMap.get(id) !== this.paramBindings.get(id)) delete this.customMouseParams[id];
      }
    }
    this.mouseMap = this.resolveMouseMap(this.signalBindings, this.paramBindings);
    if (!this.hasMouseBindings) return this.pauseMouseFollow();
    this.liveSignals.clear();
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    if (this.customMouseFollow && this.mousePoint) this.updateMouseTarget(this.mousePoint);
  }

  toggleMouseAxis(kind, id, axis) {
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

  get hasNineAxisPreset() {
    return nineAxisPresetEntries(this.catalog).size > 0;
  }

  applyNineAxisMousePreset() {
    if (!this.snapshot) return;
    this.signalBindings.clear();
    this.paramBindings = nineAxisPresetEntries(this.catalog);
    this.mousePoint = null;
    this.rebuildMouseMap();
    this.customMouseFollow = this.mouseMap.size > 0;
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  pauseMouseFollow() {
    this.customMouseFollow = false;
    this.mousePoint = null;
    this.liveSignals.clear();
    this.customMouseParams = null;
    this.customMouseTarget = null;
    this.customMouseLastTime = undefined;
    this.syncTrialHostTransform();
  }

  setCustomMouseFollow(enabled) {
    if (enabled && !this.hasMouseBindings) return this.applyNineAxisMousePreset();
    const next = !!(enabled && this.snapshot);
    if (this.customMouseFollow === next) return;
    if (next) this.customMouseFollow = true;
    else this.pauseMouseFollow();
    this.syncMouseMapUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw?.();
  }

  clearMouseMap() {
    this.paramBindings.clear();
    this.signalBindings.clear();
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
    for (const [id, ctrl] of this.signalControls) {
      const binding = this.signalBindings.get(id);
      this.syncMouseButtons(ctrl.buttons, binding, binding?.reverse);
      const overrides = ctrl.settings.filter(s => this.paramBindings.has(s.OutputLive2D));
      ctrl.override.textContent = binding && overrides.length
        ? overrides.map(s => s.OutputLive2D + t('rigPanel.direct')).join(t('common.separator')) : '';
    }
    let xCount = 0, yCount = 0;
    for (const entry of this.mouseMap.values()) {
      if (entry.axis === 'x') xCount++;
      else if (entry.axis === 'y') yCount++;
    }
    for (const [id, { mouseButtons }] of this.paramControls) {
      if (!mouseButtons) continue;
      const entry = this.mouseMap.get(id);
      const reverse = reversedMapping(entry?.setting) !== !!entry?.reverse;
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
    const preset = $('#rig-mouse-preset-nine-axis');
    if (preset) preset.disabled = !this.hasNineAxisPreset;
    const clear = $('#rig-mouse-clear');
    if (clear) clear.disabled = !this.hasMouseBindings;
    const summary = $('#rig-mouse-summary');
    if (summary) {
      const mode = this.customMouseFollow ? t('rigPanel.following') : t('rigPanel.paused');
      summary.textContent = !this.hasMouseBindings ? t('controls.unbound') : `${mode} · X ${xCount} / Y ${yCount}`;
    }
  }

  get customMousePending() {
    return !!(this.customMouseFollow && this.customMouseTarget && !this.physics?.inspecting);
  }

  handleCustomMouseMove(event) {
    if (!this.customMouseFollow || !this.snapshot || !this.hasMouseBindings) return;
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
      this.liveSignals.set(input, pointerSignal(settings, binding.axis, point, binding.reverse, input));
    }
    for (const [id, binding] of this.mouseMap) {
      const { axis, signal } = binding;
      if (signal) {
        target[id] = this.liveSignals.get(signal);
      } else {
        const range = activeParameterRange(this.catalog.byId.get(id));
        const t = point[axis] * (binding.reverse ? -1 : 1);
        target[id] = directMouseTarget(range, t);
      }
    }
    this.customMouseTarget = target;
    this.requestDraw?.();
  }

  tickCustomMouse(now, step) {
    if (!this.customMousePending) return false;
    const dt = step ?? mouseDeltaSeconds(now, this.customMouseLastTime);
    if (!dt) return false;
    this.customMouseLastTime = now;
    const prev = this.customMouseParams ?? {};
    const next = {};
    let moved = false;
    for (const [id, target] of Object.entries(this.customMouseTarget)) {
      const entry = this.mouseMap.get(id);
      if (!entry) continue;
      const param = this.catalog.byId.get(id);
      const { spec } = param;
      const current = prev[id] ?? this.baseParams[id] ?? spec.default;
      const { setting } = entry;
      let value;
      if (setting) {
        // Only explicitly bound signals use VTube ranges, clamps and smoothing.
        value = this.mouseMappers.get(setting).map({ [setting.Input]: target }, { dt })[id];
        value = clampParameter(spec, value);
      } else {
        const range = activeParameterRange(param);
        value = smoothMouseValue(range, current, target, dt, this.customMouseSmoothing);
        value = clampParameter(range, value);
      }
      next[id] = value;
      if (Math.abs(value - current) > 1e-6) moved = true;
    }
    if (this.positionMapper?.active && this.hasPositionSignalBinding()) {
      const prevHost = this.hostTransform ?? { x: 0, y: 0, scale: 1 };
      const nextHost = this.positionMapper.map(Object.fromEntries(this.liveSignals), { dt });
      this.hostTransform = nextHost;
      if (Math.abs(nextHost.x - prevHost.x) > 1e-5 || Math.abs(nextHost.y - prevHost.y) > 1e-5 || Math.abs(nextHost.scale - prevHost.scale) > 1e-5) {
        moved = true;
      }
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
    this.pauseMouseFollow();
    this.trialSignals.clear();
    this.hostTransform = { x: 0, y: 0, scale: 1 };
    this.baseParams = { ...this.initialParams };
    this.syncDefaultMarkers();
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
    const headIds = this.headControlIds();
    for (const spec of this.snapshot.parameters.parameters) {
      if (headIds.has(spec.id)) patch[spec.id] = spec.default;
    }
    if (Object.keys(patch).length) this.setManualParams(patch);
  }

  get hasSnapshot() { return !!this.snapshot; }

  isIdleEnabled() { return !!this.player?.idleEnabled; }

  motionDescriptors() { return this.player?.descriptors?.() ?? []; }

  motionState() { return this.player?.state?.() ?? []; }

  droppedMotionInfo() { return this.droppedMotionMeta ?? null; }

  setIdleEnabled(enabled) {
    this.playback?.input();
    if (!this.player) return;
    this.player.idleEnabled = Boolean(enabled);
    this.motionTime = undefined;
    this.syncControlValues();
    this.requestDraw();
  }

  setIdleTrackEnabled(id, enabled) {
    this.playback?.input();
    if (!this.player) return;
    this.player.setIdleTrackEnabled(id, enabled);
    if (enabled && !this.player.idleEnabled) this.player.idleEnabled = true;
    this.motionTime = undefined;
    this.syncControlValues();
    this.requestDraw();
  }

  restartIdle() {
    this.playback?.input();
    if (!this.player) return;
    this.player.restartIdle();
    if (!this.player.idleEnabled) this.player.idleEnabled = true;
    this.motionTime = undefined;
    this.syncControlValues();
    this.requestDraw();
  }

  triggerMotion(id) {
    if (!this.player) return;
    this.playback?.input('TriggerAnimation', id);
    if (!this.animating) this.motionTime = undefined;
    this.player.trigger(id);
    this.requestDraw();
  }

  stopMotion(id) {
    if (!this.player) return;
    this.playback?.input('TriggerAnimation', id);
    if (!this.animating) this.motionTime = undefined;
    this.player.stop(id);
    this.requestDraw();
  }

  replayDroppedMotion() {
    this.playback?.input();
    if (!this.droppedPlayer) return;
    if (!this.animating) this.motionTime = undefined;
    this.droppedPlayer.trigger('preview');
    this.requestDraw();
  }

  clearDroppedMotion() {
    this.playback?.input();
    this.droppedPlayer = null;
    this.droppedMotionMeta = null;
    this.syncControlValues();
    this.requestDraw();
  }

  configureMotions() {
    this.motionTime = undefined;
    this.droppedPlayer = null;
    this.droppedMotionMeta = null;
    const { motions, animations, vtube } = this.snapshot ?? {};
    this.player = motions?.motions.length ? createMotionPlayer(motions, animations, vtube, this.snapshot.parameters) : null;
    if (this.player) this.player.onEvent = detail => document.dispatchEvent(new CustomEvent('astra:motion-event', { detail }));
    this.onMotionsChanged?.();
  }

  previewMotion(name, raw) {
    this.playback?.input();
    const doc = validateMotion3Document(raw);
    const parts = new Set(this.snapshot.layers.filter(l => l.nodeType === 'grouplayer').map(l => partIdForLayer(l.uuid)));
    const effects = new Set(['Opacity', ...standardParameterGroups(Object.keys(this.initialParams)).map(group => group.Name)]);
    const tracks = doc.Curves.filter(c => c.Target === 'Parameter' ? Object.hasOwn(this.initialParams, c.Id)
      : c.Target === 'PartOpacity' ? parts.has(c.Id) : effects.has(c.Id));
    const unmatched = doc.Curves.filter(c => c.Target === 'PartOpacity' && !parts.has(c.Id)).map(c => c.Id);
    if (!tracks.length) throw Error(unmatched.length ? t('motionPanel.parts') + unmatched.join(t('common.separator')) : t('rigPanel.noCurves'));
    const ref = { id: 'preview', role: 'trigger', source: 'preview' };
    const preview = { ...doc, Curves: tracks };
    this.droppedPlayer = createMotionPlayer({ version: 1, kind: 'motions', motions: [ref] }, new Map([['preview', preview]]), null, this.snapshot.parameters);
    this.droppedMotionMeta = {
      name,
      duration: doc.Meta.Duration,
      params: this.droppedPlayer.descriptors()[0].params, unmatched,
    };
    if (!this.animating) this.motionTime = undefined;
    this.droppedPlayer.trigger(ref.id);
    this.onMotionsChanged?.();
    this.requestDraw();
    return tracks.length;
  }

  setExpressionMode(mode) {
    if (mode !== 'single' && mode !== 'stack') return;
    this.expressionMode = mode;
    for (const btn of document.querySelectorAll('#expressions-mode [data-expression-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.expressionMode === mode));
    }
  }

  configureExpressions() {
    this.droppedExpressionPlayer = null;
    this.droppedExpressionMeta = null;
    const { expressions, expressionDocs } = this.snapshot ?? {};
    this.expressionPlayer = expressions?.expressions.length
      ? createExpressionPlayer(expressions, expressionDocs, this.snapshot.vtube) : null;
    this.expressionButtons = new Map();
    const list = $('#rig-expression-toggles');
    list.replaceChildren();
    $('#rig-expressions').hidden = true;
    for (const ref of expressions?.expressions ?? []) {
      const doc = expressionDocs?.get(ref.source);
      this.addExpressionToggle(ref.name || ref.id, this.expressionPlayer, ref.id, !!ref.defaultActive, doc, ref);
    }
    this.setExpressionMode(this.expressionMode ?? 'stack');
    this.syncExpressionUI();
  }

  addExpressionToggle(name, player, id, pressed = false, doc = null, ref = null) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.setAttribute('aria-pressed', String(pressed));
    const entryKey = `${player === this.droppedExpressionPlayer ? 'drop' : 'model'}:${id}`;
    button.onclick = () => this.toggleExpression(entryKey);
    $('#rig-expression-toggles').append(button);
    $('#rig-expressions').hidden = false;
    this.expressionButtons.set(entryKey, { id, name, button, player, doc, ref });
    this.syncExpressionUI();
    return button;
  }

  toggleExpression(entryKey) {
    const item = this.expressionButtons?.get(entryKey);
    if (!item) return;
    if (!this.animating) this.motionTime = undefined;
    this.playback?.input('ToggleExpression', item.id);
    const isActive = item.player.activeIds.includes(item.id);
    if (this.expressionMode === 'single') {
      if (isActive) {
        item.player.toggle(item.id, false);
      } else {
        this.expressionPlayer?.setActive([], false);
        this.droppedExpressionPlayer?.setActive([], false);
        item.player.toggle(item.id, true);
      }
    } else {
      item.player.toggle(item.id);
    }
    this.syncExpressionUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw();
  }

  get hasActiveExpressions() {
    return !!(this.expressionPlayer?.active || this.droppedExpressionPlayer?.active);
  }

  clearExpressions() {
    this.playback?.input();
    if (!this.hasActiveExpressions) return;
    if (!this.animating) this.motionTime = undefined;
    this.expressionPlayer?.setActive([], false);
    this.droppedExpressionPlayer?.setActive([], false);
    this.syncExpressionUI();
    this.syncControlValues();
    this.toolbarChanged?.();
    this.requestDraw();
  }

  resetExpressions() {
    this.playback?.input();
    this.expressionPlayer?.reset();
    this.droppedExpressionPlayer?.setActive([], false);
    this.syncExpressionUI();
  }

  syncExpressionUI() {
    const controls = $('#expressions-controls');
    const status = $('#expressions-status');
    const baselineEl = $('#expressions-baseline');
    const empty = $('#expressions-empty');
    const resetBtn = $('#expressions-reset');
    const activePanel = $('#expressions-active-panel');
    const activeCount = $('#expressions-active-count');
    const activeList = $('#expressions-active-list');
    if (!controls || !status) return;

    const loaded = !!this.snapshot;
    controls.hidden = !loaded;
    if (!loaded) {
      status.textContent = t('rigControls.expressionsEmpty');
      if (baselineEl) baselineEl.hidden = true;
      if (resetBtn) resetBtn.disabled = true;
      if (activePanel) activePanel.hidden = true;
      return;
    }

    const total = this.expressionButtons?.size ?? 0;
    $('#rig-expressions').hidden = total === 0;
    if (empty) empty.hidden = total > 0;
    status.textContent = total
      ? t('rigPanel.expressions', { total, stepDir: this.stepDir })
      : t('rigPanel.noPresets', { stepDir: this.stepDir });

    const activeItems = [];
    for (const entry of this.expressionButtons?.values() ?? []) {
      const pressed = entry.player.activeIds.includes(entry.id);
      entry.button.setAttribute('aria-pressed', String(pressed));
      if (pressed) activeItems.push(entry);
    }

    if (resetBtn) resetBtn.disabled = !activeItems.length && !this.hasActiveExpressions;

    if (baselineEl) {
      let editedCount = 0;
      for (const spec of this.snapshot.parameters.parameters) {
        if (this.catalog?.outputs.has(spec.id)) continue;
        if (Math.abs((this.baseParams[spec.id] ?? spec.default) - spec.default) > 1e-4) editedCount++;
      }
      const parts = [editedCount ? t('rigPanel.manual', { editedCount }) : t('rigPanel.base')];
      if (this.customMouseFollow && !this.physics?.inspecting) parts.push(t('rigPanel.mouse'));
      const baselineText = t('rigPanel.baseline', { value: parts.join(' · ') });
      if (baselineEl.textContent !== baselineText) baselineEl.textContent = baselineText;
      baselineEl.hidden = false;
    }

    if (activePanel && activeList && activeCount) {
      const activeSig = `${this.stepDir ?? ''}|${activeItems.map(item => `${item.id}:${item.name}:${item.doc?.Parameters?.length ?? 0}`).join(',')}`;
      if (this.lastExpressionActiveSig === activeSig) return;
      this.lastExpressionActiveSig = activeSig;
      activePanel.hidden = activeItems.length === 0;
      activeCount.textContent = t('rigPanel.active', { activeItems: activeItems.length });
      activeList.replaceChildren();
      const paramNames = new Map(this.snapshot.parameters.parameters.map(p => [p.id, parameterName(p)]));
      for (const entry of activeItems) {
        const card = document.createElement('div');
        card.className = 'expression-active-card';
        const head = document.createElement('div');
        head.className = 'expression-active-head';
        const { fadeIn, fadeOut } = entry.player.fadeFor(entry.id);
        head.innerHTML = `<strong>${esc(entry.name)}</strong><span class="muted">${formatValue(fadeIn)}s / ${formatValue(fadeOut)}s</span>`;
        const paramsWrap = document.createElement('div');
        paramsWrap.className = 'expression-active-params';
        for (const p of entry.doc?.Parameters ?? []) {
          const blend = p.Blend ?? 'Add';
          const op = blend === 'Overwrite' ? '=' : blend === 'Multiply' ? '×' : (p.Value >= 0 ? '+' : '');
          const chip = document.createElement('span');
          chip.className = 'param-chip';
          chip.title = `${p.Id} (${blend} ${formatValue(p.Value)})`;
          chip.textContent = `${paramNames.get(p.Id) || p.Id} ${op}${formatValue(p.Value)}`;
          paramsWrap.append(chip);
        }
        card.append(head, paramsWrap);
        activeList.append(card);
      }
    }
  }

  previewExpression(name, raw) {
    const doc = validateExpression3Document(raw);
    const params = doc.Parameters.filter(p => Object.hasOwn(this.initialParams, p.Id));
    if (!params.length) throw Error(t('rigPanel.unmatched'));
    const ref = { id: 'preview', name, source: 'preview' };
    const preview = { ...doc, Parameters: params };
    this.droppedExpressionPlayer = createExpressionPlayer(
      { version: 1, kind: 'expressions', expressions: [ref] },
      new Map([['preview', preview]]),
    );
    this.droppedExpressionMeta = { name, doc: preview };
    $('#rig-drop-expression')?.remove();
    this.expressionButtons?.delete('drop:preview');
    const button = this.addExpressionToggle(name, this.droppedExpressionPlayer, ref.id, false, preview, ref);
    button.id = 'rig-drop-expression';
    button.click();
    return params.length;
  }

  get animating() {
    return this.player?.playing || this.droppedPlayer?.playing
      || this.expressionPlayer?.fading || this.droppedExpressionPlayer?.fading;
  }

  tickMotions(now, step) {
    if (!this.animating || !this.active) {
      this.motionTime = undefined;
      return false;
    }
    const dt = step ?? Math.min(0.1, Math.max(0, (now - (this.motionTime ?? now)) / 1000));
    this.motionTime = now;
    this.player?.step(dt);
    this.droppedPlayer?.step(dt);
    this.expressionPlayer?.step(dt);
    this.droppedExpressionPlayer?.step(dt);
    return true;
  }

  preExpressionParams(trace) {
    const out = { ...this.baseParams };
    const tracking = this.trackingParams();
    if (this.player) this.player.apply(out, this.initialParams, tracking, trace);
    else for (const [id, value] of Object.entries(tracking)) {
      out[id] = value;
      trace?.(id, 'tracking', value);
    }
    this.droppedPlayer?.apply(out, this.initialParams, undefined, trace);
    for (const spec of this.snapshot?.parameters.parameters ?? []) {
      if (Object.hasOwn(out, spec.id)) out[spec.id] = clampParameter(spec, out[spec.id]);
    }
    return out;
  }

  applyExpressionsTo(base, trace) {
    const out = { ...base };
    if (this.expressionPlayer || this.droppedExpressionPlayer) {
      this.expressionPlayer?.apply(out, this.initialParams, trace);
      this.droppedExpressionPlayer?.apply(out, this.initialParams, trace);
      for (const spec of this.snapshot?.parameters.parameters ?? []) {
        if (Object.hasOwn(out, spec.id)) out[spec.id] = clampParameter(spec, out[spec.id]);
      }
    }
    return this.headVisibility?.constrainPose(out) ?? out;
  }

  // PhysicsPanel passes this animated pose to runtime.step before rendering.
  effectiveParams(trace) {
    return this.applyExpressionsTo(this.preExpressionParams(trace), trace);
  }

  trackingParams() {
    const out = {};
    for (const signal of this.trialSignals?.keys() ?? []) {
      for (const { OutputLive2D: id } of this.catalog?.signals.get(signal) ?? []) out[id] = this.baseParams[id];
    }
    if (this.customMouseFollow && this.customMouseParams && !this.physics?.inspecting) {
      for (const [id, value] of Object.entries(this.customMouseParams)) {
        if (Number.isFinite(value)) out[id] = value;
      }
    }
    this.physics?.preview?.applyInputs(out);
    return out;
  }

  // Live mouse, physics and animation updates never move the default star.
  syncDefaultMarkers() {
    for (const { spec, star, keyButtons } of this.paramControls.values()) {
      if (!star) continue;
      const value = this.baseParams[spec.id];
      if (star.dataset.value === String(value)) continue;
      star.dataset.value = String(value);
      star.style.left = keyPosition(spec, value) + '%';
      star.title = t('rigPanel.current') + formatValue(value) + t('rigPanel.initial') + spec.default;
      star.setAttribute('aria-label', star.title);
      for (const { btn, key } of keyButtons) btn.classList.toggle('rest', key === value);
    }
    for (const { px, py, crossH, crossV, star } of this.linkedPads) {
      const x = this.baseParams[px.id], y = this.baseParams[py.id];
      const value = x + ',' + y;
      if (star.dataset.value === value) continue;
      star.dataset.value = value;
      star.style.left = crossV.style.left = keyPosition(px, x) + '%';
      star.style.top = crossH.style.top = (100 - keyPosition(py, y)) + '%';
      star.title = t('rigPanel.current') + formatValue(x) + ', ' + formatValue(y) + t('rigPanel.initial') + px.default + ', ' + py.default;
      star.setAttribute('aria-label', star.title);
    }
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
    const preExpr = this.preExpressionParams();
    const pose = this.applyExpressionsTo(preExpr);
    this.body?.sync(pose);
    const active = this.physics?.outputParams(pose) ?? pose;
    const exprActive = this.hasActiveExpressions;
    for (const [id, ctrl] of this.signalControls) {
      const live = this.customMouseFollow ? this.liveSignals.get(id) : undefined;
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
      const effVal = active[id] ?? ctrl.spec.default;
      const preVal = preExpr[id] ?? ctrl.spec.default;
      const exprDriven = !output && exprActive && Math.abs(effVal - preVal) > 1e-4;
      if (ctrl.expBadge) {
        ctrl.expBadge.hidden = !exprDriven;
        if (exprDriven) ctrl.expBadge.textContent = t('rigPanel.expression', { value: formatValue(effVal) });
      }
      // Keep baseline/pre-expression sliders editable without jumping when an active expression offsets this parameter.
      const val = exprDriven ? preVal : effVal;
      if (!this.syncValueRow(ctrl, val)) continue;
      for (const { btn, key } of ctrl.keyButtons) {
        btn.classList.toggle('active', key === val);
      }
    }
    for (const { px, py, handle, readout, keyButtons } of this.linkedPads) {
      const disabled = [px, py].some(p => this.paramControls.get(p.id)?.num.disabled);
      for (const { btn } of keyButtons) btn.disabled = disabled;
      const vx = active[px.id] ?? px.default;
      const vy = active[py.id] ?? py.default;
      for (const { btn, x, y } of keyButtons) btn.classList.toggle('active', x === vx && y === vy);
      const tx = px.max > px.min ? ((vx - px.min) / (px.max - px.min)) : 0.5;
      const ty = py.max > py.min ? (1 - (vy - py.min) / (py.max - py.min)) : 0.5;
      const lx = `${tx * 100}%`, ly = `${ty * 100}%`;
      if (handle.style.left !== lx) handle.style.left = lx;
      if (handle.style.top !== ly) handle.style.top = ly;
      const text = `${parameterName(px)}: ${formatValue(vx)} · ${parameterName(py)}: ${formatValue(vy)}`;
      if (readout.textContent !== text) readout.textContent = text;
    }
    const resetBtn = this.resetBtn;
    if (resetBtn) {
      const disabled = !this.customMouseFollow && !this.trialSignals.size && !this.hasBasePose;
      if (resetBtn.disabled !== disabled) resetBtn.disabled = disabled;
    }
    this.syncExpressionUI();
  }

  activate(inspecting, active) {
    const wasActive = this.active;
    this.inspecting = inspecting;
    this.active = active;
    $('#moc3-open').hidden = !active || !this.snapshot;
    if (!active) {
      if (wasActive) this.compare.close();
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
    this.framing = null;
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
      this.framing = null;
      this.projections = createShadowVisibility(this.evaluatorLayers, this.shadowBindings);
      this.projectionLayers = this.evaluatorLayers;
      this.projectionBindings = this.shadowBindings;
    }
    this.evaluatorDirty = false;
    this.evaluatorSourceLayers = sourceLayers;
    this.evaluatorHiddenByEffect = hiddenByEffect;
    return { evaluator: this.evaluator, baseLayers: this.evaluatorLayers };
  }

  focusRect(mode) {
    const { evaluator, baseLayers } = this.ensureEvaluator();
    if (this.framing?.mode !== mode) {
      const plan = previewFraming({ ...this.snapshot, layers: baseLayers }, evaluator, this.projections, mode,
        { selected: this.selectedLayers, enabled: this.shadowsEnabled });
      this.framing = { mode, plan };
    }
    const { viewport, pixelRatio } = this.stage;
    const { x0: x, y0: y, width, height } = this.framing.plan.fit(
      Math.round(viewport.width * pixelRatio), Math.round(viewport.height * pixelRatio));
    return { x, y, width, height, margin: 1 };
  }

  present() {
    const built = this.ensureEvaluator();
    if (!built) return;
    const past = this.playback?.past;
    const writes = this.playback?.enabled && !past ? new Map() : null;
    const params = past?.params ?? this.effectiveParams(writes ? this.playback.trace(writes) : undefined);
    const solved = past?.solved ?? this.physics?.outputParams(params) ?? params;
    const includeHidden = this.showWireframe || !!this.selectedDeformer || this.wantMaskGeometry;
    let frame = this.lastFrame;
    const paramSpecs = this.snapshot?.parameters?.parameters;
    const appearance = past?.appearance ?? this.player?.appearance() ?? { opacity: 1, parts: new Map() };
    if (!past) this.droppedPlayer?.appearance(appearance);
    if (past) this.playback.inspect();
    else if (writes) this.playback.capture({
      base: { ...this.baseParams }, params, solved, appearance, writes, physics: !!this.physics?.activeRuntime,
    });
    const sameParams = !!(frame && !this.lastAnimatedParts && !appearance.parts.size &&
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
      this.lastAnimatedParts = appearance.parts.size;
      const painted = applyMotionAppearance(evaluated, built.baseLayers, { parts: appearance.parts, opacity: 1 });
      frame = this.projections.apply(painted, { enabled: this.shadowsEnabled, selected: this.selectedLayers });
      this.lastFrame = frame;
      this.lastEvalEvaluator = built.evaluator;
      this.lastEvalHidden = includeHidden;
      this.lastEvalParams = { ...solved };
      this.syncLayerPanelState(built.baseLayers, painted);
    }
    const baseRect = this.stage.canvasFrame();
    const rect = applyPositionMovementRect(baseRect, this.hostTransform, this.snapshot.canvas);
    if (appearance.opacity !== 1) frame = { ...frame, modelOpacity: appearance.opacity };
    this.renderer.renderFrame(frame, rect, built.baseLayers, this.snapshot.deformers.layerOverrides);
    if (this.compare?.current) void this.compare.draw(solved, rect, appearance);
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
      following: this.customMouseFollow && !this.physics?.inspecting,
      params: this.playback?.past?.params ?? this.effectiveParams(),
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
