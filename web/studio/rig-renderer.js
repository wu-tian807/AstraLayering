import * as THREE from 'three';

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

export const SUPPORTED_BLENDS = ['normal', 'multiply', 'add'];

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

function configureBlending(material, blendMode) {
  material.blending = THREE.CustomBlending;
  material.premultipliedAlpha = true;
  material.blendEquation = THREE.AddEquation;
  material.blendEquationAlpha = THREE.AddEquation;
  if (blendMode === 'multiply') {
    // Premultiplied multiply: outRGB = dstRGB * srcRGB + dstRGB * (1 - srcA)
    material.blendSrc = THREE.DstColorFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;
  } else if (blendMode === 'add') {
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneFactor;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  } else {
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = THREE.OneFactor;
    material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  }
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
    this.scene = new THREE.Scene();
    this.meshes = new Map();
    this.textures = new Map();
    this.supportedLayers = new Set();
    this.supportedBlends = SUPPORTED_BLENDS;
    this.blendWarnings = [];
    this.canvasSize = [1, 1];
    this.maskTarget = null;
    this.dummyMask = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    this.dummyMask.needsUpdate = true;
    this.lastFrame = null;
  }

  /** Install decoded layer bitmaps keyed by normalized layer UUID. */
  setTextures(canvasSize, bitmapMap) {
    this.disposeMeshes();
    this.canvasSize = [Math.max(1, canvasSize[0]), Math.max(1, canvasSize[1])];
    for (const [uuid, bitmap] of bitmapMap.entries()) {
      if (!bitmap) continue;
      this.textures.set(uuid, makeTexture(bitmap, false));
      this.supportedLayers.add(uuid);
    }
  }

  ensureMesh(drawable) {
    let entry = this.meshes.get(drawable.id);
    const texture = this.textures.get(drawable.id);
    if (!texture) return null;
    const vertexCount = drawable.positions.length / 2;
    const indexCount = drawable.indices.length;
    if (!entry || entry.vertexCount !== vertexCount || entry.indexCount !== indexCount) {
      if (entry) {
        entry.mesh.geometry.dispose();
        entry.mesh.material.dispose();
        this.scene.remove(entry.mesh);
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
      this.scene.add(mesh);
      entry = { mesh, uniforms, vertexCount, indexCount };
      this.meshes.set(drawable.id, entry);
    }

    const posAttr = entry.mesh.geometry.getAttribute('position');
    const dst = posAttr.array;
    const src = drawable.positions;
    for (let i = 0, j = 0; i < src.length; i += 2, j += 3) {
      dst[j] = src[i];
      dst[j + 1] = src[i + 1];
      dst[j + 2] = 0;
    }
    posAttr.needsUpdate = true;

    const uvAttr = entry.mesh.geometry.getAttribute('uv');
    uvAttr.array.set(drawable.uvs);
    uvAttr.needsUpdate = true;

    const wantWrap = drawable.textureRepeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    if (texture.wrapS !== wantWrap) {
      texture.wrapS = texture.wrapT = wantWrap;
      texture.needsUpdate = true;
    }
    entry.mesh.material.side = drawable.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    configureBlending(entry.mesh.material, drawable.blendMode);
    entry.uniforms.uOpacity.value = drawable.opacity;
    entry.uniforms.uMultiplyColor.value.set(
      drawable.multiplyColor[0], drawable.multiplyColor[1], drawable.multiplyColor[2],
    );
    entry.uniforms.uScreenColor.value.set(
      drawable.screenColor[0], drawable.screenColor[1], drawable.screenColor[2],
    );
    return entry;
  }

  ensureMaskTarget(width, height) {
    if (!this.maskTarget || this.maskTarget.width !== width || this.maskTarget.height !== height) {
      this.maskTarget?.dispose();
      this.maskTarget = new THREE.WebGLRenderTarget(width, height, {
        depthBuffer: false,
        stencilBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
    }
    return this.maskTarget;
  }

  /** Render an EvaluatedRigFrame into the current WebGL renderer viewport. */
  renderFrame(frame, frameRect = null) {
    this.lastFrame = frame;
    const renderer = this.renderer;
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const width = Math.max(1, size.x);
    const height = Math.max(1, size.y);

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

    const ordered = [...(frame?.drawables ?? [])]
      .sort((a, b) => a.drawOrder - b.drawOrder);
    const entryById = new Map();
    for (const drawable of ordered) {
      const entry = this.ensureMesh(drawable);
      if (entry) {
        entry.drawable = drawable;
        entry.uniforms.uViewport.value.set(width, height);
        entryById.set(drawable.id, entry);
      }
    }

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevClearColor = renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = renderer.getClearAlpha();

    renderer.autoClear = false;
    renderer.setRenderTarget(prevTarget);
    renderer.setScissorTest(false);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);

    const savedChildren = this.scene.children;
    let currentClipKey = null;

    const renderSingle = (entry, target, maskPass, clipMode) => {
      entry.uniforms.uMaskPass.value = maskPass ? 1 : 0;
      entry.uniforms.uClipMode.value = clipMode;
      entry.uniforms.uMask.value = clipMode ? this.maskTarget.texture : this.dummyMask;
      if (maskPass) {
        entry.mesh.material.blending = THREE.CustomBlending;
        entry.mesh.material.blendSrc = THREE.OneFactor;
        entry.mesh.material.blendDst = THREE.OneMinusSrcAlphaFactor;
        entry.mesh.material.blendSrcAlpha = THREE.OneFactor;
        entry.mesh.material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
      } else {
        configureBlending(entry.mesh.material, entry.drawable.blendMode);
      }
      this.scene.children = [entry.mesh];
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
    };

    try {
      for (const drawable of ordered) {
        if (!drawable.enabled || !drawable.visible || drawable.opacity <= 0) continue;
        const entry = entryById.get(drawable.id);
        if (!entry) continue;

        let clipMode = 0;
        if (drawable.clip?.by?.length) {
          const clipIds = drawable.clip.by;
          const clipKey = clipIds.join(',');
          if (clipKey !== currentClipKey) {
            const maskTarget = this.ensureMaskTarget(width, height);
            renderer.setRenderTarget(maskTarget);
            renderer.setClearColor(0x000000, 0);
            renderer.clear(true, false, false);
            for (const maskId of clipIds) {
              const maskEntry = entryById.get(maskId);
              if (!maskEntry || !maskEntry.drawable.enabled || !maskEntry.drawable.visible || maskEntry.drawable.opacity <= 0) {
                continue;
              }
              renderSingle(maskEntry, maskTarget, true, 0);
            }
            currentClipKey = clipKey;
          }
          clipMode = drawable.clip.invert ? 2 : 1;
        }
        renderSingle(entry, prevTarget, false, clipMode);
      }
    } finally {
      this.scene.children = savedChildren;
      renderer.setRenderTarget(prevTarget);
      renderer.setClearColor(prevClearColor, prevClearAlpha);
      renderer.autoClear = prevAutoClear;
    }
  }

  disposeMeshes() {
    for (const entry of this.meshes.values()) {
      entry.mesh.geometry.dispose();
      entry.mesh.material.dispose();
      this.scene.remove(entry.mesh);
    }
    this.meshes.clear();
    for (const tex of this.textures.values()) tex.dispose();
    this.textures.clear();
    this.supportedLayers.clear();
  }

  dispose() {
    this.disposeMeshes();
    this.maskTarget?.dispose();
    this.maskTarget = null;
    this.dummyMask?.dispose();
    if (this.ownsRenderer) this.renderer.dispose();
  }
}
