import { localPlan } from './evaluate.js';
import { paintHierarchy } from './paint.js';
import type { StepSnapshot } from './types.js';

export const supportedPaint = new Set(['paintlayer', 'shapelayer', 'filelayer', 'clonelayer', 'generatorlayer']);

// A hidden anchor, explicit mask or animated replacement still occupies a tile.
// Walk in KRA paint order so equal-size tiles have the same tie-breaker.
export function rigPaintSources(snapshot: StepSnapshot, tracks = localPlan(snapshot.parameters, snapshot.forms).tracks) {
  const { siblings, groups } = paintHierarchy(snapshot.layers);
  const anchors = new Set(Array.from(groups.values(), g => g.anchor?.uuid));
  const maskSources = new Set(Object.values(snapshot.deformers.layerOverrides ?? {}).flatMap(o => o.clip?.by ?? []));
  const visibilityNodes = new Set<string>();
  for (const [id, rows] of tracks) if (rows.some(t => t.channels.has('visible'))) visibilityNodes.add(id);
  const roles = new Map<string, 'paint' | 'mask' | 'groupMask'>();
  function visit(parent: string | null) {
    const masks = parent && groups.get(parent)?.masks;
    let hasPaint = false;
    for (const layer of siblings.get(parent) ?? []) {
      const id = layer.uuid;
      if (layer.nodeType === 'grouplayer') {
        if (layer.visible && visit(id)) hasPaint = true;
      } else if (supportedPaint.has(layer.nodeType)) {
        if (layer.visible || visibilityNodes.has(id)) roles.set(id, 'paint');
        else if (anchors.has(id) || maskSources.has(id)) roles.set(id, 'mask');
        else continue;
        hasPaint = true;
      } else if (masks && masks.includes(layer)) roles.set(id, 'groupMask');
    }
    if (!hasPaint && masks) for (const mask of masks) roles.delete(mask.uuid);
    return hasPaint;
  }
  visit(null);
  return { siblings, groups, roles, maskSources, visibilityNodes };
}

// The material border belongs to the image. The gutter belongs to its atlas
// slot and isolates it from adjacent tiles. Standalone images have no gutter.
export const paintBorder = 4;
export const atlasGutter = 4;
const limit = 4096;
const powerOfTwo = (value: number) => 2 ** Math.ceil(Math.log2(Math.max(1, value)));

export function layoutAtlas<T extends { width: number; height: number }>(assets: readonly T[]) {
  type Page = {
    rows: { y: number; height: number; nextX: number }[];
    placed: { asset: T; x: number; y: number }[];
    width: number;
    height: number;
  };
  const pages: Page[] = [], standalone: T[] = [];
  for (const asset of [...assets].sort((a, b) => b.height - a.height || b.width - a.width)) {
    const w = asset.width + atlasGutter * 2, h = asset.height + atlasGutter * 2;
    if (w > limit || h > limit) {
      standalone.push(asset);
      continue;
    }
    let page = pages.find(item => item.rows.some(row => row.height >= h && row.nextX + w <= limit) || item.height + h <= limit);
    if (!page) { page = { rows: [], placed: [], width: 0, height: 0 }; pages.push(page); }
    let row = page.rows.find(candidate => candidate.height >= h && candidate.nextX + w <= limit);
    if (!row) { row = { y: page.height, height: h, nextX: 0 }; page.rows.push(row); page.height += h; }
    page.placed.push({ asset, x: row.nextX, y: row.y });
    row.nextX += w;
    page.width = Math.max(page.width, row.nextX);
  }
  for (const page of pages) {
    page.width = powerOfTwo(page.width);
    page.height = powerOfTwo(page.height);
  }
  return { pages, standalone };
}

export type PreviewTile = { x: number; y: number; width: number; height: number };

// Keep individual textures in the preview. The first four mip levels use
// 2/4/8/16 pixel blocks, so only the origin within a 16px block matters.
export function previewTextureLayout(snapshot: StepSnapshot, textures: ReadonlyMap<string, unknown>) {
  const { roles } = rigPaintSources(snapshot);
  const layers = new Map(snapshot.layers.map(l => [l.uuid, l]));
  type Asset = { id: string; left: number; top: number; width: number; height: number };
  const assets: Asset[] = [];
  for (const [id, role] of roles) {
    const layer = layers.get(id)!;
    if (!textures.has(id) || !layer.bbox || layer.maskBounds === null) continue;
    const area = role === 'groupMask' ? layer.maskBounds : layer.bbox;
    if (!area) continue;
    const [x, y, right, bottom] = area;
    assets.push({ id, left: x - layer.bbox[0], top: y - layer.bbox[1],
      width: right - x + 2 * paintBorder, height: bottom - y + 2 * paintBorder });
  }
  const { pages, standalone } = layoutAtlas(assets);
  const layout: Record<string, PreviewTile> = {};
  const block = 16;
  const align = (size: number) => Math.ceil(size / block) * block;
  function tile(asset: Asset, dx: number, dy: number, width: number, height: number) {
    if (snapshot.deformers.layerOverrides?.[asset.id]?.textureRepeat) return;
    layout[asset.id] = { x: dx + paintBorder - asset.left, y: dy + paintBorder - asset.top, width, height };
  }
  for (const asset of standalone) tile(asset, 0, 0, asset.width, asset.height);
  for (const { placed } of pages) for (const { asset, x, y } of placed) {
    const w = asset.width + 2 * atlasGutter, h = asset.height + 2 * atlasGutter;
    tile(asset, x % block + atlasGutter, y % block + atlasGutter,
      align(w + x % block), align(h + y % block));
  }
  return layout;
}
