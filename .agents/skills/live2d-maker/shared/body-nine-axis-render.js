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
import { createNineAxisBitmap, renderMeshSamples } from './nine-axis-render.js';

const vertexShader = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const fragmentShader = `
uniform sampler2D map;
uniform sampler2D clip;
uniform float dim;
uniform float paintOpacity;
uniform float clipMode;
uniform float maskPass;
uniform float tint;
uniform vec2 res;
varying vec2 vUv;
void main(){
  if(any(lessThan(vUv,vec2(0.0)))||any(greaterThan(vUv,vec2(1.0))))discard;
  vec4 c=texture2D(map,vUv);
  if(maskPass>0.5){
    if(c.a<0.002)discard;
    gl_FragColor=vec4(c.a*paintOpacity);
    return;
  }
  if(c.a<0.002)discard;
  float opacity=dim*paintOpacity;
  if(clipMode>0.5){
    float m=texture2D(clip,gl_FragCoord.xy/res).a;
    opacity*=clipMode>1.5?1.0-m:m;
  }
  gl_FragColor=vec4(mix(c.rgb,vec3(0.25,0.85,1.0)*c.a,tint)*opacity,c.a*opacity);
}`;

const clipKey = clip => clip.by.join('|');
const blendModes = { normal: 0, multiply: 1, add: 2 };
const compositeFragment = `
varying vec2 vScreen;
uniform sampler2D src, dst, mask;
uniform float opacity, blend, inheritAlpha, useMask;
void main() {
  vec4 s = texture2D(src, vScreen) * opacity;
  if (useMask > 0.5) s *= texture2D(mask, vScreen).a;
  vec4 d = texture2D(dst, vScreen);
  vec3 cs = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
  vec3 cd = d.a > 0.0 ? d.rgb / d.a : vec3(0.0);
  vec3 mixed = blend < 0.5 ? cs : blend < 1.5 ? cs * cd : min(cs + cd, vec3(1.0));
  if (inheritAlpha > 0.5) gl_FragColor = vec4(mix(d.rgb, mixed * d.a, s.a), d.a);
  else gl_FragColor = vec4(d.rgb * (1.0 - s.a) + s.rgb * (1.0 - d.a) + mixed * s.a * d.a,
    s.a + d.a * (1.0 - s.a));
}`;
const screenVertex = 'varying vec2 vScreen;void main(){vScreen=uv;gl_Position=vec4(position.xy,0.0,1.0);}';

function nativeStack(stack, opacity = 1, inheritAlpha = false) {
  return stack.flatMap(layer => {
    if (!layer.visible || !layer.opacity) return [];
    const mergedOpacity = Math.round(layer.opacity * opacity * 255) / 255;
    const mergedInheritAlpha = inheritAlpha || layer.inheritAlpha;
    if (layer.children && layer.passThrough) {
      return nativeStack(layer.children, mergedOpacity, mergedInheritAlpha);
    }
    if (!Object.hasOwn(blendModes, layer.blend)) return [];
    return [{
      ...layer,
      opacity: mergedOpacity,
      inheritAlpha: mergedInheritAlpha,
      ...(layer.children ? { children: nativeStack(layer.children) } : {}),
    }];
  });
}

function paintMesh(geometry, texture) {
  const uniforms = {
    map: { value: texture },
    dim: { value: 1 },
    paintOpacity: { value: 1 },
    clip: { value: null },
    clipMode: { value: 0 },
    maskPass: { value: 0 },
    tint: { value: 0 },
    res: { value: new THREE.Vector2(1, 1) },
  };
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    blending: THREE.CustomBlending,
    premultipliedAlpha: true,
  }));
  mesh.frustumCulled = false;
  return mesh;
}

const paintTexture = (texture, premultiplyAlpha) => {
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.premultiplyAlpha = premultiplyAlpha;
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
};

function writePoints(mesh, points) {
  const position = mesh.geometry.attributes.position, values = position.array;
  for (let i = 0, k = 0; i < points.length; i += 2, k += 3) {
    values[k] = points[i];
    values[k + 1] = points[i + 1];
  }
  position.needsUpdate = true;
}

function makePartMesh(part, image, order) {
  const [tx, ty, tw, th] = part.textureBounds;
  const grid = renderMeshSamples(part);
  const uvSource = grid.points;
  const uv = new Float32Array(uvSource.length);
  for (let i = 0; i < uv.length; i += 2) {
    uv[i] = (uvSource[i] - tx) / tw;
    uv[i + 1] = (uvSource[i + 1] - ty) / th;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(uv.length / 2 * 3), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(meshIndices(grid.cols, grid.rows), 1));
  const t = paintTexture(new THREE.Texture(image), false);
  const m = paintMesh(g, t);
  m.renderOrder = order;
  Object.assign(m.userData, { part, grid });
  return m;
}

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

