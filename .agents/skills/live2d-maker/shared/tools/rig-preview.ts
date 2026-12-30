import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { hardwarePreviewArgs, launchPreviewBrowser, previewArgs } from '../chromium.ts';
import sharp from 'sharp';
import { fromTaskPath, toTaskPathReal } from '../task-paths.ts';
import { shadowLayerIds, shadowUuid } from '../deformer/shadow-visibility.js';
import type { Bbox, HostTransform, StepSnapshot, Vec2 } from '../deformer/types.js';
import { layerSemanticSegments } from '../layer-names.ts';
import { headAngleDrivenTargets, isNeckSegments, layerPaths, matchesPath, stepPath, type readRig, type RigToolContext } from './rig-context.ts';
export { labeledSheet, svgOverlay } from '../preview-layout.ts';

export type Crop = 'head' | 'half' | 'full' | Bbox;
export type Reference = string | { path: string; bounds?: Bbox };
type FrameAppearance = { opacity: number; parts: [string, number][] };
export type RenderFrame = { label?: string; params: Record<string, number>; appearance?: FrameAppearance; hostTransform?: HostTransform };
export type RenderOptions = {
  background?: string; format?: 'png' | 'jpeg'; jpegQuality?: number;
  framing?: 'full' | 'half';
};
export type Rig = Awaited<ReturnType<typeof readRig>>;
type RenderRig = Pick<Rig, 'snapshot' | 'textures'>;

