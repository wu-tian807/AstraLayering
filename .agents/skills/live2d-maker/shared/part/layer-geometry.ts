import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { svgSource } from '../xml.ts';
import { regionAlpha, renderSvgAlpha, renderSvgCropAlpha, svgDocument, svgRegions, type Canvas } from '../tools/svg-render.ts';

import { canvasPath, editRegions } from '../tools/vector-regions.ts';
import { alignPartPngToCanvas, emptyMask, fitPartImage, svgHeader, traceAlpha,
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

export type Region = 'preserve' | 'regenerate';
type EditRegion = Region | 'erase';
export type PartPartition = Record<Region, Buffer>;
export const partitionColors = { preserve: '#5797d8', regenerate: '#e9a15a' };
function blankPartition(canvas: Canvas): PartPartition {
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
  const document = await svgDocument(path, canvas);
  const paths = svgRegions(document);
  const size = frame?.output ?? canvas;
  if (!paths.preserve.length && !paths.regenerate.length) {
    if (legacyRegion) {
      const masks = blankPartition(size);
      masks[legacyRegion] = frame ? await renderSvgCropAlpha(path, canvas, frame.crop, size) : await renderSvgAlpha(path, canvas);
      return masks;
    }
    if (paths.marked) return blankPartition(size);
    throw new Error('该 SVG 缺少拆分区域标记。');
  }
  const [preserve, regenerate] = await Promise.all([
    regionAlpha(document, paths, 'preserve', canvas, frame), regionAlpha(document, paths, 'regenerate', canvas, frame),
  ]);
  return { preserve, regenerate };
}

export async function editPartition(id: string, canvas: Canvas, source: string | undefined,
  edits: Partial<Record<EditRegion | 'keep', unknown>>): Promise<string> {
  const regions = source === undefined ? { preserve: [], regenerate: [], marked: true } : svgRegions(svgSource(source));
  if (!regions.marked && !regions.preserve.length && !regions.regenerate.length) throw Error('该 SVG 缺少拆分区域标记。');
  const paths = { preserve: regions.preserve.map(p => canvasPath(p.element)), regenerate: regions.regenerate.map(p => canvasPath(p.element)) };
  const svg = partitionSvg(id, canvas, editRegions(paths, edits, canvas));
  // Check visible coverage without feeding pixels back into the geometry.
  const alpha = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  if (!alpha.some(value => value >= 128)) {
    throw Error(edits.keep !== undefined ? '裁取范围与部件无交集，请调整选区。' : '编辑结果没有任何形体，请保留当前部件的有效区域。');
  }
  return svg;
}