export class BodyNineAxisRenderer {
  constructor(canvas, renderer) {
    this.renderer = renderer ?? new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: true });
    if (!renderer) this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.camera = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
    this.meshes = new Map();
    this.headMeshes = new Map();
    this.staticLayers = [];
    this.targets = new Map();
    this.compositionTargets = new Map();
    this.scene = null;
    this.doc = null;
    this.headDoc = null;
  }

  clear() {
    for (const m of this.meshes.values()) {
      m.geometry.dispose();
      m.material.uniforms.map.value.dispose();
      m.material.dispose();
    }
    this.meshes.clear();
    this.headMeshes.clear();
    this.staticLayers = [];
    for (const mask of this.targets.values()) this.disposeMask(mask);
    this.targets.clear();
    for (const target of this.compositionTargets.values()) target.dispose();
    this.compositionTargets.clear();
  }

  disposeMask(mask) {
    mask.target.dispose();
    for (const { proxy } of mask.sources) proxy.material.dispose();
  }

  createMask(by, size) {
    const target = new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: false });
    const scene = new THREE.Scene();
    const sources = by
      .map(id => this.meshes.get(id))
      .filter(Boolean)
      .map(original => {
        const proxy = paintMesh(original.geometry, original.material.uniforms.map.value);
        proxy.material.uniforms.maskPass.value = 1;
        proxy.material.blendSrc = proxy.material.blendSrcAlpha = THREE.OneFactor;
        proxy.material.blendDst = proxy.material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
        proxy.renderOrder = original.renderOrder;
        scene.add(proxy);
        return { original, proxy };
      });
    return { target, scene, sources };
  }

  install(doc, bodyImages, paintStack, headDoc = null, headImages = []) {
    this.clear();
    this.doc = doc;
    this.headDoc = headDoc;
    this.scene = new THREE.Scene();
    this.native = paintStack === undefined ? undefined : nativeStack(paintStack);

    doc.parts.forEach((p, order) => {
      const image = bodyImages[order];
      if (!image || p.material === 'transparent' || p.role === 'head_mount') return;
      const m = makePartMesh(p, image, order);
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
        const m = makePartMesh(p, image, baseOrder + i);
        m.userData.kind = 'head';
        m.userData.headPartId = p.id;
        this.scene.add(m);
        this.meshes.set(id, m);
        this.headMeshes.set(id, m);
      });
    }

    this.nativeOpacity = new Map();
    this.nativeOrder = new Map();
    const walkOrder = stack => {
      for (const layer of stack) {
        if (layer.children) { walkOrder(layer.children); continue; }
        for (const id of layer.parts) {
          this.nativeOpacity.set(id, layer.opacity);
          this.nativeOrder.set(id, this.nativeOrder.size);
          const mesh = this.meshes.get(id);
          if (mesh) mesh.renderOrder = this.nativeOrder.get(id);
        }
      }
    };
    if (this.native) walkOrder(this.native);
  }

  setStaticLayers(layers) {
    this.staticLayers = layers.map((layer, index) => {
      const [x, y, width, height] = layer.bounds;
      const id = '__studio__/' + layer.uuid;
      const m = paintMesh(new THREE.PlaneGeometry(width, height), paintTexture(new THREE.Texture(layer.image), false));
      m.position.set(x + width / 2, y + height / 2, 0);
      m.userData = { id, layer, kind: 'static' };
      m.renderOrder = this.nativeOrder?.get(id) ?? index;
      this.meshes.set(id, m);
      this.scene.add(m);
      return m;
    });
  }

  compositionTarget(key, size) {
    let target = this.compositionTargets.get(key);
    if (!target) {
      target = new THREE.WebGLRenderTarget(size.x, size.y, { depthBuffer: false });
      this.compositionTargets.set(key, target);
    } else if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
    return target;
  }

  composeNative(stack, visible, size) {
    const renderer = this.renderer;
    const savedAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(0, 0);
    const clear = target => { renderer.setRenderTarget(target); renderer.clear(); };
    const paint = (ids, target, replace = false) => {
      const selected = new Set(ids.filter(id => visible.has(id) && this.meshes.has(id)));
      if (!selected.size) return false;
      for (const [id, mesh] of this.meshes) {
        mesh.visible = selected.has(id);
        if (!mesh.visible) continue;
        const mat = mesh.material;
        mat.blendSrc = mat.blendSrcAlpha = THREE.OneFactor;
        mat.blendDst = mat.blendDstAlpha = replace ? THREE.ZeroFactor : THREE.OneMinusSrcAlphaFactor;
      }
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
      return true;
    };
    if (!this.screen) {
      const uniforms = Object.fromEntries(
        ['src', 'dst', 'mask', 'opacity', 'blend', 'inheritAlpha', 'useMask'].map(key => [key, { value: null }]),
      );
      const composite = new THREE.ShaderMaterial({
        vertexShader: screenVertex,
        fragmentShader: compositeFragment,
        uniforms,
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      });
      const copy = new THREE.ShaderMaterial({
        vertexShader: screenVertex,
        fragmentShader: 'varying vec2 vScreen;uniform sampler2D src;void main(){gl_FragColor=texture2D(src,vScreen);}',
        uniforms: { src: { value: null } },
        depthTest: false,
        depthWrite: false,
        blending: THREE.NoBlending,
      });
      const scene = new THREE.Scene();
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), composite);
      quad.frustumCulled = false;
      scene.add(quad);
      this.screen = { scene, quad, composite, copy, camera: new THREE.Camera() };
    }
    const { scene, quad, composite, copy, camera } = this.screen;
    const blit = (src, dst, opts) => {
      if (opts) {
        quad.material = composite;
        composite.uniforms.src.value = src.texture;
        composite.uniforms.dst.value = dst.texture;
        composite.uniforms.mask.value = opts.mask?.texture ?? null;
        composite.uniforms.opacity.value = opts.opacity;
        composite.uniforms.blend.value = blendModes[opts.blend] ?? 0;
        composite.uniforms.inheritAlpha.value = opts.inheritAlpha ? 1 : 0;
        composite.uniforms.useMask.value = opts.mask ? 1 : 0;
        const scratch = this.compositionTarget('scratch', size);
        clear(scratch);
        renderer.setRenderTarget(scratch);
        renderer.render(scene, camera);
        quad.material = copy;
        copy.uniforms.src.value = scratch.texture;
        clear(dst);
        renderer.setRenderTarget(dst);
        renderer.render(scene, camera);
      } else {
        quad.material = copy;
        copy.uniforms.src.value = src.texture;
        renderer.setRenderTarget(dst);
        renderer.render(scene, camera);
      }
    };

    const renderGroup = (layers, depth) => {
      const dst = this.compositionTarget(`group-${depth}`, size);
      clear(dst);
      for (const layer of layers) {
        if (layer.children) {
          const src = renderGroup(layer.children, depth + 1);
          let maskTarget = null;
          if (layer.masks?.length) {
            maskTarget = this.compositionTarget(`mask-${depth}`, size);
            clear(maskTarget);
            paint(layer.masks, maskTarget, false);
          }
          blit(src, dst, { opacity: layer.opacity, blend: layer.blend, inheritAlpha: layer.inheritAlpha, mask: maskTarget });
        } else {
          const src = this.compositionTarget(`leaf-${depth}`, size);
          clear(src);
          if (!paint(layer.parts, src, false)) continue;
          blit(src, dst, { opacity: layer.opacity, blend: layer.blend, inheritAlpha: layer.inheritAlpha });
        }
      }
      return dst;
    };

    try {
      const finalTarget = renderGroup(stack, 0);
      renderer.setRenderTarget(null);
      renderer.clear();
      blit(finalTarget, null);
    } finally {
      renderer.autoClear = savedAutoClear;
    }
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
      if (!m) continue;
      if (!showShadows && m.userData.part?.shadow) continue;
      visible.add(id);
    }
    if (showHead && this.headDoc) {
      for (const [id, m] of this.headMeshes) {
        if (!showShadows && m.userData.part?.shadow) continue;
        visible.add(id);
      }
    }
    for (const m of this.staticLayers) {
      const { id, layer } = m.userData;
      if (!showShadows && layer.projection) continue;
      if (layer.groupMask) continue;
      if (this.native && !this.nativeOpacity.has(id)) continue;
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
        m.material.uniforms.paintOpacity.value = this.native ? 1 : 1;
      }
    }

    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const keys = new Map([...clips.values()].map(clip => [clipKey(clip), clip.by]));
    for (const [key, mask] of this.targets) {
      if (!keys.has(key)) { this.disposeMask(mask); this.targets.delete(key); }
    }
    for (const [key, by] of keys) {
      let mask = this.targets.get(key);
      if (!mask) { mask = this.createMask(by, size); this.targets.set(key, mask); }
      if (mask.target.width !== size.x || mask.target.height !== size.y) mask.target.setSize(size.x, size.y);
      for (const { original, proxy } of mask.sources) {
        proxy.material.uniforms.paintOpacity.value = original.material.uniforms.paintOpacity.value;
        proxy.material.uniforms.map.value = original.material.uniforms.map.value;
        proxy.position.copy(original.position);
      }
      this.renderer.setRenderTarget(mask.target);
      this.renderer.setClearColor(0, 0);
      this.renderer.clear();
      this.renderer.render(mask.scene, this.camera);
    }
    this.renderer.setRenderTarget(null);

    for (const [id, m] of this.meshes) {
      const clip = clips.get(id);
      const u = m.material.uniforms;
      m.visible = visible.has(id);
      u.maskPass.value = 0;
      m.material.blendSrc = THREE.OneFactor;
      m.material.blendDst = THREE.OneMinusSrcAlphaFactor;
      m.material.blendSrcAlpha = m.userData.part?.shadow ? THREE.ZeroFactor : THREE.OneFactor;
      m.material.blendDstAlpha = m.userData.part?.shadow ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
      u.clipMode.value = clip ? (clip.invert ? 2 : 1) : 0;
      if (clip) {
        u.clip.value = this.targets.get(clipKey(clip)).target.texture;
        u.res.value.copy(size);
      }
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
