import { readdirSync, type Dirent } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { strFromU8, Unzip, UnzipInflate, unzipSync } from 'fflate';
import lockfile from 'proper-lockfile';
import { parseXml } from '../xml.ts';

export const STEP_KRA_NAME = 'character.kra';

export async function resolveStepKra(stepDir: string): Promise<string | null> {
  let info;
  try {
    info = await lstat(stepDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error('步骤目录不能是符号链接：' + stepDir);
  const entries = await readdir(stepDir, { withFileTypes: true });
  return selectStepKra(stepDir, entries);
}

function selectStepKra(stepDir: string, entries: Dirent[]) {
  const canonicalSymlink = entries.find(entry => entry.name === STEP_KRA_NAME && entry.isSymbolicLink());
  if (canonicalSymlink) throw new Error('KRA 不能是符号链接：' + resolve(stepDir, canonicalSymlink.name));
  const names = entries
    .filter(entry => entry.isFile() && /\.kra$/i.test(entry.name) && !entry.name.startsWith('.') && !/-autosave\.kra$/i.test(entry.name))
    .map(entry => entry.name);
  if (names.includes(STEP_KRA_NAME)) return resolve(stepDir, STEP_KRA_NAME);
  const symlink = entries.find(entry => entry.isSymbolicLink() && /\.kra$/i.test(entry.name) && !entry.name.startsWith('.') && !/-autosave\.kra$/i.test(entry.name));
  if (symlink) throw new Error('KRA 不能是符号链接：' + resolve(stepDir, symlink.name));
  if (names.length > 1) throw new Error('步骤目录中有多个 KRA 文件：' + stepDir + ' (' + names.sort().join(', ') + ')');
  return names.length ? resolve(stepDir, names[0]) : null;
}

// Resolve a declared delivery at the point of use. A missing output retains its
// intended path for first saves, dry runs and missing-file diagnostics.
export async function stepFilePath(directory: string, file: string) {
  const path = resolve(directory, file);
  return basename(path) === STEP_KRA_NAME ? await resolveStepKra(dirname(path)) ?? path : path;
}

// Knowledge templates render synchronously, including paths for old tasks.
export function promptFilePath(directory: string, file: string) {
  const path = join(directory, file);
  if (basename(path) !== STEP_KRA_NAME) return path;
  try {
    return selectStepKra(dirname(path), readdirSync(dirname(path), { withFileTypes: true })) ?? path;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path;
    throw error;
  }
}

export async function resolveLatestKra(taskRoot: string, stepDirs: readonly string[], lookup = resolveStepKra) {
  for (let i = stepDirs.length - 1; i >= 0; i--) {
    const stepDir = resolve(taskRoot, stepDirs[i]);
    const path = await lookup(stepDir);
    if (path) return { stepDir, path };
  }
  return null;
}

type StepKraOptions = { stepDir: string; upstreamKra: string; hasKritaTool: boolean };

export async function ensureStepKra({ stepDir, upstreamKra, hasKritaTool }: StepKraOptions) {
  if (!hasKritaTool) {
    if (!(await stat(upstreamKra)).isFile()) throw new Error('上游 KRA 不是文件：' + upstreamKra);
    return { path: upstreamKra, copied: false, writable: false };
  }
  const existing = await resolveStepKra(stepDir);
  if (existing) return { path: existing, copied: false, writable: true };

  await mkdir(stepDir, { recursive: true });
  const path = resolve(stepDir, STEP_KRA_NAME);
  // rename() can replace a winner. Serialize first publication across processes.
  const release = await lockfile.lock(path, {
    realpath: false, retries: { retries: 120, minTimeout: 25, maxTimeout: 500 },
  });
  try {
    const winner = await resolveStepKra(stepDir);
    if (winner) return { path: winner, copied: false, writable: true };
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      await copyFile(upstreamKra, temporary);
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
    return { path, copied: true, writable: true };
  } finally {
    await release();
  }
}

export type KraLayerInfo = {
  uuid: string;
  name: string;
  nodeType: string;
  parentUuid: string | null;
  order: number;
  stackPath: number[];
  visible: boolean;
  effectiveVisible: boolean;
  passthrough: boolean;
  opacity: number;
  effectiveOpacity: number;
  compositeOp: string;
  blendMode: 'normal' | 'multiply' | 'add' | 'other';
  channelFlags: string;
  alphaInherit: boolean;
  /** Visible paint sources, ordered bottom to top in the compositing stack. */
  alphaInheritedFrom: string[];
  x: number;
  y: number;
};

export type KraFingerprint = {
  path: string; size: number; mtimeMs: number; xmlHash: string; contentHash: string; revision: string;
};
export type KraCatalog = {
  fingerprint: KraFingerprint;
  canvas: [number, number];
  layers: KraLayerInfo[];
};

function blendMode(op: string): KraLayerInfo['blendMode'] {
  switch (op) {
    case 'normal': return 'normal';
    case 'multiply': case 'mul': return 'multiply';
    case 'add': case 'plus': return 'add';
    default: return 'other';
  }
}

function integer(element: Element, key: string, fallback?: number) {
  const raw = element.getAttribute(key);
  if (raw === null && fallback !== undefined) return fallback;
  const value = Number(raw);
  if (!raw?.trim() || !Number.isSafeInteger(value)) throw new Error('KRA ' + key + ' 无效：' + raw);
  return value;
}

function* childLayers(element: Element): Generator<Element> {
  for (const child of Array.from(element.children)) {
    if (child.tagName === 'layer' || child.tagName === 'mask') yield child;
    else if (child.tagName === 'layers' || child.tagName === 'masks') yield* childLayers(child);
  }
}

export function kraLayerCatalogFromXml(xml: string): Pick<KraCatalog, 'canvas' | 'layers'> {
  const images = parseXml(xml).getElementsByTagName('IMAGE');
  if (images.length !== 1) throw new Error('KRA 需要一个 IMAGE 节点');
  const image = images[0];
  const canvas: [number, number] = [integer(image, 'width'), integer(image, 'height')];
  if (canvas.some(side => side <= 0)) throw new Error('KRA 画布尺寸必须为正整数');

  const layers: KraLayerInfo[] = [];
  const ids = new Set<string>();
  const passThrough = new Set<string>();
  function visit(element: Element, parent: KraLayerInfo | null, groupVisible: boolean, groupOpacity: number) {
    let index = 0;
    for (const child of childLayers(element)) {
      const uuid = (child.getAttribute('uuid') ?? '').trim().replace(/^\{(.*)\}$/, '$1').toLowerCase();
      if (!uuid || /[{}]/.test(uuid) || ids.has(uuid)) throw new Error('KRA 图层 UUID 缺失、无效或重复：' + uuid);
      ids.add(uuid);
      const nodeType = child.getAttribute('nodetype');
      if (!nodeType) throw new Error('KRA 图层缺少 nodetype：' + uuid);
      const nativeOpacity = integer(child, 'opacity', 255);
      if (nativeOpacity < 0 || nativeOpacity > 255) throw new Error('KRA opacity 超出范围：' + uuid);
      const opacity = nativeOpacity / 255;
      const visible = child.getAttribute('visible') !== '0';
      const compositeOp = child.getAttribute('compositeop') ?? 'normal';
      const channelFlags = child.getAttribute('channelflags') ?? '';
      const group = nodeType === 'grouplayer';
      const passthrough = group && child.getAttribute('passthrough') === '1';
      const layer: KraLayerInfo = {
        uuid, nodeType, name: child.getAttribute('name') ?? '', parentUuid: parent?.uuid ?? null,
        order: layers.length, stackPath: [...(parent?.stackPath ?? []), index++],
        visible, effectiveVisible: groupVisible && visible, passthrough, opacity, effectiveOpacity: groupOpacity * opacity,
        compositeOp, blendMode: blendMode(compositeOp), channelFlags,
        alphaInherit: child.tagName === 'layer' && (child.getAttribute('alphainherit') === '1' || /^[01]*0$/.test(channelFlags)),
        alphaInheritedFrom: [], x: integer(child, 'x', 0), y: integer(child, 'y', 0),
      };
      layers.push(layer);
      if (passthrough) passThrough.add(uuid);
      visit(child, layer, layer.effectiveVisible, group ? layer.effectiveOpacity : groupOpacity);
    }
  }
  visit(image, null, true, 1);

  // An isolated group starts with transparent pixels. Its projected paint sources can
  // then contribute to the parent stack. A pass-through group shares its parent's stack.
  const siblings = Map.groupBy(layers, layer => layer.parentUuid);
  function collectBases(parent: string | null, bases: string[]) {
    for (const layer of (siblings.get(parent) ?? []).toReversed()) {
      if (layer.alphaInherit) layer.alphaInheritedFrom = [...bases];
      if (layer.nodeType === 'grouplayer') {
        const childBases: string[] = passThrough.has(layer.uuid) ? bases : [];
        collectBases(layer.uuid, childBases);
        if (childBases !== bases && !layer.alphaInherit) {
          for (const uuid of childBases) bases.push(uuid);
        }
      } else if (layer.effectiveVisible && layer.effectiveOpacity > 0 && !layer.alphaInherit
        && paintSources.has(layer.nodeType)) {
        bases.push(layer.uuid);
      }
    }
  }
  collectBases(null, []);
  return { canvas, layers };
}

// These nodes supply their own pixels. Masks and adjustment layers operate on a projection.
const paintSources = new Set(['paintlayer', 'shapelayer', 'filelayer', 'clonelayer', 'generatorlayer']);

const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

function readArtwork(bytes: Uint8Array, path: string) {
  // Read the central directory and inflate only XML. Large paint stacks can be many
  // times the archive size, so digest individual paint streams in bounded chunks.
  const members = new Set<string>();
  const files = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    if (name === 'mergedimage.png' || /(?:^|\/)(?:shape)?layers\/.*[^/]$/.test(name)) members.add(name);
    if (name !== 'maindoc.xml') return false;
    if (originalSize > 4_000_000) throw new Error('KRA 元数据或合成图过大');
    return true;
  } });
  const xml = files['maindoc.xml'];
  if (!xml?.length) throw new Error('KRA 缺少 maindoc.xml：' + path);
  const digests = new Map<string, string>();
  const stream = new Unzip(entry => {
    if (!members.has(entry.name)) return;
    const digest = createHash('sha256');
    entry.ondata = (error, data, final) => {
      if (error) throw error;
      digest.update(data);
      if (final) digests.set(entry.name, digest.digest('hex'));
    };
    entry.start();
  });
  stream.register(UnzipInflate);
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < bytes.length && digests.size < members.size; offset += chunkSize) {
    const end = offset + chunkSize;
    stream.push(bytes.subarray(offset, end), end >= bytes.length);
  }
  if (digests.size !== members.size) throw new Error('KRA 图层数据不完整：' + path);
  // Member names and bytes are significant. ZIP timestamps, compression and order are not.
  const contentHash = sha256(JSON.stringify([...members].sort().map(name => [name, digests.get(name)])));
  return { xml, xmlHash: sha256(xml), contentHash };
}

