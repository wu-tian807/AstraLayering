import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { fromTaskPath } from '../shared/task-paths.ts';
import { loadRigMaterials, parseKraCatalog, type RigLayerExporter } from '../shared/deformer/materials.ts';
import { posix } from 'node:path';
import type { ExpressionDiagnostic } from '../shared/expressions.ts';

/** 差分画稿验收结果；写入 step02/artwork.json。 */
export type ArtworkReport = {
  version: 1;
  stage: 'artwork';
  document: string;
  canvas: [number, number];
  neutralPreserved: boolean;
  layers: { total: number; preserved: number; added: number };
  assetIds: string[];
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
 * @param reused 本次使用的原生画层 UUID
 * @param exporter 复用当前 Krita 会话读取保存后的图层像素
 */
export async function verifyArtwork(taskRoot: string, upstreamDocument: string, copiedDocument: string,
  exporter?: RigLayerExporter, reused: readonly string[] = []): Promise<ArtworkReport> {
  const [upstream, copied] = await Promise.all([
    readKra(fromTaskPath(taskRoot, upstreamDocument)),
    readKra(fromTaskPath(taskRoot, copiedDocument)),
  ]);
  const diagnostics: ExpressionDiagnostic[] = [];
  const upstreamById = new Map(upstream.layers.map(layer => [layer.uuid, layer]));
  const copiedById = new Map(copied.layers.map(layer => [layer.uuid, layer]));
  if (copiedById.size !== copied.layers.length) throw Error('差分画稿存在重复的原生图层 UUID');
  if (copied.canvas.some((value, i) => value !== upstream.canvas[i])) throw Error('差分画稿画布尺寸与上游不一致');
  const added = copied.layers.filter(layer => !upstreamById.has(layer.uuid));
  const assetIds = new Set(added.filter(layer => layer.nodeType === 'paintlayer').map(layer => layer.uuid));
  for (const id of reused) {
    if (upstreamById.get(id)?.nodeType !== 'paintlayer' || !copiedById.has(id)) {
      throw Error('复用的差分图层 UUID 无效：' + id);
    }
    assetIds.add(id);
  }
  if (assetIds.size) {
    const { textures } = await loadRigMaterials(taskRoot, posix.dirname(copiedDocument), {
      kraPath: copiedDocument, exporter,
    });
    for (const id of assetIds) {
      const layer = copiedById.get(id)!;
      const file = textures.get(layer.uuid);
      if (!file || !(await sharp(file).ensureAlpha().extractChannel('alpha').raw().toBuffer()).some(a => a > 0)) {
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
  if (!assetIds.size) {
    diagnostics.push({ severity: 'error', code: 'ARTWORK_EMPTY', message: '差分画稿没有新增任何图层，也未登记复用素材' });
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
      if (layer.nodeType === 'paintlayer' && layer.effectiveVisible) {
        neutralPreserved = false;
        diagnostics.push({ severity: 'error', code: 'ARTWORK_NEUTRAL_FRAME', message: `新增图层 ${layer.name} 在默认状态可见，会改变中性帧`, objectId: layer.uuid });
      }
    }
  }

  return {
    version: 1, stage: 'artwork', document: copiedDocument, canvas: [...copied.canvas] as [number, number],
    neutralPreserved,
    layers: { total: copied.layers.length, preserved: upstreamById.size, added: added.length },
    assetIds: [...assetIds],
    diagnostics,
  };
}
