import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { svgSource } from '../xml.ts';
import { renderSvgAlpha, renderSvgCropAlpha, type Canvas } from '../tools/svg-render.ts';

import { alignPartPngToCanvas, emptyMask, fitPartImage, pathMask, selectionMasks, svgHeader, traceAlpha,
  type ImageAlignment, type PartitionFrame } from '../tools/alpha-trace.ts';
import { traceSmoothAlpha } from '../tools/bezier-trace.ts';
export { alignPartPngToCanvas, completionPaths, fitPartImage, pathMask, traceAlpha } from '../tools/alpha-trace.ts';
export type { CompletionPath, ImageAlignment } from '../tools/alpha-trace.ts';

export type EdgeFit = 'tight' | 'normal' | 'loose';
export const edgeFitLevels: Record<EdgeFit, number> = {
  tight: 112,
  normal: 96,
  loose: 72,
};

const smoothCanvasMinSide = 512;
const tracedBezierErrorPx = 0.55;
const partitionBezierErrorPx = 0.5;

function trapPreserveUnderRegenerate(preserve: Buffer, regenerate: Buffer, { width, height }: Canvas): Buffer {
  // Continuously dilate preserve 1px strictly underneath regenerate without binarizing the seam,
  // preventing anti-aliased seam cracks while keeping diagonal preserve/regenerate borders smooth.
  const trapped = Buffer.from(preserve);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const r = regenerate[i];
      if (r === 0) continue;
      let maxNeighbor = preserve[i];
      if (x > 0 && preserve[i - 1] > maxNeighbor) maxNeighbor = preserve[i - 1];
      if (x + 1 < width && preserve[i + 1] > maxNeighbor) maxNeighbor = preserve[i + 1];
      if (y > 0 && preserve[i - width] > maxNeighbor) maxNeighbor = preserve[i - width];
      if (y + 1 < height && preserve[i + width] > maxNeighbor) maxNeighbor = preserve[i + width];
      const cap = Math.min(255, preserve[i] + r);
      if (maxNeighbor > cap) maxNeighbor = cap;
      if (maxNeighbor > trapped[i]) trapped[i] = maxNeighbor;
    }
  }
  return trapped;
}

export type Region = 'preserve' | 'regenerate';
type EditRegion = Region | 'erase';
export type PartPartition = Record<Region, Buffer>;
export const partitionColors = { preserve: '#5797d8', regenerate: '#e9a15a' };
export function blankPartition(canvas: Canvas): PartPartition {
  return { preserve: emptyMask(canvas), regenerate: emptyMask(canvas) };
}

export function partitionSvg(id: string, canvas: Canvas, paths: Partial<Record<Region, string>>): string {
  const layers = (Object.keys(partitionColors) as Region[]).map(region => paths[region]
    ? `<path data-region="${region}" fill="${partitionColors[region]}" fill-rule="evenodd" d="${paths[region]}"/>`
    : '');
  return `${svgHeader(canvas)}<g id="part-geometry" data-group-path="${id}" data-part-partition="1">${layers.join('')}</g></svg>\n`;
}

export async function tracePartImage(image: string | Buffer, id: string, canvas: Canvas,
  alignment?: ImageAlignment, edgeFit: EdgeFit = 'tight'): Promise<string> {
  const bytes = typeof image === 'string' ? await readFile(image) : image;
  const source = sharp(bytes);
  const metadata = await source.metadata();
  if (!metadata.hasAlpha) throw new Error('提取图需要实际的透明通道。');
  const { data, info } = await source.autoOrient().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  if (!data.some(value => value < 128)) throw new Error('提取图没有可用于描边的透明背景。');
  const registration = alignment ?? fitPartImage(info, canvas);
  if (!alignment && Math.abs((info.width / info.height) / (canvas.width / canvas.height) - 1) > 0.02) {
    throw new Error('提取图和任务画布的比例不同，请提供核对过的 x、y、scale。');
  }
  const pngBytes = metadata.format === 'png' ? bytes : await sharp(bytes).png().toBuffer();
  const aligned = await alignPartPngToCanvas(pngBytes, canvas, registration, { fullResolution: true });
  const { data: fullAlpha, info: fullInfo } = await sharp(aligned).extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  const smooth = Math.max(canvas.width, canvas.height) >= smoothCanvasMinSide;
  const traced = smooth
    ? traceSmoothAlpha(fullAlpha, fullInfo, { level: edgeFitLevels[edgeFit], errorPx: tracedBezierErrorPx, smoothPasses: 1 })
    : traceAlpha(fullAlpha, fullInfo);
  if (!traced) throw new Error('提取图没有可用的前景轮廓。');
  return partitionSvg(id, canvas, { preserve: traced });
}

