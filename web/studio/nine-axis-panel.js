import { validateHeadNineAxis, nineAxisCapabilities, headRollLimit, hasHeadSecondaryCoupling, evaluateHeadCoupledPose,
  resolveHeadSecondaryCoupling, settleHeadZ, HEAD_COUPLING_LIMITS,
  keyformAt, keyValues, levelParts, nodes, descendants, evaluatePoints, parentPoint, dragKeyform, rollEvaluatedPoints } from './nine-axis-model.js';
import { HeadNineAxisRenderer, createNineAxisBitmap } from './nine-axis-render.js';
import { authoredPreviewPart, nineAxisPreviewModes, nextPreviewSelection } from './nine-axis-preview.js';
import { layerStyleOverrides, normalizeLayerUuid } from './layer-model.js';
import { constrainHeadPoint, followHeadPointer, headPreviewAngles, headSideLimit } from '../head-motion.js';
const $ = s => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sign = k => (k > 0 ? '+' : '') + k;
const clampRoll = (value, limit) => Math.max(-limit, Math.min(limit, value)) || 0;
const zeroPose = () => ({ x: 0, y: 0, z: 0 });
const clipLabel = p => p.clip ? `${p.clip.invert ? '反向裁切' : '裁切'} ← ${p.clip.by.map(id => short(id)).join('、')}` : '';
const short = id => id.replace(/^(face|hair)\//, '').replace(/^features\//, '');
export { nineAxisCapabilities };
const normalizedAngles = (axes, x, y) => ({
  x: x ? x / (x < 0 ? -axes.x.min : axes.x.max) : 0,
  y: y ? y / (y < 0 ? -axes.y.min : axes.y.max) : 0,
});
export function projectNineAxisAngles(axes, x, y, preferredAxis) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clamp = (v, a) => Math.max(a.min, Math.min(a.max, v)) || 0;
  x = clamp(x, axes.x); y = clamp(y, axes.y);
  if (axes.plane) return headPreviewAngles(constrainHeadPoint(normalizedAngles(axes, x, y)), axes);
  if (!axes.plane && x && y) {
    const normalized = (v, a) => Math.abs(v / (v < 0 ? a.min : a.max));
    const keep = preferredAxis ?? (normalized(x, axes.x) >= normalized(y, axes.y) ? 'x' : 'y');
    if (keep === 'x') y = 0; else x = 0;
  }
  return { x, y };
}
const couplingFields = [
  ['xy', 'headXYToZ'],
  ['curve', 'curve'],
  ['x', 'headXToZ'],
  ['lag', 'lagMs'],
];

// Geometry arrays are replaced on each edit. A submitted array therefore stays
// the exact reset point even if the same key is dragged or reset during a save.
class KeyformEdits {
  changes = new Map();
  editSeq = 0;
  saving = null;

  get parts() { return new Set(Array.from(this.changes.values(), edit => edit.partId)); }

  write(partId, key, points) {
    const id = partId + '@' + key.label;
    const original = this.changes.get(id)?.original ?? key.forms[key.key];
    this.changes.set(id, { partId, key, original, seq: ++this.editSeq });
    key.forms[key.key] = points;
  }

  reset(partId, key) {
    const id = partId + '@' + key.label, edit = this.changes.get(id);
    if (!edit) return;
    key.forms[key.key] = edit.original;
    this.editSeq++;
    this.changes.delete(id);
  }

  snapshot(docId) {
    const savedForms = new Map();
    for (const [id, edit] of this.changes) {
      savedForms.set(id, { ...edit, points: edit.key.forms[edit.key.key] });
    }
    this.saving = { docId, saveSeq: this.editSeq, savedForms };
    return this.saving;
  }

  acknowledge({ saveSeq, savedForms }) {
    for (const [id, { partId, key, points }] of savedForms) {
      const current = this.changes.get(id);
      if (current?.seq <= saveSeq || key.forms[key.key] === points) {
        this.changes.delete(id);
      } else {
        // Includes a reset to the old baseline while the request was pending.
        this.changes.set(id, { partId, key, original: points, seq: current?.seq ?? this.editSeq });
      }
    }
  }
}

