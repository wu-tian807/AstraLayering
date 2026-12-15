import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { unzipSync, zipSync } from 'fflate';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { resolveGroup, rigGeometry, setLayerOverride } from '../shared/deformer/mutate.js';
import { buildRestLattice } from '../shared/deformer/uv-grid.js';
import type { Bbox, KraLayerSnapshot, NodePoseForm, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { facialTongueBinding, facialTongueLayers } from '../shared/facial-rig.ts';
import { normalizeKraUuid } from '../shared/kra-catalog.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { parseXml, xmlAttributes, xmlSource } from '../shared/xml.ts';
import { checkLattice, putPose } from '../shared/tools/rig-form-state.ts';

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

/**
 * 计算吐舌在指定开合与强度下的目标控制点。
 * 保持舌根宽度和位置，向尖端逐渐收窄并略偏向一侧，伸出的长度按嘴宽六分之一标定半开状态。
 * @param bbox 原舌包围盒
 * @param cols 网格列数
 * @param rows 网格行数
 * @param mouthWidth 嘴部宽度
 * @param open 嘴部开合
 * @param tongue 吐舌强度
 * @returns 目标控制点
 */
export function tongueDesiredPoints(bbox: Bbox, cols: number, rows: number, mouthWidth: number,
  open: number, tongue: number): Vec2[] {
  const [left, , right] = bbox;
  const width = right - left;
  const center = (left + right) / 2;
  // 半开后由下唇带动舌尖，不再额外伸长。
  const openGain = Math.min(1, Math.max(0, open) / 0.5);
  const tongueGain = Math.min(1, Math.max(0, tongue));
  const extend = mouthWidth / 6 * openGain * tongueGain;
  const rest = buildRestLattice(bbox, cols, rows);
  const points: Vec2[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const index = 2 * (row * (cols + 1) + col);
      const x = rest[index], y = rest[index + 1];
      const t = row / rows, side = 2 * col / cols - 1;
      // 舌根 t=0 保持原位；中段到舌尖逐渐下伸并收窄，尖端保持短圆略偏。
      const taper = 1 - 0.16 * t * t;
      const shiftX = -width * 0.055 * t;
      const stretchY = extend * Math.pow(t, 1.6) * (1 + 0.045 * side);
      points.push([center + (x - center) * taper + shiftX, y + stretchY]);
    }
  }
  return points;
}

/**
 * 为五官画稿补齐外舌网格覆盖和吐舌联合关键形。
 * 口内原舌与外舌副本共享同一控制点；吐舌时隐藏原舌、显示外舌，闭口与强度为零保持 rest。
 * @param snapshot 已准备五官参数与原有嘴形的累计快照
 * @returns 补齐吐舌关键形的快照；缺少原舌或外舌副本时原样返回
 */
