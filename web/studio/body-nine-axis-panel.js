import { bodyCapabilities, evaluateHeadMountPose, validateBodyNineAxis } from './body-nine-axis-model.js';
import { BodyNineAxisRenderer, createNineAxisBitmap, shownBodyParts } from './body-nine-axis-render.js';
import { bodyRigPose } from './body-nine-axis-rig.js';
import { headRollLimit, nineAxisCapabilities, validateHeadNineAxis } from './nine-axis-model.js';
import { nineAxisPreviewModes } from './nine-axis-preview.js';
import { constrainHeadPoint, headPointerPosition, headPreviewAngles, headRollInputBlocked } from '../head-motion.js';

const axes = ['x', 'y', 'z'];
const zero = () => ({ x: 0, y: 0, z: 0 });
const available = axis => !!axis && axis.min < axis.max;
const clamp = (value, axis) => Math.min(axis.max, Math.max(axis.min, value));
const axisValue = (value, axis) => value * (value < 0 ? -axis.min : axis.max);
const $ = selector => document.querySelector(selector);
const el = name => $('#body-nine-axis-' + name);
const format = value => String(Math.round(value * 10) / 10);
const uuid = value => value.replace(/[{}]/g, '').toLowerCase();
const svgNS = 'http://www.w3.org/2000/svg';

