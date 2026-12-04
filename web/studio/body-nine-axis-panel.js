import { bodyCapabilities, bodyCouplingHeadRanges, evaluateBodyCoupledPose, evaluateHeadMountPose,
  hasBodySecondaryCoupling, validateBodyNineAxis } from './body-nine-axis-model.js';
import { BodyNineAxisRenderer, createNineAxisBitmap, shownBodyParts } from './body-nine-axis-render.js';
import { bodyRigPose } from './body-nine-axis-rig.js';
import { nineAxisCapabilities, validateHeadNineAxis } from './nine-axis-model.js';
import { nineAxisPreviewModes } from './nine-axis-preview.js';

const axes = ['x', 'y', 'z'];
const stageNames = { bodyZ: '身体 Z 轴', bodyX: '身体 X 轴', bodyY: '身体 Y 轴', preparation: '身体素材准备' };
const neutralChannels = () => ({ inducedHeadZ: 0, bodyZPrimary: 0, bodyZSecondary: 0 });
const zero = () => ({ x: 0, y: 0, z: 0 });
const available = axis => !!axis && axis.min < axis.max;
const clamp = (value, axis) => Math.min(axis.max, Math.max(axis.min, value));
const $ = selector => document.querySelector(selector);
const el = name => $('#body-nine-axis-' + name);
const format = value => String(Math.round(value * 10) / 10);
const uuid = value => value.replace(/[{}]/g, '').toLowerCase();
const svgNS = 'http://www.w3.org/2000/svg';

export class BodyNineAxisPanel {
  constructor({ stage, layers, toolbarChanged, headPanel, requestDraw, couplingChanged, manualPoseChanged }) {
    Object.assign(this, { stage, layers, toolbarChanged, headPanel, requestDraw, couplingChanged, manualPoseChanged });
    this.view = new BodyNineAxisRenderer(stage.canvas, stage.renderer);
    this.overlay = $('#nine-axis-overlay');
    this.active = this.editor = this.following = false;
    this.resetPose();
    this.secondaryCoupling = true;
    this.level = 'full';
    this.showHead = this.showShadows = true;
    this.showRig = false;

    for (const axis of axes) el(axis).oninput = event => this.setAxis(axis, event.target.valueAsNumber);
    for (const button of document.querySelectorAll('[data-body-level]')) {
      button.onclick = () => { this.level = button.dataset.bodyLevel; this.syncControls(); this.draw(); };
    }
    el('reset').onclick = () => {
      this.manualPoseChanged();
      this.resetPose();
      if (this.headPanel?.linked) {
        this.headPanel.resetPose();
        this.headPanel.syncPose();
      }
      this.syncPose();
      this.draw();
    };
    el('show-head').onchange = event => { this.showHead = event.target.checked; this.draw(); };
    el('show-rig').onchange = event => { this.showRig = event.target.checked; this.draw(); };
    el('secondary-coupling').onchange = event => {
      this.secondaryCoupling = event.target.checked;
      this.couplingChanged();
      this.draw();
    };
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
    const previousBase = this.project?.folder === project?.folder ? this.basePose : zero();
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
      this.xState = material.xState;
      this.zState = material.zState;
      this.plan = material.plan;
      this.bodyAxes = bodyCapabilities(doc);
      this.headAxes = headDoc && (nineAxisPreviewModes(headDoc).findLast(mode => mode.available)?.axes ?? nineAxisCapabilities(headDoc));
      this.headRanges = bodyCouplingHeadRanges(headDoc);
      this.basePose = Object.fromEntries(axes.map(axis => [axis, clamp(previousBase[axis], this.bodyAxes[axis])]));
      this.pose = { ...this.basePose };
      this.channels.bodyZPrimary = this.basePose.z;
      this.level = doc.levels.some(level => level.id === 'full') ? 'full' : doc.levels[0].id;
      const authored = axes.filter(axis => available(this.bodyAxes[axis])).map(axis => axis.toUpperCase());
      const stageName = stageNames[entry.stage];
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
    this.resetPose();
    this.view.clear();
    for (const image of this.images ?? []) image.close();
    this.images = this.doc = this.rig = this.headAxes = this.bodyAxes = this.studioLayers = this.styleKey = undefined;
    this.xState = this.zState = this.plan = this.headRanges = undefined;
    this.showHead = true;
    this.showRig = false;
    this.rigOverlay?.remove();
    this.rigOverlay = undefined;
    el('controls').hidden = el('notes').hidden = true;
    el('reset').disabled = el('secondary-coupling').disabled = true;
    this.draw();
  }

  resetPose() {
    this.basePose = zero();
    this.pose = zero();
    this.headPose = zero();
    this.pointerXY = { x: 0, y: 0 };
    this.channels = neutralChannels();
  }

  hasAuthoredAxes() { return axes.some(axis => available(this.bodyAxes?.[axis])); }