export async function readPartition(path: string, canvas: Canvas, { legacyRegion, frame }: {
  legacyRegion?: Region; frame?: PartitionFrame;
} = {}): Promise<PartPartition> {
  const { elements } = svgSource(await readFile(path, 'utf8'));
  const paths: Record<Region, unknown[]> = { preserve: [], regenerate: [] };
  for (const { element } of elements) {
    const region = element.getAttribute('data-region');
    if (element.localName === 'path' && (region === 'preserve' || region === 'regenerate')) {
      paths[region].push({ d: element.getAttribute('d'), fillRule: element.getAttribute('fill-rule') ?? 'nonzero' });
    }
  }
  const size = frame?.output ?? canvas;
  if (!paths.preserve.length && !paths.regenerate.length) {
    if (legacyRegion) {
      const masks = blankPartition(size);
      masks[legacyRegion] = frame ? await renderSvgCropAlpha(path, canvas, frame.crop, size) : await renderSvgAlpha(path, canvas);
      return masks;
    }
    if (elements.some(({ element }) => element.getAttribute('data-part-partition') === '1')) return blankPartition(size);
    throw new Error('该 SVG 缺少拆分区域标记。');
  }
  const [preserve, regenerate] = await Promise.all([
    pathMask(paths.preserve, canvas, frame), pathMask(paths.regenerate, canvas, frame),
  ]);
  return { preserve, regenerate };
}

export async function editPartition(base: PartPartition, values: Partial<Record<EditRegion, unknown>>, canvas: Canvas): Promise<PartPartition> {
  const [preserve, regenerate, erase] = await selectionMasks([values.preserve, values.regenerate, values.erase], canvas, masks => {
    const areas = emptyMask(canvas);
    for (let i = 0; i < areas.length; i++) {
      areas[i] = Number(base.preserve[i] >= 128) | (Number(base.regenerate[i] >= 128) << 1) |
        (Number(masks[0][i] >= 128) << 2) | (Number(masks[1][i] >= 128) << 3) | (Number(masks[2][i] >= 128) << 4);
    }
    return (i, selection) => selection === 2 ? Number((areas[i] & 3) !== 0) | (areas[i] & ~3) : areas[i];
  });
  const smooth = Math.max(canvas.width, canvas.height) >= smoothCanvasMinSide;
  for (let i = 0; i < base.preserve.length; i++) {
    if (!smooth) {
      if (erase[i] >= 128) {
        base.preserve[i] = base.regenerate[i] = 0;
      } else if (regenerate[i] >= 128) {
        base.preserve[i] = 0; base.regenerate[i] = 255;
      } else if (preserve[i] >= 128) {
        base.preserve[i] = 255; base.regenerate[i] = 0;
      }
      continue;
    }
    let p = base.preserve[i], r = base.regenerate[i];
    if (preserve[i] > 0) {
      p = Math.max(p, preserve[i]);
      r = Math.min(r, 255 - preserve[i]);
    }
    if (regenerate[i] > 0) {
      r = Math.max(r, regenerate[i]);
      p = Math.min(p, 255 - regenerate[i]);
    }
    if (erase[i] > 0) {
      const keep = 255 - erase[i];
      p = Math.min(p, keep);
      r = Math.min(r, keep);
    }
    base.preserve[i] = p;
    base.regenerate[i] = r;
  }
  return base;
}

export function tracePartition(id: string, canvas: Canvas, masks: PartPartition): string {
  const longest = Math.max(canvas.width, canvas.height);
  if (longest < smoothCanvasMinSide) {
    // At a shared anti-aliased edge the regeneration region owns the threshold tie.
    for (let i = 0; i < masks.regenerate.length; i++) {
      if (masks.regenerate[i] >= 128) masks.preserve[i] = 0;
    }
    return partitionSvg(id, canvas, { preserve: traceAlpha(masks.preserve, canvas), regenerate: traceAlpha(masks.regenerate, canvas) });
  }
  // Keep 4K canvases at exact midpoint (128) to avoid cumulative inward erosion across multi-round edits;
  // use conservative thresholds only on <=2560 canvases where checkParentBounds supersamples 2x/4x.
  const level = longest <= 1536 ? 164 : longest <= 2560 ? 148 : 128;
  const trappedPreserve = trapPreserveUnderRegenerate(masks.preserve, masks.regenerate, canvas);
  return partitionSvg(id, canvas, {
    preserve: traceSmoothAlpha(trappedPreserve, canvas, { level, errorPx: partitionBezierErrorPx, smoothPasses: 1 }),
    regenerate: traceSmoothAlpha(masks.regenerate, canvas, { level, errorPx: partitionBezierErrorPx, smoothPasses: 1 }),
  });
}
