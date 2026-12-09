import * as THREE from 'three';
import {
  bodyLevelParts,
  createBodyPointDeformer,
  evaluateBodyYSquatShadow,
  evaluateHeadMountPose,
  lattice,
  meshIndices,
  refine,
  resolveBodySquatShadowStyle,
} from './body-nine-axis-model.js';
import { createPointDeformer, rollEvaluatedPoints } from './nine-axis-model.js';
import {
  NineAxisRenderBase,
  createNineAxisBitmap,
  makePartMesh,
  groupMaskGeometry,
  nativePaintPlan,
  nativeStack,
  paintMesh,
  paintTexture,
  savedProjectionGeometry,
  writePoints,
} from './nine-axis-render.js';

export function shownBodyParts(doc, level, { hidden = new Set(), masks = new Set(), selected = null } = {}) {
  const visible = new Set(bodyLevelParts(doc, level).map(p => p.id));
  return new Set(
    doc.parts
      .filter(p => {
        if (p.role === 'head_mount') return false;
        if (p.role === 'mask') return selected === p.id || masks.has(p.id);
        return visible.has(p.id) && !hidden.has(p.id);
      })
      .map(p => p.id),
  );
}

export class BodyNineAxisRenderer extends NineAxisRenderBase {
  headMeshes = new Map();
  staticLayers = [];
  headDoc = null;

  clear() {
    for (const m of this.meshes.values()) {
      m.geometry.dispose();
      m.material.uniforms.map.value.dispose();
      m.material.dispose();
    }
    this.meshes.clear();
    this.headMeshes.clear();
    this.staticLayers = [];
    this.doc = this.headDoc = this.paintStack = this.native = this.layerStyles = this.scene = null;
    this.bodyPose = this.headXY = this.previewHead = null;
    this.invalidatePaintPlan();
    this.clearMasks();
    this.clearComposition();
  }

  install(doc, bodyImages, paintStack, headDoc = null, headImages = []) {
    const native = nativeStack(paintStack, false);
    this.clear();
    this.doc = doc;
    this.headDoc = headDoc;
    this.scene = new THREE.Scene();
    this.paintStack = paintStack;
    this.native = native;
    this.layerStyles = undefined;

    doc.parts.forEach((p, index) => {
      const image = bodyImages[index];
      if (!image || p.material === 'transparent' || p.role === 'head_mount') return;
      const m = makePartMesh(p, image);
      m.userData.kind = 'body';
      this.scene.add(m);
      this.meshes.set(p.id, m);
    });

    if (headDoc) {
      headDoc.parts.forEach((p, i) => {
        const image = headImages[i];
        if (!image || p.material === 'transparent' || (p.role && p.role !== 'mask') || /^neck(?:\/|$)/.test(p.id)) return;
        const id = '__head__/' + p.id;
        const m = makePartMesh(p, image);
        m.userData.kind = 'head';
        m.userData.headPartId = p.id;
        this.scene.add(m);
        this.meshes.set(id, m);
        if (p.role !== 'mask') this.headMeshes.set(id, m);
      });
    }

    this.assignNativeOrder();
  }

  setLayerStyles(styles) {
    if (!this.doc) return;
    const norm = value => value ? String(value).replace(/[{}]/g, '').toLowerCase() : value;
    const styleFor = id => styles.get(id) ?? styles.get(norm(id));
    const update = stack => stack.map(layer => ({
      ...layer, ...styleFor(layer.id),
      ...(layer.children ? { children: update(layer.children) } : {}),
    }));
    this.layerStyles = styles;
    this.native = nativeStack(update(this.paintStack), false);
    this.invalidatePaintPlan();
    this.assignNativeOrder();
  }

