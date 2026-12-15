import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { fromTaskPath } from '../shared/task-paths.ts';
import { loadRigMaterials, parseKraCatalog, type RigLayerExporter } from '../shared/deformer/materials.ts';
import { posix } from 'node:path';
import type { KraLayerSnapshot } from '../shared/deformer/types.js';
import type { ExpressionDiagnostic } from '../shared/expressions.ts';

/** 差分画稿必须存在的素材类别；newLayer 表示必须由本步骤新增。 */
export type ArtworkRequirement = {
  id: string;
  label: string;
  patterns: readonly RegExp[];
  /** 必须来自新增图层；几何复用原图的类别设为 false。 */
  newLayer?: boolean;
  /** 缺少时只报告吐舌不可用，不阻断其余差分制作。 */
  optional?: boolean;
};

/**
 * 15 个参考预设所需的素材类别。
 * 名称匹配只用于证明素材存在；实际效果仍需查看预览与播放。
 */
export const artworkRequirements: readonly ArtworkRequirement[] = [
  { id: 'cheek', label: '脸红', patterns: [/cheek|blush|腮红|脸红/i] },
  { id: 'tongue', label: '五官原舌', patterns: [/(?:^|\/)(?:tongue|舌头|舌)$/i], optional: true },
  { id: 'tear-hold', label: '含泪', patterns: [/tear|含泪|泪/i], newLayer: true },
  { id: 'tear-flow', label: '落泪', patterns: [/tear.?flow|落泪|流泪|泪流/i], newLayer: true },
  { id: 'anger-mark', label: '生气符号', patterns: [/anger|怒气|青筋|生气|怒/i], newLayer: true },
  { id: 'sweat', label: '流汗', patterns: [/sweat|汗/i], newLayer: true },
  { id: 'question', label: '问号', patterns: [/question|问号|\?/i], newLayer: true },
  { id: 'dark-face', label: '黑脸', patterns: [/dark.?face|黑脸|阴沉/i], newLayer: true },
  { id: 'star-sparkle', label: '星星 1 周围闪光', patterns: [/star.?sparkle|sparkle|闪光|星闪|星星.?1/i], newLayer: true },
  { id: 'star-pupil', label: '星星 2 星形瞳孔', patterns: [/star.?pupil|星瞳|星形瞳孔|星星.?2/i], newLayer: true },
  { id: 'eye-style-money', label: '人民币眼', patterns: [/(?:eye|iris|pupil|眼|瞳).*(?:money|人民币|钱)|(?:money|人民币).*(?:eye|iris|pupil|眼|瞳)/i], newLayer: true },
  { id: 'eye-style-dollar', label: '美元眼', patterns: [/(?:eye|iris|pupil|眼|瞳).*(?:dollar|美元|美金|\$)|(?:dollar|美元|美金).*(?:eye|iris|pupil|眼|瞳)/i], newLayer: true },
  { id: 'eye-style-heart', label: '爱心眼', patterns: [/(?:eye|iris|pupil|眼|瞳).*(?:heart|爱心|心形)|(?:heart|爱心|心形).*(?:eye|iris|pupil|眼|瞳)/i], newLayer: true },
  { id: 'eye-style-dizzy', label: '晕晕眼', patterns: [/(?:eye|iris|pupil|眼|瞳).*(?:dizzy|晕)|(?:dizzy|晕).*(?:eye|iris|pupil|眼|瞳)/i], newLayer: true },
  { id: 'eye-style-comic-tear', label: '泪目', patterns: [/comic.?tear|泪目|泪光|含泪|tear.?hold/i], newLayer: true },
];

/** 差分画稿验收结果；写入 step02/artwork.json。 */
export type ArtworkReport = {
  version: 1;
  stage: 'artwork';
  document: string;
  canvas: [number, number];
  neutralPreserved: boolean;
  layers: { total: number; preserved: number; added: number };
  requirements: { id: string; label: string; satisfied: boolean; layers: string[] }[];
  diagnostics: ExpressionDiagnostic[];
};

/** 读取 KRA 的 maindoc.xml、可选合成图与图层表。 */
async function readKra(path: string) {
  const bytes = new Uint8Array(await readFile(path));
  const files = unzipSync(bytes, { filter: file => ['maindoc.xml', 'mergedimage.png'].includes(file.name) });
  const xml = files['maindoc.xml'];
  if (!xml) throw Error('KRA 缺少 maindoc.xml：' + path);
  const text = new TextDecoder().decode(xml);
  const { canvas, layers } = parseKraCatalog(bytes);
  return { canvas, layers, xml: text, merged: files['mergedimage.png'] };
}

/** 由图层父子关系还原可读路径。 */
function layerPaths(layers: readonly KraLayerSnapshot[]): Map<string, string> {
  const byId = new Map(layers.map(layer => [layer.uuid, layer])), paths = new Map<string, string>();
  const resolve = (uuid: string): string => {
    const cached = paths.get(uuid);
    if (cached) return cached;
    const layer = byId.get(uuid)!;
    const value = layer.parentUuid && byId.has(layer.parentUuid)
      ? resolve(layer.parentUuid) + '/' + layer.name : layer.name;
    paths.set(uuid, value);
    return value;
  };
  for (const layer of layers) resolve(layer.uuid);
  return paths;
}

