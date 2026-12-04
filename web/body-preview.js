import {
  bodyCapabilities, bodyCouplingHeadRanges, evaluateBodyCoupledPose, validateBodyNineAxis,
} from './studio/body-nine-axis-model.js';
import { BodyNineAxisRenderer, shownBodyParts } from './studio/body-nine-axis-render.js';
import { headRollLimit, validateHeadNineAxis } from './studio/nine-axis-model.js';
import { nineAxisPreviewModes } from './studio/nine-axis-preview.js';
import { smoothBodyFollow } from './studio/nine-axis-follow.js';
import { constrainHeadPoint, headPointerPosition, headPreviewAngles, headRollInputBlocked } from './head-motion.js';
import { previewRequest, previewTexture, previewPhysics } from './flow-preview-materials.js';

const stages = { preparation: '身体素材准备', bodyY: '身体 Y 轴', bodyX: '身体 X 轴', bodyZ: '身体 Z 轴' };
const levelTitles = { body: '素体＋脖子', full: '完整身体＋衣物' };
const authored = axis => axis.min < axis.max;
const closeImages = images => images?.forEach(image => image?.close());

function combinedView(doc, headDoc, layers) {
  const box = ({ x, y, width, height }) => [x, y, x + width, y + height];
  const bodyParts = doc.parts.filter(part => !part.role && !part.shadow);
  const bounds = doc.view ? [box(doc.view)] : bodyParts.map(part => part.bbox);
  if (headDoc?.view) bounds.push(box(headDoc.view));
  else if (headDoc) {
    for (const part of headDoc.parts) if (!part.role && !part.shadow && !/^neck(?:\/|$)/.test(part.id)) bounds.push(part.bbox);
  }
  for (const layer of layers) {
    if (!layer.headMounted || layer.groupMask || layer.projection || layer.visible === false) continue;
    const [x, y, width, height] = layer.bounds;
    bounds.push(box({ x, y, width, height }));
  }
  if (!bounds.length) {
    const [width, height] = doc.canvas ?? [512, 512];
    return { x: 0, y: 0, width, height };
  }
  const x = Math.min(...bounds.map(b => b[0])), y = Math.min(...bounds.map(b => b[1]));
  return { x, y, width: Math.max(...bounds.map(b => b[2])) - x, height: Math.max(...bounds.map(b => b[3])) - y };
}

export class BodyPreview {
  constructor() {
    this.epoch = 0;
    this.rollKeys = new Set();
    this.pointer = { x: 0, y: 0 };
    this.baseRoll = 0;
    document.addEventListener('pointermove', event => {
      if (!this.visible || event.buttons || event.pointerType === 'touch') return;
      this.pointer = constrainHeadPoint(headPointerPosition(event.clientX, event.clientY, innerWidth, innerHeight));
      this.pointerPending = true;
      this.animate();
    }, { passive: true });
    document.addEventListener('keydown', event => this.rollKeyDown(event));
    document.addEventListener('keyup', event => {
      if (event.key === 'Shift') this.rollFast = false;
      this.rollKeys.delete(event.key.toLowerCase());
    });
    window.addEventListener('blur', () => this.rollKeys.clear());
    document.addEventListener('visibilitychange', () => this.visibilityChanged());
  }

  async update(element, folder) {
    if (this.element !== element || this.folder !== folder) {
      if (this.folder !== folder) this.level = 'full';
      this.clear();
      this.element = element;
      this.folder = folder;
      if (!element) return;
      this.canvas = element.querySelector('canvas');
      this.label = element.querySelector('[data-body-status]');
      this.observer = new ResizeObserver(() => {
        this.canvasSize = this.canvas.getBoundingClientRect();
        this.visibilityChanged();
      });
      this.observer.observe(this.canvas);
      this.intersection = new IntersectionObserver(([entry]) => {
        this.intersecting = entry.isIntersecting;
        this.visibilityChanged();
      });
      this.intersection.observe(this.canvas);
      element.onclick = event => {
        const button = event.target.closest('[data-body-level]');
        if (button && !button.disabled) this.selectLevel(button.dataset.bodyLevel);
      };
    }
    if (!element || !folder) return;
    this.syncButtons();
    if (this.loading) return;

    const epoch = this.epoch, controller = this.loading = new AbortController(), { signal } = controller;
    let images;
    try {
      const response = await previewRequest('./api/studio/project?' + new URLSearchParams({ folder }), signal, '无法读取任务信息');
      const project = await response.json(), entry = project.bodyNineAxis;
      if (epoch !== this.epoch) return;
      if (!entry?.available) {
        this.clearModel();
        this.syncButtons();
        this.label.textContent = '等待素材准备生成身体九轴模型';
        return;
      }
      const version = `${entry.path}:${entry.version}`;
      if (this.version !== version) {
        this.label.textContent = '正在读取最新头身模型…';
        const result = await previewRequest('./api/studio/body-nine-axis/materials?' + new URLSearchParams({ folder, path: entry.path }),
          signal, '无法读取身体九轴模型');
        const material = await result.json();
        const doc = validateBodyNineAxis(material.doc);
        const headDoc = material.headDoc ? validateHeadNineAxis(material.headDoc) : null;
        const urls = [...material.textures, ...material.headTextures, ...material.studioTextures];
        const textures = await Promise.allSettled(urls.map(url => url ? previewTexture(url, signal, '无法读取身体九轴贴图') : null));
        images = textures.map(result => result.status === 'fulfilled' ? result.value : null);
        if (epoch !== this.epoch || signal.aborted) return;
        const failed = textures.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        this.install(material, doc, headDoc, images, entry);
      }
      await this.loadPhysics(project.physics, signal);
      if (epoch !== this.epoch) return;

      this.error = null;
      this.syncButtons();
      this.updateStatus();
      this.visibilityChanged();
    } catch (error) {
      if (epoch !== this.epoch || signal.aborted) return;
      this.error = (this.doc ? '身体九轴预览暂时无法更新。' : '身体九轴预览暂时无法显示。') + error.message;
      this.syncButtons();
      this.updateStatus();
    } finally {
      if (this.images !== images) closeImages(images);
      if (this.loading === controller) this.loading = null;
    }
  }

