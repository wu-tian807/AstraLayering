import {
  createPhysicsRuntime,
  createMotionPlayer,
  createExpressionPlayer,
  createPaintEvaluator,
  validateDeformerTree,
  validateFormGroup,
  validateParameters,
  validatePhysics,
} from './studio/deformer/index.js';
import { clampParameter } from './parameter-catalog.js';
import { RigRenderer, createRigBitmap } from './studio/rig-renderer.js';
import { followElapsedMs } from './head-motion.js';

import { buildParameterCatalog } from './parameter-catalog.js';
import { NineAxisFollow } from './studio/nine-axis-follow.js';
import { applyBaseLayersToSnapshot } from './studio/layer-model.js';
import { HeadVisibility } from './studio/head-visibility.js';
import { createShadowVisibility, includeVisibleShadows } from './studio/deformer/shadow-visibility.js';
import { artifactResponse } from './studio/project-discovery.js';

// Fit the visible head across its authored poses once per preset. A stable
// frame leaves the actual head movement visible during mouse follow.
function headPreviewBounds(evaluator, parameters, projections, selected) {
  const keys = id => {
    const axis = parameters.find(parameter => parameter.id === id);
    return axis ? [axis.min, axis.default, axis.max] : [0];
  };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const x of keys('ParamAngleX')) {
    for (const y of keys('ParamAngleY')) {
      const frame = evaluator.evaluate({ ParamAngleX: x, ParamAngleY: y }, {
        applyPhysics: false,
        readonlyBuffers: true,
      });
      const { drawables } = projections.apply(frame, { selected });
      for (const { positions, visible, enabled, opacity } of drawables) {
        if (!visible || !enabled || opacity <= 0) continue;
        for (let i = 0; i < positions.length; i += 2) {
          left = Math.min(left, positions[i]);
          top = Math.min(top, positions[i + 1]);
          right = Math.max(right, positions[i]);
          bottom = Math.max(bottom, positions[i + 1]);
        }
      }
    }
  }
  return right > left && bottom > top ? [left, top, right, bottom] : null;
}

/**
 * Lightweight inline Cubism v3 preview canvas for workbench workflow cards.
 * Uses the exact same shared/deformer/ evaluator + RigRenderer as Web Studio.
 */
export class RigPreview {
  constructor(sectionPrefix = null) {
    this.sectionPrefix = sectionPrefix;
    this.headVisibility = sectionPrefix === 'nine-axis' ? new HeadVisibility() : null;
    this.folder = null;
    this.version = null;
    this.stepDir = null;
    this.snapshot = null;
    this.renderLayers = null;
    this.headBounds = null;
    this.lastTime = undefined;
    this.physicsRuntime = null;
    this.motionPlayer = null;
    this.trackedParams = {};
    this.renderer = null;
    this.canvas = null;
    this.panel = null;
    this.controller = null;
    this.raf = 0;
    this.available = false;
    this.epoch = 0;
    this.followInput = new NineAxisFollow({
      wake: () => this.wake(),
      apply: params => { this.trackedParams = params; },
      blocked: () => !this.available || !this.canvas?.isConnected,
    });
  }

  resize() {
    if (this.available) this.draw(performance.now());
  }

  clear(status = '等待模型保存') {
    this.epoch++;
    this.controller?.abort();
    this.controller = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.snapshot = null;
    this.evaluator = null;
    this.renderLayers = null;
    this.headBounds = null;
    this.lastTime = undefined;
    this.physicsRuntime = null;
    this.motionPlayer = null;
    this.followInput.configure(null);
    this.trackedParams = {};
    this.version = null;
    this.stepDir = null;
    this.available = false;
    this.renderer?.disposeMeshes();
    this.syncPreviewControls();
    if (this.panel) {
      this.panel.dataset.model = 'pending';
      const note = this.panel.querySelector('[data-rig-status], [data-head-status], [data-body-status]');
      if (note) note.textContent = status;
    }
  }

  dispose() {
    this.clear();
    this.followInput.dispose();
    this.renderer?.dispose();
    this.renderer = null;
    this.canvas = null;
    this.panel = null;
  }

