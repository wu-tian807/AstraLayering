import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import sharp from 'sharp';
import lockfile from 'proper-lockfile';
import { unzipSync, strFromU8 } from 'fflate';
import { kraLayers } from '../kra-catalog.ts';
export { normalizeKraUuid as normalizeUuid } from '../kra-catalog.ts';
import { parseXml } from '../xml.ts';
import { SectionKrita } from '../krita/section-krita.ts';
import { submitJob } from '../krita/bridge/client.mjs';
import { studioArtifacts } from '../studio-artifacts.ts';
import { shadowArtifacts } from '../shadow.ts';
import { fromTaskPath, toTaskPath } from '../task-paths.ts';
import { headModelArtwork, shadowBindingsPath } from '../../nine-axis/angle-artwork.ts';
import type { Bbox, KraLayerSnapshot, Vec2 } from './types.js';

export const RIG_CACHE_VERSION = 2;

const BLEND_MAP: Record<string, KraLayerSnapshot['blendMode']> = {
  normal: 'normal',
  multiply: 'multiply',
  add: 'add',
  addition: 'add',
  linear_dodge: 'add',
};

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

export type NativeLayer = KraLayerSnapshot & { passThrough: boolean; nativeBlend: string };

function textureLayers(layers: readonly KraLayerSnapshot[]) {
  const groups = new Set(layers.filter(l => l.nodeType === 'grouplayer').map(l => l.uuid));
  return layers.filter(l => l.nodeType === 'paintlayer'
    || (l.nodeType === 'transparencymask' && l.parentUuid && groups.has(l.parentUuid)));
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
export function parseKraCatalog(bytes: Uint8Array): { canvas: Vec2; layers: NativeLayer[] } {
  const document = unzipSync(bytes, { filter(file) {
    if (file.name !== 'maindoc.xml') return false;
    if (file.originalSize > 4_000_000) throw Error('KRA 元数据过大');
    return true;
  } })['maindoc.xml'];
  if (!document) throw Error('KRA 缺少 maindoc.xml');
  const xml = strFromU8(document);
  const dom = parseXml(xml);
  const image = dom.getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width'));
  const height = Number(image?.getAttribute('height'));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw Error('KRA 画布尺寸无效');
  }
  const raw = kraLayers(xml, dom);
  const childrenByParent = new Map<string, string[]>();
  // kraLayers iterates XML order (top-to-bottom); Krita composites bottom-to-top.
  const allBottomUp = [...raw.keys()].reverse();
  for (const id of allBottomUp) {
    const parent = raw.get(id)!.parent ?? '';
    const list = childrenByParent.get(parent) ?? [];
    list.push(id);
    childrenByParent.set(parent, list);
  }

  const paintByGroup = new Map<string, string[]>();
  const collectPaintDescendants = (id: string, out: string[]) => {
    const node = raw.get(id);
    if (!node) return;
    if (node.nodetype === 'paintlayer') out.push(id);
    else if (node.nodetype === 'grouplayer') {
      for (const child of childrenByParent.get(id) ?? []) collectPaintDescendants(child, out);
    }
  };
  for (const siblings of childrenByParent.values()) {
    const below: string[] = [];
    for (const id of siblings) {
      const node = raw.get(id)!;
      const alphaInherit = node.alphainherit === '1'
        || (node.colorspacename === 'RGBA' && node.channelflags === '1110');
      if (alphaInherit) {
        paintByGroup.set(id, [...below]);
      } else if (node.nodetype === 'paintlayer' || node.nodetype === 'grouplayer') {
        collectPaintDescendants(id, below);
      }
    }
  }

  const layers: NativeLayer[] = [];
  let drawOrder = 0;
  for (const id of allBottomUp) {
    const node = raw.get(id)!;
    const nodeType = node.nodetype || 'paintlayer';
    const parentUuid = node.parent || null;
    const visible = node.visible !== '0';
    const opacity = Math.max(0, Math.min(1, Number(node.opacity ?? 255) / 255));
    let effectiveVisible = visible;
    let effectiveOpacity = opacity;
    let cursor = parentUuid;
    while (cursor) {
      const p = raw.get(cursor);
      if (!p) break;
      if (p.visible === '0') effectiveVisible = false;
      effectiveOpacity *= Math.max(0, Math.min(1, Number(p.opacity ?? 255) / 255));
      cursor = p.parent || null;
    }
    const alphaInherit = node.alphainherit === '1'
      || (node.colorspacename === 'RGBA' && node.channelflags === '1110');
    const compositeOp = (node.compositeop ?? 'normal').toLowerCase();
    const blendMode = BLEND_MAP[compositeOp] ?? 'normal';
    const x = Number(node.x ?? 0);
    const y = Number(node.y ?? 0);
    layers.push({
      uuid: id,
      name: node.name ?? id,
      nodeType,
      parentUuid,
      order: drawOrder++,
      visible,
      effectiveVisible,
      opacity,
      effectiveOpacity,
      blendMode,
      nativeBlend: BLEND_MAP[compositeOp] ?? compositeOp,
      passThrough: node.passthrough === '1',
      alphaInherit,
      alphaInheritedFrom: alphaInherit ? (paintByGroup.get(id) ?? []) : [],
      bbox: [
        Number.isFinite(x) ? x : 0,
        Number.isFinite(y) ? y : 0,
        (Number.isFinite(x) ? x : 0) + width,
        (Number.isFinite(y) ? y : 0) + height,
      ],
    });
  }
  return { canvas: [width, height], layers };
}

