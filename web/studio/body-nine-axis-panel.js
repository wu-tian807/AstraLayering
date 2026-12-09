import { bodyCapabilities, bodyCouplingHeadRanges, evaluateBodyCoupledPose, evaluateBodyLeanCoupledY, evaluateBodyYSquatKneeInward, evaluateBodyYSquatShadow, evaluateBodyZPrimary,
  hasBodySecondaryCoupling, resolveBodyLeanDynamics, resolveBodyYDynamics, settleBodyYSpring, validateBodyNineAxis } from './body-nine-axis-model.js';
import { BodyNineAxisRenderer, createNineAxisBitmap, shownBodyParts } from './body-nine-axis-render.js';
import { bodyRigPose } from './body-pose/index.js';
import { headRollLimit, nineAxisCapabilities, resolveHeadSecondaryCoupling, settleHeadZ, validateHeadNineAxis } from './nine-axis-model.js';
import { nineAxisPreviewModes } from './nine-axis-preview.js';
import { layerStyleOverrides } from './layer-model.js';
import { followLagMs, projectNineAxisAngles } from '../head-motion.js';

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
  constructor({ stage, layers, toolbarChanged, headPanel, headMotion, requestDraw, couplingChanged, manualPoseChanged, blocked }) {
    Object.assign(this, { stage, layers, toolbarChanged, headPanel, headMotion, requestDraw, couplingChanged, manualPoseChanged, blocked });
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
      this.syncPose();
      this.draw();
    };
    el('show-head').onchange = event => { this.showHead = event.target.checked; this.toolbarChanged?.(); this.draw(); };
    el('show-rig').onchange = event => { this.showRig = event.target.checked; this.draw(); };
    el('secondary-coupling').onchange = event => {
      this.secondaryCoupling = event.target.checked;
      if (!this.secondaryCoupling) {
        this.bodyXToY = 0;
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
    if (this.docId !== docId) this.resetPose();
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
      for (const axis of axes) {
        this.basePose[axis] = clamp(this.basePose[axis], this.bodyAxes[axis]);
        this.pose[axis] = clamp(this.pose[axis], this.bodyAxes[axis]);
      }
      this.yBase = clamp(this.yBase, this.bodyAxes.y);
      this.yDynamics = resolveBodyYDynamics(doc);
      this.leanDynamics = resolveBodyLeanDynamics(doc);
      this.applyLeanCoupling();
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
    this.yBase = 0;
    this.bodyXToY = this.leanToY = 0;
    this.channels = neutralChannels();
    this.leanKeys?.clear();
    this.leanVelocity = 0;
    this.leanNod = 0;
    this.leanNodVelocity = 0;
    this.leanTime = undefined;
  }

  get headPose() { return this.headMotion.pose; }

  leanKeyFor(event) {
    if (event.code === 'KeyW') return 'w';
    if (event.code === 'KeyS') return 's';
    return null;
  }

  onKeyDown(event) {
    if (!this.doc || !available(this.bodyAxes?.lean)) return;
    const key = this.leanKeyFor(event);
    if (!key || event.ctrlKey || event.altKey || event.metaKey || leanInputBlocked(event.target) || this.blocked?.()) return;
    event.preventDefault();
    if (this.leanKeys.has(key)) return;
    this.leanKeys.add(key);
    this.leanTime = undefined;
    this.requestDraw();
  }

  onKeyUp(event) {
    const key = this.leanKeyFor(event);
    if (!key || !this.leanKeys.has(key)) return;
    this.leanKeys.delete(key);
    this.leanTime = undefined;
    this.requestDraw();
  }

  clearLeanKeys() {
    this.leanTime = undefined;
    if (!this.leanKeys.size) return;
    this.leanKeys.clear();
    this.requestDraw();
  }

  restLean() {
    return this.basePose.lean;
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
    this.pose.kneeInward = clamp(this.basePose.kneeInward + coupled, spec);
  }

  applyLeanCoupling() {
    if (!this.doc) return;
    this.leanToY = evaluateBodyLeanCoupledY(this.doc, 0, this.pose.lean, {
      secondaryCoupling: this.secondaryCoupling,
      dynamics: this.leanDynamics,
    });
    this.pose.y = clamp(this.yBase + this.bodyXToY + this.leanToY, this.bodyAxes.y);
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
    return this.leanEngaged;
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
    const previousLean = this.pose.lean, previousNod = this.leanNod;
    const steps = Math.ceil(dt * 120), step = dt / steps;
    for (let i = 0; i < steps; i++) {
      const accel = (target - this.pose.lean) * stiffness - this.leanVelocity * damping;
      this.leanVelocity += accel * step;
      let next = this.pose.lean + this.leanVelocity * step;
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
      this.leanNodVelocity += nodAccel * step;
      this.leanNod = Math.max(-dyn.maxNodDeg, Math.min(dyn.maxNodDeg, this.leanNod + this.leanNodVelocity * step));
      if (Math.abs(this.leanNod) <= 0.03 && Math.abs(this.leanNodVelocity) <= 0.08 && this.leanVelocity === 0) {
        this.leanNod = 0;
        this.leanNodVelocity = 0;
      }
      this.pose.lean = next;
    }
    const prevY = this.pose.y;
    const changed = previousLean !== this.pose.lean || previousNod !== this.leanNod;
    this.applyLeanCoupling();
    const yChanged = Math.abs(this.pose.y - prevY) > 1e-4;
    const stillEngaged = this.leanEngaged;
    if (!stillEngaged) this.leanTime = undefined;
    if (this.editor && (changed || yChanged)) this.syncPose();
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

  get headMount() {
    const { x, y, z, lean, kneeInward } = this.pose;
    return this.view.poseAt(x, y, z, lean, kneeInward).mount;
  }

  focusRect() {
    const bounds = this.headBounds;
    if (!this.doc || !bounds) return;
    const { x, y, width, height } = bounds;
    const mount = this.headMount;
    if (!mount) return bounds;
    const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
      .map(point => mount.transformPoint(...point));
    const X = corners.map(point => point[0]), Y = corners.map(point => point[1]);
    return { x: Math.min(...X), y: Math.min(...Y), width: Math.max(...X) - Math.min(...X), height: Math.max(...Y) - Math.min(...Y) };
  }

  framingHints() {
    return { headBounds: this.headBounds, rig: this.rig, guides: this.doc?.guides };
  }

  receivePose(body, channels, bodyXToY = this.bodyXToY) {
    this.bodyXToY = bodyXToY;
    if (body) {
      if (body.y !== undefined) this.yBase = body.y;
      this.pose = { ...this.pose, ...body };
      this.applyLeanCoupling();
      if (this.editor) this.syncPose();
    }
    if (channels) this.channels = channels;
  }

  followDriver() {
    const headAxes = (this.headPanel?.doc && this.headPanel.authoring && this.headPanel.axes) || this.headAxes || { ...this.headRanges, plane: true };
    const headRollSynced = !!this.headPanel && headRollLimit(this.headPanel.doc) > 0 && headRollLimit(this.view.headDoc) > 0;
    const headCoupling = headRollSynced ? this.headPanel.coupling : resolveHeadSecondaryCoupling(this.view.headDoc);
    const headSecondary = headRollSynced ? this.headPanel.secondaryCoupling : true;
    const headLagMs = headSecondary ? headCoupling.lagMs : 0;
    return {
      id: 'body', pose: { ...this.pose, y: this.yBase }, headPose: this.headPose, channels: this.channels,
      bodyY: { min: this.basePose.y + this.bodyAxes.y.min, max: this.basePose.y + this.bodyAxes.y.max },
      bodyZ: this.bodyAxes.z, axes: headAxes,
      stepHeadZ: (current, target, elapsed) => settleHeadZ(current, target, elapsed, followLagMs(headLagMs)),
      stepBodyY: settleBodyYSpring,
      bodyZPrimary: headZ => this.basePose.z + evaluateBodyZPrimary(this.doc, this.view.headDoc, headZ),
      evaluate: xy => {
        const point = this.headMotion.combined(headAxes, xy);
        const head = {
          ...point, z: clamp(this.headMotion.basePose.z, this.headRanges.z),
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
          y: this.basePose.y + coupled.yBase,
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
    return !!this.doc?.squatShadow?.parts?.length || this.doc?.parts.some(part => part.shadow) || this.view.headDoc?.parts.some(part => part.shadow) ||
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
      const value = this.basePose[axis], spec = this.bodyAxes?.[axis], slider = el(axis);
      if (!slider) continue;
      slider.value = value;
      slider.style.setProperty('--fill', (available(spec) ? 100 * (value - spec.min) / (spec.max - spec.min) : 0) + '%');
      const out = el(axis + '-value');
      if (out) out.textContent = format(this.pose[axis]);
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
    this.basePose[axis] = clamped;
    if (axis === 'y') {
      this.yBase = clamped;
      this.applyLeanCoupling();
    } else if (axis === 'kneeInward') this.applyYCoupling();
    else this.pose[axis] = clamped;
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

  activate(editor, following, active) {
    if (this.active === active && this.editor === editor && this.following === following) return;
    this.active = active;
    this.editor = editor;
    this.following = following;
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
      ? { ...this.headPose, ...projectNineAxisAngles(this.headAxes, this.headPose.x, this.headPose.y + this.leanNod) }
      : this.headPose;
  }

  headPhysicsInput() {
    if (!this.active || !this.doc) return null;
    const head = this.effectiveHeadPose();
    const mount = this.headMount;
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
      yBase: this.yBase, bodyXToY: this.bodyXToY, leanToY: this.leanToY,
      yDynamics: this.yDynamics ? { ...this.yDynamics } : null,
      leanDynamics: this.leanDynamics ? { ...this.leanDynamics } : null,
      basePose: { ...this.basePose }, channels: { ...this.channels } };
  }
}