  async update(panel, folder) {
    this.panel = panel ?? null;
    if (folder && folder !== this.folder) {
      this.folder = folder;
      this.headVisibility?.reset();
      this.clear();
    } else if (!panel || !folder) {
      this.clear();
    }
    if (!panel || !folder) return;
    this.syncPreviewControls();
    const slot = panel.querySelector('canvas');
    if (slot) {
      if (this.canvas && this.renderer && slot !== this.canvas) {
        // Reuse the live WebGL2 canvas across workbench DOM re-renders instead of leaking contexts & textures.
        slot.replaceWith(this.canvas);
      } else if (!this.canvas || !this.renderer) {
        this.renderer?.dispose();
        this.canvas = slot;
        this.renderer = new RigRenderer(slot);
      }
    }

    const epoch = ++this.epoch;
    this.controller?.abort();
    const controller = this.controller = new AbortController();
    const decodedBitmaps = [];
    let handedOff = false;
    let closed = false;
    const trackBitmap = (bmp) => {
      if (closed) { bmp?.close?.(); return bmp; }
      decodedBitmaps.push(bmp);
      return bmp;
    };
    try {
      const projRes = await fetch('./api/studio/project?' + new URLSearchParams({ folder }), { signal: controller.signal });
      if (!projRes.ok) return;
      let project = await projRes.json();
      if (epoch !== this.epoch) return;
      const matchingStep = this.sectionPrefix
        ? (project.rigSteps ?? []).find(s => s.startsWith(this.sectionPrefix + '/'))
        : project.rig?.stepDir;
      if (!matchingStep) {
        this.folder = folder;
        this.clear('等待模型保存');
        return;
      }
      if (matchingStep !== project.rig?.stepDir) {
        const selected = await fetch('./api/studio/project?' + new URLSearchParams({ folder, rigStep: matchingStep }), { signal: controller.signal });
        if (!selected.ok) return;
        project = await selected.json();
        if (epoch !== this.epoch) return;
      }

      const expectedVersion = matchingStep === project.rig?.stepDir
        ? project.rig?.version
        : project.rigStepVersions?.[matchingStep] ?? null;
      const sameModel = this.folder === folder && this.stepDir === matchingStep && expectedVersion &&
        this.version === expectedVersion && this.snapshot;
      const bindings = project.rigStepBindings?.[matchingStep] ?? project.files?.bindings;
      const shadowVersion = bindings?.available ? bindings.version : null;
      const shadowsChanged = !sameModel || this.shadowVersion !== shadowVersion;
      const shadows = shadowsChanged && bindings?.available
        ? await (await artifactResponse(folder, bindings, controller.signal)).json() : null;
      if (epoch !== this.epoch) return;
      if (shadowsChanged) {
        this.shadows = shadows;
        this.shadowVersion = shadowVersion;
      }
      if (sameModel) {
        if (shadowsChanged) this.applyHeadVisibility();
        panel.dataset.model = 'available';
        const note = panel.querySelector('[data-rig-status], [data-head-status], [data-body-status]');
        if (note) note.textContent = `预览就绪 · ${matchingStep}`;
        this.syncPreviewControls();
        this.wake();
        return;
      }

      const snapRes = await fetch(
        './api/studio/rig/snapshot?' + new URLSearchParams({ folder, step: matchingStep }),
        { signal: controller.signal },
      );
      const data = await snapRes.json();
      if (!snapRes.ok) throw Error(data.error || '无法读取模型快照');
      if (epoch !== this.epoch) return;

      const deformers = validateDeformerTree(data.deformers, { layers: data.layers });
      const forms = new Map(Object.entries(data.forms ?? {}).map(([k, v]) => [k, validateFormGroup(v)]));
      const parameters = validateParameters(data.parameters, { deformerTree: deformers, formGroups: forms, layers: data.layers });

      const decoded = await Promise.all(Object.entries(data.textures ?? {}).map(async ([uuid, url]) => {
        const r = await fetch(url, { signal: controller.signal });
        if (!r.ok) throw Error('贴图读取失败');
        const bmp = trackBitmap(await createRigBitmap(await r.blob()));
        return [uuid, bmp];
      }));
      if (epoch !== this.epoch) return;

      this.snapshot = { canvas: data.canvas, layers: data.layers, deformers, parameters, forms };
      if (this.headVisibility) {
        const rows = data.layers.map(layer => ({
          id: layer.uuid,
          uuid: layer.uuid,
          name: layer.name,
          parentId: layer.parentUuid,
          type: layer.nodeType,
          group: layer.nodeType === 'grouplayer',
          mask: layer.nodeType.endsWith('mask'),
          visible: layer.visible,
        }));
        this.headVisibility.update(rows, matchingStep, this.snapshot);
      }
      this.applyHeadVisibility();
      this.motionPlayer = data.motions?.motions.some(ref => ref.role === 'idle')
        ? createMotionPlayer(data.motions, new Map(Object.entries(data.animations))) : null;
      this.expressionPlayer = data.expressions?.expressions.some(ref => ref.defaultActive)
        ? createExpressionPlayer(data.expressions, new Map(Object.entries(data.expressionDocs ?? {}))) : null;
      this.motionDefaults = Object.fromEntries(parameters.parameters.map(p => [p.id, p.default]));
      this.paramSpecs = new Map(parameters.parameters.map(p => [p.id, p]));
      const physics = data.physics ? validatePhysics(data.physics, parameters) : null;
      this.physicsRuntime = physics ? createPhysicsRuntime(physics, parameters) : null;
      this.trackedParams = {};
      this.followInput.configure(buildParameterCatalog({ parameters, physics }));

      if (this.renderer) {
        this.renderer.setTextures(data.canvas, new Map(decoded), data.layers);
        handedOff = true;
      }
      this.wantMaskGeometry = Object.values(deformers.layerOverrides ?? {}).some(o => o.clip) || data.layers.some(l => l.nodeType === 'transparencymask');
      this.lastTime = undefined;
      this.folder = folder;
      this.stepDir = matchingStep;
      this.version = data.version;
      this.available = true;
      this.syncPreviewControls();
      panel.dataset.model = 'available';
      const note = panel.querySelector('[data-rig-status], [data-head-status], [data-body-status]');
      if (note) note.textContent = `预览就绪 · ${matchingStep}`;
      this.wake();
    } catch (error) {
      if (controller.signal.aborted || epoch !== this.epoch) return;
      this.clear(error.message || '预览读取失败');
    } finally {
      if (!handedOff) {
        closed = true;
        for (const bmp of decodedBitmaps) bmp?.close?.();
        decodedBitmaps.length = 0;
      }
    }
  }