export function createKritaRigExporter(
  root: string,
  executable: () => string | undefined,
  onInstance: (instance: SectionKrita | undefined) => void,
  sectionKrita?: SectionKrita,
): RigLayerExporter {
  return async (kraPath, cacheDir, layers) => {
    const exe = executable();
    if (!exe) throw Error('请先在全局设置中选择 Krita 以导出图层贴图');
    const instance = sectionKrita ?? new SectionKrita({ section: join(root, '.cache', 'rig-preview-krita'), krita: exe });
    onInstance(instance);
    try {
      const paintLayers = textureLayers(layers);
      const rows = paintLayers.map(l => ({ uuid: l.uuid, mask: l.nodeType === 'transparencymask', file: `${l.uuid}.png` }));
      const script = join(cacheDir, 'export-rig-layers.py');
      const outputJson = join(cacheDir, 'export-result.json');
      await writeFile(script, `from krita import Krita
from PyQt5.QtGui import QImage
import json, os
config = json.loads(${JSON.stringify(JSON.stringify({ document: kraPath, directory: cacheDir, rows, outputJson }))})
doc = Krita.instance().openDocument(config['document'])
if doc is None:
    raise RuntimeError('Cannot open KRA: ' + config['document'])
try:
    doc.setBatchmode(True)
    doc.waitForDone()
    if doc.colorModel() != 'RGBA' or doc.colorDepth() != 'U8':
        raise RuntimeError('KRA must be RGBA/U8')
    nodes = {}
    def collect(parent):
        for node in parent.childNodes():
            key = node.uniqueId().toString().strip('{}').lower()
            nodes[key] = node
            collect(node)
    collect(doc.rootNode())
    exported = []
    for row in config['rows']:
        node = nodes.get(row['uuid'])
        if node is None:
            raise RuntimeError("Missing KRA node: " + row["uuid"])
        b = node.bounds()
        x, y, w, h = b.x(), b.y(), b.width(), b.height()
        if row['mask']:
            x, y, w, h = 0, 0, doc.width(), doc.height()
        if w <= 0 or h <= 0:
            continue
        has_masks = any(c.type().endswith('mask') and c.type() != 'selectionmask' and c.visible() for c in node.childNodes())
        if row['mask']:
            alpha = bytes(node.pixelData(x, y, w, h))
            if len(alpha) != w * h:
                raise RuntimeError("Invalid mask: " + row['uuid'])
            rgba = bytearray(w * h * 4)
            rgba[3::4] = alpha
            raw = bytes(rgba)
        elif has_masks:
            if not node.visible():
                node.setVisible(True)
                doc.refreshProjection()
                doc.waitForDone()
            raw = node.projectionPixelData(x, y, w, h)
        else:
            raw = node.pixelData(x, y, w, h)
        if len(raw) != w * h * 4:
            raise RuntimeError("Invalid pixels: " + row["uuid"])
        image = QImage(raw, w, h, QImage.Format_ARGB32).copy()
        target = os.path.join(config['directory'], row['file'])
        if not image.save(target, 'PNG'):
            raise RuntimeError('Export failed: ' + row['uuid'])
        exported.append({'uuid': row['uuid'], 'file': row['file'], 'bbox': [x, y, x + w, y + h]})
    with open(config['outputJson'], 'w', encoding='utf-8') as f:
        json.dump(exported, f)
finally:
    doc.setModified(False)
    doc.close()
`, 'utf8');
      await instance.reserve();
      const status = await instance.start();
      if (!status.bridge) throw Error('Krita 桥接服务未就绪');
      const result = await submitJob(status.bridge, script);
      if (!result.ok) throw Error(result.error || 'Krita 图层导出失败');
      const raw = JSON.parse(await readFile(outputJson, 'utf8')) as { uuid: string; file: string; bbox: Bbox }[];
      await rm(script, { force: true });
      await rm(outputJson, { force: true });
      return raw.map(item => ({ uuid: item.uuid, file: join(cacheDir, item.file), bbox: item.bbox }));
    } finally {
      onInstance(undefined);
      if (!sectionKrita) await instance.release();
    }
  };
}