const origin = 'http://rig-preview.local';
const modules = new Map([
  ...['render.js', 'paint.js', 'preview-frame.js', 'parameter-catalog.js', 'evaluate.js', 'uv-grid.js', 'validate.js', 'glue.js', 'physics.js', 'motion.js', 'vtube.js', 'shadow-visibility.js'].map(name =>
    ['/' + name, new URL('../deformer/' + name, import.meta.url)] as const),
  ...['three.module.js', 'three.core.js'].map(name =>
    ['/' + name, new URL(name, import.meta.resolve('three'))] as const),
]);
const html = `<!doctype html><meta charset="utf-8">
<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>
<canvas id="gl"></canvas><canvas id="flat" style="display:none"></canvas>
<script type="module">
import { RigRenderer, createRigBitmap } from '/render.js';
import { createPaintEvaluator } from '/evaluate.js';
import { applyMotionAppearance } from '/motion.js';
import { applyPositionMovementRect } from '/vtube.js';
import { previewFraming } from '/preview-frame.js';
import { createShadowVisibility } from '/shadow-visibility.js';
try {
  const { snapshot, forms, baseline, ids, selection, crop, size, shadows } = await (await fetch('/rig.json')).json();
  snapshot.forms = new Map(forms);
  const canvas = document.getElementById('gl');
  const flat = document.getElementById('flat');
  const fctx = flat.getContext('2d');
  const view = new RigRenderer(canvas);
  view.renderer.setPixelRatio(1);
  view.renderer.setSize(...size, false);
  const bitmaps = await Promise.all(ids.map(async (id, i) =>
    [id, await createRigBitmap(await (await fetch('/texture/' + i)).blob())]));
  view.setTextures(snapshot.canvas, new Map(bitmaps), snapshot.layers);
  let state = null;
  const applyConfig = (cfg) => {
    const snap = cfg.snapshot;
    snap.forms = new Map(cfg.forms);
    const [w, h] = cfg.size;
    if (canvas.width !== w || canvas.height !== h) view.renderer.setSize(w, h, false);
    const [x0, y0, right, bottom] = cfg.crop;
    state = {
      snapshot: snap,
      baseline: cfg.baseline,
      size: cfg.size,
      rect: { x0, y0, width: right - x0, height: bottom - y0 },
      shown: new Set(cfg.selection),
      projections: createShadowVisibility(snap.layers, cfg.shadows),
      evaluator: createPaintEvaluator(snap),
      baselineEvaluator: cfg.baseline && createPaintEvaluator({ ...cfg.baseline.snapshot, forms: new Map(cfg.baseline.forms) }),
    };
  };
  applyConfig({ snapshot, forms, baseline, selection, crop, size, shadows });
  window.configureRig = applyConfig;
  function pose(params, useBaseline, effects) {
    // Single-frame evaluation matches Studio at equilibrium and keeps each
    // contact-sheet cell independent of the order of the sampled parameters.
    const { snapshot: snap, shown, projections, evaluator, baselineEvaluator } = state;
    const source = useBaseline ? baselineEvaluator : evaluator;
    const evaluated = source.evaluate(source.stabilize(params), { applyPhysics: false, includeHiddenGeometry: true, readonlyBuffers: true });
    const painted = applyMotionAppearance(evaluated, snap.layers, effects && { opacity: effects.opacity, parts: new Map(effects.parts) });
    return projections.apply(painted, { selected: shown });
  }
  window.fitRig = (draws, framing) => {
    const framingPlan = previewFraming(state.snapshot, state.evaluator, state.projections, framing, { selected: state.shown });
    // Retain short contact sheets only. Long recordings reuse the already
    // solved parameters, without keeping a whole video of meshes in memory.
    if (draws.length <= 16) state.prepared = [];
    for (const draw of draws) {
      const frame = pose(draw.params, draw.useBaseline, draw.appearance);
      framingPlan.include(frame, draw.hostTransform);
      state.prepared?.push(frame);
    }
    state.rect = framingPlan.fit(...state.size);
  };
  window.drawRig = (params, useBaseline, effects, outputOptions, hostTransform) => {
    const { snapshot: snap, baseline: base, size: dim, rect } = state;
    const frame = state.prepared?.shift() ?? pose(params, useBaseline, effects);
    const appearance = useBaseline ? base.snapshot.deformers : snap.deformers;
    const viewRect = useBaseline ? rect : applyPositionMovementRect(rect, hostTransform, snap.canvas);
    view.renderFrame(frame, viewRect, snap.layers, appearance.layerOverrides);
    const bg = outputOptions?.background;
    let outCanvas = canvas;
    if (bg) {
      if (flat.width !== dim[0] || flat.height !== dim[1]) { flat.width = dim[0]; flat.height = dim[1]; }
      fctx.fillStyle = bg;
      fctx.fillRect(0, 0, dim[0], dim[1]);
      fctx.drawImage(canvas, 0, 0);
      outCanvas = flat;
    }
    const dataUrl = outputOptions?.format === 'jpeg'
      ? outCanvas.toDataURL('image/jpeg', outputOptions?.jpegQuality ?? 0.92)
      : outCanvas.toDataURL('image/png');
    return {
      png: dataUrl.split(',')[1],
      crop: [viewRect.x0, viewRect.y0, viewRect.x0 + viewRect.width, viewRect.y0 + viewRect.height],
      parameters: frame.parameters,
      drawnLayers: frame.drawables.filter(d => d.enabled && d.visible && d.opacity > 0 && view.supportedLayers.has(d.id)).map(d => d.id),
      blendWarnings: [...view.blendWarnings],
      webglVersion: view.renderer.getContext().getParameter(view.renderer.getContext().VERSION),
    };
  };
  window.rigLoaded = true;
} catch (error) { window.rigError = String(error?.stack ?? error); }
</script>`;

export function readCrop(snapshot: StepSnapshot, crop: Crop = 'full'): Bbox {
  const [width, height] = snapshot.canvas;
  if (Array.isArray(crop)) {
    if (crop.length !== 4 || !crop.every(Number.isFinite) || crop[2] <= crop[0] || crop[3] <= crop[1]) {
      throw Error('crop requires increasing canvas edges [left, top, right, bottom]');
    }
    return crop;
  }
  if (crop === 'full') return [0, 0, width, height];
  if (crop === 'half') return [0, 0, width, height / 2];
  if (crop !== 'head') throw Error('Unknown crop: ' + crop);
  const paths = layerPaths(snapshot);
  const headPaths = [...paths.values()].filter(path => /(?:^|\/)(?:head|face)$/i.test(path));
  let head = snapshot.layers.filter(l => {
    if (l.nodeType !== 'paintlayer' || !l.bbox) return false;
    const path = paths.get(l.uuid)!;
    const segs = layerSemanticSegments(path, { characterOnly: true });
    if (isNeckSegments(segs)) return false;
    if (headPaths.some(prefix => matchesPath(path, prefix))) return true;
    return segs.some(seg => seg === 'head' || seg === 'face');
  });
  if (!head.length) {
    const driven = headAngleDrivenTargets(snapshot);
    head = snapshot.layers.filter(l => l.nodeType === 'paintlayer' && l.bbox && driven.layerUuids.has(l.uuid));
  }
  if (!head.length) return [0, 0, width, height / 3];
  const boxes = head.map(l => l.bbox!);
  const result: Bbox = [Math.max(0, Math.min(...boxes.map(b => b[0])) - 12),
    Math.max(0, Math.min(...boxes.map(b => b[1])) - 12), Math.min(width, Math.max(...boxes.map(b => b[2])) + 12),
    Math.min(height, Math.max(...boxes.map(b => b[3])) + 12)];
  return result[2] > result[0] && result[3] > result[1] ? result : [0, 0, width, height / 3];
}

