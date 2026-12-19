import sharp from 'sharp';
import { partFiles } from './step-paths.js';

export type Box = { x: number; y: number; size: number };
const { parts } = partFiles('part-layering');
export const headOutlines = { face: parts + '/face.svg', hair: parts + '/hair.svg', accessories: parts + '/head_accessories.svg' };
export type HeadOutlines = Partial<Record<keyof typeof headOutlines, Uint8Array>>;
const margin = 0.06;

export async function alphaBounds(image: Uint8Array, width: number, height: number, threshold = 128) {
  const { data, info } = await sharp(image).resize(width, height, { fit: 'fill' }).ensureAlpha()
    .extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[y * info.width + x] < threshold) continue;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return x1 < 0 ? undefined : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

// Centre the portrait on the face. Hair determines the top, never the width
// or bottom. Head accessories must fit on both sides of the face axis.
export async function portraitCrop(parts: HeadOutlines, width: number, height: number, belowChin: number) {
  if (!parts.face) return;
  const [face, hair, accessories] = await Promise.all([parts.face, parts.hair, parts.accessories]
    .map(bytes => bytes && alphaBounds(bytes, width, height)));
  if (!face) return;
  const top = Math.min(face.y0, hair?.y0 ?? height, accessories?.y0 ?? height);
  const left = Math.min(face.x0, accessories?.x0 ?? width), right = Math.max(face.x1, accessories?.x1 ?? 0);
  const bottom = Math.min(height, face.y1 + belowChin * (face.y1 - face.y0)), axis = (face.x0 + face.x1) / 2;
  const size = Math.ceil(Math.max(bottom - top, 2 * Math.max(axis - left, right - axis)) / (1 - 2 * margin));
  return { box: { x: Math.round(axis - size / 2), y: Math.round(top - size * margin), size }, axis };
}