export function authorFacialTonguePoses(snapshot: StepSnapshot): StepSnapshot {
  const pair = facialTongueLayers(snapshot.layers);
  const plan = snapshot.parameters.bindings.find(binding => binding.id === 'mouth-tongue');
  const source = pair.source, outer = pair.outer;
  if (!source?.bbox || !outer?.bbox || !plan) return snapshot;
  // 已有任一吐舌关键形时保留手工稿，缺失项由验收指出。
  const group = resolveGroup(snapshot.forms, plan.source);
  if (Object.values(plan.keyforms).some(pose => pose !== 'rest' && Object.keys(group.poses[pose] ?? {}).length)) return snapshot;
  const sourceBbox: Bbox = source.bbox;
  const [cols, rows] = snapshot.deformers.layerOverrides?.[source.uuid]?.mesh ?? [12, 4];
  let next = snapshot;
  for (const layer of [source, outer]) {
    next = {
      ...next,
      deformers: setLayerOverride(next.deformers, layer.uuid, {
        ...next.deformers.layerOverrides?.[layer.uuid], mesh: [cols, rows],
      }, { layers: next.layers }),
    };
  }
  const sourceGroup = resolveGroup(next.forms, plan.source);
  const mouthShape = next.parameters.bindings.find(binding => binding.id === 'mouth-shape');
  // 嘴形绑定对内外舌使用同源几何，保持任意开合和嘴形下两层对齐。
  for (const pose of new Set(Object.values(mouthShape?.keyforms ?? {}))) {
    if (pose === 'rest') continue;
    const inner = sourceGroup.poses[pose]?.[source.uuid];
    if (!inner?.points || !inner.cols || !inner.rows) continue;
    next = putPose(next, plan.source, pose, outer.uuid, {
      cols: inner.cols, rows: inner.rows, points: structuredClone(inner.points),
    });
  }
  const lips = next.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.bbox
    && /^(?:upper[ _-]?lip|lower[ _-]?lip|上唇|下唇)$/i.test(layer.name.split(/[\\/]/).at(-1)?.trim() ?? ''));
  const mouthWidth = lips.length
    ? Math.max(...lips.map(layer => layer.bbox![2] - layer.bbox![0])) : (sourceBbox[2] - sourceBbox[0]) * 1.2;
  const lower = lips.find(l => /(?:^|[\\/])(?:lower[ _-]?lip|下唇)$/i.test(l.name.trim()));
  const mouthRest = next.parameters.parameters.find(spec => spec.id === 'ParamMouthOpenY')?.default ?? 0;
  const contract = facialTongueBinding(mouthRest);
  const rest = buildRestLattice(sourceBbox, cols, rows);
  // 用同一几何求值器在网格控制点上取嘴形已经施加的位移，避免受其他姿势网格密度影响。
  const shapes = new Map<number, ReturnType<typeof rigGeometry>>();
  const shapeGeometry = (open: number) => {
    let geometry = shapes.get(open);
    if (!geometry) {
      geometry = rigGeometry(next, { ParamMouthOpenY: open, ParamTongue: 0 });
      shapes.set(open, geometry);
    }
    return geometry;
  };
  for (const [slot, pose] of Object.entries(plan.keyforms)) {
    if (pose === 'rest' || !contract.poses.includes(pose)) continue;
    const indices = slot.split(',').map(Number);
    const tongueKey = plan.axes[0].keys[indices[0]];
    const openKey = plan.axes[1].keys[indices[1]];
    const geometry = shapeGeometry(openKey);
    const lip = lower?.bbox;
    const edge = lip && lower
      ? geometry.point(lower.uuid, [(lip[0] + lip[2]) / 2, lip[3]])[1]
      : geometry.point(source.uuid, [(sourceBbox[0] + sourceBbox[2]) / 2, sourceBbox[3]])[1];
    const desired = tongueDesiredPoints(sourceBbox, cols, rows, mouthWidth, openKey, tongueKey);
    const points: Vec2[] = [];
    for (let i = 0; i < desired.length; i++) {
      const x = rest[i * 2], y = rest[i * 2 + 1];
      const current = geometry.point(source.uuid, [x, y]);
      // 舌根跟随当前嘴形，向舌尖过渡到当前下唇边缘，避免小开口时反而伸出更多。
      const t = Math.floor(i / (cols + 1)) / rows;
      const offset = (edge - sourceBbox[3]) * t + (current[1] - y) * (1 - t);
      points.push([desired[i][0], desired[i][1] + offset - current[1] + y]);
    }
    const base: NodePoseForm = { cols, rows, points };
    const innerForm: NodePoseForm = { ...base, points: structuredClone(base.points), visible: false, opacity: 0 };
    const outerForm: NodePoseForm = { ...base, points: structuredClone(base.points), visible: true, opacity: 1 };
    checkLattice(next, source.uuid, innerForm, 0.02);
    checkLattice(next, outer.uuid, outerForm, 0.02);
    next = putPose(next, plan.source, pose, source.uuid, innerForm);
    next = putPose(next, plan.source, pose, outer.uuid, outerForm);
  }
  return next;
}