export function previewSize(crop: Bbox, size: number | Vec2 = 640): Vec2 {
  const w = crop[2] - crop[0], h = crop[3] - crop[1];
  const dimensions: Vec2 = Array.isArray(size) ? size :
    [Math.max(1, Math.round(size * w / Math.max(w, h))), Math.max(1, Math.round(size * h / Math.max(w, h)))];
  if (dimensions.length !== 2 || dimensions.some(n => !Number.isInteger(n) || n < 1 || n > 2048) ||
    dimensions[0] * dimensions[1] > 2_000_000 || (!Array.isArray(size) && (!Number.isInteger(size) || size < 1))) {
    throw Error('Preview size must be positive, with up to 2048 pixels per side and 2 megapixels per frame');
  }
  return dimensions;
}

export function selectedLayers(snapshot: StepSnapshot, only?: string[], hidden?: string[], shadows?: unknown) {
  const paths = layerPaths(snapshot), byId = new Map(snapshot.layers.map(l => [l.uuid, l]));
  function expand(tokens: string[] | undefined) {
    if (tokens === undefined) return new Set<string>();
    if (!Array.isArray(tokens) || tokens.some(token => typeof token !== 'string' || !token)) throw Error('Expected layer selections');
    const ids = new Set<string>();
    for (const token of tokens) {
      if (!byId.has(token) && ![...paths.values()].some(path => matchesPath(path, token))) throw Error('Unknown layer selection: ' + token);
      for (const layer of snapshot.layers) {
        if (byId.has(token)) {
          let current: string | null = layer.uuid;
          while (current && current !== token) current = byId.get(current)?.parentUuid ?? null;
          if (current) ids.add(layer.uuid);
        } else if (matchesPath(paths.get(layer.uuid)!, token)) ids.add(layer.uuid);
      }
    }
    return ids;
  }
  const visible = expand(only), excluded = expand(hidden), projections = shadowLayerIds(shadows);
  return snapshot.layers.filter(layer => layer.nodeType === 'paintlayer' &&
    (!only?.length || visible.has(layer.uuid) || projections.has(shadowUuid(layer.uuid))) && !excluded.has(layer.uuid)).map(layer => layer.uuid);
}

type BrowserRig = {
  rigLoaded?: boolean; rigError?: string;
  configureRig(config: unknown): void;
  fitRig(draws: (RenderFrame & { useBaseline: boolean })[], framing: 'full' | 'half'): void;
  drawRig(params: Record<string, number>, useBaseline: boolean, appearance?: FrameAppearance, outputOptions?: RenderOptions, hostTransform?: HostTransform): {
    png: string; crop: Bbox; parameters: Record<string, number>; drawnLayers: string[]; blendWarnings: string[]; webglVersion: string;
  };
};

// Keep one warm preview browser (and its loaded WebGL textures) across consecutive
// calls so multi-pose checks don't cold-launch Chromium and re-upload 200 PNGs each time.
const IDLE_CLOSE_MS = Math.max(0, Number(process.env.ASTRA_PREVIEW_IDLE_MS) || 30_000);
let preferHardware = Boolean(hardwarePreviewArgs) && process.env.ASTRA_PREVIEW_SWIFTSHADER !== '1';
let warmBrowser: Browser | undefined;
let warmBrowserLaunching: Promise<Browser> | undefined;
let warmPage: { page: Page; textureKey: string; busy: boolean } | undefined;
let activeRenders = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleIdleClose() {
  if (idleTimer) clearTimeout(idleTimer);
  if (activeRenders > 0 || !warmBrowser) return;
  idleTimer = setTimeout(() => { void closePreviewBrowser(); }, IDLE_CLOSE_MS);
  idleTimer.unref();
}

