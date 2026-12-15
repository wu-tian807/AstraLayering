import sharp from 'sharp';
import { openingLayers } from './preparation.ts';
import type { Bbox, KraLayerSnapshot } from '../shared/deformer/types.js';
import type { Rig } from '../shared/tools/rig-preview.ts';

export class ApertureMaterialError extends Error {}
type Sample = { x: number; upper: number; lower: number };
type Edge = { samples: Sample[]; at(x: number): Sample };
type Layer = KraLayerSnapshot & { bbox: Bbox };

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
const leaf = (name: string) => name.split('/').at(-1)!.trim().toLowerCase();
export const isHighlight = (name: string) => /^(highlight|高光)(?:[ _-]?\d+)?$/.test(leaf(name));
const layerNames = {
  ...openingLayers,
  lid: /^(upper[ _-]?eyelid|upper[ _-]?lash|上眼睑|上睫毛)$/,
  lowerLash: /^(lower[ _-]?eyelashes|lower[ _-]?lash|下睫毛)$/,
  innerEye: /^(iris|pupil|highlight|虹膜|瞳孔|高光)(?:[ _-]?\d+)?$/,
  upperLip: /^(upper[ _-]?lip|上唇)$/,
  lowerLip: /^(lower[ _-]?lip|下唇)$/, tongue: /^(tongue|舌头|舌)$/, upperTeeth: /^(upper[ _-]?teeth|上牙)$/,
  lowerTeeth: /^(lower[ _-]?teeth|下牙)$/,
};

function layerWithBounds(layer: KraLayerSnapshot): layer is Layer {
  return Boolean(layer.bbox && layer.bbox[2] > layer.bbox[0] && layer.bbox[3] > layer.bbox[1]);
}

function materials(rig: Rig, ids: ReadonlySet<string>) {
  const layers = rig.snapshot.layers.filter((layer): layer is Layer =>
    layerWithBounds(layer) && layer.nodeType === 'paintlayer' && ids.has(layer.uuid) && rig.textures.has(layer.uuid));
  const all = (role: keyof typeof layerNames) => layers.filter(layer => layerNames[role].test(leaf(layer.name)));
  const one = (role: keyof typeof layerNames) => {
    const matches = all(role);
    if (matches.length > 1) throw new ApertureMaterialError(`有多个 ${role} 候选，请核对图层语义后手动制作。`);
    return matches[0];
  };
  return { all, one };
}

/** Inspect original pixels in native canvas coordinates. Gaps in sparse artwork use the nearest sampled column. */
export async function alphaEdge(rig: Rig, layer: Layer, limit = layer.bbox): Promise<Edge> {
  const [left, top, right, bottom] = layer.bbox;
  const [minX, minY, maxX, maxY] = limit;
  const { data, info } = await sharp(rig.textures.get(layer.uuid)!).ensureAlpha().extractChannel('alpha')
    .raw().toBuffer({ resolveWithObject: true });
  const samples: Sample[] = [];
  for (let x = Math.max(left, Math.floor(minX)); x < Math.min(right, maxX); x++) {
    let upper = Infinity, lower = -Infinity;
    for (let y = Math.max(top, Math.floor(minY)); y < Math.min(bottom, maxY); y++) {
      if (data[(y - top) * info.width + x - left] < 128) continue;
      upper = Math.min(upper, y + 0.5);
      lower = y + 0.5;
    }
    if (Number.isFinite(upper)) samples.push({ x: x + 0.5, upper, lower });
  }
  if (samples.length < 3) throw new ApertureMaterialError(`${layer.name} 没有可用的连续轮廓。请核对 KRA 图层与蒙版。`);
  return { samples, at(x) {
    let lo = 0, hi = samples.length - 1;
    while (hi - lo > 1) {
      const span = (lo + hi) >> 1;
      if (samples[span].x < x) lo = span;
      else hi = span;
    }
    const start = samples[lo], end = samples[hi];
    const t = Math.max(0, Math.min(1, (x - start.x) / (end.x - start.x)));
    return { x, upper: lerp(start.upper, end.upper, t), lower: lerp(start.lower, end.lower, t) };
  } };
}

export async function eyeAperture(rig: Rig, ids: ReadonlySet<string>) {
  const { one, all } = materials(rig, ids);
  const sclera = one('sclera'), lid = one('lid');
  if (!sclera || !lid) return undefined;
  return { sclera, lid, lowerLash: one('lowerLash'), inner: all('innerEye'), edge: await alphaEdge(rig, sclera) };
}

export async function mouthAperture(rig: Rig, ids: ReadonlySet<string>) {
  const { one } = materials(rig, ids);
  const interior = one('interior'), upperLip = one('upperLip'), lowerLip = one('lowerLip');
  if (!interior || !upperLip || !lowerLip) return undefined;
  const masks = rig.snapshot.layers.filter((layer): layer is Layer => layerWithBounds(layer)
    && layer.nodeType === 'transparencymask' && layer.parentUuid === interior.parentUuid && layer.visible && rig.textures.has(layer.uuid));
  if (masks.length !== 1) return undefined;
  const mask = masks[0];
  return { interior, upperLip, lowerLip, mask, edge: await alphaEdge(rig, mask, interior.bbox),
    upperTeeth: one('upperTeeth'), lowerTeeth: one('lowerTeeth'), tongue: one('tongue') };
}
