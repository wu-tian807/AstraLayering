import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import sharp from 'sharp';
import lockfile from 'proper-lockfile';
import { kraXml } from '../kra-catalog.ts';
import { parseRigCatalog, type NativeLayer } from './kra-catalog.ts';
export type { NativeLayer } from './kra-catalog.ts';
import { SectionKrita } from '../krita/section-krita.ts';
import { nativeMaterialExport } from '../krita/material-export.ts';
import { fromTaskPath, safeTaskPath } from '../task-paths.ts';
import { shadowArtifacts } from '../shadow.ts';
import type { Bbox, KraLayerSnapshot } from './types.js';
export { normalizeKraUuid as normalizeUuid } from '../kra-catalog.ts';

export const RIG_CACHE_VERSION = 2;

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

function textureLayers(layers: readonly KraLayerSnapshot[]) {
  const groups = new Set(layers.filter(l => l.nodeType === 'grouplayer').map(l => l.uuid));
  return layers.filter(l => l.nodeType === 'paintlayer'
    || (l.nodeType === 'transparencymask' && l.parentUuid && groups.has(l.parentUuid)));
}

// Krita exports a full canvas for group masks. The atlas can discard zero
// coverage, but both consumers must retain the same outer lattice vertices.
const maskExtents = new Map<string, Bbox | null>();
export async function maskExtent(png: Buffer): Promise<Bbox | null> {
  const hash = sha256(png);
  if (maskExtents.has(hash)) return maskExtents.get(hash)!;
  const { data, info: { width, height } } = await sharp(png).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!data[y * width + x]) continue;
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  const bounds: Bbox | null = left === width ? null : [left, top, right, bottom];
  if (maskExtents.size >= 64) maskExtents.delete(maskExtents.keys().next().value!);
  maskExtents.set(hash, bounds);
  return bounds;
}

export interface RigTextureExport {
  uuid: string;
  file: string;
  bbox: Bbox;
}

export type RigLayerExporter = (
  kraPath: string,
  cacheDir: string,
  layers: readonly KraLayerSnapshot[],
) => Promise<RigTextureExport[]>;

/** Parse KRA maindoc.xml into canvas dimensions and native KraLayerSnapshot entries. */
export function parseKraCatalog(bytes: Uint8Array) {
  return parseRigCatalog(kraXml(bytes));
}

export function createKritaRigExporter(
  root: string,
  executable: () => string | undefined,
  onInstance: (instance: SectionKrita | undefined) => void,
  sectionKrita?: SectionKrita,
  signal?: AbortSignal,
): RigLayerExporter {
  return async (kraPath, cacheDir, layers) => {
    const exe = executable();
    if (!exe) throw Error('请先在全局设置中选择 Krita 以导出图层贴图');
    const instance = sectionKrita ?? new SectionKrita({ section: join(root, '.cache', 'rig-preview-krita'), krita: exe });
    onInstance(instance);
    try {
      const rows = textureLayers(layers).map(({ uuid, nodeType }) => ({
        id: uuid, uuid, texture: uuid + '.png', groupMask: nodeType === 'transparencymask',
      }));
      const exportLayers = nativeMaterialExport(async () => instance, { dedicated: !sectionKrita });
      const result = await exportLayers(kraPath, cacheDir, rows, signal);
      return result.map(({ uuid, texture, bounds: [x, y, w, h] }) =>
        ({ uuid, file: join(cacheDir, texture), bbox: [x, y, x + w, y + h] }));
    } finally {
      onInstance(undefined);
      if (!sectionKrita) await instance.release();
    }
  };
}

export interface RigMaterialOptions {
  signal?: AbortSignal;
  kraPath?: string;
  upstreamStepDirs?: readonly string[];
  exporter?: RigLayerExporter;
  krita?: string;
}