// Decompress the document directory and saved composite only, never every paint tile.
export function kraContents(bytes: Uint8Array) {
  const files = unzipSync(bytes, { filter: file => {
    if (!['maindoc.xml', 'mergedimage.png'].includes(file.name)) return false;
    if (file.originalSize > (file.name.endsWith('.xml') ? 4_000_000 : 280_000_000)) throw new Error('KRA 元数据或合成图过大');
    return true;
  } });
  if (!files['maindoc.xml'] || !files['mergedimage.png']) throw new Error('KRA 缺少 maindoc.xml 或 mergedimage.png');
  return { xml: strFromU8(files['maindoc.xml']), merged: files['mergedimage.png'] };
}

async function readArchive(path: string) {
  // Stat and read the same open file even if Krita atomically replaces the path mid-read.
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile()) throw new Error('KRA 不是文件：' + path);
    const bytes = await file.readFile();
    const { size, mtimeMs, ctimeMs } = await file.stat();
    if (size !== bytes.length || size !== before.size || mtimeMs !== before.mtimeMs || ctimeMs !== before.ctimeMs) {
      throw new Error('读取期间 KRA 已改变：' + path);
    }
    return { bytes, size, mtimeMs };
  } finally {
    await file.close();
  }
}

async function readSnapshot(path: string) {
  const { bytes, size, mtimeMs } = await readArchive(path);
  const { xml, xmlHash, contentHash } = readArtwork(bytes, path);
  return { fingerprint: { path, size, mtimeMs, xmlHash, contentHash, revision: sha256(xmlHash + contentHash) }, xml };
}