  get headBounds() {
    if (this.view.headDoc?.view) return this.view.headDoc.view;
    const layers = this.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask && !layer.projection) ?? [];
    if (!layers.length) return;
    const x = Math.min(...layers.map(layer => layer.bounds[0])), y = Math.min(...layers.map(layer => layer.bounds[1]));
    return { x, y, width: Math.max(...layers.map(layer => layer.bounds[0] + layer.bounds[2])) - x,
      height: Math.max(...layers.map(layer => layer.bounds[1] + layer.bounds[3])) - y };
  }

  focusRect() {
    const bounds = this.headBounds;
    if (!this.doc || !bounds) return;
    const { x, y, width, height } = bounds;
    const mount = evaluateHeadMountPose(this.doc, this.pose.x, this.pose.y, this.pose.z);
    if (!mount) return bounds;
    const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
      .map(point => mount.transformPoint(...point));
    const X = corners.map(point => point[0]), Y = corners.map(point => point[1]);
    return { x: Math.min(...X), y: Math.min(...Y), width: Math.max(...X) - Math.min(...X), height: Math.max(...Y) - Math.min(...Y) };
  }

  resetHeadPose() {
    this.pointerXY = { x: 0, y: 0 };
    this.receivePose({ ...this.basePose }, zero(), { ...neutralChannels(), bodyZPrimary: this.basePose.z });
    this.draw();
  }

  receivePose(body, head, channels) {
    if (body) {
      this.pose = body;
      if (this.editor) this.syncPose();
    }
    if (head) this.headPose = head;
    if (channels) this.channels = channels;
  }

  followDriver() {
    const headAxes = this.headAxes ?? { ...this.headRanges, plane: true };
    return {
      id: 'body', pose: this.pose, channels: this.channels, bodyZ: this.bodyAxes.z, axes: headAxes,
      evaluate: xy => {
        if (xy) this.pointerXY = xy;
        const headBase = this.headPanel?.basePose ?? zero();
        const head = {
          x: clamp(headBase.x + this.pointerXY.x, headAxes.x),
          y: clamp(headBase.y + this.pointerXY.y, headAxes.y),
          z: clamp(headBase.z, this.headRanges.z),
        };
        const coupled = evaluateBodyCoupledPose(this.doc, this.view.headDoc, { head },
          { coupleHead: true, secondaryCoupling: this.secondaryCoupling });
        const channels = { ...coupled.channels, bodyZPrimary: this.basePose.z + coupled.channels.bodyZPrimary };
        return {
          ...coupled,
          x: clamp(this.basePose.x + coupled.x, this.bodyAxes.x),
          y: clamp(this.basePose.y + coupled.y, this.bodyAxes.y),
          z: clamp(channels.bodyZPrimary + channels.bodyZSecondary, this.bodyAxes.z),
          channels,
        };
      },
    };
  }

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
    el('secondary-coupling').checked = this.secondaryCoupling;
    el('secondary-coupling').disabled = !hasBodySecondaryCoupling(this.doc, this.view.headDoc);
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
      const value = this.basePose[axis], spec = this.bodyAxes?.[axis], slider = el(axis);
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
    this.manualPoseChanged();
    this.pose[axis] = this.basePose[axis] = clamp(value, this.bodyAxes[axis]);
    if (axis === 'z') {
      this.channels = { ...this.channels, bodyZPrimary: this.pose.z, bodyZSecondary: 0 };
    }
    this.syncPose();
    this.draw();
  }

  activate(editor, following) {
    const active = editor || following;
    if (this.active === active && this.editor === editor && this.following === following) return;
    this.active = active;
    this.editor = editor;
    this.following = following;
    if (!editor) { this.rigOverlay?.remove(); this.rigOverlay = undefined; }
    if (active) this.updateLayers();
  }

  updateLayers() {
    if (!this.active || !this.doc) return;
    const baseline = new Map((this.layers.original ?? []).map(layer => [layer.id, layer]));
    const sameSource = this.project.files?.document?.path === this.doc.source?.document;
    const overrides = (this.layers.session ? this.layers.layers : []).flatMap(layer => {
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

  draw() { if (this.active) this.requestDraw(); }

  present() {
    if (!this.active || !this.doc) return false;
    const frame = this.stage.canvasFrame();
    const level = this.editor ? this.level : this.doc.levels.some(level => level.id === 'full') ? 'full' : this.level;
    if (this.visibleLevel !== level || this.visibleDoc !== this.doc) {
      this.visibleLevel = level;
      this.visibleDoc = this.doc;
      this.shownParts = shownBodyParts(this.doc, level);
    }
    const physics = this.headPanel?.linked ? this.headPanel.physics : null;
    this.view.draw(frame, this.pose.x, this.pose.y, this.pose.z, this.shownParts,
      { head: this.headPose, showHead: !this.editor || this.showHead, showShadows: this.showShadows, physics: physics?.evaluator });
    this.drawRig(frame);
    const preview = this.view.previewHead;
    if (this.headPanel?.linked && this.headPanel.physicsMode && preview) {
      this.headPanel.drawPhysicsAnchors(frame, preview.shown, preview, preview.mount);
    }
    return true;
  }

  drawRig(frame) {
    if (!this.editor || !this.rig || !this.showRig) {
      this.rigOverlay?.remove();
      this.rigOverlay = undefined;
      return;
    }
    const state = (axis, record, poses) => record && {
      value: this.pose[axis], plan: record.plan ?? this.plan, poses, diagnostics: record.diagnostics,
    };
    const rig = bodyRigPose(this.rig, this.rig.solveY, this.rig.diagnostics, this.pose.y,
      state('x', this.xState, this.xState?.solveX), state('z', this.zState, this.zState?.solveZ));
    const mount = this.view.bodyPose.mount;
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
      following: this.following, showRig: this.showRig, showHead: this.showHead,
      secondaryCoupling: this.secondaryCoupling, secondaryCouplingAvailable: hasBodySecondaryCoupling(this.doc, this.view.headDoc),
      basePose: { ...this.basePose }, channels: { ...this.channels } };
  }
}