async function available<T>(operation: Promise<T>): Promise<T | undefined> {
  try { return await operation; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function resolveStepKraPath(root: string, _stepDir: string, _upstream?: readonly string[]): Promise<string> {
  return safeTaskPath(root, 'character.kra');
}

export async function readShadowBindings(root: string): Promise<unknown> {
  const data = await available(readFile(join(root, shadowArtifacts.bindings), 'utf8'));
  return data === undefined ? undefined : JSON.parse(data);
}

export async function loadRigMaterials(taskRoot: string, directory: string, options: RigMaterialOptions = {}) {
  const root = resolve(taskRoot), stepDir = fromTaskPath(root, directory);
  const kraAbs = options.kraPath ? fromTaskPath(root, options.kraPath) : await resolveStepKraPath(root, stepDir, options.upstreamStepDirs);
  const artwork = await stat(kraAbs), bytes = await readFile(kraAbs);
  const kraHash = sha256(bytes);
  const { canvas, layers: parsedLayers, raw } = parseKraCatalog(bytes);
  const assertCurrentArtwork = async () => {
    if (sha256(await readFile(kraAbs)) !== kraHash) throw Error('KRA changed while reading materials; inspect again');
  };
  const textures = new Map<string, string>();
  const boundsByUuid = new Map<string, Bbox>();

  // 1. Check step-local pre-exported layers/<uuid>.png (fast path + test fixtures)
  const layerDirectories = new Set([join(stepDir, 'layers'), join(dirname(kraAbs), 'layers')]);
  const paintLayers = textureLayers(parsedLayers);
  for (const layer of paintLayers) {
    if (layer.uuid === '.' || layer.uuid === '..' || /[\\/]/.test(layer.uuid)) throw Error('Invalid KRA layer UUID: ' + layer.uuid);
    for (const directory of layerDirectories) {
      const candidate = join(directory, layer.uuid + '.png');
      const info = await available(stat(candidate));
      // A KRA save invalidates older sidecar textures, even when UUIDs survive.
      if (!info?.isFile() || !info.size || info.mtimeMs < artwork.mtimeMs) continue;
      const meta = await sharp(candidate).metadata().catch(() => undefined);
      if (meta?.format !== 'png' || !meta.width || !meta.height) continue;
      const [x, y] = layer.bbox ?? [0, 0];
      textures.set(layer.uuid, candidate);
      boundsByUuid.set(layer.uuid, [x, y, x + meta.width, y + meta.height]);
      break;
    }
  }

  // 2. Content-addressed KRA texture cache (exports via Krita once per KRA SHA-256)
  if (textures.size < paintLayers.length) {
    const cacheDir = join(root, '.cache', 'rig-preview', `v${RIG_CACHE_VERSION}-${kraHash}`);
    const manifestPath = join(cacheDir, 'manifest.json');
    async function readManifest() {
      try {
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        if (manifest.version !== RIG_CACHE_VERSION || manifest.kraHash !== kraHash || !Array.isArray(manifest.layers)) return;
        const entries = manifest.layers as RigTextureExport[];
        for (const { file, bbox } of entries) {
          if (isAbsolute(file) || file.split(/[\\/]/).includes('..') ||
            !Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite) ||
            !(await stat(join(cacheDir, file))).isFile()) return;
        }
        return entries;
      } catch {
        // Missing or incomplete cache.
      }
    }
    let cached = await readManifest();
    if (!cached) {
      await mkdir(cacheDir, { recursive: true });
      const release = await lockfile.lock(cacheDir, { retries: { retries: 120, factor: 1, minTimeout: 500 } });
      try {
        cached = await readManifest();
        if (!cached) {
          const exporter = options.exporter ?? createKritaRigExporter(root, () => options.krita, () => {}, undefined, options.signal);
          const exported = await exporter(kraAbs, cacheDir, parsedLayers);
          cached = exported.map(item => {
            const file = relative(cacheDir, item.file);
            if (isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw Error('Exported texture must be inside the rig cache');
            return { ...item, file };
          });
          await assertCurrentArtwork();
          const tmp = `${manifestPath}.tmp.${randomUUID()}`;
          try {
            await writeFile(tmp, JSON.stringify({ version: RIG_CACHE_VERSION, kraHash, layers: cached }, null, 2));
            await rename(tmp, manifestPath);
          } finally { await rm(tmp, { force: true }); }
        }
      } finally { await release(); }
    }

    for (const item of cached) {
      // One native export owns both coordinates and pixels for this revision.
      textures.set(item.uuid, join(cacheDir, item.file));
      boundsByUuid.set(item.uuid, item.bbox);
    }
  }

  const layers: NativeLayer[] = parsedLayers.map(layer => ({
    ...layer,
    bbox: boundsByUuid.get(layer.uuid) ?? layer.bbox,
  }));

  // A masked paint projection can be entirely transparent even when Krita
  // reports non-empty node bounds. Keep its lattice but skip its atlas slot.
  const projected = new Set(layers.filter(l => l.visible && l.nodeType.endsWith('mask') && l.nodeType !== 'selectionmask')
    .map(l => l.parentUuid));
  for (const layer of layers) {
    const maskedPaint = layer.nodeType === 'paintlayer' && projected.has(layer.uuid);
    if (!layer.bbox || (layer.nodeType !== 'transparencymask' && !maskedPaint)) continue;
    const file = textures.get(layer.uuid);
    if (!file) continue;
    const box = await maskExtent(await readFile(file));
    const [x, y] = layer.bbox;
    layer.maskBounds = box && [x + box[0], y + box[1], x + box[2], y + box[3]];
  }
  await assertCurrentArtwork();
  return { kraPath: kraAbs, kraHash, canvas, layers, textures, raw };
}