  install(material, doc, headDoc, images, entry) {
    const bodyEnd = material.textures.length, headEnd = bodyEnd + material.headTextures.length;
    const layers = material.studioLayers.map((layer, i) => ({ ...layer, image: images[headEnd + i] })).filter(layer => layer.image);
    this.renderer ??= new BodyNineAxisRenderer(this.canvas);
    try {
      this.renderer.install(doc, images.slice(0, bodyEnd), material.paintStack, headDoc, images.slice(bodyEnd, headEnd));
      this.renderer.setStaticLayers(layers);
    } catch (error) {
      this.clearModel();
      throw error;
    }
    closeImages(this.images);
    this.images = images;
    this.doc = doc;
    this.headDoc = headDoc;
    this.view = combinedView(doc, headDoc, layers);
    this.bodyAxes = bodyCapabilities(doc);
    const ranges = bodyCouplingHeadRanges(headDoc);
    const mode = headDoc && nineAxisPreviewModes(headDoc).findLast(mode => mode.available);
    this.headAxes = mode?.axes ?? { ...ranges, plane: true };
    this.roll = headRollLimit(headDoc) > 0 || authored(this.bodyAxes.z) ? ranges.z : { min: 0, max: 0 };
    this.baseRoll = this.limitRoll(this.baseRoll);
    this.level = doc.levels.some(level => level.id === this.level) ? this.level : doc.levels[0].id;
    this.shown = shownBodyParts(doc, this.level);
    this.stage = entry.stage;
    this.version = `${entry.path}:${material.version ?? entry.version}`;
    this.physics = this.physicsVersion = null;
    this.retarget();
    const { x, y, z, channels } = this.target;
    this.pose = { x, y, z };
    this.channels = channels;
    this.settled = true;
  }

  async loadPhysics(entry, signal) {
    if (!entry?.available || !this.headDoc) {
      this.physics = this.physicsVersion = null;
      this.physicsError = false;
      return;
    }
    const version = `${entry.path}:${entry.version}`;
    if (this.physicsVersion === version) return;
    try {
      this.physics = await previewPhysics(this.folder, entry, this.headDoc, this.parameters(), signal);
      this.physicsVersion = version;
      this.physicsError = false;
    } catch (error) {
      if (signal.aborted) return;
      this.physics = this.physicsVersion = null;
      this.physicsError = true;
    }
  }

  retarget() {
    const angles = headPreviewAngles(this.pointer, this.headAxes);
    this.target = evaluateBodyCoupledPose(this.doc, this.headDoc, { head: { ...angles, z: this.baseRoll } }, { coupleHead: true });
    this.pointerPending = false;
    this.settled = false;
  }

  parameters() {
    const { x, y, z } = this.target.head;
    return { ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z };
  }

  selectLevel(level) {
    if (!this.doc?.levels.some(candidate => candidate.id === level)) return;
    this.level = level;
    this.shown = shownBodyParts(this.doc, level);
    this.syncButtons();
    this.draw();
  }

  syncButtons() {
    this.element.dataset.model = this.available ? 'available' : 'pending';
    for (const button of this.element.querySelectorAll('[data-body-level]')) {
      const level = button.dataset.bodyLevel;
      const enabled = !!this.doc?.levels.some(candidate => candidate.id === level);
      button.disabled = !enabled;
      button.classList.toggle('active', enabled && level === this.level);
      button.setAttribute('aria-pressed', String(enabled && level === this.level));
    }
  }