const properties = [
  'name', 'nodeType', 'visible', 'effectiveVisible', 'passthrough', 'opacity', 'effectiveOpacity', 'compositeOp',
  'blendMode', 'channelFlags', 'alphaInherit', 'alphaInheritedFrom', 'x', 'y',
] as const;
type LayerProperty = typeof properties[number];

function sameList<T>(a: readonly T[], b: readonly T[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// Compare surviving siblings only. A node is reordered if it changes parent or crosses
// another surviving sibling, including the middle node of a reversed odd-length stack.
function reorderedLayers(previous: KraCatalog, current: KraCatalog, oldById: Map<string, KraLayerInfo>) {
  const moved = new Set<string>();
  const survivors = current.layers.filter(layer => oldById.has(layer.uuid));
  for (const layer of survivors) {
    if (oldById.get(layer.uuid)!.parentUuid !== layer.parentUuid) moved.add(layer.uuid);
  }
  const groups = Map.groupBy(survivors.filter(layer => !moved.has(layer.uuid)), layer => layer.parentUuid);
  for (const siblings of groups.values()) {
    let highest = -1;
    for (const layer of siblings) {
      const rank = oldById.get(layer.uuid)!.order;
      if (rank < highest) moved.add(layer.uuid);
      highest = Math.max(rank, highest);
    }
    let lowest = previous.layers.length;
    for (let i = siblings.length - 1; i >= 0; i--) {
      const layer = siblings[i];
      const rank = oldById.get(layer.uuid)!.order;
      if (rank > lowest) moved.add(layer.uuid);
      lowest = Math.min(rank, lowest);
    }
  }
  return survivors.filter(layer => moved.has(layer.uuid)).map(layer => layer.uuid);
}

function diffCatalog(previous: KraCatalog, current: KraCatalog) {
  const oldById = new Map(previous.layers.map(layer => [layer.uuid, layer]));
  const newIds = new Set(current.layers.map(layer => layer.uuid));
  const addedUuids: string[] = [];
  const modifiedUuids: string[] = [];
  const modifiedFields: Record<string, LayerProperty[]> = Object.create(null);
  for (const layer of current.layers) {
    const old = oldById.get(layer.uuid);
    if (!old) {
      addedUuids.push(layer.uuid);
      continue;
    }
    const fields = properties.filter(key => key === 'alphaInheritedFrom'
      ? !sameList(layer[key], old[key]) : layer[key] !== old[key]);
    if (fields.length) {
      modifiedUuids.push(layer.uuid);
      modifiedFields[layer.uuid] = fields;
    }
  }
  const xmlChanged = previous.fingerprint.xmlHash !== current.fingerprint.xmlHash;
  const contentChanged = previous.fingerprint.contentHash !== current.fingerprint.contentHash;
  return {
    changed: xmlChanged || contentChanged, pixelOnlyChange: contentChanged && !xmlChanged,
    addedUuids, removedUuids: previous.layers.filter(layer => !newIds.has(layer.uuid)).map(layer => layer.uuid),
    modifiedUuids, reorderedUuids: reorderedLayers(previous, current, oldById),
    details: { xmlChanged, contentChanged, canvasChanged: !sameList(previous.canvas, current.canvas), modifiedFields },
  };
}

export function openKra(kraPath: string) {
  const path = resolve(kraPath);
  async function catalog(): Promise<KraCatalog> {
    const { fingerprint, xml } = await readSnapshot(path);
    return { fingerprint, ...kraLayerCatalogFromXml(strFromU8(xml)) };
  }
  return {
    path,
    // Material caches and saved edit revisions use the full archive SHA-256.
    // Read their native XML attributes and digest from the same saved bytes.
    nativeSnapshot: async () => {
      const { bytes } = await readArchive(path);
      return { ...kraContents(bytes), revision: sha256(bytes) };
    },
    fingerprint: async () => (await readSnapshot(path)).fingerprint, catalog,
    diff: async (previous: KraCatalog) => diffCatalog(previous, await catalog()),
  };
}