  applyHeadVisibility() {
    const layers = this.snapshot.layers;
    const map = this.headVisibility
      ? includeVisibleShadows(this.headVisibility.layers, this.shadows, this.headVisibility.visibilityMap())
      : null;
    this.renderLayers = map
      ? applyBaseLayersToSnapshot(layers, [...map].map(([uuid, visible]) => ({ uuid, visible })))
      : layers;
    this.evaluator = createPaintEvaluator({ ...this.snapshot, layers: this.renderLayers });
    this.projections = createShadowVisibility(this.renderLayers, this.shadows);
    this.selectedLayers = map ? new Set(this.renderLayers.filter(layer => layer.effectiveVisible).map(layer => layer.uuid)) : undefined;
    this.headBounds = map ? headPreviewBounds(this.evaluator, this.snapshot.parameters.parameters, this.projections, this.selectedLayers) : null;
  }

  syncPreviewControls() {
    if (!this.panel) return;
    this.headVisibility?.syncButtons(this.panel, this.available, id => {
      if (!this.available || !this.headVisibility.toggle(id)) return;
      this.applyHeadVisibility();
      this.syncPreviewControls();
      this.wake();
    });
    const link = this.panel.querySelector('[data-head-studio], [data-body-studio]');
    if (link) {
      const url = new URL(link.href);
      url.searchParams.delete('rigStep');
      url.searchParams.delete('headVisibility');
      if (this.available) {
        url.searchParams.set('rigStep', this.stepDir);
        if (this.headVisibility) url.searchParams.set('headVisibility', this.headVisibility.activeId ?? 'all');
      }
      link.href = url.href;
    }
  }

  wake() {
    if (!this.available || this.raf || !this.canvas?.isConnected) return;
    this.raf = requestAnimationFrame((now) => {
      this.raf = 0;
      this.draw(now);
    });
  }

  draw(now) {
    if (!this.available || !this.snapshot || !this.renderer || !this.canvas) return;
    if (!this.canvas.isConnected) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.renderer.disposeTargets();
      this.lastTime = undefined;
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round((rect.width || 240) * dpr));
    const h = Math.max(1, Math.round((rect.height || 210) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.renderer.renderer.setSize(w, h, false);
    }
    const dtMs = followElapsedMs(now, this.lastTime);
    this.lastTime = now;
    const dtSec = Math.min(0.1, Math.max(0, dtMs / 1000));
    this.followInput.tick(now);
    const overrides = this.snapshot.deformers.layerOverrides;
    this.motionPlayer?.step(dtSec);
    this.expressionPlayer?.step(dtSec);
    const input = this.motionPlayer?.apply({ ...this.trackedParams }, this.motionDefaults) ?? { ...this.trackedParams };
    for (const id of Object.keys(input)) {
      const spec = this.paramSpecs?.get(id);
      if (spec) input[id] = clampParameter(spec, input[id]);
    }
    if (this.expressionPlayer) {
      this.expressionPlayer.apply(input, this.motionDefaults);
      for (const id of Object.keys(input)) {
        const spec = this.paramSpecs?.get(id);
        if (spec) input[id] = clampParameter(spec, input[id]);
      }
    }
    const params = this.headVisibility?.constrainPose(input) ?? input;
    const frame = this.evaluator.evaluate(params, {
      dt: dtSec,
      includeHiddenGeometry: this.wantMaskGeometry,
      applyPhysics: !!this.physicsRuntime,
      physicsRuntime: this.physicsRuntime ?? undefined,
      readonlyBuffers: true,
    });
    let frameRect = null;
    if (this.headBounds) {
      const [left, top, right, bottom] = this.headBounds;
      const aspect = w / h;
      const height = Math.max(bottom - top, (right - left) / aspect) * 1.2;
      const width = height * aspect;
      frameRect = { x0: (left + right - width) / 2, y0: (top + bottom - height) / 2, width, height };
    }
    this.renderer.renderFrame(this.projections.apply(frame, { selected: this.selectedLayers }), frameRect, this.renderLayers, overrides);
    if (this.physicsRuntime || this.motionPlayer?.playing || this.followInput.pending) this.wake();
  }
}