export class BodyNineAxisPanel {
  constructor({ stage, layers, toolbarChanged }) {
    Object.assign(this, { stage, layers, toolbarChanged });
    this.view = new BodyNineAxisRenderer(stage.canvas, stage.renderer);
    this.overlay = $('#nine-axis-overlay');
    this.active = this.editor = this.following = false;
    this.pose = zero();
    this.headPose = zero();
    this.target = zero();
    this.rollKeys = new Set();
    this.level = 'full';
    this.showHead = this.showShadows = true;
    this.showRig = false;

    for (const axis of axes) el(axis).oninput = event => this.setAxis(axis, event.target.valueAsNumber);
    for (const button of document.querySelectorAll('[data-body-level]')) {
      button.onclick = () => { this.level = button.dataset.bodyLevel; this.syncControls(); this.draw(); };
    }
    el('reset').onclick = () => { this.resetPose(); this.syncPose(); this.draw(); };
    el('show-head').onchange = event => { this.showHead = event.target.checked; this.draw(); };
    el('show-rig').onchange = event => { this.showRig = event.target.checked; this.draw(); };
    document.addEventListener('pointermove', event => this.trackPointer(event), { passive: true });
    document.addEventListener('keydown', event => this.keyDown(event));
    document.addEventListener('keyup', event => {
      this.rollKeys.delete(event.key.toLowerCase());
      this.fastRoll = event.shiftKey;
    });
    window.addEventListener('blur', () => this.stopInput());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stopInput(); });
  }

  async load(project) {
    const entry = project?.bodyNineAxis;
    if (entry?.available && this.project?.folder === project.folder &&
        this.project.bodyNineAxis?.path === entry.path && this.project.bodyNineAxis.version === entry.version &&
        (this.doc || this.loading)) {
      this.project = project;
      this.updateLayers();
      return;
    }
    this.clear();
    this.project = project;
    if (!entry?.available) {
      el('status').textContent = project ? '当前项目尚无身体九轴数据' : '打开含身体九轴数据的项目后预览';
      this.toolbarChanged?.();
      return;
    }
    const request = new AbortController();
    this.loading = request;
    el('status').textContent = '正在读取身体九轴…';
    const images = [];
    try {
      const q = new URLSearchParams({ folder: project.folder, path: entry.path });
      const response = await fetch('./api/studio/body-nine-axis/materials?' + q, { signal: request.signal });
      const material = await response.json();
      if (!response.ok) throw Error(material.error ?? '身体九轴数据读取失败');
      const doc = validateBodyNineAxis(material.doc);
      const headDoc = material.headDoc && validateHeadNineAxis(material.headDoc);
      const bitmaps = await Promise.allSettled(
        [...material.textures, ...material.headTextures, ...material.studioTextures].map(async url => {
          if (!url) return null;
          const response = await fetch(url, { signal: request.signal });
          if (!response.ok) throw Error('身体九轴贴图读取失败');
          const bitmap = await createNineAxisBitmap(await response.blob());
          images.push(bitmap);
          return bitmap;
        }),
      );
      if (request.signal.aborted) return;
      const failed = bitmaps.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      const textures = bitmaps.map(result => result.value);
      const bodyEnd = material.textures.length, headEnd = bodyEnd + material.headTextures.length;
      this.view.install(doc, textures.slice(0, bodyEnd), material.paintStack, headDoc, textures.slice(bodyEnd, headEnd));
      this.studioLayers = material.studioLayers;
      this.view.setStaticLayers(this.studioLayers.map((layer, i) => ({ ...layer, image: textures[headEnd + i] })).filter(layer => layer.image));
      this.images = images;
      this.doc = doc;
      this.rig = material.rig;
      this.bodyAxes = bodyCapabilities(doc);
      this.headAxes = headDoc && (nineAxisPreviewModes(headDoc).findLast(mode => mode.available)?.axes ?? nineAxisCapabilities(headDoc));
      this.headRoll = headRollLimit(headDoc);
      this.level = doc.levels.some(level => level.id === 'full') ? 'full' : doc.levels[0].id;
      const authored = axes.filter(axis => available(this.bodyAxes[axis])).map(axis => axis.toUpperCase());
      const stageName = entry.stage === 'bodyXyz' ? '身体九轴绑定' : '身体素材准备';
      el('status').textContent = [stageName, authored.length ? '已制作 ' + authored.join('、') : '暂无已制作轴向',
        doc.parts.filter(part => !part.role).length + ' 个部件'].join(' · ');
      const notes = (doc.notes ?? '').split(/\r?\n/).filter(line =>
        !(authored.length && line.startsWith('身体九轴 neutral；') && line.endsWith('尚未制作。'))).join('\n').trim();
      el('notes').textContent = notes;
      el('notes').hidden = !notes;
      this.configureControls();
      this.updateLayers();
      this.toolbarChanged?.();
    } catch (error) {
      if (!request.signal.aborted) {
        this.view.clear();
        el('status').textContent = error.message;
        this.toolbarChanged?.();
      }
    } finally {
      if (this.images !== images) for (const image of images) image.close();
      if (this.loading === request) this.loading = undefined;
    }
  }

  clear() {
    this.loading?.abort();
    this.loading = undefined;
    this.stopInput();
    this.resetPose();
    this.view.clear();
    for (const image of this.images ?? []) image.close();
    this.images = this.doc = this.rig = this.headAxes = this.bodyAxes = this.studioLayers = this.styleKey = undefined;
    this.headRoll = 0;
    this.showHead = true;
    this.showRig = false;
    this.rigOverlay?.remove();
    this.rigOverlay = undefined;
    el('controls').hidden = el('notes').hidden = true;
    el('reset').disabled = true;
    this.draw();
  }

  resetPose() {
    this.pose = zero();
    this.target = zero();
    this.headPose = zero();
    this.headTarget = undefined;
  }

  hasAuthoredAxes() { return axes.some(axis => available(this.bodyAxes?.[axis])); }

  hasShadows() {
    return this.doc?.parts.some(part => part.shadow) || this.view.headDoc?.parts.some(part => part.shadow) ||
      this.studioLayers?.some(layer => layer.projection);
  }

  configureControls() {
    for (const axis of axes) {
      const spec = this.bodyAxes[axis], slider = el(axis);
      slider.min = spec.min;
      slider.max = spec.max;
      slider.disabled = !available(spec);
      el(axis + '-keys').replaceChildren(...(slider.disabled ? [] : spec.keys.map(key => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.key = key;
        button.textContent = key > 0 ? '+' + key : String(key);
        button.onclick = () => this.setAxis(axis, key);
        return button;
      })));
    }
    el('reset').disabled = false;
    el('show-head').checked = this.showHead;
    el('show-rig').disabled = !this.rig;
    el('show-rig').checked = this.showRig;
    el('controls').hidden = false;
    this.syncControls();
    this.syncPose();
  }

  syncControls() {
    for (const button of document.querySelectorAll('[data-body-level]')) {
      button.disabled = !this.doc.levels.some(level => level.id === button.dataset.bodyLevel);
      const selected = button.dataset.bodyLevel === this.level;
      button.setAttribute('aria-pressed', selected);
      button.classList.toggle('active', selected);
    }
  }

  syncPose() {
    for (const axis of axes) {
      const value = this.pose[axis], spec = this.bodyAxes?.[axis], slider = el(axis);
      slider.value = value;
      slider.style.setProperty('--fill', (available(spec) ? 100 * (value - spec.min) / (spec.max - spec.min) : 0) + '%');
      el(axis + '-value').textContent = format(value);
      for (const button of el(axis + '-keys').children) {
        const selected = value === Number(button.dataset.key);
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', selected);
      }
    }
  }

  setAxis(axis, value) {
    if (!available(this.bodyAxes?.[axis]) || !Number.isFinite(value)) return;
    this.target[axis] = this.pose[axis] = clamp(value, this.bodyAxes[axis]);
    this.syncPose();
    this.draw();
  }

  activate(editor, following) {
    const active = editor || following;
    if (this.active === active && this.editor === editor && this.following === following) return;
    this.active = active;
    this.editor = editor;
    this.following = following;
    this.stopInput();
    $('#nine-axis-view').hidden = !active;
    $('#nine-axis-hud').hidden = active;
    if (!editor) { this.rigOverlay?.remove(); this.rigOverlay = undefined; }
    if (active) this.updateLayers();
  }

  stopInput() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = this.frameTime = undefined;
    this.headTarget = undefined;
    this.target = { ...this.pose };
    this.rollKeys.clear();
    this.fastRoll = false;
  }

  trackPointer(event) {
    if (!this.active || !this.following || !this.doc || document.hidden || event.buttons ||
        event.pointerType === 'touch' || document.querySelector('dialog[open]')) return;
    const point = headPointerPosition(event.clientX, event.clientY, innerWidth, innerHeight);
    this.target.x = axisValue(point.x, this.bodyAxes.x);
    this.target.y = axisValue(point.y, this.bodyAxes.y);
    this.headTarget = this.headAxes && headPreviewAngles(this.headAxes.plane ? constrainHeadPoint(point) : point, this.headAxes);
    this.schedule();
  }

  keyDown(event) {
    const key = event.key.toLowerCase();
    if (!this.active || !this.doc || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey ||
        headRollInputBlocked(event.target)) return;
    this.fastRoll = event.shiftKey;
    if ((key !== 'a' && key !== 'd') || (!available(this.bodyAxes.z) && !this.headRoll)) return;
    event.preventDefault();
    if (event.repeat) return;
    this.rollKeys.add(key);
    if (this.rollKeys.size === 1) this.turn((key === 'a' ? -1 : 1) * (this.fastRoll ? 5 : 1));
    this.schedule();
  }

  turn(delta) {
    this.pose.z = clamp(this.pose.z + delta, this.bodyAxes.z);
    this.headPose.z = clamp(this.headPose.z + delta, { min: -this.headRoll, max: this.headRoll });
    this.syncPose();
    this.draw();
  }

  schedule() {
    this.frame ??= requestAnimationFrame(time => this.animate(time));
  }

  animate(time) {
    this.frame = undefined;
    if (!this.active || !this.doc || document.hidden) { this.stopInput(); return; }
    const elapsed = Math.min(50, time - (this.frameTime ?? time - 16));
    this.frameTime = time;
    let pending = false, changed = false;
    const ease = 1 - Math.exp(-elapsed / 70);
    for (const [pose, target] of [[this.pose, this.target], [this.headPose, this.headTarget]]) {
      if (!target) continue;
      for (const axis of ['x', 'y']) {
        const delta = target[axis] - pose[axis];
        if (!delta) continue;
        pose[axis] = Math.abs(delta) < .02 ? target[axis] : pose[axis] + delta * ease;
        changed = true;
        pending ||= pose[axis] !== target[axis];
      }
    }
    if (this.rollKeys.size && headRollInputBlocked(document.activeElement)) this.rollKeys.clear();
    if (this.rollKeys.size === 1) {
      const delta = (this.rollKeys.has('a') ? -1 : 1) * elapsed * (this.fastRoll ? .072 : .036);
      this.turn(delta);
    } else if (changed) { this.syncPose(); this.draw(); }
    if (pending || this.rollKeys.size) this.schedule();
    else this.frameTime = undefined;
  }

  updateLayers() {
    if (!this.active || !this.doc) return;
    const baseline = new Map((this.layers.original ?? []).map(layer => [layer.id, layer]));
    const sameSource = this.project.files?.document?.path === this.doc.source?.document;
    const overrides = (this.layers.session ? this.layers.previewLayers() : []).flatMap(layer => {
      const before = baseline.get(layer.id);
      const styles = {};
      for (const field of ['visible', 'opacity', 'blend', 'inheritAlpha', 'passThrough']) {
        if (layer[field] !== undefined && (sameSource || before && before[field] !== layer[field])) {
          styles[field] = field === 'opacity' ? layer[field] / 255 : layer[field];
        }
      }
      return Object.keys(styles).length ? [[uuid(layer.uuid ?? layer.id), styles]] : [];
    });
    const key = JSON.stringify(overrides);
    if (key !== this.styleKey) {
      this.styleKey = key;
      this.view.setLayerStyles(new Map(overrides));
    }
    this.draw();
  }

  draw() { if (this.active) this.stage.render(); }

  present() {
    if (!this.active || !this.doc) return false;
    const frame = this.stage.canvasFrame();
    const level = this.editor ? this.level : this.doc.levels.some(level => level.id === 'full') ? 'full' : this.level;
    this.view.draw(frame, this.pose.x, this.pose.y, this.pose.z, shownBodyParts(this.doc, level),
      { head: this.headPose, showHead: !this.editor || this.showHead, showShadows: this.showShadows });
    this.drawRig(frame);
    return true;
  }

  drawRig(frame) {
    if (!this.editor || !this.rig || !this.showRig) {
      this.rigOverlay?.remove();
      this.rigOverlay = undefined;
      return;
    }
    const rig = bodyRigPose(this.rig, this.rig.solveY, this.rig.diagnostics, this.pose.y);
    const mount = evaluateHeadMountPose(this.doc, this.pose.x, this.pose.y, this.pose.z);
    const width = this.stage.viewport.width;
    const scale = width / frame.width;
    const x = value => (value - frame.x0) * scale, y = value => (value - frame.y0) * scale;
    const svg = (name, attributes) => {
      const node = document.createElementNS(svgNS, name);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      return node;
    };
    const line = points => svg('polyline', { points: points.map(point => [x(point[0]), y(point[1])]).join(' ') });
    const dot = (point, r = 4) => svg('circle', { cx: x(point[0]), cy: y(point[1]), r });
    const head = mount?.target ?? rig.headPivot;
    const spine = [rig.pelvis, rig.chest, rig.neckBase, head];
    const group = this.rigOverlay ??= svg('g', { class: 'body-rig-overlay', 'aria-hidden': 'true' });
    group.replaceChildren(line(spine), ...spine.map(point => dot(point, point === head ? 6 : 4)));
    for (const leg of Object.values(rig.legs ?? {})) {
      const points = [leg.hip, leg.knee, leg.ankle, leg.contact];
      group.append(line([rig.pelvis, ...points]), ...points.map(point => dot(point)));
      if (leg.locked) {
        const [cx, cy] = [x(leg.contact[0]), y(leg.contact[1])];
        group.append(svg('line', { class: 'ground', x1: cx - width * .09, x2: cx + width * .09, y1: cy, y2: cy }));
      }
    }
    if (!group.isConnected) this.overlay.append(group);
  }

  diagnostics() {
    return { loaded: !!this.doc, stage: this.project?.bodyNineAxis?.stage ?? null, axes: this.bodyAxes ?? null,
      pose: { ...this.pose }, headPose: { ...this.headPose }, level: this.level, active: this.active,
      following: this.following, showRig: this.showRig, showHead: this.showHead };
  }
}