  get available() { return !!this.doc; }
  get visible() {
    return !!(this.available && this.element?.isConnected && this.canvasSize?.width && this.canvasSize.height &&
      this.intersecting && !document.hidden);
  }

  visibilityChanged() {
    if (this.visible) { this.draw(); this.animate(); }
    else {
      this.rollKeys.clear();
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  limitRoll(value) {
    return Math.max(this.roll.min, Math.min(this.roll.max, value));
  }

  rollKeyDown(event) {
    const key = event.key.toLowerCase();
    if (key === 'shift') this.rollFast = true;
    if ((key !== 'a' && key !== 'd') || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        !this.visible || !authored(this.roll) || headRollInputBlocked(event.target)) return;
    event.preventDefault();
    if (event.repeat) return;
    this.rollKeys.add(key);
    this.rollFast = event.shiftKey;
    if (this.rollKeys.size === 1) {
      this.baseRoll = this.limitRoll(this.baseRoll + (key === 'a' ? -1 : 1) * (this.rollFast ? 5 : 1));
      this.retarget();
    }
    this.animate();
  }

  animate() {
    if (this.frame != null || !this.visible) return;
    const direction = () => Number(this.rollKeys.has('d')) - Number(this.rollKeys.has('a'));
    const pending = () => this.pointerPending || !this.settled || this.limitRoll(this.baseRoll + direction()) !== this.baseRoll ||
      this.physics?.needsStep(this.parameters());
    if (!pending()) return;
    let last;
    const tick = time => {
      this.frame = null;
      if (!this.visible) return;
      const dt = Math.min(time - (last ?? time - 1000 / 60), 50);
      last = time;
      if (this.rollKeys.size && headRollInputBlocked(document.activeElement)) this.rollKeys.clear();
      const roll = this.limitRoll(this.baseRoll + direction() * (this.rollFast ? 72 : 36) * dt / 1000);
      if (roll !== this.baseRoll || this.pointerPending) {
        this.baseRoll = roll;
        this.retarget();
      }
      const moving = !this.settled;
      if (moving) {
        const { body, channels, settled } = smoothBodyFollow(this.pose, this.channels, this.target, dt, this.bodyAxes.z);
        this.pose = body;
        this.channels = channels;
        this.settled = settled;
      }
      const simulated = this.physics?.step(dt / 1000, this.parameters());
      if (moving || simulated) this.draw();
      if (pending()) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  draw() {
    if (!this.visible) return;
    const { width, height } = this.canvasSize, view = this.view;
    const size = `${width}:${height}:${devicePixelRatio}`;
    if (size !== this.size) {
      this.renderer.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      this.renderer.renderer.setSize(width, height, false);
      this.size = size;
    }
    const scale = 1.16 * Math.max(view.width / width, view.height / height);
    const { x, y, z } = this.pose, { head } = this.target;
    this.renderer.draw({ x0: view.x + (view.width - width * scale) / 2, y0: view.y + (view.height - height * scale) / 2,
      width: width * scale, height: height * scale }, x, y, z, this.shown,
      { head, showHead: true, physics: this.physics?.evaluator() });
    Object.assign(this.element.dataset, { angleX: x, angleY: y, angleZ: z, headX: head.x, headY: head.y, headZ: head.z });
    this.updateStatus();
  }

  updateStatus() {
    if (this.error) this.label.textContent = this.error;
    else if (this.doc) {
      const motion = ['x', 'y', 'z'].filter(axis => authored(this.bodyAxes[axis]))
        .map(axis => `B${axis.toUpperCase()} ${this.pose[axis].toFixed(1)}`).join(' / ');
      this.label.textContent = [stages[this.stage] ?? levelTitles[this.level], motion,
        this.physicsError ? '物理暂不可用' : ''].filter(Boolean).join(' · ');
    }
  }

  clearModel() {
    this.renderer?.clear();
    closeImages(this.images);
    this.images = this.doc = this.headDoc = this.version = this.physics = this.physicsVersion = null;
    this.rollKeys.clear();
    for (const attr of ['angleX', 'angleY', 'angleZ', 'headX', 'headY', 'headZ']) delete this.element?.dataset[attr];
  }

  clear() {
    this.epoch++;
    this.loading?.abort();
    this.loading = null;
    cancelAnimationFrame(this.frame);
    this.frame = null;
    this.observer?.disconnect();
    this.intersection?.disconnect();
    if (this.element) this.element.onclick = null;
    this.clearModel();
    this.renderer?.renderer.dispose();
    this.renderer = this.canvasSize = this.size = this.error = null;
    this.intersecting = false;
    this.pointer = { x: 0, y: 0 };
    this.pointerPending = false;
    this.baseRoll = 0;
  }
}
