import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import type { RigLayerExporter } from '../deformer/materials.ts';
import type { Bbox } from '../deformer/types.js';

// A Krita-saved 24×20 document with one paint layer, a hole and a disconnected
// island. A single layer has exactly the same alpha as the saved merged PNG.
export const contourKra = new URL('./fixtures/contour.kra', import.meta.url);
export const contourBounds: Bbox = [3, 4, 24, 18];
export const contourComposite = async (source: string | URL) =>
  Buffer.from(unzipSync(await readFile(source))['mergedimage.png']);

export const exportContourLayer: RigLayerExporter = async (kra, cache, layers) => {
  const [layer] = layers;
  const [left, top, right, bottom] = contourBounds;
  const file = join(cache, layer.uuid + '.png');
  await sharp(await contourComposite(kra)).extract({ left, top, width: right - left, height: bottom - top }).png().toFile(file);
  return [{ uuid: layer.uuid, file, bbox: contourBounds }];
};
