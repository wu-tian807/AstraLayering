import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { svgSource } from '../xml.ts';
import { renderSvgAlpha, renderSvgCropAlpha, type Canvas } from '../tools/svg-render.ts';

import { editRegions } from '../tools/vector-regions.ts';
import { alignPartPngToCanvas, emptyMask, fitPartImage, pathMask, svgHeader, traceAlpha,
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

function partitionPaths(svg: string) {
  const { elements } = svgSource(svg);
  const paths: Record<Region, unknown[]> = { preserve: [], regenerate: [] };
  for (const { element } of elements) {
    const region = element.getAttribute('data-region');
    if (element.localName === 'path' && (region === 'preserve' || region === 'regenerate')) {
      paths[region].push({ d: element.getAttribute('d'), fillRule: element.getAttribute('fill-rule') ?? 'nonzero' });
    }
  }
  const marked = elements.some(({ element }) => element.getAttribute('data-part-partition') === '1');
  return { paths, marked };
}

export async function readPartition(path: string, canvas: Canvas, { legacyRegion, frame }: {
  legacyRegion?: Region; frame?: PartitionFrame;
} = {}): Promise<PartPartition> {
  const { paths, marked } = partitionPaths(await readFile(path, 'utf8'));
  const size = frame?.output ?? canvas;
  if (!paths.preserve.length && !paths.regenerate.length) {
    if (legacyRegion) {
      const masks = blankPartition(size);
      masks[legacyRegion] = frame ? await renderSvgCropAlpha(path, canvas, frame.crop, size) : await renderSvgAlpha(path, canvas);
      return masks;
    }
    if (marked) return blankPartition(size);
    throw new Error('该 SVG 缺少拆分区域标记。');
  }
  const [preserve, regenerate] = await Promise.all([
    pathMask(paths.preserve, canvas, frame), pathMask(paths.regenerate, canvas, frame),
  ]);
  return { preserve, regenerate };
}

export async function editPartition(id: string, canvas: Canvas, source: string | undefined,
  edits: Partial<Record<EditRegion | 'keep', unknown>>): Promise<string> {
  const { paths, marked } = source === undefined
    ? { paths: { preserve: [], regenerate: [] }, marked: true } : partitionPaths(source);
  if (!marked && !paths.preserve.length && !paths.regenerate.length) throw Error('该 SVG 缺少拆分区域标记。');
  const svg = partitionSvg(id, canvas, editRegions(paths, edits, canvas));
  // Check visible coverage without feeding pixels back into the geometry.
  const alpha = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  if (!alpha.some(value => value >= 128)) {
    throw Error(edits.keep !== undefined ? '裁取范围与部件无交集，请调整选区。' : '编辑结果没有任何形体，请保留当前部件的有效区域。');
  }
  return svg;
}
