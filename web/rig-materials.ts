import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative } from 'node:path';
import sharp from 'sharp';
import { kraContents, kraLayers } from '../.agents/skills/live2d-maker/shadow/delivery.ts';
import { parseXml } from '../.agents/skills/live2d-maker/shared/xml.ts';
import { SectionKrita } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { submitJob } from '../.agents/skills/live2d-maker/shared/krita/bridge/client.mjs';
import { studioArtifacts } from '../.agents/skills/live2d-maker/shared/studio-artifacts.ts';
import { shadowArtifacts } from '../.agents/skills/live2d-maker/shared/shadow.ts';
import { loadStepSnapshot, STEP_FILES } from '../.agents/skills/live2d-maker/shared/deformer/snapshot.js';
import type { Bbox, KraLayerSnapshot, StepSnapshot, Vec2 } from '../.agents/skills/live2d-maker/shared/deformer/index.js';
import { safePath, webFilePath } from './files.ts';

export const RIG_CACHE_VERSION = 2;

const BLEND_MAP: Record<string, KraLayerSnapshot['blendMode']> = {
  normal: 'normal',
  multiply: 'multiply',
  add: 'add',
  addition: 'add',
  linear_dodge: 'add',
};

const normalizeUuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();
const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

type NativeLayer = KraLayerSnapshot & { passThrough: boolean; nativeBlend: string };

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

export interface BuiltRigSnapshot {
  key: string;
  version: string;
  stepDir: string;
  document: string;
  canvas: Vec2;
  snapshot: StepSnapshot;
  textures: Map<string, string>;
}