export async function closePreviewBrowser() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  const page = warmPage?.page;
  warmPage = undefined;
  const browser = warmBrowser;
  warmBrowser = undefined;
  await page?.close().catch(() => {});
  await browser?.close().catch(() => {});
}

async function acquirePreviewBrowser(signal: AbortSignal): Promise<Browser> {
  if (warmBrowser?.isConnected()) return warmBrowser;
  warmBrowser = undefined;
  warmPage = undefined;
  if (!warmBrowserLaunching) {
    const args = preferHardware && hardwarePreviewArgs ? hardwarePreviewArgs : previewArgs;
    warmBrowserLaunching = launchPreviewBrowser({ signal, args })
      .catch(async error => {
        if (!preferHardware || signal.aborted) throw error;
        preferHardware = false;
        return launchPreviewBrowser({ signal, args: previewArgs });
      })
      .then(browser => {
        warmBrowser = browser;
        browser.on('disconnected', () => {
          if (warmBrowser === browser) { warmBrowser = undefined; warmPage = undefined; }
        });
        return browser;
      })
      .finally(() => { warmBrowserLaunching = undefined; });
  }
  return warmBrowserLaunching;
}

async function computeTextureKey(snapshot: StepSnapshot, textures: [string, string][]): Promise<string> {
  const fileStamps = await Promise.all(textures.map(async ([id, path]) => {
    const info = await stat(path).catch(() => undefined);
    return `${id}:${path}:${info?.size ?? 0}:${info?.mtimeMs ?? 0}`;
  }));
  const layerStamp = snapshot.layers.map(l => `${l.uuid}:${l.parentUuid ?? ''}:${l.order}:${l.visible ? 1 : 0}:${l.opacity}:${l.blendMode}:${l.alphaInherit ? 1 : 0}:${l.alphaInheritedFrom.join(',')}`).join(';');
  return `${snapshot.canvas.join('x')}|${layerStamp}|${fileStamps.join('|')}`;
}

async function createLoadedPage(browser: Browser, payload: string, textures: [string, string][], size: Vec2): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: size[0], height: size[1] } });
  await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname, module = modules.get(path);
    try {
      if (path === '/') return await route.fulfill({ contentType: 'text/html', body: html });
      if (path === '/rig.json') return await route.fulfill({ contentType: 'application/json', body: payload });
      if (module) return await route.fulfill({ contentType: 'text/javascript', path: fileURLToPath(module) });
      if (/^\/texture\/\d+$/.test(path)) {
        const texture = textures[Number(path.slice(9))];
        if (texture) return await route.fulfill({ contentType: 'image/png', path: texture[1] });
      }
      await route.fulfill({ status: 404 });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await page.goto(origin);
  await page.waitForFunction(() => {
    const rig = globalThis as unknown as BrowserRig;
    return rig.rigLoaded || rig.rigError;
  });
  const error = await page.evaluate(() => (globalThis as unknown as BrowserRig).rigError);
  if (error) {
    await page.close().catch(() => {});
    throw Error('WebGL rig preview failed: ' + error);
  }
  return page;
}

export async function renderRigFrames(rig: RenderRig, frames: RenderFrame[], selection: string[], crop: Bbox, size: Vec2, signal: AbortSignal,
  shadows?: unknown, baseline?: StepSnapshot) {
  const rendered = [];
  for await (const frame of renderSequence(rig, frames, selection, crop, size, signal, shadows, baseline)) rendered.push(frame);
  return rendered;
}