export interface RigMaterialOptions {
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

/** Declared head stages share one artwork policy. Other rigs prefer step-local artwork. */
export async function resolveStepKraPath(root: string, stepDir: string, upstreamStepDirs: readonly string[] = []): Promise<string> {
  const head = await headModelArtwork(root, toTaskPath(root, stepDir));
  if (head) return join(root, head);
  async function inStep(directory: string) {
    const dir = fromTaskPath(root, directory);
    if (isAbsolute(toTaskPath(root, dir))) throw Error('Step directory is outside the task: ' + directory);
    const entries = await available(readdir(dir, { withFileTypes: true }));
    const files = entries?.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.kra')).map(e => e.name) ?? [];
    if (files.includes('character.kra')) return join(dir, 'character.kra');
    if (files.length === 1) return join(dir, files[0]);
    if (files.length > 1) throw Error('Multiple KRA files in ' + dir + '; specify kraPath');
  }
  for (const directory of [stepDir, ...upstreamStepDirs]) {
    const found = await inStep(directory);
    if (found) return found;
  }
  const current = fromTaskPath(root, stepDir), name = basename(current);
  if (/^step\d+/.test(name)) {
    const siblings = await available(readdir(dirname(current), { withFileTypes: true }));
    for (const sibling of (siblings ?? []).filter(e => e.isDirectory() && /^step\d+/.test(e.name) && e.name < name)
      .map(e => e.name).sort().reverse()) {
      const found = await inStep(join(dirname(current), sibling));
      if (found) return found;
    }
  }
  for (const candidate of [shadowArtifacts.maskDocument, studioArtifacts.document]) {
    const path = join(root, candidate);
    const info = await available(lstat(path));
    if (info?.isFile() && info.size > 0) return path;
  }
  const found = await inStep(root);
  if (found) return found;
  throw Error('No KRA artwork found for ' + stepDir);
}

export async function readShadowBindings(root: string, step?: string): Promise<unknown> {
  const data = await available(readFile(join(root, shadowBindingsPath(root, step)), 'utf8'));
  return data === undefined ? undefined : JSON.parse(data);
}

export async function loadRigMaterials(taskRoot: string, directory: string, options: RigMaterialOptions = {}) {
  const root = resolve(taskRoot), stepDir = fromTaskPath(root, directory);
  const kraAbs = options.kraPath ? fromTaskPath(root, options.kraPath) : await resolveStepKraPath(root, stepDir, options.upstreamStepDirs);
  const artwork = await stat(kraAbs), bytes = await readFile(kraAbs);
  const kraHash = sha256(bytes);
  const { canvas, layers: parsedLayers } = parseKraCatalog(bytes);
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
          const exporter = options.exporter ?? createKritaRigExporter(root, () => options.krita, () => {});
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

  await assertCurrentArtwork();
  return { kraPath: kraAbs, kraHash, canvas, layers, textures };
}