/** 比较两张合成图的像素与尺寸是否一致。 */
async function samePixels(left: Uint8Array, right: Uint8Array): Promise<boolean> {
  const [a, b] = await Promise.all([left, right].map(bytes => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  return a.info.width === b.info.width && a.info.height === b.info.height && a.data.equals(b.data);
}

/**
 * 验收 step02 的差分画稿副本。
 * @param taskRoot 任务根目录
 * @param upstreamDocument 上游 KRA 相对路径
 * @param copiedDocument 复制并补绘后的 KRA 相对路径
 * @param exporter 复用当前 Krita 会话读取保存后的图层像素
 */
export async function verifyArtwork(taskRoot: string, upstreamDocument: string, copiedDocument: string,
  exporter?: RigLayerExporter): Promise<ArtworkReport> {
  const [upstream, copied] = await Promise.all([
    readKra(fromTaskPath(taskRoot, upstreamDocument)),
    readKra(fromTaskPath(taskRoot, copiedDocument)),
  ]);
  const diagnostics: ExpressionDiagnostic[] = [];
  const upstreamById = new Map(upstream.layers.map(layer => [layer.uuid, layer]));
  const copiedById = new Map(copied.layers.map(layer => [layer.uuid, layer]));
  const added = copied.layers.filter(layer => !upstreamById.has(layer.uuid));
  const addedIds = new Set(added.map(layer => layer.uuid));
  const painted = new Set<string>();
  if (added.length) {
    const { textures } = await loadRigMaterials(taskRoot, posix.dirname(copiedDocument), {
      kraPath: copiedDocument, exporter,
    });
    for (const layer of added) {
      if (layer.nodeType !== 'paintlayer') continue;
      const file = textures.get(layer.uuid);
      if (file && (await sharp(file).ensureAlpha().extractChannel('alpha').raw().toBuffer()).some(a => a > 0)) {
        painted.add(layer.uuid);
      } else {
        diagnostics.push({ severity: 'error', code: 'ARTWORK_EMPTY_LAYER', objectId: layer.uuid,
          message: `差分图层没有可见像素：${layer.name}（${layer.uuid}）` });
      }
    }
  }

  // 原始图层必须保留名称、类型和中性外观；分组变化允许，但像素与显隐不得改变。
  for (const [uuid, before] of upstreamById) {
    const after = copiedById.get(uuid);
    if (!after) {
      diagnostics.push({ severity: 'error', code: 'ARTWORK_LAYER_LOST', message: `补绘丢失原图层 ${before.name}（${uuid}）`, objectId: uuid });
      continue;
    }
    if (after.name !== before.name || after.nodeType !== before.nodeType) {
      diagnostics.push({ severity: 'error', code: 'ARTWORK_LAYER_CHANGED', message: `补绘改写了原图层 ${before.name} 的名称或类型`, objectId: uuid });
    }
    if (after.visible !== before.visible || Math.abs(after.opacity - before.opacity) > 1e-6
      || after.blendMode !== before.blendMode || after.bbox?.[0] !== before.bbox?.[0] || after.bbox?.[1] !== before.bbox?.[1]) {
      diagnostics.push({ severity: 'error', code: 'ARTWORK_NEUTRAL_LAYER', message: `补绘改变了原图层 ${before.name} 的中性外观`, objectId: uuid });
    }
  }
  if (!added.length) {
    diagnostics.push({ severity: 'error', code: 'ARTWORK_EMPTY', message: '差分画稿没有新增任何图层' });
  }

  // 合成图是中性帧的直接证据；Krita 重新压缩 PNG 不影响像素比较。
  let neutralPreserved = true;
  if (upstream.merged && copied.merged) {
    neutralPreserved = await samePixels(upstream.merged, copied.merged);
    if (!neutralPreserved) {
      diagnostics.push({ severity: 'error', code: 'ARTWORK_NEUTRAL_FRAME',
        message: '补绘后中性帧合成图发生变化；新增表情图层必须在默认状态隐藏' });
    }
  } else {
    // 没有合成图时退化为显隐检查：新增表情图层必须默认隐藏。
    for (const layer of added) {
      const path = layerPaths(copied.layers).get(layer.uuid) ?? layer.name;
      if (layer.nodeType === 'paintlayer' && layer.effectiveVisible) {
        neutralPreserved = false;
        diagnostics.push({ severity: 'error', code: 'ARTWORK_NEUTRAL_FRAME', message: `新增图层 ${layer.name} 在默认状态可见，会改变中性帧`, objectId: layer.uuid });
      }
    }
  }

  const paths = layerPaths(copied.layers), requirements: ArtworkReport['requirements'] = [];
  for (const requirement of artworkRequirements) {
    const matches = copied.layers.filter(layer => {
      if (requirement.id === 'tongue' && !upstreamById.has(layer.uuid)) return false;
      if (layer.nodeType !== 'paintlayer' || (addedIds.has(layer.uuid) && !painted.has(layer.uuid))) return false;
      const path = paths.get(layer.uuid) ?? layer.name;
      return requirement.patterns.some(pattern => pattern.test(path));
    });
    const pool = requirement.newLayer ? matches.filter(layer => addedIds.has(layer.uuid)) : matches;
    const satisfied = pool.length > 0;
    requirements.push({ id: requirement.id, label: requirement.label, satisfied, layers: pool.map(layer => layer.name) });
    if (!satisfied) {
      diagnostics.push({
        severity: requirement.optional ? 'warning' : 'error',
        code: requirement.optional ? 'TONGUE_ASSET_MISSING' : 'ARTWORK_ASSET_MISSING',
        message: requirement.optional
          ? `${requirement.label}缺少素材图层，吐舌不可用；其余差分继续制作`
          : `${requirement.label}缺少${requirement.newLayer ? '新增' : ''}素材图层`,
        objectId: requirement.id,
      });
    }
  }

  return {
    version: 1, stage: 'artwork', document: copiedDocument, canvas: [...copied.canvas] as [number, number],
    neutralPreserved,
    layers: { total: copied.layers.length, preserved: upstreamById.size, added: added.length },
    requirements,
    diagnostics,
  };
}