export async function* renderSequence(rig: RenderRig, frames: RenderFrame[], selection: string[], crop: Bbox, size: Vec2, signal: AbortSignal,
  shadows?: unknown, baseline?: StepSnapshot, outputOptions?: RenderOptions) {
  const textures = [...rig.textures.entries()];
  const config = {
    snapshot: rig.snapshot, forms: [...rig.snapshot.forms], selection, crop, size, shadows,
    ...(baseline && { baseline: { snapshot: baseline, forms: [...baseline.forms] } }),
  };
  const payload = JSON.stringify({ ...config, ids: textures.map(([id]) => id) });
  const textureKey = await computeTextureKey(rig.snapshot, textures);
  signal.throwIfAborted();

  activeRenders++;
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  let page: Page | undefined;
  let ownsCachedSlot = false;
  let broken = false;
  const abort = () => {
    broken = true;
    void page?.close().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    let browser = await acquirePreviewBrowser(signal);
    if (warmPage && !warmPage.busy && !warmPage.page.isClosed() && warmPage.textureKey === textureKey) {
      warmPage.busy = true;
      ownsCachedSlot = true;
      page = warmPage.page;
      await page.evaluate(cfg => (globalThis as unknown as BrowserRig).configureRig(cfg), config);
    } else {
      const canClaimCache = !warmPage || !warmPage.busy;
      if (canClaimCache && warmPage) {
        const stale = warmPage.page;
        warmPage = undefined;
        await stale.close().catch(() => {});
      }
      try {
        page = await createLoadedPage(browser, payload, textures, size);
      } catch (error) {
        if (!preferHardware || signal.aborted) throw error;
        // Hardware ANGLE WebGL failed on this host; permanently fall back to SwiftShader.
        preferHardware = false;
        await closePreviewBrowser();
        browser = await acquirePreviewBrowser(signal);
        page = await createLoadedPage(browser, payload, textures, size);
      }
      if (canClaimCache && !warmPage) {
        warmPage = { page, textureKey, busy: true };
        ownsCachedSlot = true;
      }
    }
    const draws = frames.map(({ params, appearance, hostTransform }) => ({ params, appearance, hostTransform, useBaseline: false }));
    if (baseline) draws.push({ params: {}, appearance: undefined, hostTransform: undefined, useBaseline: true });
    const framing = outputOptions?.framing;
    if (framing) {
      signal.throwIfAborted();
      await page.evaluate(({ draws, framing }) =>
        (globalThis as unknown as BrowserRig).fitRig(draws, framing), { draws, framing });
    }
    for (const draw of draws) {
      signal.throwIfAborted();
      const { png, ...metadata } = await page.evaluate(({ draw: current, opts }) =>
        (globalThis as unknown as BrowserRig).drawRig(current.params, current.useBaseline, current.appearance, opts, current.hostTransform),
        { draw, opts: outputOptions });
      yield { png: Buffer.from(png, 'base64'), ...metadata };
    }
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
    if (ownsCachedSlot) {
      if (broken || !page || page.isClosed()) {
        if (warmPage?.page === page) warmPage = undefined;
        await page?.close().catch(() => {});
      } else if (warmPage?.page === page) {
        warmPage.busy = false;
      }
    } else {
      await page?.close().catch(() => {});
    }
    activeRenders = Math.max(0, activeRenders - 1);
    scheduleIdleClose();
  }
}

export async function loadReference(context: RigToolContext, snapshot: StepSnapshot, reference: Reference, fallback?: Bbox) {
  const path = fromTaskPath(context.taskRoot, typeof reference === 'string' ? reference : reference.path);
  const bytes = await readFile(path), meta = await sharp(bytes).metadata();
  if (meta.format !== 'png' || !meta.width || !meta.height) throw Error('Reference must be a PNG image');
  const bounds = readCrop(snapshot, typeof reference === 'string' ? fallback : reference.bounds ?? fallback);
  return { path, bytes, bounds, width: meta.width, height: meta.height };
}

export function project([x, y]: Vec2, [left, top, right, bottom]: Bbox, [w, h]: Vec2): Vec2 {
  return [(x - left) * w / (right - left), (y - top) * h / (bottom - top)];
}