  setStaticLayers(layers) {
    for (const mesh of this.staticLayers) {
      this.scene.remove(mesh);
      this.meshes.delete(mesh.userData.id);
      mesh.geometry.dispose();
      mesh.material.uniforms.map.value.dispose();
      mesh.material.dispose();
    }
    const maskAnchors = new Map();
    const collect = stack => {
      for (const group of stack) if (group.children) {
        for (const id of group.masks) maskAnchors.set(id, this.meshes.get(group.maskAnchor));
        collect(group.children);
      }
    };
    if (this.paintStack) collect(this.paintStack);
    const carriers = Map.groupBy([...this.meshes].filter(([, mesh]) => mesh.userData.part?.uuid && !mesh.userData.part.role),
      ([, mesh]) => mesh.userData.part.uuid);
    this.staticLayers = layers.map(layer => {
      const [x, y, width, height] = layer.bounds;
      const id = '__studio__/' + layer.uuid;
      const casters = layer.projection?.casters;
      const matches = casters?.length === 1 && carriers.get(casters[0]);
      const [carrierId, carrier] = layer.groupMask ? [undefined, maskAnchors.get(id)] : matches?.length === 1 ? matches[0] : [];
      const part = carrier?.userData.part;
      const grid = part ? (layer.groupMask ? groupMaskGeometry(layer.bounds, part) : savedProjectionGeometry(layer.bounds, part)) : null;
      const m = grid ? paintMesh(grid.geometry, paintTexture(new THREE.Texture(layer.image), false))
        : layer.headMounted
          ? makePartMesh({ bbox: [x, y, x + width, y + height], textureBounds: layer.bounds, cols: 1, rows: 1 }, layer.image)
          : paintMesh(new THREE.PlaneGeometry(width, height), paintTexture(new THREE.Texture(layer.image), false));
      if (!grid && !layer.headMounted) m.position.set(x + width / 2, y + height / 2, 0);
      Object.assign(m.userData, { id, layer, kind: 'static', carrier, carrierId, samples: grid?.samples });
      if (this.nativeOrder?.has(id)) m.renderOrder = this.nativeOrder.get(id);
      this.meshes.set(id, m);
      this.scene.add(m);
      return m;
    });
    this.invalidatePaintPlan();
  }

  invalidatePaintPlan() {
    for (const { target } of this.nativeSources?.values() ?? []) target?.dispose();
    this.nativeSources?.clear();
    this.renderPlan = null;
  }

  composeNative(stack, shadows, visible, size) {
    // Body paint keeps source-over slices and the union of visible group masks.
    this.composePaintStack(stack, shadows, visible, size, { replaceSlices: false, visibleMaskUnion: true });
  }

  poseAt(x, y, z, lean = 0, kneeInward = 0) {
    if (this.bodyPose?.x !== x || this.bodyPose.y !== y || this.bodyPose.z !== z ||
        this.bodyPose.lean !== lean || this.bodyPose.kneeInward !== kneeInward) {
      this.bodyPose = {
        x, y, z, lean, kneeInward,
        deform: createBodyPointDeformer(this.doc, x, y, z, lean, kneeInward),
        mount: evaluateHeadMountPose(this.doc, x, y, z, lean, kneeInward),
      };
    }
    return this.bodyPose;
  }

