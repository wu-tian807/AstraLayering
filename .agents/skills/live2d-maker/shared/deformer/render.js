import * as THREE from 'three';
import { paintStack, blendNames } from './paint.js';
import { buildRegularMeshTopology, warpPointUV } from './uv-grid.js';

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform sampler2D uMask;
uniform vec2 uViewport;
uniform float uOpacity;
uniform vec3 uMultiplyColor;
uniform vec3 uScreenColor;
uniform int uClipMode; // 0 = none, 1 = clip inside mask, 2 = invert clip
uniform int uMaskPass; // 1 = emit alpha mask only

varying vec2 vUv;

void main() {
  vec4 tex = texture2D(uMap, vUv);
  float alpha = tex.a * uOpacity;
  if (alpha <= 0.0001) discard;

  if (uMaskPass == 1) {
    gl_FragColor = vec4(alpha, alpha, alpha, alpha);
    return;
  }

  // Un-premultiply safely when applying Cubism multiply/screen tinting,
  // then re-premultiply for accurate WebGL2 premultiplied blending.
  vec3 straight = tex.a > 0.0001 ? tex.rgb / tex.a : vec3(0.0);
  vec3 tinted = straight * uMultiplyColor;
  tinted = tinted + uScreenColor - tinted * uScreenColor;

  if (uClipMode != 0) {
    vec2 screenUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
    float maskA = texture2D(uMask, screenUv).a;
    float factor = uClipMode == 2 ? (1.0 - maskA) : maskA;
    alpha *= clamp(factor, 0.0, 1.0);
    if (alpha <= 0.0001) discard;
  }

  gl_FragColor = vec4(tinted * alpha, alpha);
}
`;


const compositeShader = `
varying vec2 vUv;
uniform sampler2D src, dst;
uniform float opacity;
uniform int operation;
uniform bool inheritAlpha;
void main() {
  vec4 s = texture2D(src, vUv) * opacity;
  vec4 d = texture2D(dst, vUv);
  if (operation == -2) { gl_FragColor = d * s.a; return; }
  if (operation == -1) { gl_FragColor = s; return; }
  vec3 cs = s.rgb / max(s.a, 0.000001), cd = d.rgb / max(d.a, 0.000001);
  vec3 mixed = cs;
  if (operation == 1) mixed = cs * cd;
  if (operation == 2) mixed = min(cs + cd, vec3(1.0));
  if (operation == 3) mixed = cs + cd - cs * cd;
  if (operation == 4) mixed = mix(2.0*cs*cd, 1.0-2.0*(1.0-cs)*(1.0-cd), step(vec3(0.5), cd));
  if (operation == 5) mixed = min(cs, cd);
  if (operation == 6) mixed = max(cs, cd);
  vec3 rgb = d.rgb*(1.0-s.a) + mixed*(s.a*d.a);
  gl_FragColor = inheritAlpha ? vec4(rgb,d.a) : vec4(rgb+s.rgb*(1.0-d.a),s.a+d.a*(1.0-s.a));
}`;

function screenPass() {
  const uniforms =
      Object.fromEntries(['src', 'dst', 'opacity', 'operation', 'inheritAlpha'].map(k => [k, {value: null}]));
  const geom = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: compositeShader,
    uniforms,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
  const overMaterial = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader: 'varying vec2 vUv;uniform sampler2D src;uniform float opacity;void main(){vec4 s=texture2D(src,vUv)*opacity;if(s.a<=0.0001)discard;gl_FragColor=s;}',
    uniforms,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendEquationAlpha: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    premultipliedAlpha: true,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(geom, material);
  quad.frustumCulled = false;
  quad.matrixAutoUpdate = false;
  const overQuad = new THREE.Mesh(geom, overMaterial);
  overQuad.frustumCulled = false;
  overQuad.matrixAutoUpdate = false;
  const camera = new THREE.Camera();
  camera.matrixAutoUpdate = false;
  return {quad, overQuad, overMaterial, uniforms, camera};
}

// Extend the anchor's UV lattice to the full KRA mask, carrying boundary
// displacement outside the artwork. The eyes and mouth move with the group.
export function groupMaskDrawable(mask, anchor, mesh, cache = null) {
  const b = mask.bbox, a = anchor?.bbox;
  const firstRowEnd = mesh?.uvs.indexOf(1) ?? 2;
  const cols = firstRowEnd / 2;
  const rows = mesh ? mesh.uvs.length / (2 * (cols + 1)) - 1 : 1;
  const cacheKey = cache
    ? `${mask.uuid}:${anchor?.uuid ?? ''}:${cols}x${rows}:${b.join(',')}:${a?.join(',') ?? ''}`
    : null;
  let layout = cacheKey ? cache.get(cacheKey) : null;
  if (!layout) {
    const axis = (k, count) => {
      const coords = [b[k], b[k + 2]];
      if (mesh)
        for (let i = 0; i <= count; i++) {
          const v = a[k] + i / count * (a[k + 2] - a[k]);
          if (v > b[k] && v < b[k + 2]) coords.push(v);
        }
      return coords.sort((u, v) => u - v);
    };
    const X = axis(0, cols), Y = axis(1, rows);
    const { uvs, indices } = buildRegularMeshTopology(X.length - 1, Y.length - 1);
    const positions = new Float32Array(uvs.length);
    let idx = 0;
    for (const y of Y) {
      for (const x of X) {
        uvs[idx++] = (x - b[0]) / (b[2] - b[0]);
        uvs[idx++] = (y - b[1]) / (b[3] - b[1]);
      }
    }
    layout = { X, Y, uvs, indices, positions };
    if (cacheKey) cache.set(cacheKey, layout);
  }
  const { X, Y, uvs, indices, positions } = layout;
  let i = 0;
  for (const y of Y)
    for (const x of X) {
      let dx = 0, dy = 0;
      if (mesh) {
        const u = Math.max(0, Math.min(1, (x - a[0]) / (a[2] - a[0])));
        const v = Math.max(0, Math.min(1, (y - a[1]) / (a[3] - a[1])));
        const [px, py] = warpPointUV(mesh.positions, cols, rows, u, v, false);
        dx = px - (a[0] + u * (a[2] - a[0]));
        dy = py - (a[1] + v * (a[3] - a[1]));
      }
      positions[i++] = x + dx;
      positions[i++] = y + dy;
    }
  return {
    id: mask.uuid,
    positions,
    mutablePositions: true,
    uvs,
    indices,
    doubleSided: true,
    opacity: 1,
    blendMode: 'normal',
    multiplyColor: [1, 1, 1],
    screenColor: [0, 0, 0]
  };
}

export const SUPPORTED_BLENDS = blendNames;

export async function createRigBitmap(blob) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob, { premultiplyAlpha: 'premultiply', colorSpaceConversion: 'none' });
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function makeTexture(image, repeat = false) {
  const texture = new THREE.Texture(image);
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  // ImageBitmap created via createRigBitmap is already premultiplied; avoid double premultiplication.
  texture.premultiplyAlpha = typeof ImageBitmap === 'undefined' || !(image instanceof ImageBitmap);
  texture.wrapS = texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function configureBlending(material, inherit = false, multiply = false) {
  material.blending = THREE.CustomBlending;
  material.premultipliedAlpha = true;
  material.blendEquation = material.blendEquationAlpha = THREE.AddEquation;
  material.blendSrc = multiply ? THREE.DstColorFactor : inherit ? THREE.DstAlphaFactor : THREE.OneFactor;
  material.blendDst = THREE.OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = inherit ? THREE.ZeroFactor : THREE.OneFactor;
  material.blendDstAlpha = inherit ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor;
}

/**
 * Pure Cubism Core WebGL2 renderer consuming EvaluatedRigFrame.drawables.
 * Works both attached to Studio's LightingStage WebGLRenderer and standalone on a <canvas>.
 */
export class RigRenderer {
  constructor(canvas, renderer = null) {
    this.canvas = canvas;
    this.ownsRenderer = !renderer;
    this.renderer = renderer ?? new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
    });
    if (this.ownsRenderer) {
      this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    }
    this.camera = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
    this.camera.matrixAutoUpdate = false;
    this.meshes = new Map();
    this.textures = new Map();
    this.supportedLayers = new Set();
    this.supportedBlends = SUPPORTED_BLENDS;
    this.blendWarnings = [];
    this.canvasSize = [1, 1];
    this.targets = new Map();
    this.maskLayouts = new Map();
    this._size = new THREE.Vector2();
    this._clearColor = new THREE.Color();
    this.screen = screenPass();
    this.dummyMask = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.dummyMask.needsUpdate = true;
    this.lastFrame = null;
    this.lastLayers = null;
    this.lastOverrides = null;
    this.lastEntries = null;
    this.lastById = null;
    this.lastClipDirty = null;
  }

  /** Install decoded layer bitmaps keyed by normalized layer UUID. */
  setTextures(canvasSize, bitmapMap, layers = []) {
    this.disposeMeshes();
    this.canvasSize = [Math.max(1, canvasSize[0]), Math.max(1, canvasSize[1])];
    for (const layer of layers) {
      if (layer.nodeType === 'grouplayer') this.supportedLayers.add(layer.uuid);
    }
    for (const [uuid, bitmap] of bitmapMap.entries()) {
      if (!bitmap) continue;
      this.textures.set(uuid, makeTexture(bitmap, false));
      this.supportedLayers.add(uuid);
    }
  }

  ensureMesh(drawable) {
    let entry = this.meshes.get(drawable.id);
    const texture = this.textures.get(drawable.textureId ?? drawable.id);
    if (!texture) return null;
    const vertexCount = drawable.positions.length / 2;
    const indexCount = drawable.indices.length;
    if (!entry || entry.vertexCount !== vertexCount || entry.indexCount !== indexCount) {
      if (entry) {
        entry.mesh.geometry.dispose();
        entry.mesh.material.dispose();
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(drawable.uvs), 2));
      geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(drawable.indices), 1));
      const uniforms = {
        uMap: { value: texture },
        uMask: { value: this.dummyMask },
        uViewport: { value: new THREE.Vector2(1, 1) },
        uOpacity: { value: 1 },
        uMultiplyColor: { value: new THREE.Vector3(1, 1, 1) },
        uScreenColor: { value: new THREE.Vector3(0, 0, 0) },
        uClipMode: { value: 0 },
        uMaskPass: { value: 0 },
      };
      const material = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        forceSinglePass: true,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      entry = { mesh, uniforms, vertexCount, indexCount, dynamicUv: false, lastPositions: null, canvasBox: null };
      this.meshes.set(drawable.id, entry);
    }

    const src = drawable.positions;
    if (drawable.mutablePositions || entry.lastPositions !== src) {
      const posAttr = entry.mesh.geometry.getAttribute('position');
      const dst = posAttr.array;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0, j = 0; i < src.length; i += 2, j += 3) {
        const x = src[i], y = src[i + 1];
        dst[j] = x;
        dst[j + 1] = y;
        dst[j + 2] = 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      posAttr.needsUpdate = true;
      entry.lastPositions = src;
      entry.canvasBox = minX <= maxX ? [minX, minY, maxX, maxY] : null;
    }

    if (entry.dynamicUv) {
      const uvAttr = entry.mesh.geometry.getAttribute('uv');
      uvAttr.array.set(drawable.uvs);
      uvAttr.needsUpdate = true;
    }

    const wantWrap = drawable.textureRepeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    if (texture.wrapS !== wantWrap) {
      texture.wrapS = texture.wrapT = wantWrap;
      texture.needsUpdate = true;
    }
    entry.mesh.material.side = drawable.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    entry.uniforms.uOpacity.value = drawable.opacity;
    entry.uniforms.uMultiplyColor.value.set(
      drawable.multiplyColor[0], drawable.multiplyColor[1], drawable.multiplyColor[2],
    );
    entry.uniforms.uScreenColor.value.set(
      drawable.screenColor[0], drawable.screenColor[1], drawable.screenColor[2],
    );
    return entry;
  }

  /** Render an EvaluatedRigFrame into the current WebGL renderer viewport. */
  renderFrame(frame, frameRect = null, layers = null, overrides = null) {
    const sameFrame = frame === this.lastFrame && layers === this.lastLayers && overrides === this.lastOverrides;
    this.lastFrame = frame;
    this.lastLayers = layers;
    this.lastOverrides = overrides;
    const renderer = this.renderer;
    renderer.getDrawingBufferSize(this._size);
    const width = Math.max(1, this._size.x);
    const height = Math.max(1, this._size.y);
    const dpr = renderer.getPixelRatio() || 1;

    const [cw, ch] = this.canvasSize;
    if (frameRect) {
      this.camera.left = frameRect.x0;
      this.camera.right = frameRect.x0 + frameRect.width;
      this.camera.top = frameRect.y0;
      this.camera.bottom = frameRect.y0 + frameRect.height;
    } else {
      const aspect = width / height;
      const canvasAspect = cw / ch;
      if (aspect >= canvasAspect) {
        const viewW = ch * aspect;
        const pad = (viewW - cw) / 2;
        this.camera.left = -pad;
        this.camera.right = cw + pad;
        this.camera.top = 0;
        this.camera.bottom = ch;
      } else {
        const viewH = cw / aspect;
        const pad = (viewH - ch) / 2;
        this.camera.left = 0;
        this.camera.right = cw;
        this.camera.top = -pad;
        this.camera.bottom = ch + pad;
      }
    }
    this.camera.updateProjectionMatrix();

    const ordered = frame?.drawables ?? [];
    const entryById = new Map();
    const camL = this.camera.left, camR = this.camera.right;
    const camT = this.camera.top, camB = this.camera.bottom;
    const sxScale = width / Math.max(1e-6, camR - camL);
    const syScale = height / Math.max(1e-6, camB - camT);
    const projectBox = (box) => {
      if (!box) return null;
      const x0 = Math.max(0, Math.floor((box[0] - camL) * sxScale) - 4);
      const x1 = Math.min(width, Math.ceil((box[2] - camL) * sxScale) + 4);
      // Camera top=camT maps to WebGL y=height; bottom=camB maps to WebGL y=0.
      const y0 = Math.max(0, Math.floor(height - (box[3] - camT) * syScale) - 4);
      const y1 = Math.min(height, Math.ceil(height - (box[1] - camT) * syScale) + 4);
      return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
    };
    const unionBox = (a, b) => {
      if (!a) return b;
      if (!b) return a;
      const x0 = Math.min(a[0], b[0]);
      const y0 = Math.min(a[1], b[1]);
      const x1 = Math.max(a[0] + a[2], b[0] + b[2]);
      const y1 = Math.max(a[1] + a[3], b[1] + b[3]);
      return [x0, y0, x1 - x0, y1 - y0];
    };
    for (const drawable of ordered) {
      const entry = this.ensureMesh(drawable);
      if (entry) {
        entry.drawable = drawable;
        entry.screenBox = projectBox(entry.canvasBox);
        entry.uniforms.uViewport.value.set(width, height);
        entryById.set(drawable.id, entry);
      }
    }

    const savedScissor = renderer.getScissorTest();
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    const clearColor = renderer.getClearColor(this._clearColor);
    const clearAlpha = renderer.getClearAlpha();
    let byId = this.lastById;
    let entries = this.lastEntries;
    if (!sameFrame || !entries || !byId) {
      byId = new Map(ordered.map(d => [d.id, d]));
      entries = layers ? paintStack(layers, byId, overrides) :
                         [...ordered]
                             .sort((a, b) => a.drawOrder - b.drawOrder)
                             .filter(d => d.enabled && d.visible && d.opacity > 0)
                             .map(d => ({id: d.id, opacity: d.opacity, blend: d.blendMode}));
      this.lastById = byId;
      this.lastEntries = entries;
    }
    const target = (key) => {
      let rt = this.targets.get(key);
      if (!rt) {
        rt = new THREE.WebGLRenderTarget(width, height, {depthBuffer: false, stencilBuffer: false});
        this.targets.set(key, rt);
        if (key === 'clip') this.lastClipDirty = [0, 0, width, height];
      }
      if (rt.width !== width || rt.height !== height) {
        rt.setSize(width, height);
        if (key === 'clip') this.lastClipDirty = [0, 0, width, height];
      }
      return rt;
    };
    const applyScissor = (rt, box) => {
      if (rt) {
        if (box) {
          rt.scissorTest = true;
          rt.scissor.set(box[0], box[1], box[2], box[3]);
        } else {
          rt.scissorTest = false;
        }
      } else if (box) {
        renderer.setScissorTest(true);
        renderer.setScissor(box[0] / dpr, box[1] / dpr, box[2] / dpr, box[3] / dpr);
      } else {
        renderer.setScissorTest(false);
      }
    };
    const clear = (rt, box = null) => {
      applyScissor(rt, box);
      renderer.setRenderTarget(rt);
      renderer.clear(true, false, false);
    };
    const blit = (src, dst, out, operation, opacity = 1, inherit = false, box = null) => {
      const {quad, uniforms, camera} = this.screen;
      uniforms.src.value = src.texture;
      uniforms.dst.value = dst?.texture ?? this.dummyMask;
      uniforms.opacity.value = opacity;
      uniforms.operation.value = operation;
      uniforms.inheritAlpha.value = inherit;
      applyScissor(out, box);
      renderer.setRenderTarget(out);
      renderer.render(quad, camera);
    };
    const blitOver = (src, dst, opacity = 1, box = null) => {
      const {overQuad, uniforms, camera} = this.screen;
      uniforms.src.value = src.texture;
      uniforms.opacity.value = opacity;
      applyScissor(dst, box);
      renderer.setRenderTarget(dst);
      renderer.render(overQuad, camera);
    };
    const nodeScreenBox = (node) => {
      if (!node.children) return entryById.get(node.id)?.screenBox ?? null;
      let box = null;
      for (const child of node.children) box = unionBox(box, nodeScreenBox(child));
      return box;
    };
    let lastClip = null;
    const paint = (entry, rt, opacity, maskPass = false, clip = null, inherit = false, multiply = false, box = null) => {
      if (!entry) return;
      if (!maskPass && !entry.screenBox) return;
      let mode = 0;
      if (clip) {
        const key = clip.rawMasks ?? (clip.by.length === 1 ? clip.by[0] : clip.by.join('\0'));
        if (lastClip !== key) {
          const buffer = target('clip');
          let clipBox = null;
          for (const id of clip.by) {
            const ref = entryById.get(id);
            if (ref?.drawable.enabled) clipBox = unionBox(clipBox, ref.screenBox);
          }
          clear(buffer, unionBox(this.lastClipDirty, clipBox));
          if (clipBox) {
            for (const id of clip.by) {
              const ref = entryById.get(id);
              if (!ref?.drawable.enabled) continue;
              const coverage = clip.rawMasks?.has(id) ? 1 : ref.drawable.maskOpacity ?? ref.drawable.opacity;
              paint(ref, buffer, coverage, true, null, false, false, clipBox);
            }
          }
          lastClip = key;
          this.lastClipDirty = clipBox;
        }
        mode = clip.invert ? 2 : 1;
      }
      entry.uniforms.uMaskPass.value = Number(maskPass);
      entry.uniforms.uClipMode.value = mode;
      entry.uniforms.uMask.value = mode ? target('clip').texture : this.dummyMask;
      entry.uniforms.uOpacity.value = opacity;
      configureBlending(entry.mesh.material, inherit, multiply);
      applyScissor(rt, box);
      renderer.setRenderTarget(rt);
      renderer.render(entry.mesh, this.camera);
    };
    const compose = (nodes, depth, scopeBox = null) => {
      let dst = target(depth + 'a'), other;
      clear(dst, scopeBox);
      for (const node of nodes) {
        const entry = entryById.get(node.id);
        const clip = entry?.drawable.clip;
        if (!node.children && (node.blend === 'normal' || (node.inherit && node.blend === 'multiply'))) {
          paint(entry, dst, node.opacity, false, clip, node.inherit, node.blend === 'multiply', scopeBox);
          continue;
        }
        const directOver = node.blend === 'normal' && !node.inherit;
        let groupBox = scopeBox;
        if (directOver) {
          const ownBox = nodeScreenBox(node);
          if (!ownBox) continue;
          groupBox = ownBox;
        }
        let src;
        if (node.children) {
          src = compose(node.children, depth + 1, directOver ? groupBox : scopeBox);
          for (const mask of node.masks) {
            const maskTarget = target('groupMask');
            const anchor = byId.get(node.anchor?.uuid);
            const maskMesh = this.ensureMesh(groupMaskDrawable(mask, node.anchor, anchor, this.maskLayouts));
            if (!maskMesh) throw Error('缺少 KRA 组蒙版贴图：' + mask.name);
            const maskBox = directOver ? groupBox : scopeBox;
            clear(maskTarget, maskBox);
            paint(maskMesh, maskTarget, 1, true, null, false, false, maskBox);
            const out = target(depth + (src === this.targets.get(depth + 'masked0') ? 'masked1' : 'masked0'));
            blit(maskTarget, src, out, -2, 1, false, maskBox);
            src = out;
          }
        } else {
          if (!entry?.screenBox) continue;
          const srcBox = directOver ? entry.screenBox : scopeBox;
          src = target('source');
          clear(src, srcBox);
          paint(entry, src, 1, false, clip, false, false, srcBox);
        }
        if (directOver) {
          blitOver(src, dst, node.opacity, groupBox);
        } else {
          other ??= target(depth + 'b');
          blit(src, dst, other, Math.max(0, blendNames.indexOf(node.blend)), node.opacity, node.inherit, scopeBox);
          [dst, other] = [other, dst];
        }
      }
      return dst;
    };
    try {
      renderer.autoClear = false;
      renderer.setScissorTest(false);
      renderer.setClearColor(0, 0);
      blit(compose(entries, 0), null, previousTarget, -1, frame.modelOpacity ?? 1);
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setScissorTest(savedScissor);
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.autoClear = previousAutoClear;
    }
  }

  disposeTargets() {
    for (const rt of this.targets.values()) rt.dispose();
    this.targets.clear();
    this.lastClipDirty = null;
  }

  disposeMeshes() {
    for (const entry of this.meshes.values()) {
      entry.mesh.geometry.dispose();
      entry.mesh.material.dispose();
    }
    this.meshes.clear();
    for (const tex of this.textures.values()) {
      tex.image?.close?.();
      tex.dispose();
    }
    this.textures.clear();
    this.supportedLayers.clear();
    this.maskLayouts.clear();
    this.lastFrame = null;
    this.lastLayers = null;
    this.lastOverrides = null;
    this.lastEntries = null;
    this.lastById = null;
    this.disposeTargets();
  }

  dispose() {
    this.disposeMeshes();
    this.screen.quad.geometry.dispose();
    this.screen.quad.material.dispose();
    this.screen.overMaterial.dispose();
    this.dummyMask?.dispose();
    if (this.ownsRenderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
    }
  }
}
