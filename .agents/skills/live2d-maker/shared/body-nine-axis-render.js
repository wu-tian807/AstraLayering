import * as THREE from 'three';
import {
  bodyLevelParts,
  createBodyPointDeformer,
  evaluateHeadMountPose,
  lattice,
  meshIndices,
  refine,
} from './body-nine-axis-model.js';
import { createPointDeformer, rollEvaluatedPoints } from './nine-axis-model.js';
import {
  NineAxisRenderBase,
  createNineAxisBitmap,
  linearPaintFragment,
  makePartMesh,
  nativeStack,
  paintMesh,
  paintTexture,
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
    this.clearMasks();
    this.clearComposition();
  }

  install(doc, bodyImages, paintStack, headDoc = null, headImages = []) {
    this.clear();
    this.doc = doc;
    this.headDoc = headDoc;
    this.scene = new THREE.Scene();
    this.paintStack = paintStack;
    this.native = paintStack === undefined ? undefined : nativeStack(paintStack, false);
    this.layerStyles = undefined;

    doc.parts.forEach((p, order) => {
      const image = bodyImages[order];
      if (!image || p.material === 'transparent' || p.role === 'head_mount') return;
      const m = makePartMesh(p, image, order, linearPaintFragment);
      m.userData.kind = 'body';
      this.scene.add(m);
      this.meshes.set(p.id, m);
    });

    if (headDoc) {
      const baseOrder = doc.parts.length + 100;
      headDoc.parts.forEach((p, i) => {
        const image = headImages[i];
        if (!image || p.material === 'transparent' || p.role === 'mask' || /^neck(?:\/|$)/.test(p.id)) return;
        const id = '__head__/' + p.id;
        const m = makePartMesh(p, image, baseOrder + i, linearPaintFragment);
        m.userData.kind = 'head';
        m.userData.headPartId = p.id;
        this.scene.add(m);
        this.meshes.set(id, m);
        this.headMeshes.set(id, m);
      });
    }

    this.assignNativeOrder();
  }

  setLayerStyles(styles) {
    if (this.paintStack === undefined) return;
    const update = stack => stack.map(layer => ({
      ...layer, ...styles.get(layer.id),
      ...(layer.children ? { children: update(layer.children) } : {}),
    }));
    this.layerStyles = styles;
    this.native = nativeStack(update(this.paintStack), false);
    this.assignNativeOrder();
  }

  setStaticLayers(layers) {
    this.staticLayers = layers.map((layer, index) => {
      const [x, y, width, height] = layer.bounds;
      const id = '__studio__/' + layer.uuid;
      const m = layer.headMounted
        ? makePartMesh({ bbox: [x, y, x + width, y + height], textureBounds: layer.bounds, cols: 1, rows: 1 }, layer.image, index, linearPaintFragment)
        : paintMesh(new THREE.PlaneGeometry(width, height), paintTexture(new THREE.Texture(layer.image), false), linearPaintFragment);
      if (!layer.headMounted) m.position.set(x + width / 2, y + height / 2, 0);
      Object.assign(m.userData, { id, layer, kind: 'static' });
      m.renderOrder = this.nativeOrder?.get(id) ?? index;
      this.meshes.set(id, m);
      this.scene.add(m);
      return m;
    });
  }

  composeNative(stack, visible, size) {
    // Body paint keeps source-over slices and the union of visible group masks.
    this.composePaintStack(stack, null, visible, size, { replaceSlices: false, visibleMaskUnion: true });
  }

  draw(
    { x0, y0, width, height },
    x = 0,
    y = 0,
    z = 0,
    shown = new Set(),
    { head = { x: 0, y: 0, z: 0 }, showHead = true, showShadows = true } = {},
  ) {
    if (!this.doc) return;
    const bodyDeform = createBodyPointDeformer(this.doc, x, y, z);
    const mount = evaluateHeadMountPose(this.doc, x, y, z);
    const headDeform = this.headDoc ? createPointDeformer(this.headDoc, head.x ?? 0, head.y ?? 0) : null;
    const headZ = head.z ?? 0;

    Object.assign(this.camera, { left: x0, right: x0 + width, top: y0, bottom: y0 + height });
    this.camera.updateProjectionMatrix();

    const visible = new Set();
    for (const id of shown) {
      const m = this.meshes.get(id);
      if (!m || (this.native && !this.nativeOpacity.has(id))) continue;
      if (!showShadows && m.userData.part?.shadow) continue;
      visible.add(id);
    }
    if (showHead && this.headDoc) {
      for (const [id, m] of this.headMeshes) {
        if (this.native && !this.nativeOpacity.has(id)) continue;
        if (!showShadows && m.userData.part?.shadow) continue;
        visible.add(id);
      }
    }
    for (const m of this.staticLayers) {
      const { id, layer } = m.userData;
      if (!showHead && layer.headMounted) continue;
      if (!showShadows && layer.projection) continue;
      if (layer.groupMask ? !this.native || !(this.layerStyles?.get(layer.uuid)?.visible ?? layer.visible ?? true)
        : this.native && !this.nativeOpacity.has(id)) continue;
      visible.add(id);
    }

    const clips = new Map();
    for (const p of this.doc.parts) {
      if (p.role !== 'mask' && p.clip && visible.has(p.id)) {
        const by = p.clip.by.filter(id => visible.has(id));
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
          }).filter(id => id && visible.has(id)))];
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
    for (const { userData: { id, layer } } of this.staticLayers) {
      if (!layer.projection || !visible.has(id)) continue;
      const by = layer.projection.receivers.flatMap(uuid => receiversByUuid.get(uuid) ?? []).filter(receiver => receiver !== id && visible.has(receiver));
      if (by.length) clips.set(id, { by });
      else visible.delete(id);
    }

    const needed = new Set([...visible, ...[...clips.values()].flatMap(c => c.by)]);
    for (const [id, m] of this.meshes) {
      if (!needed.has(id)) continue;
      if (m.userData.kind === 'body') {
        const pts = bodyDeform(m.userData.part, m.userData.grid.points);
        writePoints(m, pts);
        const mask = m.userData.part.role === 'mask';
        m.material.uniforms.tint.value = mask ? 1 : 0;
        m.material.uniforms.dim.value = mask ? 0.55 : 1;
        m.material.uniforms.paintOpacity.value = this.native ? 1 : (m.userData.part.shadow?.opacity ?? 1);
      } else if (m.userData.kind === 'head' && headDeform) {
        let pts = headDeform(m.userData.part, m.userData.grid.points);
        if (headZ) pts = rollEvaluatedPoints(this.headDoc, m.userData.part, pts, headZ);
        if (mount) pts = mount.transformPoints(pts);
        writePoints(m, pts);
        m.material.uniforms.tint.value = 0;
        m.material.uniforms.dim.value = 1;
        m.material.uniforms.paintOpacity.value = this.native ? 1 : (m.userData.part.shadow?.opacity ?? 1);
      } else if (m.userData.kind === 'static') {
        const { layer, grid } = m.userData;
        if (layer.headMounted) writePoints(m, mount ? mount.transformPoints(grid.points) : grid.points);
      }
    }

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.renderClipMasks(clips, size);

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

    if (this.native) {
      this.composeNative(this.native, visible, size);
    } else {
      this.renderer.setClearColor(0, 0);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
    }
  }
}

export { createNineAxisBitmap, lattice, meshIndices, refine };
