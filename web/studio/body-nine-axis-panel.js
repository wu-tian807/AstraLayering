import { bodyCapabilities, bodyCouplingHeadRanges, evaluateBodyCoupledPose, evaluateBodyLeanCoupledY, evaluateBodyYSquatKneeInward, evaluateBodyYSquatShadow, evaluateBodyZPrimary, evaluateHeadMountPose,
  hasBodySecondaryCoupling, resolveBodyHeadCoupling, resolveBodyLeanDynamics, resolveBodyYDynamics, settleBodyYSpring, validateBodyNineAxis } from './body-nine-axis-model.js';
import { BodyNineAxisRenderer, createNineAxisBitmap, shownBodyParts } from './body-nine-axis-render.js';
import { bodyRigPose } from './body-pose/index.js';
import { headRollLimit, nineAxisCapabilities, resolveHeadSecondaryCoupling, settleHeadZ, validateHeadNineAxis } from './nine-axis-model.js';
import { nineAxisPreviewModes } from './nine-axis-preview.js';
import { layerStyleOverrides } from './layer-model.js';
import { headRollInputBlocked } from '../head-motion.js';

const axes = ['x', 'y', 'kneeInward', 'z', 'lean'];
const yLimitFields = [
  ['y-down-max', 'downMax', -10, 0, 1],
  ['y-up-max', 'upMax', 0, 10, 1],
  ['y-squat-knee', 'squatKneeInward', 0, 10, 1],
  ['y-squat-shadow', 'squatShadow', 0, 1, 2],
  ['y-damping', 'yDamping', 0.45, 1.2, 2],
];
const leanLimitFields = [
  ['forward-max', 'forwardMax', 0, 10],
  ['forward-y-max', 'forwardBodyYMax', -10, 0],
  ['backward-max', 'backwardMax', -10, 0],
];
const axisNames = { x: 'X', y: 'Y', kneeInward: '腿内扣', z: 'Z', lean: '前倾' };
const stageNames = { bodyLean: '身体前倾', bodyZ: '身体 Z 轴', bodyX: '身体 X 轴', bodyY: '身体 Y 轴', preparation: '身体素材准备' };
const neutralChannels = () => ({ inducedHeadZ: 0, bodyZPrimary: 0, bodyZSecondary: 0 });
const zero = () => ({ x: 0, y: 0, kneeInward: 0, z: 0, lean: 0 });
const zeroHead = () => ({ x: 0, y: 0, z: 0 });
const available = axis => !!axis && axis.min < axis.max;
const clamp = (value, axis) => Math.min(axis.max, Math.max(axis.min, value));
const LEAN_EPSILON = 0.015;
const LEAN_VEL_EPSILON = 0.05;
const leanInputBlocked = target => document.hidden || target?.isContentEditable ||
  target?.closest?.('textarea, select, input:not([type="checkbox"]):not([type="radio"]):not([type="range"])') ||
  document.querySelector('dialog[open]');
const $ = selector => document.querySelector(selector);
const el = name => $('#body-nine-axis-' + name);
const format = (value, decimals = 1) => {
  const scale = 10 ** decimals;
  return String(Math.round(value * scale) / scale);
};
const svgNS = 'http://www.w3.org/2000/svg';