/** Parse KRA maindoc.xml into canvas dimensions and native KraLayerSnapshot entries. */
export function parseKraCatalog(bytes: Uint8Array): { canvas: Vec2; layers: NativeLayer[] } {
  const { xml } = kraContents(bytes);
  const dom = parseXml(xml);
  const image = dom.getElementsByTagName('IMAGE')[0];
  const width = Number(image?.getAttribute('width'));
  const height = Number(image?.getAttribute('height'));
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw Error('KRA 画布尺寸无效');
  }
  const raw = kraLayers(xml);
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
  for (const [parent, siblings] of childrenByParent) {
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
      uuid: normalizeUuid(id),
      name: node.name ?? id,
      nodeType,
      parentUuid: parentUuid ? normalizeUuid(parentUuid) : null,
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

/** Find a step's associated KRA artwork without relying on legacy source.json indexes. */
export async function resolveStepKraPath(root: string, stepDir: string): Promise<string> {
  const absStep = await safePath(root, stepDir);
  try {
    const entries = await readdir(absStep, { withFileTypes: true });
    const kras = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith('.kra')).map(e => e.name).sort();
    if (kras.includes('character.kra')) return posix.join(stepDir, 'character.kra');
    if (kras.length === 1) return posix.join(stepDir, kras[0]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const fallback of [shadowArtifacts.maskDocument, studioArtifacts.document]) {
    try {
      const info = await lstat(await safePath(root, fallback));
      if (info.isFile() && info.size > 0) return fallback;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw Error('未找到与当前模型步骤匹配的 KRA 原画工程');
}

async function isCubismStep(root: string, stepDir: string): Promise<boolean> {
  try {
    const deformersPath = await safePath(root, posix.join(stepDir, STEP_FILES.deformers));
    const paramsPath = await safePath(root, posix.join(stepDir, STEP_FILES.parameters));
    const [dStat, pStat] = await Promise.all([lstat(deformersPath), lstat(paramsPath)]);
    if (!dStat.isFile() || !pStat.isFile() || dStat.size === 0 || pStat.size === 0) return false;
    const [dJson, pJson] = await Promise.all([
      readFile(deformersPath, 'utf8').then(JSON.parse),
      readFile(paramsPath, 'utf8').then(JSON.parse),
    ]);
    return dJson?.version === 3 && dJson?.kind === 'deformer-tree'
      && pJson?.version === 1 && pJson?.kind === 'parameters';
  } catch {
    return false;
  }
}

/** Discover all valid Cubism v3 step directories in a task folder, newest/deepest first. */
export async function discoverRigSteps(root: string): Promise<string[]> {
  const found: string[] = [];
  const scanSection = async (section: string) => {
    let entries;
    try { entries = await readdir(await safePath(root, section), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    const dirs = entries.filter(e => e.isDirectory()).map(e => e.name).sort().reverse();
    for (const name of dirs) {
      const candidate = posix.join(section, name);
      if (await isCubismStep(root, candidate)) found.push(candidate);
    }
  };
  await scanSection('body-nine-axis');
  await scanSection('nine-axis');
  if (await isCubismStep(root, '.')) found.push('.');
  return found;
}

/** Compute a deterministic revision string covering deformers, parameters, referenced forms, and KRA. */
export async function computeRigVersion(root: string, stepDir: string, kraPath: string): Promise<string> {
  const files = new Set<string>([
    posix.join(stepDir, STEP_FILES.deformers),
    posix.join(stepDir, STEP_FILES.parameters),
    kraPath,
  ]);
  try {
    const paramsPath = await safePath(root, posix.join(stepDir, STEP_FILES.parameters));
    const paramsDoc = JSON.parse(await readFile(paramsPath, 'utf8'));
    for (const binding of paramsDoc?.bindings ?? []) {
      const source = typeof binding?.source === 'string' ? binding.source : '';
      if (!source) continue;
      if (source.endsWith('.json') && source.includes('/')) {
        files.add(source.startsWith('forms/') ? posix.join(stepDir, source) : source);
      } else {
        files.add(posix.join(stepDir, 'forms', `${source}.json`));
      }
    }
  } catch {
    // Validation errors surface on snapshot load.
  }
  const parts: string[] = [];
  for (const rel of [...files].sort()) {
    try {
      const info = await lstat(await safePath(root, rel));
      parts.push(`${rel}:${info.mtimeMs}:${info.size}`);
    } catch {
      parts.push(`${rel}:missing`);
    }
  }
  return parts.join('|');
}

export function createKritaRigExporter(
  root: string,
  executable: () => string | undefined,
  onInstance: (instance: SectionKrita | undefined) => void,
): RigLayerExporter {
  return async (kraPath, cacheDir, layers) => {
    const exe = executable();
    if (!exe) throw Error('请先在全局设置中选择 Krita 以导出图层贴图');
    const instance = new SectionKrita({ section: join(root, '.cache', 'rig-preview-krita'), krita: exe });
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
      await instance.release();
    }
  };
}

/**
 * Unified Cubism 5-file Rig materializer for Web Studio and inline previews.
 * Reads native KRA layers + cached PNG textures + loadStepSnapshot() with zero legacy dual-track.
 */
export class RigMaterials {
  private active?: SectionKrita;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private snapshots = new Map<string, { root: string; built: BuiltRigSnapshot }>();
  private readonly executable: () => string | undefined;
  private readonly customExporter?: RigLayerExporter;

  constructor(executable: () => string | undefined, exporter?: RigLayerExporter) {
    this.executable = executable;
    this.customExporter = exporter;
  }

  get(root: string, stepDir: string): Promise<BuiltRigSnapshot> {
    const task = this.queue.catch(() => {}).then(() => this.read(root, stepDir));
    this.queue = task;
    return task;
  }

  private async read(root: string, stepDir: string): Promise<BuiltRigSnapshot> {
    if (this.closed) throw Error('模型预览服务已关闭');
    const normalizedStep = posix.normalize(stepDir.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '') || '.';
    if (normalizedStep.startsWith('..') || normalizedStep.includes('/../')) throw Error('非法的步骤路径');
    await safePath(root, normalizedStep);
    if (!await isCubismStep(root, normalizedStep)) throw Error('目标步骤缺少有效的 Cubism v3 模型数据');

    const kraRel = await resolveStepKraPath(root, normalizedStep);
    const kraAbs = await safePath(root, kraRel);
    const version = await computeRigVersion(root, normalizedStep, kraRel);
    const kraBytes = await readFile(kraAbs);
    const kraHash = sha256(kraBytes);
    const { canvas, layers: parsedLayers } = parseKraCatalog(kraBytes);

    const textures = new Map<string, string>();
    const boundsByUuid = new Map<string, Bbox>();

    // 1. Check step-local pre-exported layers/<uuid>.png (fast path + test fixtures)
    const stepLayersDir = join(await safePath(root, normalizedStep), 'layers');
    const paintLayers = textureLayers(parsedLayers);
    let allLocal = paintLayers.length > 0;
    for (const layer of paintLayers) {
      const candidate = join(stepLayersDir, `${layer.uuid}.png`);
      try {
        const info = await stat(candidate);
        if (info.isFile() && info.size > 0) {
          const meta = await sharp(candidate).metadata();
          const w = meta.width ?? canvas[0];
          const h = meta.height ?? canvas[1];
          textures.set(layer.uuid, candidate);
          const bx = layer.bbox?.[0] ?? 0;
          const by = layer.bbox?.[1] ?? 0;
          boundsByUuid.set(layer.uuid, [bx, by, bx + w, by + h]);
          continue;
        }
      } catch {
        // Not pre-exported locally
      }
      allLocal = false;
    }

    // 2. Content-addressed KRA texture cache (exports via Krita once per KRA SHA-256)
    if (!allLocal && paintLayers.length > 0) {
      const cacheDir = join(root, '.cache', 'rig-preview', `v${RIG_CACHE_VERSION}-${kraHash}`);
      const manifestPath = join(cacheDir, 'manifest.json');
      let cached: { uuid: string; file: string; bbox: Bbox }[] | null = null;
      try {
        const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
        if (parsed?.version === RIG_CACHE_VERSION && Array.isArray(parsed.layers)) {
          let valid = true;
          for (const item of parsed.layers) {
            try { await stat(join(cacheDir, item.file)); } catch { valid = false; break; }
          }
          if (valid) cached = parsed.layers;
        }
      } catch {
        // Cache miss
      }

      if (!cached) {
        await mkdir(cacheDir, { recursive: true });
        const exporter = this.customExporter ?? createKritaRigExporter(root, this.executable, i => { this.active = i; });
        const exported = await exporter(kraAbs, cacheDir, parsedLayers);
        cached = exported.map(item => ({ uuid: item.uuid, file: relative(cacheDir, item.file), bbox: item.bbox }));
        const tmp = `${manifestPath}.tmp.${process.pid}`;
        await writeFile(tmp, JSON.stringify({ version: RIG_CACHE_VERSION, kraHash, layers: cached }, null, 2));
        await rename(tmp, manifestPath);
      }

      for (const item of cached) {
        // One native export owns both coordinates and pixels for this revision.
        textures.set(item.uuid, join(cacheDir, item.file));
        boundsByUuid.set(item.uuid, item.bbox);
      }
    }

    const layers: KraLayerSnapshot[] = parsedLayers.map(layer => ({
      ...layer,
      bbox: boundsByUuid.get(layer.uuid) ?? layer.bbox,
    }));

    const snapshot = await loadStepSnapshot(root, normalizedStep, layers, { canvas });
    if (await computeRigVersion(root, normalizedStep, kraRel) !== version) {
      throw Object.assign(Error('模型或 KRA 在读取期间已更新'), { status: 409 });
    }

    const key = sha256(JSON.stringify([root, normalizedStep, version, kraHash]));
    const built: BuiltRigSnapshot = {
      key,
      version,
      stepDir: normalizedStep,
      document: webFilePath(kraRel),
      canvas,
      snapshot,
      textures,
    };
    this.snapshots.delete(key);
    this.snapshots.set(key, { root, built });
    while (this.snapshots.size > 16) this.snapshots.delete(this.snapshots.keys().next().value!);
    return built;
  }

  texture(root: string, key: string, uuid: string): string {
    const entry = this.snapshots.get(key);
    if (!entry || entry.root !== root) throw Error('模型贴图缓存已失效');
    const file = entry.built.textures.get(normalizeUuid(uuid));
    if (!file) throw Error('未找到图层贴图：' + uuid);
    return file;
  }

  async dispose() {
    this.closed = true;
    if (this.active) await this.active.release().catch(() => {});
  }
}
