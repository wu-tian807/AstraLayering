import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { svgSource } from '../xml.ts';
import { renderSvgAlpha, renderSvgCropAlpha, type Canvas } from '../tools/svg-render.ts';

import { emptyMask, fitPartImage, pathMask, selectionMasks, svgHeader, traceAlpha,
  type ImageAlignment, type PartitionFrame } from '../tools/alpha-trace.ts';
export { alignPartPngToCanvas, completionPaths, fitPartImage, pathMask, traceAlpha } from '../tools/alpha-trace.ts';
export type { CompletionPath, ImageAlignment } from '../tools/alpha-trace.ts';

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

export async function tracePartImage(image: string | Buffer, id: string, canvas: Canvas, alignment?: ImageAlignment): Promise<string> {
  const source = sharp(image);
  if (!(await source.metadata()).hasAlpha) throw new Error('提取图需要实际的透明通道。');
  const { data, info } = await source.autoOrient().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  if (!data.some(value => value < 128)) throw new Error('提取图没有可用于描边的透明背景。');
  const { x, y, scale } = alignment ?? fitPartImage(info, canvas);
  if (!alignment && Math.abs((info.width / info.height) / (canvas.width / canvas.height) - 1) > 0.02) {
    throw new Error('提取图和任务画布的比例不同，请提供核对过的 x、y、scale。');
  }
  const traced = traceAlpha(data, info, scale, x, y);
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
  for (let i = 0; i < base.preserve.length; i++) {
    if (erase[i] >= 128) {
      base.preserve[i] = base.regenerate[i] = 0;
    } else if (regenerate[i] >= 128) {
      base.preserve[i] = 0; base.regenerate[i] = 255;
    } else if (preserve[i] >= 128) {
      base.preserve[i] = 255; base.regenerate[i] = 0;
    }
  }
  return base;
}

export function tracePartition(id: string, canvas: Canvas, masks: PartPartition): string {
  // At a shared anti-aliased edge the regeneration region owns the threshold tie.
  for (let i = 0; i < masks.regenerate.length; i++) {
    if (masks.regenerate[i] >= 128) masks.preserve[i] = 0;
  }
  return partitionSvg(id, canvas, { preserve: traceAlpha(masks.preserve, canvas), regenerate: traceAlpha(masks.regenerate, canvas) });
}