export class HeadNineAxisPanel {
  constructor({ error, stage, layers, levelChanged, toolbarChanged, linkedPose, requestDraw, couplingChanged, manualPoseChanged }) {
    Object.assign(this, { error, stage, layers, levelChanged, toolbarChanged, linkedPose, requestDraw, couplingChanged, manualPoseChanged }); this.epoch = 0; this.level = 'face'; this.selected = null; this.shownMasks = new Set();
    this.resetPose(); this.secondaryCoupling = true;
    this.couplingDoc = null;
    this.couplingDefaults = resolveHeadSecondaryCoupling(null);
    this.coupling = { ...this.couplingDefaults };
    this.radius = 40; this.showGrid = true; this.edits = new KeyformEdits(); this.active = false;
    this.canvas = stage.canvas; this.overlay = $('#nine-axis-overlay'); this.view = stage.canvas.parentElement;
    this.view3 = new HeadNineAxisRenderer(this.canvas, stage.renderer);
    const xSlider = $('#nine-axis-angle-x'), ySlider = $('#nine-axis-angle-y');
    if (xSlider) xSlider.oninput = e => this.setValue(e.target.valueAsNumber, this.basePose.y, 'x');
    if (ySlider) ySlider.oninput = e => this.setValue(this.basePose.x, e.target.valueAsNumber, 'y');
    $('#nine-axis-angle-number').onchange = e => this.setValue(e.target.valueAsNumber, this.basePose.y, 'x');
    $('#nine-axis-angle-y-number').onchange = e => this.setValue(this.basePose.x, e.target.valueAsNumber, 'y');
    $('#nine-axis-angle-z').oninput = e => this.setRoll(e.target.valueAsNumber);
    $('#nine-axis-pose-reset').onclick = () => this.centerPose();
    $('#nine-axis-secondary-coupling').onchange = e => {
      this.secondaryCoupling = e.target.checked;
      if (!this.following && !this.secondaryCoupling && this.valueZ !== this.basePose.z) {
        this.valueZ = this.basePose.z;
        this.syncAngles();
        this.syncSelection();
      }
      this.couplingChanged?.({ headOnly: true });
      this.draw({ reuseXY: true });
    };
    for (const [id, key] of couplingFields) {
      const input = $(`#nine-axis-coupling-${id}`);
      if (input) input.oninput = e => this.setCouplingField(key, e.target.valueAsNumber);
    }
    const resetCoupling = $('#nine-axis-coupling-reset');
    if (resetCoupling) resetCoupling.onclick = () => this.resetCoupling();
    this.pad = $('#nine-axis-pad');
    this.pad.addEventListener('pointerdown', e => this.padPointerDown(e));
    this.pad.addEventListener('pointermove', e => this.padPointerMove(e));
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) this.pad.addEventListener(event, e => {
      if (this.padDrag?.id === e.pointerId) this.endPadDrag();
    });
    this.pad.addEventListener('keydown', e => this.padKeyDown(e));
    for (const b of document.querySelectorAll('[data-nine-level]')) b.onclick = () => this.selectLevel(b.dataset.nineLevel);
    $('#nine-axis-grid').onchange = e => { this.showGrid = e.target.checked; this.draw(); };
    $('#nine-axis-radius').oninput = e => { this.radius = e.target.valueAsNumber; $('#nine-axis-radius-value').textContent = this.radius + ' px'; };
    $('#nine-axis-reset').onclick = () => this.resetKeyform();
    $('#nine-axis-restore').onclick = () => this.restoreModel?.();
    $('#nine-axis-save').onclick = () => void this.save();
    this.view.addEventListener('pointerdown', e => this.pointerDown(e));
  }
  diagnostics() { return { loaded: !!this.doc, value: this.value, valueY: this.valueY, valueZ: this.valueZ, level: this.level, selected: this.selected, edited: [...this.edits.parts],
    secondaryCoupling: this.secondaryCoupling, secondaryCouplingAvailable: hasHeadSecondaryCoupling(this.doc, this.coupling),
    coupling: { ...this.coupling }, couplingReason: this.couplingDoc?.reason ?? null, basePose: { ...this.basePose },
    modes: this.modes?.map(({id, available, axes}) => ({id, available, ...axes})),
    matrix: this.doc ? { region: this.axes.region, x: this.axes.x, y: this.axes.y, completeCorners: this.axes.plane, dragging: !!this.padDrag } : null }; }
  async load(project, force = false, docId = this.docId, bindings) {
    const entry = project?.nineAxis;
    if (!force && !this.loadError && docId === this.docId && entry?.available && this.doc && this.project?.folder === project?.folder &&
        this.project?.nineAxis?.path === entry.path && this.version === entry.version) {
      this.project = project;
      return !!this.doc;
    }
    const pending = this.loadingEntry;
    if (!force && pending && entry?.available && pending.docId === docId && pending.folder === project.folder &&
        pending.entry.path === entry.path && pending.entry.version === entry.version) return false;
    this.loadingEntry = entry?.available ? { docId, folder: project.folder, entry } : null;
    const epoch = ++this.epoch, replacing = docId === this.docId && !!this.doc && entry?.available;
    const editSeq = this.edits?.editSeq;
    this.loadError = null;
    if (!replacing) {
      if (this.docId !== docId) this.levelSelection = null;
      this.docId = docId;
      this.project = project;
      this.version = entry?.version;
      this.clear();
    }
    this.toolbarChanged?.();
    this.loading = !!entry?.available;
    if (!entry?.available) {
      this.status(project ? `${project.displayName || project.name} 尚无头部九轴数据（${entry?.path ?? 'nine-axis/step01_preparation/deformers.json'}）` : '打开含头部九轴数据的项目后预览');
      return false;
    }
    this.status('正在读取头部九轴…');
    try {
      const r = await fetch('./api/studio/nine-axis/materials?' + new URLSearchParams({ folder: project.folder, path: entry.path, scene: 'studio', ...(bindings ? { bindings } : {}) })); if (!r.ok) throw Object.assign(Error((await r.json()).error ?? '头部九轴数据读取失败'), { status: r.status });
      const material = await r.json(), doc = validateHeadNineAxis(material.doc);
      if (epoch !== this.epoch) return false;
      if (material.version && material.version !== entry.version) throw Object.assign(Error('头部模型版本已更新'), { status: 409 });
      if (!Array.isArray(material.studioLayers)) throw Error('当前工作台服务版本较旧，无法读取共用图层。');
      const readImage = async (index, label) => {
        const b = await fetch(material.textures[index]);
        if (!b.ok) throw Error(label + '：贴图读取失败');
        return b.blob();
      };
      const labels = [...doc.parts.map(part => part.id), ...material.studioLayers.map(layer => layer.uuid)];
      const reads = await Promise.allSettled(labels.map(async (label, i) => createNineAxisBitmap(await readImage(i, label))));
      const failed = reads.find(read => read.status === 'rejected');
      if (failed || epoch !== this.epoch || (replacing && !force && (this.editing || this.edits.editSeq !== editSeq))) {
        for (const read of reads) if (read.status === 'fulfilled') read.value.close();
        if (failed) throw failed.reason;
        return false;
      }
      const images = reads.slice(0, doc.parts.length).map(read => read.value);
      const staticLayers = material.studioLayers.map((layer, index) => ({ ...layer, image: reads[doc.parts.length + index].value }));
      // Preview availability follows each composition's delivered axes.
      if (replacing) this.clear();
      this.project = project;
      this.couplingDefaults = resolveHeadSecondaryCoupling(doc);
      this.coupling = { ...this.couplingDefaults };
      this.author = material.author; this.version = material.version ?? entry.version;
      this.install(doc, images, true, staticLayers, material.paintStack);
      this.bindingsVersion = bindings;
      this.toolbarChanged?.();
      return true;
    } catch (e) {
      if (epoch === this.epoch) { this.loadError = e; this.status(e.message); }
      return false;
    }
    finally { if (epoch === this.epoch) { this.loading = false; this.loadingEntry = null; } }
  }
  clear() {
    this.author = null;
    this.couplingDoc = null;
    this.couplingDefaults = resolveHeadSecondaryCoupling(null);
    this.coupling = { ...this.couplingDefaults };
    this.appliedLevel = null;
    this.viewDrag?.();
    this.endPadDrag();
    this.view3?.clear(); this.doc = null; this.edits = new KeyformEdits(); this.selected = null; this.shownMasks.clear();
    this.styleKey = null;
    this.resetPose();
    $('#nine-axis-pose-reset').disabled = $('#nine-axis-secondary-coupling').disabled = true;
    const tuning = $('#nine-axis-coupling-tuning');
    if (tuning) tuning.hidden = true;
    $('#nine-axis-tree').replaceChildren(); $('#nine-axis-controls').hidden = true; this.overlay.replaceChildren();
    this.draw();
  }
  status(text) { $('#nine-axis-status').textContent = text; }
  install(doc, images, allowPlane = true, staticLayers = [], paintStack) {
    this.view3.install(doc, images, paintStack);
    this.view3.setStaticLayers(staticLayers);
    this.doc = doc;
    this.styleKey = null;
    this.projections = staticLayers.filter(layer => layer.projection);
    this.allowPlane = allowPlane;
    this.modes = nineAxisPreviewModes(doc, allowPlane);
    this.maxAuthoredScope = this.modes.findLast(mode => mode.available)?.scope ?? new Set();
    const selection = nextPreviewSelection(this.levelSelection, this.modes);
    const requested = this.selectionIntent?.nineLevel;
    if (this.modes.some(mode => mode.id === requested && mode.available)) selection.level = requested;
    this.levelSelection = selection; this.level = selection.level;
    if (this.fullHead) this.previewFullHead();
    this.applyLevelToLayers();
    this.resetPose();
    this.configureLevel();
    $('#nine-axis-pose-reset').disabled = false;
    $('#nine-axis-notes').textContent = doc.notes ?? '';
    $('#nine-axis-controls').hidden = false; this.status(`${doc.deformers.length} 个组变形器 · ${doc.parts.length} 个部件`);
    this.buildTree(); this.sync(); this.updateLayers();
  }
  installProjectionLayers(layers, images) {
    this.projections = layers.filter(layer => layer.projection);
    this.view3.setStaticLayers(layers.map((layer, i) => ({ ...layer, image: images[i] })).filter(layer => layer.image));
    this.styleKey = null;
  }
  applyLevelToLayers() {
    const level = this.selectionIntent?.nineLevel;
    if (!level || this.layers?.owner?.docId !== this.docId || !this.layers?.layers?.length ||
        !this.doc || !this.modes.some(mode => mode.id === level && mode.available)) return;
    const graph = this.layers.original;
    if (this.appliedLevel?.graph === graph && this.appliedLevel.level === level) return;
    const applied = this.appliedLevel?.level === level && this.appliedLevel.epoch === this.layers.epoch
      ? this.appliedLevel.uuids : new Set();
    this.appliedLevel = { graph, level, epoch: this.layers.epoch, uuids: applied };
    const included = new Set(levelParts(this.doc, level).map(part => part.id));
    const targets = new Map();
    for (const part of this.doc.parts) {
      if (!part.uuid || part.context || part.role === 'mask' || /^neck(?:\/|$)/.test(part.id)) continue;
      const key = normalizeLayerUuid(part.uuid);
      if (applied.has(key)) continue;
      const want = included.has(part.id) ? 'original' : false;
      if (targets.get(key) !== 'original') targets.set(key, want);
    }
    for (const layer of this.layers.layers) {
      const uuid = normalizeLayerUuid(layer.uuid);
      if (targets.has(uuid)) applied.add(uuid);
    }
    this.layers.setVisibleByUuids(this.docId, targets);
  }
  selectLevel(level) {
    if (!this.modes?.some(mode => mode.id === level && mode.available)) return;
    this.endPadDrag();
    this.levelSelection = { ...this.levelSelection, level }; this.level = level;
    this.configureLevel();
    this.levelChanged?.(level);
    this.applyLevelToLayers();
    this.sync();
    this.updateLayers();
  }
  configureLevel(preservePose = false) {
    this.mode = this.modes.find(mode => mode.id === this.level); this.axes = this.mode.axes;
    const ax = this.axes.x, ay = this.axes.y.min || this.axes.y.max ? this.axes.y : null;
    const keyButton = (k, set) => { const b = document.createElement('button'); b.textContent = (k > 0 ? '+' : '') + k; b.dataset.key = k; b.onclick = set; return b; };
    const configure = (el, axis) => { if (!el) return; el.min = axis.min; el.max = axis.max; el.disabled = axis.min === axis.max; };
    configure($('#nine-axis-angle-x'), ax); configure($('#nine-axis-angle-y'), this.axes.y);
    configure($('#nine-axis-angle-number'), ax); configure($('#nine-axis-angle-y-number'), this.axes.y);
    $('#nine-axis-keys').replaceChildren(...ax.keys.map(k => keyButton(k, () => this.setValue(k, 0))));
    $('#nine-axis-y').hidden = !ay;
    if (ay) {
      $('#nine-axis-keys-y').replaceChildren(...ay.keys.map(k => keyButton(k, () => this.setValue(0, k))));
    } else $('#nine-axis-keys-y').replaceChildren();
    this.installPad();
    const roll = headRollLimit(this.doc);
    $('#nine-axis-z').hidden = !roll;
    configure($('#nine-axis-angle-z'), { min: -roll, max: roll });
    this.syncCouplingControls();
    const rollValues = roll ? [-roll, 0, roll] : [];
    $('#nine-axis-keys-z').replaceChildren(...rollValues.map(k => keyButton(k, () => this.setRoll(k))));
    const shown = new Set(['ParamAngleX', ...(ay ? ['ParamAngleY'] : []), ...(roll ? ['ParamAngleZ'] : [])]);
    $('#nine-axis-other-params').textContent = (this.doc.parameters ?? []).filter(q => !shown.has(q.id)).map(q => `${q.name}（${q.id}）${q.status ?? ''}`).join(' · ');
    if (!preservePose) {
      const point = projectNineAxisAngles(this.axes, this.value, this.valueY);
      this.value = point.x; this.valueY = point.y;
    }
  }
  buildTree() {
    const all = nodes(this.doc), warps = new Set(this.doc.deformers.map(n => n.id));
    const make = p => {
      const row = document.createElement('div'); row.className = 'nine-part'; row.dataset.part = p.id;
      const tag = [warps.has(p.id) ? '父变形器' : '', p.role === 'mask' ? '蒙版' : '', clipLabel(p)].filter(Boolean).join(' · ');
      row.innerHTML = `${p.role === 'mask' ? '<input type="checkbox" title="预览变形蒙版">' : ''}<span>${esc(p.name ?? short(p.id))}</span><em>${esc(tag)}</em>`;
      row.onclick = e => { if (e.target.tagName !== 'INPUT') this.select(p.id); };
      const mask = row.querySelector('input');
      if (mask) mask.onchange = e => {
        e.target.checked ? this.shownMasks.add(p.id) : this.shownMasks.delete(p.id);
        this.draw();
      };
      const children = all.filter(n => n.parent === p.id);
      if (!children.length) return row;
      const branch = document.createElement('div'); branch.className = 'nine-branch'; branch.append(row);
      const nest = document.createElement('div'); nest.style.marginLeft = '14px'; nest.append(...children.map(make)); branch.append(nest); return branch;
    };
    $('#nine-axis-tree').replaceChildren(...all.filter(n => !n.parent).map(make));
  }
  select(id) { this.selected = this.selected === id ? null : id; this.sync(); }
  get pose() { return { x: this.value, y: this.valueY, z: this.valueZ }; }
  get rollLimit() { return headRollLimit(this.doc); }
  resetPose() {
    this.basePose = zeroPose();
    this.pointerXY = { x: 0, y: 0 };
    this.value = this.valueY = this.valueZ = 0;
  }
  centerPose() {
    this.manualPoseChanged?.();
    this.resetPose();
    this.syncPose(true);
  }
  syncCouplingControls() {
    const roll = headRollLimit(this.doc);
    const coupling = this.coupling ?? resolveHeadSecondaryCoupling(this.doc);
    const defaults = this.couplingDefaults ?? coupling;
    const secondary = $('#nine-axis-secondary-coupling');
    const available = hasHeadSecondaryCoupling(this.doc, coupling);
    secondary.disabled = !available;
    secondary.checked = this.secondaryCoupling;
    const block = $('#nine-axis-coupling-tuning');
    if (!block) return;
    block.hidden = !roll;
    if (!roll) return;
    const fill = (slider, value, [min, max]) => {
      slider.value = value;
      slider.style?.setProperty('--fill', (max > min ? 100 * (value - min) / (max - min) : 0) + '%');
    };
    for (const [id, key] of couplingFields) {
      const slider = $(`#nine-axis-coupling-${id}`), out = $(`#nine-axis-coupling-${id}-value`);
      const value = coupling[key];
      if (slider) fill(slider, value, HEAD_COUPLING_LIMITS[key]);
      if (out) {
        if (key === 'headXYToZ') out.value = `${value.toFixed(2)} (±${(value * roll).toFixed(1)}°)`;
        else if (key === 'curve') out.value = value.toFixed(2);
        else if (key === 'headXToZ') out.value = value > 0 ? `+${value.toFixed(2)}` : value < 0 ? value.toFixed(2) : '0';
        else out.value = `${Math.round(value)} ms`;
      }
    }
    const reason = $('#nine-axis-coupling-reason');
    if (reason) {
      const text = this.couplingDoc?.reason || '';
      reason.hidden = !text;
      reason.textContent = text;
    }
    const unchanged = couplingFields.every(([, key]) => Math.abs(coupling[key] - defaults[key]) < 1e-9);
    const resetBtn = $('#nine-axis-coupling-reset');
    if (resetBtn) resetBtn.disabled = unchanged;
  }
  setCouplingField(key, value) {
    if (!this.doc || !Number.isFinite(value)) return;
    const [min, max] = HEAD_COUPLING_LIMITS[key];
    const clamped = Math.max(min, Math.min(max, value));
    if (Math.abs(this.coupling[key] - clamped) < 1e-9) return;
    this.coupling = { ...this.coupling, [key]: clamped };
    this.syncCouplingControls();
    this.couplingChanged?.({ headOnly: true });
    this.draw({ reuseXY: true });
  }
  resetCoupling() {
    if (!this.doc) return;
    this.coupling = { ...this.couplingDefaults };
    this.syncCouplingControls();
    this.couplingChanged?.({ headOnly: true });
    this.draw({ reuseXY: true });
  }
  followDriver() {
    const limit = this.rollLimit;
    const ranges = { x: this.axes.x, y: this.axes.y, z: { min: -limit, max: limit } };
    const headLagMs = this.secondaryCoupling ? this.coupling.lagMs : 0;
    return { id: 'head', pose: this.pose, axes: this.axes,
      stepHeadZ: (current, target, elapsed) => settleHeadZ(current, target, elapsed, headLagMs),
      evaluate: xy => {
        if (xy) this.pointerXY = xy;
        const { x, y, z } = this.basePose;
        return evaluateHeadCoupledPose(this.doc, { x: x + this.pointerXY.x, y: y + this.pointerXY.y, z },
          { ranges, coupling: this.coupling, secondaryCoupling: this.secondaryCoupling });
      } };
  }
  setRoll(value) {
    if (!Number.isFinite(value)) return;
    const next = clampRoll(value, this.rollLimit);
    if (next === this.valueZ && next === this.basePose.z) return;
    this.manualPoseChanged?.();
    this.valueZ = this.basePose.z = next;
    this.syncPose();
  }
  setValue(x, y = this.basePose.y, preferredAxis) {
    if (!this.doc) return;
    const point = projectNineAxisAngles(this.axes, x, y, preferredAxis);
    if (!point) return;
    this.manualPoseChanged?.();
    this.pointerXY = { x: 0, y: 0 };
    Object.assign(this.basePose, point);
    this.value = point.x; this.valueY = point.y;
    this.syncPose();
  }
  queuePose() { this.draw({ reuseXY: true }); }
  installPad() {
    const a = this.axes;
    this.pad.dataset.region = a.region;
    const edge = side => Array.from({ length: 41 }, (_, i) => {
      const y = side * (i / 20 - 1);
      return `${50 + side * 40 * headSideLimit(y)},${50 - 40 * y}`;
    });
    $('#nine-axis-pad-plane').setAttribute('d', a.plane ? 'M' + [...edge(-1), ...edge(1)].join(' L') + ' Z' : '');
    // CSS shows the plane once this composition has both complete single axes.
    $('#nine-axis-pad-axis-y').setAttribute('d', `M50 ${a.y.max ? 10 : 50} V${a.y.min ? 90 : 50}`);
    const dots = [];
    const positions = [...a.x.keys.map(x => [x, 0]), ...a.y.keys.filter(Boolean).map(y => [0, y]), ...a.cornerKeys.map(k => k.split(',').map(Number))];
    for (const [x, y] of positions) {
      const dot = document.createElementNS(NS, 'circle'), p = this.padPosition(x, y);
      dot.setAttribute('cx', p.x); dot.setAttribute('cy', p.y); dot.setAttribute('r', 1); dots.push(dot);
    }
    $('#nine-axis-pad-keys').replaceChildren(...dots);
    const directions = { horizontal: '沿横线转头', 'horizontal-plus-positive-y': '沿横线转头，沿上半轴抬头', 'horizontal-plus-negative-y': '沿横线转头，沿下半轴低头', cross: '沿横线转头，沿纵线抬头或低头', plane: '在曲线范围内转头和俯仰，触边后沿边界滑动' };
    $('#nine-axis-pad-hint').textContent = directions[a.region] + '；方向键调整，Shift 加快，Home 回到正面';
    this.pad.setAttribute('aria-label', '头部角度：' + directions[a.region]);
  }
  padPosition(x, y) {
    const offset = (v, a) => {
      const limit = v < 0 ? -a.min : a.max;
      return limit ? 40 * Math.max(-1, Math.min(1, v / limit)) : 0;
    };
    return { x: 50 + offset(x, this.axes.x), y: 50 - offset(y, this.axes.y) };
  }
  padCoordinates(e) {
    const r = this.pad.getBoundingClientRect();
    const delta = (p, start, size) => Math.abs(p - start - size / 2) <= 3 ? 0 : (p - start - size / 2) / (size * .4);
    const x = delta(e.clientX, r.left, r.width), y = -delta(e.clientY, r.top, r.height);
    return { x: x * (x < 0 ? -this.axes.x.min : this.axes.x.max), y: y * (y < 0 ? -this.axes.y.min : this.axes.y.max) };
  }
  padPointerDown(e) {
    if (!this.doc || e.button !== 0 || this.padDrag) return;
    e.preventDefault(); e.stopPropagation(); this.pad.focus({ preventScroll: true });
    this.padDrag = { id: e.pointerId, axis: null }; this.pad.setPointerCapture(e.pointerId); this.padPointerMove(e);
  }
  padPointerMove(e) {
    if (!this.padDrag || this.padDrag.id !== e.pointerId) return;
    const p = this.padCoordinates(e), drag = this.padDrag;
    if (this.axes.plane) {
      const pointer = normalizedAngles(this.axes, p.x, p.y);
      const point = followHeadPointer(pointer, normalizedAngles(this.axes, this.basePose.x, this.basePose.y), drag.previous);
      drag.previous = pointer;
      const angles = headPreviewAngles(point, this.axes);
      this.setValue(angles.x, angles.y);
      return;
    }
    if (!this.axes.plane && !drag.axis) {
      const point = projectNineAxisAngles(this.axes, p.x, p.y);
      if (point.x || point.y) drag.axis = point.y ? 'y' : 'x';
    }
    this.setValue(drag.axis === 'y' ? 0 : p.x, drag.axis === 'x' ? 0 : p.y, drag.axis);
  }
  endPadDrag() {
    const drag = this.padDrag; this.padDrag = null;
    if (drag && this.pad.hasPointerCapture(drag.id)) this.pad.releasePointerCapture(drag.id);
  }
  padKeyDown(e) {
    const step = e.altKey ? .1 : e.shiftKey ? 5 : 1;
    const arrows = { ArrowLeft: [-step, 0, 'x'], ArrowRight: [step, 0, 'x'], ArrowUp: [0, step, 'y'], ArrowDown: [0, -step, 'y'] };
    if (e.key === 'Home') this.centerPose();
    else if (e.key === 'Escape') this.endPadDrag();
    else if (arrows[e.key]) { const [x, y, axis] = arrows[e.key]; this.setValue(this.basePose.x + x, this.basePose.y + y, axis); }
    else return;
    e.preventDefault(); e.stopPropagation();
  }
  // The keyform being edited: an X key while Y is 0, a Y key while X is 0, or a corner both are on.
  onKey() {
    if (this.authoring === false || this.physicsMode || this.following || this.valueZ) return undefined;
    const p = this.part(); if (!p) return undefined;
    if (this.mode && !this.mode.scope.has(p.id)) return undefined;
    if (p.id.startsWith('__kra__/')) return undefined;
    if (/^neck(?:\/|$)/.test(p.id)) return undefined;
    const on = (axis, v) => keyValues(p, axis).find(k => Math.abs(k - v) < 1e-6);
    if (!this.valueY) { const key = on('x', this.value); return key === undefined ? undefined : { forms: p.keyforms, key, label: 'X ' + sign(key) }; }
    if (!this.value) { const key = on('y', this.valueY); return key === undefined ? undefined : { forms: p.keyformsY, key, label: 'Y ' + sign(key) }; }
    const x = on('x', this.value), y = on('y', this.valueY), key = `${x},${y}`;
    return p.keyformsXY?.[key] ? { forms: p.keyformsXY, key, label: `XY ${sign(x)} ${sign(y)}` } : undefined;
  }
  part() { return this.doc && nodes(this.doc).find(p => p.id === this.selected); }
  get editingKeyform() { return !!this.viewDrag || !!(this.showGrid && this.selected && this.onKey()); }
  syncPose(reset = false) {
    if (!this.doc) return;
    if (this.linked) this.linkedPose?.(this.pose, reset);
    this.syncAngles(); this.syncSelection(); this.draw({ reuseXY: true });
  }
  receivePose({ x, y, z }) {
    if (!this.doc) return;
    if (x === this.value && y === this.valueY && z === this.valueZ) return;
    this.value = x; this.valueY = y; this.valueZ = z;
    if (this.authoring || this.physicsMode) this.syncAngles();
  }
  syncAngles() {
    if (!this.doc) return;
    const { x, y, z } = this.pose;
    const rx = Number(x.toFixed(1)), ry = Number(y.toFixed(1)), rz = Number(z.toFixed(1));
    const fill = (slider, value, min, max) => {
      if (!slider) return;
      slider.value = value;
      slider.style.setProperty('--fill', (max > min ? 100 * (value - min) / (max - min) : 0) + '%');
    };
    const roll = this.rollLimit;
    fill($('#nine-axis-angle-x'), rx, this.axes.x.min, this.axes.x.max);
    fill($('#nine-axis-angle-y'), ry, this.axes.y.min, this.axes.y.max);
    fill($('#nine-axis-angle-z'), rz, -roll, roll);
    const xInput = $('#nine-axis-angle-number'), yInput = $('#nine-axis-angle-y-number');
    if (document.activeElement !== xInput) xInput.value = rx;
    if (document.activeElement !== yInput) yInput.value = ry;
    $('#nine-axis-angle-z-value').value = sign(rz) + '°';
    if (this.physicsMode) this.physics?.updateReferenceAxis();
    const handle = this.padPosition(x, y);
    $('#nine-axis-pad-handle').style.left = handle.x + '%'; $('#nine-axis-pad-handle').style.top = handle.y + '%';
    this.pad.setAttribute('aria-label', `头部角度：X ${rx}，Y ${ry}`);
    for (const b of $('#nine-axis-keys').children) b.classList.toggle('active', Math.abs(y) < 0.05 && Math.abs(Number(b.dataset.key) - x) < 0.05);
    for (const b of $('#nine-axis-keys-y').children) b.classList.toggle('active', Math.abs(x) < 0.05 && Math.abs(Number(b.dataset.key) - y) < 0.05);
    for (const b of $('#nine-axis-keys-z').children) {
      const active = Math.abs(Number(b.dataset.key) - z) < 0.05;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    }
  }
  syncSelection() {
    const p = this.part(), key = this.onKey();
    $('#nine-axis-selection').hidden = !p;
    if (p) {
      $('#nine-axis-selected-name').textContent = p.id;
      const ys = (p.keyformsY ? ` · Y ${keyValues(p, 'y').map(sign).join(' / ')}` : '') + (p.keyformsXY ? ` · 斜向 ${Object.keys(p.keyformsXY).length} 角` : '');
      const extra = [p.role === 'mask' ? '蒙版（不绘制，只裁切其他部件）' : '', clipLabel(p), p.status ?? ''].filter(Boolean).map(t => ' · ' + t).join('');
      $('#nine-axis-selected-info').textContent = `变形器 ${p.cols}×${p.rows} · 关键形 X ${keyValues(p).map(sign).join(' / ')}${ys}${extra}`;
      $('#nine-axis-edit-hint').textContent = this.following ? '关闭九轴随动后可编辑网格' : this.valueZ ? '将角度 Z 归零后可编辑变形网格' : key === undefined ? /^neck(?:\/|$)/.test(p.id) ? '脖子保持固定；调整脸与它的覆盖衔接' : '停在关键形上（点上方的度数按钮，另一角度为 0；或两个角度都在关键形上的斜向角）才能拖动控制点' : `正在编辑关键形 ${key.label}：拖动控制点，软选择半径内的点随之移动`;
      if (key && this.showGrid && this.physics?.simulation && this.physics.enabled.checked)
        $('#nine-axis-edit-hint').textContent += ' · 编辑时暂停物理效果';
      $('#nine-axis-reset').disabled = key === undefined || !this.edits.changes.has(p.id + '@' + key.label);
    }
  }
  sync() {
    if (!this.doc) return;
    this.syncAngles(); this.syncSelection();
    for (const b of document.querySelectorAll('[data-nine-level]')) {
      const mode = this.modes.find(mode => mode.id === b.dataset.nineLevel);
      b.disabled = !mode?.available;
      b.classList.toggle('active', mode?.available && mode.id === this.level);
      b.setAttribute('aria-pressed', String(!!mode?.available && mode.id === this.level));
      b.title = mode?.available ? mode.title : '尚无此组合的制作数据';
    }
    const visible = new Set(levelParts(this.doc, this.level).map(p => p.id));
    const dirty = this.edits.parts;
    for (const row of document.querySelectorAll('.nine-part')) { row.classList.toggle('selected', row.dataset.part === this.selected); row.classList.toggle('outside', ![...descendants(this.doc, row.dataset.part)].some(id => visible.has(id))); row.classList.toggle('edited', dirty.has(row.dataset.part)); }
    $('#nine-axis-dirty').hidden = !dirty.size; $('#nine-axis-dirty').textContent = `已修改 ${dirty.size} 个变形器，尚未保存`;
    $('#nine-axis-save').disabled = !dirty.size || !!this.edits.saving;
    this.draw();
  }
  updateLayers() {
    if (!this.inSharedPreview || !this.doc) return;
    const overrides = layerStyleOverrides(this.layers, this.project, this.doc);
    const key = JSON.stringify(overrides);
    if (key !== this.styleKey) {
      this.styleKey = key;
      this.view3.setLayerStyles(new Map(overrides));
    }
    this.draw({ reuseXY: true });
  }
  focusRect() {
    if (!this.doc) return;
    if (this.doc.view) return this.doc.view;
    const [width, height] = this.doc.canvas ?? [this.stage.source?.w, this.stage.source?.h];
    if (width > 0 && height > 0) return { x: 0, y: 0, width, height };
  }
  draw({ reuseXY = false } = {}) {
    if (!this.inSharedPreview && !this.linked) return;
    if (!reuseXY) this.view3.invalidatePose();
    this.requestDraw();
  }
  present() {
    if (this.linked || !this.inSharedPreview || !this.active || !this.doc) return false;
    const frame = this.stage.canvasFrame();
    const physics = this.physics?.evaluator;
    if (this.authoring !== false && !this.physicsMode && (this.selected || this.overlay?.firstChild)) {
      const { width } = this.stage.viewport;
      if (width) this.drawOverlay(frame.x0, frame.y0, frame.width / width);
    }
    const managedUuids = new Set((this.layers?.layers ?? []).map(layer => normalizeLayerUuid(layer.uuid ?? layer.id)).filter(Boolean));
    const shown = new Set(this.doc.parts.filter(part => {
      if (part.role === 'mask') {
        return this.authoring !== false && !this.physicsMode && (part.id === this.selected || this.shownMasks.has(part.id));
      }
      if (part.uuid && managedUuids.has(normalizeLayerUuid(part.uuid))) {
        return this.layerVisible(part);
      }
      return this.mode.scope.has(part.id) && this.layerVisible(part);
    }).map(part => part.id));
    const deformScope = this.maxAuthoredScope?.size ? this.maxAuthoredScope : this.mode.scope;
    this.view3.draw(frame, this.value, this.valueY, shown, undefined, this.valueZ, { reuseXY: true, physics, showShadows: this.showShadows,
      deform: part => deformScope.has(part.id) && authoredPreviewPart(part) });
    if (this.physicsMode) this.drawPhysicsAnchors(frame, shown);
    return true;
  }
  configurePhysicsAnchors(primitives) {
    this.anchorGroup?.remove();
    this.anchorGroup = document.createElementNS(NS, 'g');
    this.anchorGroup.setAttribute('class', 'physics-anchor');
    this.anchorMarks = new Map(primitives.map(p => {
      const mark = document.createElementNS(NS, 'g'), line = Array.isArray(p.anchor[0]) ? document.createElementNS(NS, 'line') : null;
      if (line) mark.append(line);
      const dots = Array.from({ length: line ? 2 : 1 }, () => {
        const dot = document.createElementNS(NS, 'circle'); dot.setAttribute('r', 4); mark.append(dot); return dot;
      });
      this.anchorGroup.append(mark);
      return [p.partId, { mark, line, dots, part: this.doc.parts.find(part => part.id === p.partId) }];
    }));
    if (this.physicsMode) this.overlay.append(this.anchorGroup);
  }
  drawPhysicsAnchors(frame, shown, pose = this.view3.xyPose, mount) {
    const group = this.anchorGroup;
    if (!group) return;
    const width = this.stage.viewport.width, physics = this.physics?.simulation?.evaluator();
    const visible = !!(width && pose && physics && this.physics.anchors.checked);
    group.style.display = visible ? '' : 'none';
    if (!visible) return;
    const step = frame.width / width;
    const anchors = new Map(physics.anchors(pose.deform).map(a => [a.partId, a.points]));
    for (const [id, { mark, line, dots, part }] of this.anchorMarks) {
      const anchor = anchors.get(id);
      mark.style.display = anchor && shown.has(id) ? '' : 'none';
      if (mark.style.display) continue;
      const rolled = rollEvaluatedPoints(this.doc, part, anchor, this.valueZ);
      const points = mount ? mount.transformPoints(rolled) : rolled;
      const x = i => (points[i * 2] - frame.x0) / step, y = i => (points[i * 2 + 1] - frame.y0) / step;
      for (let i = 0; i < dots.length; i++) {
        dots[i].setAttribute('cx', x(i)); dots[i].setAttribute('cy', y(i));
      }
      if (line) {
        line.setAttribute('x1', x(0)); line.setAttribute('y1', y(0));
        line.setAttribute('x2', x(1)); line.setAttribute('y2', y(1));
      }
    }
  }
  layerVisible(part) {
    return part.role === 'mask' || !this.view3.native || this.view3.nativeOpacity.has(part.id);
  }
  drawOverlay(x0, y0, s) {
    const p = this.part();
    if (!p || this.following || this.valueZ || !this.showGrid || !this.layerVisible(p) || !this.mode.scope.has(p.id)) {
      if (this.overlay.firstChild) this.overlay.replaceChildren();
      return;
    }
    const pts = evaluatePoints(this.doc, p, this.value, this.valueY), curve = evaluatePoints(this.doc, p, this.value, this.valueY, 5), X = i => (pts[i * 2] - x0) / s, Y = i => (pts[i * 2 + 1] - y0) / s, c = p.cols * 5 + 1, at = i => `${((curve[i * 2] - x0) / s).toFixed(1)},${((curve[i * 2 + 1] - y0) / s).toFixed(1)} `;
    let d = '';
    for (let j = 0; j <= p.rows; j++) { d += 'M'; for (let i = 0; i < c; i++) d += at(j * 5 * c + i); }
    for (let i = 0; i <= p.cols; i++) { d += 'M'; for (let j = 0; j <= p.rows * 5; j++) d += at(j * c + i * 5); }
    const editable = this.onKey() !== undefined, path = document.createElementNS(NS, 'path'); path.setAttribute('d', d); path.setAttribute('class', 'nine-grid');
    const dots = document.createElementNS(NS, 'g'); dots.setAttribute('class', editable ? 'nine-points editable' : 'nine-points');
    for (let i = 0; i < pts.length / 2; i++) { const e = document.createElementNS(NS, 'circle'); e.setAttribute('cx', X(i)); e.setAttribute('cy', Y(i)); e.setAttribute('r', 3); e.dataset.index = i; dots.append(e); }
    this.overlay.replaceChildren(path, dots);
  }
  pointerDown(e) {
    if (!this.doc || !this.active || e.button !== 0 || this.viewDrag || e.target.dataset?.index === undefined) return;
    const index = e.target.dataset?.index, key = this.onKey(), p = this.part();
    if (!p || key === undefined) return;
    e.preventDefault();
    const s = this.stage.canvasFrame().width / this.view.getBoundingClientRect().width, start = [e.clientX, e.clientY];
    this.view.setPointerCapture(e.pointerId);
    const from = key.forms[key.key];
    const world = from.map(([px, py]) => parentPoint(this.doc, p, this.value, this.valueY, px, py));
    const move = ev => { const moved = dragKeyform(world, Number(index), (ev.clientX - start[0]) * s, (ev.clientY - start[1]) * s, this.radius);
      const wasDirty = this.edits.changes.size;
      this.edits.write(p.id, key, moved.map(([px, py]) => parentPoint(this.doc, p, this.value, this.valueY, px, py, true))); if (!wasDirty) this.toolbarChanged?.(); this.draw(); };
    const endEvents = ['pointerup', 'pointercancel', 'lostpointercapture'];
    const up = () => {
      this.view.removeEventListener('pointermove', move);
      for (const event of endEvents) this.view.removeEventListener(event, up);
      this.viewDrag = null;
      if (this.view.hasPointerCapture(e.pointerId)) this.view.releasePointerCapture(e.pointerId);
      this.sync();
    };
    this.viewDrag = up;
    this.view.addEventListener('pointermove', move);
    for (const event of endEvents) this.view.addEventListener(event, up);
  }
  resetKeyform() {
    const p = this.part(), key = this.onKey(); if (!p || key === undefined) return;
    this.edits.reset(p.id, key); this.toolbarChanged?.();
    this.sync();
  }
  async save() {
    const edits = this.edits;
    if (this.physicsMode || !this.project || !edits.changes.size || edits.saving) return;
    const snapshot = edits.snapshot(this.docId);
    const current = () => this.docId === snapshot.docId && this.edits === edits;
    this.sync();
    try {
      validateHeadNineAxis(this.doc);
      const geometry = new Map(nodes(this.doc).map(node => [node.id, node]));
      const apply = node => { const rendered = geometry.get(node.id); return { ...node, keyforms: rendered.keyforms, ...(rendered.keyformsY ? { keyformsY: rendered.keyformsY } : {}), ...(rendered.keyformsXY ? { keyformsXY: rendered.keyformsXY } : {}) }; };
      const document = this.author ? { ...this.author, parts: this.author.parts.map(apply), deformers: this.author.deformers.map(apply) } : this.doc;
      const response = await fetch('./api/studio/nine-axis/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        folder: this.project.folder, dir: this.project.dir, path: this.project.nineAxis.path, version: this.version, document,
      }) });
      const saved = await response.json();
      if (!current()) return;
      if (!response.ok || typeof saved.version !== 'string' || !saved.version) throw Error(saved.error ?? '九轴保存失败');
      this.version = this.project.nineAxis.version = saved.version;
      edits.acknowledge(snapshot);
      this.status(edits.changes.size ? '已保存提交的变形，仍有未保存的修改' : '九轴变形已保存');
    } catch (error) { if (current()) this.error(error.message); }
    finally { edits.saving = null; if (current()) { this.sync(); this.toolbarChanged?.(); } }
  }
  get editing() { return !!(this.edits.changes.size || this.edits.saving || this.padDrag || this.viewDrag); }

  async refresh(next, docId, force = false, bindings) {
    const preserve = this.docId === docId && !!this.doc;
    if (preserve && this.editing && !force) return false;
    const pose = this.pose, { basePose, pointerXY } = this;
    const committed = await this.load(next, force, docId, bindings);
    if (!committed || !this.doc || this.docId !== docId || this.project !== next) return false;
    if (preserve) {
      const baseXY = projectNineAxisAngles(this.axes, basePose.x, basePose.y);
      const poseXY = projectNineAxisAngles(this.axes, pose.x, pose.y);
      this.basePose = { ...baseXY, z: clampRoll(basePose.z, this.rollLimit) };
      this.pointerXY = pointerXY;
      this.receivePose({ ...poseXY, z: clampRoll(pose.z, this.rollLimit) });
      this.syncPose();
    }
    return true;
  }

  setCoupling(document) {
    this.couplingDoc = document;
    this.couplingDefaults = resolveHeadSecondaryCoupling(document ?? this.doc);
    this.coupling = { ...this.couplingDefaults };
    this.syncCouplingControls();
    this.couplingChanged?.({ headOnly: true });
  }
  previewFullHead() { this.level = this.modes.findLast(mode => mode.available)?.id ?? this.level; }
  activate(authoring, inSharedPreview = authoring, physicsMode = false, following = false, linked = false) {
    const active = inSharedPreview;
    if (active === this.active && authoring === this.authoring && physicsMode === this.physicsMode &&
        following === this.following && linked === this.linked) return;
    const workspaceChanged = authoring !== this.authoring || physicsMode !== Boolean(this.physicsMode) || linked !== this.linked;
    const fullHead = !authoring && (linked || physicsMode);
    const levelChanged = active && (fullHead !== this.fullHead || !this.active);
    this.linked = linked;
    this.physicsMode = physicsMode; this.authoring = authoring; this.following = following;
    this.active = active; this.inSharedPreview = inSharedPreview; this.fullHead = fullHead;
    this.physics?.setActive(active, physicsMode);
    if (workspaceChanged) {
      this.viewDrag?.(); this.endPadDrag(); this.overlay.replaceChildren();
      if (physicsMode && this.anchorGroup) this.overlay.append(this.anchorGroup);
    }
    if (levelChanged && this.doc) {
      if (fullHead) this.previewFullHead();
      else this.level = this.levelSelection.level;
      this.configureLevel(true);
    }
    if (!active) { this.viewDrag?.(); this.endPadDrag(); }
    this.syncAngles(); this.syncSelection();
    this.updateLayers();
  }
}