export class BodyNineAxisPanel {
  constructor({ stage, layers, toolbarChanged, headPanel, requestDraw, couplingChanged, manualPoseChanged, blocked }) {
    Object.assign(this, { stage, layers, toolbarChanged, headPanel, requestDraw, couplingChanged, manualPoseChanged, blocked });
    this.view = new BodyNineAxisRenderer(stage.canvas, stage.renderer);
    this.overlay = $('#nine-axis-overlay');
    this.active = this.editor = this.following = false;
    this.resetPose();
    this.secondaryCoupling = true;
    this.level = 'full';
    this.showHead = this.showShadows = true;
    this.showRig = false;
    this.leanKeys = new Set();
    this.leanVelocity = 0;
    this.leanNod = 0;
    this.leanNodVelocity = 0;
    this.leanTime = undefined;

    for (const axis of axes) {
      const input = el(axis);
      if (input) input.oninput = event => this.setAxis(axis, event.target.valueAsNumber);
    }
    for (const [id, key, min, max] of yLimitFields) {
      const input = el(id);
      if (input) input.oninput = event => this.setYLimit(key, clamp(event.target.valueAsNumber, { min, max }));
    }
    const resetYLimits = el('y-limits-reset');
    if (resetYLimits) resetYLimits.onclick = () => {
      if (!this.doc) return;
      this.yDynamics = resolveBodyYDynamics(this.doc);
      this.syncYLimits();
      this.applyYCoupling();
      this.syncPose();
      this.couplingChanged();
      this.draw();
    };
    for (const [id, key, min, max] of leanLimitFields) {
      const input = el(id);
      if (input) input.oninput = event => this.setLeanLimit(key, clamp(event.target.valueAsNumber, { min, max }));
    }
    const resetLimits = el('lean-limits-reset');
    if (resetLimits) resetLimits.onclick = () => {
      if (!this.doc) return;
      this.leanDynamics = resolveBodyLeanDynamics(this.doc);
      this.syncLeanLimits();
      this.applyLeanCoupling();
      this.syncPose();
      this.draw();
    };
    window.addEventListener('keydown', event => this.onKeyDown(event));
    window.addEventListener('keyup', event => this.onKeyUp(event));
    window.addEventListener('blur', () => this.clearLeanKeys());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.clearLeanKeys(); });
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
      if (!this.following && !this.secondaryCoupling && this.channels.bodyZSecondary) {
        this.channels = { ...this.channels, bodyZSecondary: 0 };
        this.pose = { ...this.pose, z: clamp(this.channels.bodyZPrimary, this.bodyAxes.z) };
      }
      this.applyLeanCoupling();
      if (this.editor && this.doc) this.syncPose();
      this.couplingChanged();
      this.draw();
    };
  }

  async load(project, docId, entry = project?.bodyNineAxis, bindings) {
    if (docId === this.docId && entry?.available && this.project?.folder === project.folder &&
        this.project.bodyNineAxis?.path === entry.path && this.version === entry.version &&
        (this.doc || this.loading)) {
      this.project = project;
      this.updateLayers();
      return;
    }
    const previousBase = this.docId === docId ? this.basePose : zero();
    this.clear();
    this.project = project;
    this.docId = docId;
    this.loadError = this.headIdentity = null;
    this.version = entry?.version;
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
      const q = new URLSearchParams({ folder: project.folder, path: entry.path, scene: 'studio', ...(bindings ? { bindings } : {}) });
      const response = await fetch('./api/studio/body-nine-axis/materials?' + q, { signal: request.signal });
      const material = await response.json();
      if (!response.ok) throw Object.assign(Error(material.error ?? '身体九轴数据读取失败'), { status: response.status });
      if (material.version && material.version !== entry.version) throw Object.assign(Error('身体模型版本已更新'), { status: 409 });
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
      this.staticImages = textures.slice(headEnd);
      this.bindingsVersion = bindings;
      this.studioLayers = material.studioLayers;
      this.view.setStaticLayers(this.studioLayers.map((layer, i) => ({ ...layer, image: textures[headEnd + i] })).filter(layer => layer.image));
      this.images = images;
      this.headIdentity = material.headIdentity;
      this.doc = doc;
      this.rig = material.rig;
      this.yState = material.yState;
      this.xState = material.xState;
      this.zState = material.zState;
      this.leanState = material.leanState;
      this.plan = material.plan;
      this.bodyAxes = bodyCapabilities(doc);
      this.headAxes = headDoc && (nineAxisPreviewModes(headDoc).findLast(mode => mode.available)?.axes ?? nineAxisCapabilities(headDoc));
      this.headRanges = bodyCouplingHeadRanges(headDoc);
      this.basePose = Object.fromEntries(axes.map(axis => [axis, clamp(previousBase[axis] ?? 0, this.bodyAxes[axis])]));
      this.pose = { ...this.basePose };
      this.yWithoutLean = this.basePose.y;
      this.kneeInwardManual = this.basePose.kneeInward;
      this.yDynamics = resolveBodyYDynamics(doc);
      this.leanDynamics = resolveBodyLeanDynamics(doc);
      this.applyLeanCoupling();
      this.channels.bodyZPrimary = this.basePose.z;
      this.level = doc.levels.some(level => level.id === 'full') ? 'full' : doc.levels[0].id;
      const authored = axes.filter(axis => available(this.bodyAxes[axis])).map(axis => axisNames[axis]);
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
        this.loadError = error; this.doc = null;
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
    this.staticImages = null;
    this.images = this.doc = this.rig = this.yState = this.headAxes = this.bodyAxes = this.studioLayers = this.styleKey = undefined;
    this.xState = this.zState = this.leanState = this.plan = this.headRanges = this.yDynamics = this.leanDynamics = undefined;
    this.showHead = true;
    this.showRig = false;
    this.rigOverlay?.remove();
    this.rigOverlay = undefined;
    el('controls').hidden = el('notes').hidden = true;
    const yLimitsBox = el('y-limits');
    if (yLimitsBox) yLimitsBox.hidden = true;
    const kneeRow = el('kneeInward-row');
    if (kneeRow) kneeRow.hidden = true;
    const limitsBox = el('lean-limits');
    if (limitsBox) limitsBox.hidden = true;
    el('reset').disabled = el('secondary-coupling').disabled = true;
    this.draw();
  }

  resetPose() {
    this.basePose = zero();
    this.pose = zero();
    this.yWithoutLean = 0;
    this.kneeInwardManual = 0;
    this.headPose = zeroHead();
    this.pointerXY = { x: 0, y: 0 };
    this.channels = neutralChannels();
    this.leanKeys?.clear();
    this.leanVelocity = 0;
    this.leanNod = 0;
    this.leanNodVelocity = 0;
    this.leanTime = undefined;
  }

  leanKeyFor(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return null;
    if (event.code === 'KeyW' || event.key === 'w' || event.key === 'W') return 'w';
    if (event.code === 'KeyS' || event.key === 's' || event.key === 'S') return 's';
    return null;
  }

  onKeyDown(event) {
    if (!this.doc || !available(this.bodyAxes?.lean)) return;
    const key = this.leanKeyFor(event);
    if (!key || leanInputBlocked(event.target) || this.blocked?.()) return;
    event.preventDefault();
    if (this.leanKeys.has(key)) return;
    const activating = !this.active;
    if (activating) {
      this.pose = zero();
      this.yWithoutLean = 0;
      this.headPose = zeroHead();
      this.leanVelocity = 0;
      this.leanNod = 0;
      this.leanNodVelocity = 0;
    }
    this.leanKeys.add(key);
    this.leanTime = undefined;
    if (activating) this.toolbarChanged?.();
    this.draw();
  }

  onKeyUp(event) {
    const key = this.leanKeyFor(event);
    if (!key || !this.leanKeys.has(key)) return;
    this.leanKeys.delete(key);
    if (this.active && available(this.bodyAxes?.lean)) {
      this.leanTime = undefined;
      this.draw();
    }
  }

  clearLeanKeys() {
    if (!this.leanKeys.size) return;
    this.leanKeys.clear();
    this.leanTime = undefined;
    if (this.active) this.draw();
  }

  restLean() {
    return this.editor || this.following ? this.basePose.lean : 0;
  }

  leanTarget() {
    const spec = this.bodyAxes?.lean;
    if (!available(spec)) return 0;
    const dyn = this.leanDynamics ?? resolveBodyLeanDynamics(this.doc);
    const hasW = this.leanKeys.has('w'), hasS = this.leanKeys.has('s');
    if (hasW && !hasS) return clamp(dyn.forwardMax, spec);
    if (hasS && !hasW) return clamp(dyn.backwardMax, spec);
    return this.restLean();
  }

  applyYCoupling() {
    if (!this.doc) return;
    const spec = this.bodyAxes?.kneeInward;
    if (!available(spec)) {
      this.pose.kneeInward = 0;
      return;
    }
    const coupled = evaluateBodyYSquatKneeInward(this.doc, this.pose.y, {
      secondaryCoupling: this.secondaryCoupling,
      dynamics: this.yDynamics,
    });
    this.pose.kneeInward = clamp((this.kneeInwardManual ?? 0) + coupled, spec);
  }

  applyLeanCoupling() {
    if (!this.doc) return;
    this.pose.y = evaluateBodyLeanCoupledY(this.doc, this.yWithoutLean, this.pose.lean, {
      secondaryCoupling: this.secondaryCoupling,
      dynamics: this.leanDynamics,
    });
    this.applyYCoupling();
  }

  setYLimit(key, value) {
    if (!this.doc || !Number.isFinite(value)) return;
    this.yDynamics = { ...(this.yDynamics ?? resolveBodyYDynamics(this.doc)), [key]: value };
    this.syncYLimits();
    this.applyYCoupling();
    if (this.editor) this.syncPose();
    this.couplingChanged();
    this.draw();
  }

  syncYLimits() {
    const box = el('y-limits');
    if (!box) return;
    const hasY = available(this.bodyAxes?.y);
    box.hidden = !hasY;
    if (!hasY) return;
    const dyn = this.yDynamics ?? resolveBodyYDynamics(this.doc);
    const hasKnee = available(this.bodyAxes?.kneeInward);
    const hasShadow = !!this.doc?.squatShadow?.parts?.length;
    const squatKneeRow = el('y-squat-knee-row');
    if (squatKneeRow) squatKneeRow.hidden = !hasKnee;
    const squatShadowRow = el('y-squat-shadow-row');
    if (squatShadowRow) squatShadowRow.hidden = !hasShadow;
    for (const [id, key, min, max, decimals] of yLimitFields) {
      const slider = el(id), out = el(id + '-value');
      if (!slider) continue;
      const val = dyn[key];
      slider.value = val;
      slider.disabled = (key === 'squatKneeInward' && !hasKnee) || (key === 'squatShadow' && !hasShadow);
      slider.style.setProperty('--fill', (max > min ? 100 * (val - min) / (max - min) : 0) + '%');
      if (out) out.textContent = format(val, decimals);
    }
  }

  setLeanLimit(key, value) {
    if (!this.doc || !Number.isFinite(value)) return;
    this.leanDynamics = { ...(this.leanDynamics ?? resolveBodyLeanDynamics(this.doc)), [key]: value };
    this.syncLeanLimits();
    this.applyLeanCoupling();
    if (this.editor) this.syncPose();
    this.draw();
  }

  syncLeanLimits() {
    const box = el('lean-limits');
    if (!box) return;
    const hasLean = available(this.bodyAxes?.lean);
    box.hidden = !hasLean;
    if (!hasLean) return;
    const dyn = this.leanDynamics ?? resolveBodyLeanDynamics(this.doc);
    const hasY = available(this.bodyAxes?.y);
    for (const [id, key, min, max] of leanLimitFields) {
      const slider = el(id), out = el(id + '-value');
      if (!slider) continue;
      const val = dyn[key];
      slider.value = val;
      slider.disabled = key === 'forwardBodyYMax' && !hasY;
      slider.style.setProperty('--fill', (max > min ? 100 * (val - min) / (max - min) : 0) + '%');
      if (out) out.textContent = format(val);
    }
  }

  get leanEngaged() {
    if (!this.doc || !available(this.bodyAxes?.lean)) return false;
    const rest = this.restLean();
    return this.leanKeys.size > 0
      || Math.abs(this.pose.lean - rest) > LEAN_EPSILON
      || Math.abs(this.leanVelocity) > LEAN_VEL_EPSILON
      || Math.abs(this.leanNod) > 0.03
      || Math.abs(this.leanNodVelocity) > 0.08;
  }

  get animating() {
    return this.active && this.leanEngaged;
  }

  tick(now) {
    if (!this.animating) {
      this.leanTime = undefined;
      return false;
    }
    const spec = this.bodyAxes.lean;
    const dt = this.leanTime === undefined ? 0.016 : Math.min(0.05, Math.max(0.001, (now - this.leanTime) / 1000));
    this.leanTime = now;
    const target = this.leanTarget();
    const dyn = this.leanDynamics ?? resolveBodyLeanDynamics(this.doc);
    const holding = this.leanKeys.size === 1;
    const stiffness = holding ? dyn.holdStiffness : dyn.returnStiffness;
    const damping = holding ? dyn.holdDamping : dyn.returnDamping;
    const accel = (target - this.pose.lean) * stiffness - this.leanVelocity * damping;
    this.leanVelocity += accel * dt;
    let next = this.pose.lean + this.leanVelocity * dt;
    const clamped = clamp(next, spec);
    if (clamped !== next) {
      next = clamped;
      this.leanVelocity = 0;
    }
    if (Math.abs(next - target) <= LEAN_EPSILON && Math.abs(this.leanVelocity) <= LEAN_VEL_EPSILON) {
      next = target;
      this.leanVelocity = 0;
    }
    // Non-conflicting head-pitch impulse driven by lean transition velocity (settles to 0 at rest).
    const nodImpulse = -this.leanVelocity * dyn.nodImpulse;
    const nodAccel = nodImpulse - this.leanNod * dyn.nodStiffness - this.leanNodVelocity * dyn.nodDamping;
    this.leanNodVelocity += nodAccel * dt;
    this.leanNod = Math.max(-dyn.maxNodDeg, Math.min(dyn.maxNodDeg, this.leanNod + this.leanNodVelocity * dt));
    if (Math.abs(this.leanNod) <= 0.03 && Math.abs(this.leanNodVelocity) <= 0.08 && this.leanVelocity === 0) {
      this.leanNod = 0;
      this.leanNodVelocity = 0;
    }
    const prevY = this.pose.y;
    const changed = next !== this.pose.lean || Math.abs(this.leanNod) > 0.02 || Math.abs(this.leanNodVelocity) > 0.08;
    this.pose.lean = next;
    this.applyLeanCoupling();
    const yChanged = Math.abs(this.pose.y - prevY) > 1e-4;
    const stillEngaged = this.leanEngaged;
    if (!stillEngaged) this.leanTime = undefined;
    if (this.editor && (changed || yChanged)) this.syncPose();
    if (!stillEngaged && !this.editor && !this.following) this.toolbarChanged?.();
    return changed || yChanged;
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
    const mount = evaluateHeadMountPose(this.doc, this.pose.x, this.pose.y, this.pose.z, this.pose.lean);
    if (!mount) return bounds;
    const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
      .map(point => mount.transformPoint(...point));
    const X = corners.map(point => point[0]), Y = corners.map(point => point[1]);
    return { x: Math.min(...X), y: Math.min(...Y), width: Math.max(...X) - Math.min(...X), height: Math.max(...Y) - Math.min(...Y) };
  }

  halfBodyRect() {
    if (!this.doc) return;
    const [docW, docH] = this.doc.canvas ?? [0, 0];
    if (!docW || !docH) return;
    const head = this.headBounds;
    const rig = this.rig;
    const span = rig ? Math.max(40, rig.pelvis[1] - rig.neckBase[1]) : Math.max(40, (head?.height ?? docH * 0.25) * 0.72);
    // True VTuber bust/half-body framing: anchor just below the waist flush to the
    // viewport bottom edge, and reserve modest top headroom so forward-lean bloom stays in view.
    const headTop = head ? head.y : Math.max(0, (rig?.headPivot[1] ?? docH * 0.22) - span * 1.15);
    const top = Math.min(0, headTop - span * 0.55);
    const bottom = rig
      ? Math.min(docH, rig.pelvis[1] + span * 0.32)
      : Math.min(docH, headTop + (head?.height ?? docH * 0.25) * 2.05);
    const height = Math.max(1, bottom - top);
    const cx = rig?.pelvis[0] ?? (head ? head.x + head.width / 2 : docW / 2);
    const frameW = Math.max((head?.width ?? span * 2.2) * 1.16, span * 2.75);
    return { x: cx - frameW / 2, y: top, width: frameW, height, anchorBottom: true, margin: 1 };
  }

  fullBodyRect() {
    if (!this.doc) return;
    const [docW, docH] = this.doc.canvas ?? [0, 0];
    if (!docW || !docH) return;
    const head = this.headBounds;
    const rig = this.rig;
    const span = rig ? Math.max(40, rig.pelvis[1] - rig.neckBase[1]) : docH * 0.14;
    const headTop = head ? head.y : Math.max(0, (rig?.headPivot[1] ?? docH * 0.22) - span * 1.15);
    const top = Math.max(0, headTop - span * 0.32);
    const legs = rig?.legs ? Object.values(rig.legs) : [];
    const footBottom = legs.length ? Math.max(...legs.map(leg => leg.contact[1])) : this.doc.guides?.bottomAnchorY ?? docH;
    const bottom = Math.min(docH, footBottom + Math.max(16, span * 0.12));
    const bodyBounds = this.doc.guides?.bodyBounds;
    const bodyW = bodyBounds ? bodyBounds[2] - bodyBounds[0] : (head?.width ?? docW * 0.42);
    const frameW = Math.max(bodyW * 1.12, (head?.width ?? bodyW) * 1.2);
    const cx = rig?.pelvis[0] ?? this.doc.axis ?? docW / 2;
    return { x: cx - frameW / 2, y: top, width: frameW, height: Math.max(1, bottom - top), anchorBottom: false, margin: 1.05 };
  }

  resetHeadPose() {
    this.pointerXY = { x: 0, y: 0 };
    this.receivePose({ ...this.basePose }, zeroHead(), { ...neutralChannels(), bodyZPrimary: this.basePose.z });
    this.draw();
  }

  receivePose(body, head, channels) {
    if (body) {
      if (body.y !== undefined) this.yWithoutLean = body.y;
      this.pose = { ...this.pose, ...body };
      this.applyLeanCoupling();
      if (this.editor) this.syncPose();
    }
    if (head) this.headPose = head;
    if (channels) this.channels = channels;
  }

  followDriver() {
    const headAxes = (this.headPanel?.authoring && this.headPanel.axes) || this.headAxes || { ...this.headRanges, plane: true };
    const headRollSynced = !!this.headPanel && headRollLimit(this.headPanel.doc) > 0 && headRollLimit(this.view.headDoc) > 0;
    const headCoupling = headRollSynced ? this.headPanel.coupling : resolveHeadSecondaryCoupling(this.view.headDoc);
    const headSecondary = headRollSynced ? this.headPanel.secondaryCoupling : true;
    const headLagMs = headSecondary ? headCoupling.lagMs : 0;
    return {
      id: 'body', pose: { ...this.pose, y: this.yWithoutLean }, headPose: this.headPose, channels: this.channels,
      bodyY: this.bodyAxes.y, bodyZ: this.bodyAxes.z, axes: headAxes,
      stepHeadZ: (current, target, elapsed) => settleHeadZ(current, target, elapsed, headLagMs),
      stepBodyY: settleBodyYSpring,
      bodyZPrimary: headZ => this.basePose.z + evaluateBodyZPrimary(this.doc, this.view.headDoc, headZ),
      evaluate: xy => {
        if (xy) this.pointerXY = xy;
        const headBase = this.headPanel?.basePose ?? zero();
        const head = {
          x: clamp(headBase.x + this.pointerXY.x, headAxes.x),
          y: clamp(headBase.y + this.pointerXY.y, headAxes.y),
          z: clamp(headBase.z, this.headRanges.z),
        };
        const coupled = evaluateBodyCoupledPose(this.doc, this.view.headDoc, { head }, {
          coupleHead: true,
          secondaryCoupling: this.secondaryCoupling,
          headSecondaryCoupling: headSecondary,
          headCoupling,
          yDynamics: this.yDynamics,
        });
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

  installProjectionLayers(layers, images) {
    this.studioLayers = layers;
    this.view.setStaticLayers(layers.map((layer, i) => ({ ...layer, image: images[i] })).filter(layer => layer.image));
    const prior = new Set(this.staticImages);
    this.images = this.images.filter(image => !prior.has(image)).concat(images.filter(Boolean));
    for (const image of prior) image?.close();
    this.staticImages = images;
    this.styleKey = null;
  }

  installRecord(name, value) {
    this[name] = value;
    if (name === 'rig') el('show-rig').disabled = !value;
    this.draw();
  }

  hasShadows() {
    return this.doc?.parts.some(part => part.shadow) || this.view.headDoc?.parts.some(part => part.shadow) ||
      this.studioLayers?.some(layer => layer.projection);
  }

  configureControls() {
    for (const axis of axes) {
      const spec = this.bodyAxes[axis], slider = el(axis);
      if (!slider) continue;
      slider.min = spec.min;
      slider.max = spec.max;
      slider.disabled = !available(spec);
      el(axis + '-keys')?.replaceChildren(...(slider.disabled ? [] : spec.keys.map(key => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.key = key;
        button.textContent = key > 0 ? '+' + key : String(key);
        button.onclick = () => this.setAxis(axis, key);
        return button;
      })));
    }
    const kneeRow = el('kneeInward-row');
    if (kneeRow) kneeRow.hidden = !available(this.bodyAxes.kneeInward);
    el('reset').disabled = false;
    el('show-head').checked = this.showHead;
    el('show-rig').disabled = !this.rig;
    el('show-rig').checked = this.showRig;
    el('secondary-coupling').checked = this.secondaryCoupling;
    const hasLeanY = available(this.bodyAxes.lean) && available(this.bodyAxes.y);
    const hasKneeY = available(this.bodyAxes.kneeInward) && available(this.bodyAxes.y);
    el('secondary-coupling').disabled = !(hasBodySecondaryCoupling(this.doc) || hasLeanY || hasKneeY);
    el('controls').hidden = false;
    this.syncControls();
    this.syncYLimits();
    this.syncLeanLimits();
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
      if (!slider) continue;
      slider.value = value;
      slider.style.setProperty('--fill', (available(spec) ? 100 * (value - spec.min) / (spec.max - spec.min) : 0) + '%');
      const out = el(axis + '-value');
      if (out) out.textContent = format(value);
      for (const button of el(axis + '-keys')?.children ?? []) {
        const selected = Math.abs(value - Number(button.dataset.key)) < 0.05;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', selected);
      }
    }
  }

  setAxis(axis, value) {
    if (!available(this.bodyAxes?.[axis]) || !Number.isFinite(value)) return;
    this.manualPoseChanged();
    const clamped = clamp(value, this.bodyAxes[axis]);
    if (axis === 'y') {
      const leanDelta = evaluateBodyLeanCoupledY(this.doc, 0, this.pose.lean, {
        secondaryCoupling: this.secondaryCoupling,
        dynamics: this.leanDynamics,
      });
      this.yWithoutLean = this.basePose.y = clamp(clamped - leanDelta, this.bodyAxes.y);
      this.applyLeanCoupling();
    } else if (axis === 'kneeInward') {
      const coupled = evaluateBodyYSquatKneeInward(this.doc, this.pose.y, {
        secondaryCoupling: this.secondaryCoupling,
        dynamics: this.yDynamics,
      });
      this.kneeInwardManual = this.basePose.kneeInward = clamped - coupled;
      this.pose.kneeInward = clamped;
    } else {
      this.pose[axis] = this.basePose[axis] = clamped;
    }
    if (axis === 'lean') {
      this.leanKeys.clear();
      this.leanVelocity = 0;
      this.leanNod = 0;
      this.leanNodVelocity = 0;
      this.leanTime = undefined;
      this.applyLeanCoupling();
    }
    if (axis === 'z') {
      this.channels = { ...this.channels, bodyZPrimary: this.pose.z, bodyZSecondary: 0 };
    }
    this.syncPose();
    this.draw();
  }

  activate(editor, following, leaning = false) {
    const active = editor || following || leaning;
    if (this.active === active && this.editor === editor && this.following === following) return;
    const wasActive = this.active;
    this.active = active;
    this.editor = editor;
    this.following = following;
    if (!active) this.clearLeanKeys();
    else if ((editor || following) && !wasActive && !this.leanKeys.size) {
      this.pose = { ...this.basePose };
      this.yWithoutLean = this.basePose.y;
      this.kneeInwardManual = this.basePose.kneeInward;
      this.applyLeanCoupling();
    }
    if (editor && this.doc) this.syncPose();
    if (!editor) { this.rigOverlay?.remove(); this.rigOverlay = undefined; }
    if (active) this.updateLayers();
  }

  updateLayers() {
    if (!this.active || !this.doc) return;
    const overrides = layerStyleOverrides(this.layers, this.project, this.doc);
    const key = JSON.stringify(overrides);
    if (key !== this.styleKey) {
      this.styleKey = key;
      this.view.setLayerStyles(new Map(overrides));
    }
    this.draw();
  }

  draw() { if (this.active) this.requestDraw(); }

  effectiveHeadPose() {
    return Math.abs(this.leanNod) > 0.02 && available(this.headAxes?.y)
      ? { ...this.headPose, y: clamp(this.headPose.y + this.leanNod, this.headAxes.y) }
      : this.headPose;
  }

  headPhysicsInput() {
    if (!this.active || !this.doc) return null;
    const head = this.effectiveHeadPose();
    const mount = evaluateHeadMountPose(this.doc, this.pose.x, this.pose.y, this.pose.z, this.pose.lean);
    const bounds = this.headBounds;
    const headSpan = Math.max(60, bounds ? Math.min(bounds.width, bounds.height) : 180);
    return {
      params: { ParamAngleX: head.x, ParamAngleY: head.y, ParamAngleZ: head.z },
      motion: mount ? { x: mount.offset[0] / headSpan, y: mount.offset[1] / headSpan, angle: mount.rotationDeg } : undefined,
    };
  }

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
    const effectiveHead = this.effectiveHeadPose();
    const squatShadow = evaluateBodyYSquatShadow(this.doc, this.pose.y, { dynamics: this.yDynamics });
    this.view.draw(frame, this.pose.x, this.pose.y, this.pose.z, this.shownParts,
      { head: effectiveHead, lean: this.pose.lean, kneeInward: this.pose.kneeInward, squatShadow, showHead: !this.editor || this.showHead, showShadows: this.showShadows, physics: physics?.evaluator });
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
    const rig = bodyRigPose(
      this.rig, this.yState?.solveY ?? this.rig.solveY, this.yState?.diagnostics ?? this.rig.diagnostics, this.pose.y,
      state('x', this.xState, this.xState?.solveX), state('z', this.zState, this.zState?.solveZ),
      this.leanState && { value: this.pose.lean, poses: this.leanState.solveLean, diagnostics: this.leanState.diagnostics },
      this.yState?.kneeInward && { value: this.pose.kneeInward, pose: this.yState.kneeInward, diagnostics: this.yState.diagnostics },
    );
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
      secondaryCoupling: this.secondaryCoupling, secondaryCouplingAvailable: hasBodySecondaryCoupling(this.doc),
      yDynamics: this.yDynamics ? { ...this.yDynamics } : null,
      leanDynamics: this.leanDynamics ? { ...this.leanDynamics } : null,
      basePose: { ...this.basePose }, channels: { ...this.channels } };
  }
}
