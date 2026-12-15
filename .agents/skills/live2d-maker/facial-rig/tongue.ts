import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unzipSync, zipSync } from 'fflate';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import type { KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { facialTongueLayers } from '../shared/facial-rig.ts';
import { normalizeKraUuid } from '../shared/kra-catalog.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { parseXml, xmlAttributes, xmlSource } from '../shared/xml.ts';

/** 外舌副本的固定图层名；位于口腔蒙版之外、下唇上方。 */
export const outerTongueName = 'face/mouth/tongue_outer';

/** 外舌副本准备结果；source 为原舌 UUID，outer 为副本 UUID。 */
export type TonguePair = {
  source: string;
  outer: string;
  created: boolean;
};

/** 把源 UUID 映射为稳定的外舌副本 UUID，重复运行保持同一身份。 */
export function outerTongueUuid(sourceUuid: string): string {
  const digest = createHash('sha256').update('facial-rig-outer-tongue:' + normalizeKraUuid(sourceUuid)).digest('hex');
  const variant = ((parseInt(digest[16], 16) & 0x3) | 0x8).toString(16);
  const raw = digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-5' + digest.slice(13, 16)
    + '-' + variant + digest.slice(17, 20) + '-' + digest.slice(20, 32);
  return raw;
}

/** 获取图层路径末段名称，用于识别上下唇。 */
function leafName(name: string): string {
  return name.split(/[\\/]/).at(-1)?.trim() ?? name;
}

/** 找到元素所属的最近一层图层组元素。 */
function parentLayerElement(node: { parentNode?: unknown } | null): any {
  let parent = node?.parentNode as any;
  while (parent && parent.tagName !== 'layer') parent = parent.parentNode;
  return parent;
}

/** 判断一个组图层是否包含启用的透明蒙版。 */
function groupHasMask(element: any): boolean {
  const children = element?.childNodes ? Array.from(element.childNodes as ArrayLike<any>) : [];
  return children.some((child: any) => child.tagName === 'layers'
    && Array.from(child.childNodes as ArrayLike<any>).some((node: any) =>
      node.tagName === 'mask' && node.getAttribute('visible') !== '0'));
}

/** 转义 XML 属性值。 */
function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** 选择一个尚未占用的原生图层文件名。 */
function nextLayerFilename(keys: readonly string[], xml: string): string {
  let max = 0;
  const record = (value: string) => {
    const match = /^layer(\d+)$/.exec(value);
    if (match) max = Math.max(max, Number(match[1]));
  };
  for (const key of keys) {
    const leaf = key.split('/').at(-1) ?? '';
    record(leaf);
    const suffix = /\.(.+)$/.exec(leaf);
    if (suffix) record(leaf.slice(0, leaf.length - suffix[0].length));
  }
  for (const match of xml.matchAll(/\bfilename="([^"]+)"/g)) record(match[1]);
  return `layer${max + 1}`;
}

/**
 * 在五官画稿副本中准备外舌副本。
 * 把原舌的像素与坐标复制到口腔蒙版外、下唇上方的新图层，默认隐藏并记录稳定 UUID。
 * 原舌不存在时返回 undefined，保持普通五官可用；重复运行复用已有副本。
 * @param kraPath KRA 副本绝对路径
 * @returns 原舌与外舌 UUID；没有原舌时返回 undefined
 */
export async function ensureOuterTongueInKra(kraPath: string): Promise<TonguePair | undefined> {
  const bytes = new Uint8Array(await readFile(kraPath));
  const { layers } = parseKraCatalog(bytes);
  const current = facialTongueLayers(layers);
  if (!current.source) return undefined;
  if (current.outer) {
    return { source: current.source.uuid, outer: current.outer.uuid, created: false };
  }
  const stableOuter = outerTongueUuid(current.source.uuid);
  const existingStable = layers.find(layer => layer.nodeType === 'paintlayer' && layer.uuid === stableOuter);
  if (existingStable) return { source: current.source.uuid, outer: existingStable.uuid, created: false };
  const entries = unzipSync(bytes);
  const xml = new TextDecoder().decode(entries['maindoc.xml']);
  if (!xml) throw Error('KRA 缺少 maindoc.xml：' + kraPath);
  const source = xmlSource(xml);
  const elementEntries = source.elements;
  const attrsOf = (entry: { element: any }) => xmlAttributes(entry.element);
  const tongueEntry = elementEntries.find(entry =>
    entry.element.tagName === 'layer' && normalizeKraUuid(attrsOf(entry).uuid ?? '') === current.source!.uuid);
  if (!tongueEntry) throw Error('找不到原舌图层：' + current.source.uuid);
  const tongueAttrs = attrsOf(tongueEntry);
  const lowerLipEntry = elementEntries.find(entry =>
    entry.element.tagName === 'layer'
    && /^(?:lower[ _-]?lip|下唇)$/i.test(leafName(attrsOf(entry).name ?? '')));
  if (!lowerLipEntry) throw Error('原舌存在但缺少下唇图层，无法准备外舌副本');

  // 外舌必须位于口腔透明蒙版之外：若下唇嵌在带蒙版的组内，则放到该组之前。
  let anchor = lowerLipEntry;
  for (let parent = parentLayerElement(lowerLipEntry.element); parent; parent = parentLayerElement(parent)) {
    if (groupHasMask(parent)) {
      const entry = elementEntries.find(item => item.element === parent);
      if (entry) anchor = entry;
    }
  }

  const uniqueLayer = nextLayerFilename(Object.keys(entries), xml);
  const sourceFile = tongueAttrs.filename;
  if (!sourceFile) throw Error('原舌图层缺少像素文件名：' + current.source.uuid);
  const pixelKey = Object.keys(entries).find(key => key === `layers/${sourceFile}` || key.endsWith(`/layers/${sourceFile}`));
  if (!pixelKey) throw Error('KRA 中缺少原舌像素：' + sourceFile);
  const outerUuid = stableOuter;
  const outerAttrs = {
    ...tongueAttrs,
    uuid: `{${outerUuid}}`,
    name: outerTongueName,
    filename: uniqueLayer,
    visible: '0',
  };
  const tag = '<layer ' + Object.entries(outerAttrs)
    .map(([name, value]) => `${name}="${escapeAttribute(String(value))}"`).join(' ')
    + '/>';
  // 保持与相邻图层一致的缩进，便于后续 Krita 保存差异最小化。
  const lineStart = xml.lastIndexOf('\n', anchor.start) + 1;
  const indent = xml.slice(lineStart, anchor.start).match(/^[ \t]*/)?.[0] ?? '';
  const editedXml = xml.slice(0, anchor.start) + tag + '\n' + indent + xml.slice(anchor.start);
  const prefix = pixelKey.slice(0, pixelKey.length - sourceFile.length);
  const next: Record<string, Uint8Array> = { ...entries };
  next['maindoc.xml'] = new TextEncoder().encode(editedXml);
  const newPixelKey = prefix + uniqueLayer;
  next[newPixelKey] = entries[pixelKey];
  for (const suffix of ['.defaultpixel', '.icc', '.profile']) {
    if (entries[pixelKey + suffix]) next[newPixelKey + suffix] = entries[pixelKey + suffix];
  }
  await writeAtomic(kraPath, Buffer.from(zipSync(next)));
  return { source: current.source.uuid, outer: outerUuid, created: true };
}

/**
 * 让外舌副本继承原舌的上游变形器挂载，确保转头和下颌运动与原舌一致。
 * @param snapshot 待补全挂载的累计快照
 * @returns 识别到的原舌与外舌图层
 */
export function syncTongueParents(snapshot: StepSnapshot): ReturnType<typeof facialTongueLayers<KraLayerSnapshot>> {
  const pair = facialTongueLayers(snapshot.layers);
  if (pair.source && pair.outer) {
    const parents = snapshot.deformers.parents ?? (snapshot.deformers.parents = {});
    if (!parents[pair.outer.uuid]) {
      const parent = parents[pair.source.uuid];
      if (parent) parents[pair.outer.uuid] = parent;
    }
  }
  return pair;
}

/**
 * 检查外舌副本的默认隐藏、蒙版归属与绘制顺序。
 * @param layers 画稿图层
 * @param _deformers 兼容调用方传入的变形器表
 * @returns 发现的问题描述
 */
export function outerTongueIssues(layers: readonly KraLayerSnapshot[], _deformers?: StepSnapshot['deformers']): string[] {
  const pair = facialTongueLayers(layers);
  if (!pair.source || !pair.outer) return [];
  const issues: string[] = [];
  if (pair.outer.effectiveVisible || pair.outer.visible) issues.push('外舌副本必须默认隐藏');
  const byId = new Map(layers.map(layer => [layer.uuid, layer]));
  let cursor = pair.outer.parentUuid;
  while (cursor) {
    const parent = byId.get(cursor);
    if (!parent) break;
    if (parent.nodeType === 'grouplayer') {
      const hasMask = layers.some(layer => layer.parentUuid === cursor
        && layer.nodeType === 'transparencymask' && layer.effectiveVisible);
      if (hasMask) { issues.push('外舌副本不能位于口腔蒙版组内'); break; }
    }
    cursor = parent.parentUuid;
  }
  const lowerLip = layers.find(layer => layer.nodeType === 'paintlayer'
    && /^(?:lower[ _-]?lip|下唇)$/i.test(leafName(layer.name)));
  if (lowerLip && pair.outer.order <= lowerLip.order) issues.push('外舌副本必须绘制在下唇上方');
  return issues;
}