export async function alignedReference(reference: Awaited<ReturnType<typeof loadReference>>, crop: Bbox, size: Vec2) {
  const [left, top, right, bottom] = reference.bounds;
  const overlap: Bbox = [Math.max(left, crop[0]), Math.max(top, crop[1]), Math.min(right, crop[2]), Math.min(bottom, crop[3])];
  const blank = () => sharp({ create: { width: size[0], height: size[1], channels: 4, background: '#00000000' } });
  if (overlap[0] >= overlap[2] || overlap[1] >= overlap[3]) return blank().png().toBuffer();
  const [x0, y0] = project([overlap[0], overlap[1]], crop, size).map(Math.round);
  const [x1, y1] = project([overlap[2], overlap[3]], crop, size).map(Math.round);
  if (x1 <= x0 || y1 <= y0) return blank().png().toBuffer();
  const sourceSize: Vec2 = [reference.width, reference.height];
  const [sx0, sy0] = project([overlap[0], overlap[1]], reference.bounds, sourceSize).map(Math.floor);
  const [sx1, sy1] = project([overlap[2], overlap[3]], reference.bounds, sourceSize).map(Math.ceil);
  const region = await sharp(reference.bytes).extract({ left: sx0, top: sy0, width: Math.min(sx1, reference.width) - sx0,
    height: Math.min(sy1, reference.height) - sy0 }).resize(x1 - x0, y1 - y0, { fit: 'fill' }).png().toBuffer();
  return blank().composite([{ input: region, left: x0, top: y0 }]).png().toBuffer();
}

export async function edgeOverlay(model: Buffer, reference?: Buffer) {
  const layers = [{ image: model, color: [38, 212, 255] }, ...(reference ? [{ image: reference, color: [255, 125, 82] }] : [])];
  const [first, ...rest] = await Promise.all(layers.map(async ({ image, color }, layer) => {
    const { data, info: { width, height } } = await sharp(image).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixels = Buffer.alloc(data.length);
    const alpha = (i: number) => data[4 * i + 3];
    const luminance = (i: number) => 0.2126 * data[4 * i] + 0.7152 * data[4 * i + 1] + 0.0722 * data[4 * i + 2];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (alpha(i) < 128) continue;
      const neighbors = [x > 0 ? i - 1 : i, x < width - 1 ? i + 1 : i, y > 0 ? i - width : i, y < height - 1 ? i + width : i];
      if (neighbors.some(n => alpha(n) < 128 || (layer > 0 && Math.abs(luminance(n) - luminance(i)) > 40))) {
        pixels.set([...color, 255], 4 * i);
      }
    }
    const png = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
    return { png, width, height };
  }));
  return sharp({ create: { width: first.width, height: first.height, channels: 4, background: '#171c25' } })
    .composite([...rest.map(l => ({ input: l.png })), { input: first.png, blend: 'screen' }]).png().toBuffer();
}

export async function previewPath(context: RigToolContext, output: string | undefined, prefix: string, extension: 'png' | 'mp4' = 'png') {
  const baseDir = context.previewDir ? fromTaskPath(context.taskRoot, context.previewDir) : stepPath(context);
  const path = output ? fromTaskPath(context.previewDir ? baseDir : context.taskRoot, output) : join(baseDir, ...(context.previewDir ? [] : ['workspace']), 'views', prefix + '-' + randomUUID() + '.' + extension);
  const lexical = await toTaskPathReal(context.taskRoot, path);
  // Also check physical parent resolution for absolute paths under a symlink.
  const parent = await toTaskPathReal(context.taskRoot, await physicalParent(dirname(path)));
  if (isAbsolute(lexical) || isAbsolute(parent) || !path.toLowerCase().endsWith('.' + extension)) {
    throw Error('Output must be a ' + extension.toUpperCase() + ' inside the task');
  }
  if (context.previewDir) {
    const insideBase = await toTaskPathReal(baseDir, path);
    const parentInsideBase = await toTaskPathReal(baseDir, await physicalParent(dirname(path)));
    if (isAbsolute(insideBase) || isAbsolute(parentInsideBase)) {
      throw Error('Read-only step preview output must stay inside ' + context.previewDir);
    }
  }
  await mkdir(dirname(path), { recursive: true });
  return path;
}

// Keep the original sheet on disk and bound only the image sent to the agent.
export async function previewImage(png: Buffer) {
  const thumbnail = await sharp(png).resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  return { type: 'inputImage' as const, imageUrl: 'data:image/png;base64,' + thumbnail.toString('base64') };
}

export async function savePreview(context: RigToolContext, png: Buffer, output: string | undefined, prefix: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = await previewPath(context, output, prefix);
  const tmp = path + '.tmp.' + randomUUID();
  try {
    await writeFile(tmp, png, { flag: 'wx' });
    signal.throwIfAborted();
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
  return path;
}

async function physicalParent(path: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  try { return await realpath(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return physicalParent(dirname(path));
  }
}