  draw(
    { x0, y0, width, height },
    x = 0,
    y = 0,
    z = 0,
    shown = new Set(),
    { head = { x: 0, y: 0, z: 0 }, lean = 0, kneeInward = 0, squatShadow, showHead = true, showShadows = true, physics } = {},
  ) {
    if (!this.doc) return;
    const { mount, deform: bodyDeform } = this.poseAt(x, y, z, lean, kneeInward);
    const { x: headX = 0, y: headY = 0, z: headZ = 0 } = head;
    if (this.headDoc && (this.headXY?.x !== headX || this.headXY.y !== headY)) {
      this.headXY = { x: headX, y: headY, deform: createPointDeformer(this.headDoc, headX, headY) };
    }
    const onBody = (mesh, part, samples) => {
      const data = mesh.userData;
      if (data.bodyPose === this.bodyPose) return;
      data.bodyPose = this.bodyPose;
      writePoints(mesh, bodyDeform(part, samples, data.bodyPoints ??= new Float32Array(samples.length)), true);
    };
    const onHead = (mesh, part, samples, projection = false) => {
      const data = mesh.userData, id = projection ? data.id : part.id;
      const xyChanged = data.headXY !== this.headXY;
      if (xyChanged) {
        data.headBase = this.headXY.deform(part, samples, data.headBase ??= new Float32Array(samples.length));
        data.headXY = this.headXY;
      }
      const caster = projection ? part.id : undefined;
      const motion = physics?.affects(id, caster) ? physics : null;
      if (!xyChanged && data.physicsFrame === motion && data.headZ === headZ && data.mount === mount) return;
      let points = data.headBase;
      if (motion) points = motion.apply(id, points, this.headXY.deform, caster,
        data.physicsPoints ??= new Float32Array(points.length));
      if (headZ) points = rollEvaluatedPoints(this.headDoc, part, points, headZ);
      if (mount) points = mount.transformPoints(points, data.mountPoints ??= new Float32Array(points.length));
      writePoints(mesh, points, true);
      Object.assign(data, { headZ, mount, physicsFrame: motion });
    };

    Object.assign(this.camera, { left: x0, right: x0 + width, top: y0, bottom: y0 + height });
    this.camera.updateProjectionMatrix();

    const visible = new Set();
    for (const id of shown) {
      const m = this.meshes.get(id);
      if (!m || !this.nativeOpacity.has(id)) continue;
      if (!showShadows && m.userData.part?.shadow) continue;
      visible.add(id);
    }
    if (showHead && this.headDoc) {
      for (const [id, m] of this.headMeshes) {
        if (!this.nativeOpacity.has(id)) continue;
        if (!showShadows && m.userData.part?.shadow) continue;
        visible.add(id);
      }
    }
    for (const m of this.staticLayers) {
      const { id, layer } = m.userData;
      if (!showHead && layer.headMounted) continue;
      if (!showShadows && layer.projection) continue;
      if (layer.groupMask ? !(this.layerStyles?.get(layer.uuid)?.visible ?? layer.visible ?? true)
        : !this.nativeOpacity.has(id)) continue;
      visible.add(id);
    }

    const clipActive = id => visible.has(id) || this.meshes.get(id)?.userData.part?.role === 'mask';
    const clips = new Map();
    for (const p of this.doc.parts) {
      if (p.role !== 'mask' && p.clip && visible.has(p.id)) {
        const by = p.clip.by.filter(clipActive);
        if (by.length) clips.set(p.id, { by, invert: p.clip.invert });
        else if (!p.clip.invert) visible.delete(p.id);
      }
    }
    if (showHead && this.headDoc) {
      const bodyByUuid = new Map(this.doc.parts.filter(p => p.uuid && !p.role).map(p => [p.uuid, p.id]));
      const headById = new Map(this.headDoc.parts.map(p => [p.id, p]));
      for (const p of this.headDoc.parts) {
        const hid = '__head__/' + p.id;
        if (p.role !== 'mask' && p.clip && visible.has(hid)) {
          const by = [...new Set(p.clip.by.map(cid => {
            if (this.meshes.has('__head__/' + cid)) return '__head__/' + cid;
            if (this.meshes.has(cid)) return cid;
            const headSource = headById.get(cid);
            const matched = headSource?.uuid && bodyByUuid.get(headSource.uuid);
            return matched && this.meshes.has(matched) ? matched : null;
          }).filter(id => id && clipActive(id)))];
          if (by.length) clips.set(hid, { by, invert: p.clip.invert });
          else if (!p.clip.invert) visible.delete(hid);
        }
      }
    }
    const receiversByUuid = new Map();
    for (const id of visible) {
      const { part, layer } = this.meshes.get(id).userData;
      const uuid = part?.uuid ?? layer?.uuid;
      if (!uuid || part?.role || layer?.groupMask) continue;
      if (!receiversByUuid.has(uuid)) receiversByUuid.set(uuid, []);
      receiversByUuid.get(uuid).push(id);
    }
    for (const { userData: { id, layer, carrierId } } of this.staticLayers) {
      if (!layer.projection || !visible.has(id)) continue;
      if (carrierId && !visible.has(carrierId)) { visible.delete(id); continue; }
      const by = layer.projection.receivers.flatMap(uuid => receiversByUuid.get(uuid) ?? []).filter(receiver => receiver !== id && visible.has(receiver));
      if (by.length) clips.set(id, { by });
      else visible.delete(id);
    }

    const squatShadowSpec = showShadows ? this.doc.squatShadow : undefined;
    const squatShadowAmount = squatShadowSpec
      ? Math.max(0, Math.min(1, squatShadow ?? evaluateBodyYSquatShadow(this.doc, y)))
      : 0;
    const squatShadowStyle = squatShadowSpec && squatShadowAmount > 0 ? resolveBodySquatShadowStyle(squatShadowSpec) : null;
    const squatLegParts = squatShadowStyle ? new Set(squatShadowSpec.parts) : null;
    const needed = new Set([...visible, ...[...clips.values()].flatMap(c => c.by)]);
    for (const [id, m] of this.meshes) {
      if (!needed.has(id)) continue;
      let opacity = this.nativeOpacity.get(id) ?? 1;
      let opacityBoost = 1;
      if (m.userData.kind === 'body') {
        onBody(m, m.userData.part, m.userData.grid.points);
        const mask = m.userData.part.role === 'mask';
        m.material.uniforms.tint.value = mask ? 1 : 0;
        m.material.uniforms.dim.value = mask ? 0.55 : 1;
        if (squatLegParts?.has(id)) {
          const bands = squatShadowSpec.partBands?.[id];
          m.material.uniforms.squatShadow.value = squatShadowAmount;
          m.material.uniforms.squatShadowBands.value.set(
            bands ? bands[0] : squatShadowSpec.hipY,
            bands ? bands[1] : squatShadowSpec.kneeY,
            bands ? bands[2] : squatShadowSpec.ankleY,
          );
          m.material.uniforms.squatShadowTint.value.set(
            squatShadowStyle.tint[0], squatShadowStyle.tint[1], squatShadowStyle.tint[2],
          );
          m.material.uniforms.squatShadowWeights.value.set(
            squatShadowStyle.upperWeight, squatShadowStyle.kneeWeight, squatShadowStyle.maxShade,
          );
        } else {
          m.material.uniforms.squatShadow.value = 0;
        }
        if (squatLegParts && m.userData.part.shadow?.receivers?.some(r => squatLegParts.has(r))) {
          opacityBoost = 1 + squatShadowStyle.castBoost * squatShadowAmount;
          opacity = Math.min(1, opacity * opacityBoost);
        }
      } else if (m.userData.kind === 'head') {
        onHead(m, m.userData.part, m.userData.grid.points);
        m.material.uniforms.tint.value = 0;
        m.material.uniforms.dim.value = 1;
        m.material.uniforms.squatShadow.value = 0;
      } else if (m.userData.kind === 'static') {
        const { layer, grid, carrier, samples } = m.userData;
        if (carrier?.userData.kind === 'body') onBody(m, carrier.userData.part, samples);
        else if (carrier?.userData.kind === 'head') onHead(m, carrier.userData.part, samples, !!layer.projection);
        else if (layer.headMounted && m.userData.bodyPose !== this.bodyPose) {
          m.userData.bodyPose = this.bodyPose;
          writePoints(m, mount ? mount.transformPoints(grid.points, m.userData.mountPoints ??= new Float32Array(grid.points.length)) : grid.points, true);
        }
        m.material.uniforms.squatShadow.value = 0;
      }
      m.userData.opacityBoost = opacityBoost;
      m.material.uniforms.paintOpacity.value = opacity;
    }

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.renderClipMasks(clips, size, [x0, y0, width, height, size.x, size.y]);

    for (const [id, m] of this.meshes) {
      const clip = clips.get(id);
      const u = m.material.uniforms;
      m.visible = visible.has(id);
      u.maskPass.value = 0;
      m.material.blendSrc = THREE.OneFactor;
      m.material.blendDst = THREE.OneMinusSrcAlphaFactor;
      m.material.blendSrcAlpha = m.userData.part?.shadow ? THREE.ZeroFactor : THREE.OneFactor;
      m.material.blendDstAlpha = m.userData.part?.shadow ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
      this.setMeshClip(m, clip, size);
    }

    this.renderPlan ??= nativePaintPlan(this.native, this.meshes);
    const { stack, shadows } = this.renderPlan;
    if (stack.every(layer => layer.direct)) {
      this.renderer.setClearColor(0, 0);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
    } else this.composeNative(stack, shadows, visible, size);
    this.previewHead = this.headXY && { deform: this.headXY.deform, mount, shown: new Set(
      [...this.headMeshes].filter(([id]) => visible.has(id)).map(([, mesh]) => mesh.userData.headPartId)) };
  }
}

export { createNineAxisBitmap, lattice, meshIndices, refine };
