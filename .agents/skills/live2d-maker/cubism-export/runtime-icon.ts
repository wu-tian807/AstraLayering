import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { kraContents } from '../shared/kra-catalog.ts';
import { alphaBounds, portraitCrop, type Box, type HeadOutlines } from '../shared/portrait.ts';
import type { Bbox, StepSnapshot } from '../shared/deformer/types.js';
import type { Bounds } from './mesh-trim.ts';
import type { Sources } from './sources.ts';

type Materials = ReadonlyMap<string, { path: string; bounds: Bounds }>;
const size = 512;

async function renderDefault(rig: StepSnapshot, materials: Materials, shadows: Sources['shadows'], box?: Box) {
  const { previewSize, renderRigFrames, selectedLayers } = await import('../shared/tools/rig-preview.ts');
  // These are the original Krita pixels, before mesh trimming or atlas padding.
  const textures = new Map<string, string>();
  const layers = rig.layers.map(layer => {
    const image = materials.get(layer.uuid);
    if (!image) return layer;
    const [x, y, w, h] = image.bounds;
    textures.set(layer.uuid, image.path);
    return { ...layer, bbox: [x, y, x + w, y + h] as Bbox };
  });
  const snapshot = { ...rig, layers };
  const crop: Bbox = box ? [box.x, box.y, box.x + box.size, box.y + box.size] : [0, 0, ...rig.canvas];
  const [frame] = await renderRigFrames({ snapshot, textures }, [{ params: {} }], selectedLayers(snapshot),
    crop, previewSize(crop, size * 2), new AbortController().signal, { shadows });
  return frame.png;
}

async function cropImage(image: Uint8Array, box?: Box) {
  const { width, height } = await sharp(image).metadata();
  if (!box) {
    // Imports without face outlines still have a visible silhouette. Ignore
    // empty canvas above the head and keep the upper half of tall subjects.
    const bounds = await alphaBounds(image, width, height, 1);
    if (!bounds) throw Error('模型图标没有可见像素');
    const { x0, x1, y0, y1 } = bounds;
    const span = Math.max(x1 - x0, (y1 - y0) / 2);
    const side = Math.ceil(span / 0.88);
    box = { x: Math.round((x0 + x1 - side) / 2), y: Math.round(y0 - side * 0.06), size: side };
  }
  const left = Math.max(0, box.x), top = Math.max(0, box.y);
  const right = Math.min(width, box.x + box.size), bottom = Math.min(height, box.y + box.size);
  if (right <= left || bottom <= top) throw Error('模型图标取景超出画布');
  return sharp(image).ensureAlpha().extract({ left, top, width: right - left, height: bottom - top })
    .extend({ left: left - box.x, top: top - box.y, right: box.x + box.size - right, bottom: box.y + box.size - bottom,
      background: '#00000000' }).png().toBuffer();
}

export async function runtimeIcon(sources: Pick<Sources, 'rig' | 'document' | 'width' | 'height' | 'shadows'> & {
  readOutlines(): Promise<HeadOutlines>;
}, materials: Materials) {
  try {
    const box = (await portraitCrop(await sources.readOutlines(), sources.width, sources.height, 1.5))?.box;
    const image = sources.rig ? await renderDefault(sources.rig, materials, sources.shadows, box)
      : kraContents(await readFile(sources.document)).merged;
    const square = sources.rig && box ? image : await cropImage(image, box);
    return await sharp(square).resize(size, size).png().toBuffer();
  } catch {
    // Only the portrait is optional. Never substitute artwork from another source.
    return undefined;
  }
}
