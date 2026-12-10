import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { svgSource } from '../xml.ts';
import { renderSvgAlpha, renderSvgCropAlpha, type Canvas } from '../tools/svg-render.ts';

export type Region = 'preserve' | 'regenerate';
type EditRegion = Region | 'erase';
export type PartPartition = Record<Region, Buffer>;
export type ImageAlignment = { x: number; y: number; scale: number };
export const partitionColors = { preserve: '#5797d8', regenerate: '#e9a15a' };
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
const empty = ({ width, height }: Canvas) => Buffer.alloc(width * height);
const header = ({ width, height }: Canvas) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;

export function blankPartition(canvas: Canvas): PartPartition {
  return { preserve: empty(canvas), regenerate: empty(canvas) };
}

// Trace the directed pixel edges, keeping the filled side on the right.
// Right turns at diagonal contacts keep separate islands separate. Both outer
// edges and hole edges become closed subpaths of a single even-odd path.
export function traceAlpha(mask: Buffer, { width, height }: Canvas, scale = 1, xOffset = 0, yOffset = 0): string {
  const stride = width + 1, edges = new Map<number, number>();
  const add = (index: number, direction: number) => edges.set(index, (edges.get(index) ?? 0) | (1 << direction));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = y * width + x;
    if (mask[offset] < 128) continue;
    const corner = y * stride + x;
    if (!y || mask[offset - width] < 128) add(corner, 0);
    if (x === width - 1 || mask[offset + 1] < 128) add(corner + 1, 1);
    if (y === height - 1 || mask[offset + width] < 128) add(corner + stride + 1, 2);
    if (!x || mask[offset - 1] < 128) add(corner + stride, 3);
  }
  if (edges.size > 250_000) throw new Error('候选边缘过于零碎，请减少选区细碎边缘，或改写提取说明后重新生成。');
  const position = (vertex: number) => {
    const x = vertex % stride, y = Math.floor(vertex / stride);
    return `${Number((x * scale + xOffset).toFixed(4))} ${Number((y * scale + yOffset).toFixed(4))}`;
  };
  const paths: string[] = [];
  while (edges.size) {
    const [start, first] = edges.entries().next().value!;
    let current = start, direction = directions.findIndex((_, index) => first & (1 << index));
    const points = [`M${position(start)}`];
    do {
      const remaining = edges.get(current)! & ~(1 << direction);
      if (remaining) edges.set(current, remaining);
      else edges.delete(current);
      const [dx, dy] = directions[direction];
      current += dx + dy * stride;
      if (current === start) break;
      const choices = edges.get(current) ?? 0;
      const next = [(direction + 1) % 4, direction, (direction + 3) % 4, (direction + 2) % 4]
        .find(value => choices & (1 << value));
      if (next === undefined) throw new Error('透明轮廓无法闭合。');
      if (next !== direction) points.push(`L${position(current)}`);
      direction = next;
    } while (true);
    paths.push(points.join('') + 'Z');
  }
  return paths.join('');
}

export function partitionSvg(id: string, canvas: Canvas, paths: Partial<Record<Region, string>>): string {
  const layers = (Object.keys(partitionColors) as Region[]).map(region => paths[region]
    ? `<path data-region="${region}" fill="${partitionColors[region]}" fill-rule="evenodd" d="${paths[region]}"/>`
    : '');
  return `${header(canvas)}<g id="part-geometry" data-group-path="${id}" data-part-partition="1">${layers.join('')}</g></svg>\n`;
}

export function fitPartImage(source: Canvas, canvas: Canvas): ImageAlignment {
  const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
  return { x: (canvas.width - source.width * scale) / 2, y: (canvas.height - source.height * scale) / 2, scale };
}

export async function alignPartPngToCanvas(image: Buffer, canvas: Canvas, { x, y, scale }: ImageAlignment): Promise<Buffer> {
  if (![x, y, scale].every(Number.isFinite) || scale <= 0) throw new Error('提取图配准无效。');
  const source = sharp(image);
  const { format, hasAlpha, autoOrient } = await source.metadata();
  if (format !== 'png' || !hasAlpha) throw new Error('提取图须为带透明通道的 PNG。');
  const { width: srcWidth, height: srcHeight } = autoOrient;
  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(srcWidth * scale - canvas.width) < 1 &&
      Math.abs(srcHeight * scale - canvas.height) < 1) return image;

  const canvasUnitsPerPixel = Math.max(1, scale);
  const width = Math.max(1, Math.round(canvas.width / canvasUnitsPerPixel));
  const height = Math.max(1, Math.round(canvas.height / canvasUnitsPerPixel));
  const left = Math.round(x * (width / canvas.width)), top = Math.round(y * (height / canvas.height));
  const resizeScale = Math.min(1, scale);
  const imageWidth = Math.max(1, Math.round(srcWidth * resizeScale));
  const imageHeight = Math.max(1, Math.round(srcHeight * resizeScale));
  const destLeft = Math.max(0, left), destTop = Math.max(0, top);
  const clipWidth = Math.min(width, left + imageWidth) - destLeft;
  const clipHeight = Math.min(height, top + imageHeight) - destTop;
  const frame = sharp({ create: { width, height, channels: 4, background: '#00000000' } });
  if (clipWidth <= 0 || clipHeight <= 0) return frame.png().toBuffer();

  let aligned = source.autoOrient();
  if (imageWidth !== srcWidth || imageHeight !== srcHeight) {
    aligned = aligned.resize(imageWidth, imageHeight, { fit: 'fill' });
  }
  if (clipWidth !== imageWidth || clipHeight !== imageHeight) {
    // Clip in aligned pixel coordinates, after the optional resize.
    aligned = sharp(await aligned.png().toBuffer()).extract({
      left: destLeft - left, top: destTop - top, width: clipWidth, height: clipHeight,
    });
  }
  return frame.composite([{ input: await aligned.png().toBuffer(), left: destLeft, top: destTop }]).png().toBuffer();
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

function alpha(svg: string) {
  return sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
}

type PartitionFrame = { crop: Canvas & { left: number; top: number }; output: Canvas };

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

export async function pathMask(value: unknown, canvas: Canvas, frame?: PartitionFrame): Promise<Buffer> {
  const paths = completionPaths(value);
  if (!paths.length) return empty(frame?.output ?? canvas);
  if (paths.some(({ d }) => !pathIsClosed(d))) {
    throw new Error('每段选区路径须以 Z 闭合。');
  }
  const viewport = frame ? `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.output.width}" height="${frame.output.height}" ` +
    `viewBox="${frame.crop.left} ${frame.crop.top} ${frame.crop.width} ${frame.crop.height}" preserveAspectRatio="none">` : header(canvas);
  return alpha(viewport + paths.map(({ d, fillRule }) =>
    `<path d="${d}" fill-rule="${fillRule ?? 'nonzero'}"/>`).join('') + '</svg>');
}

function pathIsClosed(d: string): boolean {
  return d.split(/(?=[Mm])/).every(part => !part.trim() || /[Zz]\s*$/.test(part));
}

type OpenSelection = { d: string; seed: number };
function selectionPaths(value: unknown, canvas: Canvas) {
  if (!Array.isArray(value) || value.length > 256) throw new Error('选区须为数组，最多 256 条。');
  const closed: unknown[] = [], open: OpenSelection[] = [];
  let length = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.d !== 'string') throw new Error('选区须提供 SVG 路径 d。');
    const { seed, ...path } = raw;
    const isClosed = pathIsClosed(path.d);
    if (!isClosed && seed === undefined) throw new Error('开放选区须给出闭合区域内的 seed。');
    if (isClosed && seed !== undefined) throw new Error('seed 用于开放选区。闭合路径直接填充。');
    const { d } = completionPaths([{ ...path, d: isClosed ? path.d : path.d + ' Z' }])[0];
    length += d.length;
    if (length > 1_000_000) throw new Error('选区路径数据过大。');
    if (seed === undefined) {
      closed.push(path);
    } else {
      if (!Array.isArray(seed) || seed.length !== 2 || !seed.every(Number.isSafeInteger) ||
          seed[0] < 0 || seed[0] >= canvas.width || seed[1] < 0 || seed[1] >= canvas.height) {
        throw new Error('seed 须为画布内的 [x,y] 整数像素坐标。');
      }
      open.push({ d: path.d, seed: seed[1] * canvas.width + seed[0] });
    }
  }
  return { closed, open };
}

// Flood within the cell bounded by the existing region edges and the drawn
// curves. A curve may continue past its intersections with another edge.
function markEnclosedArea(seed: number, areas: Buffer, strokes: Buffer, result: Buffer, { width }: Canvas, acrossRegions: boolean) {
  if (strokes[seed] >= 64) throw new Error('seed 须位于选区内部，避开新画的边线。');
  const filled = Buffer.alloc(areas.length);
  const queue = new Int32Array(areas.length);
  const boundary = (index: number) => acrossRegions ? Number((areas[index] & 3) !== 0) | (areas[index] & ~3) : areas[index];
  const area = boundary(seed);
  let size = 1, touchesStroke = false;
  queue[0] = seed;
  filled[seed] = 1;
  const visit = (index: number) => {
    if (boundary(index) !== area || filled[index]) return;
    if (strokes[index] >= 64) { touchesStroke = true; return; }
    filled[index] = 1;
    queue[size++] = index;
  };
  for (let head = 0; head < size; head++) {
    const index = queue[head], x = index % width;
    if (x === 0 || x === width - 1 || index < width || index >= areas.length - width) {
      throw new Error('开放选区未与轮廓闭合至 seed，请让曲线跨过交点，或把 seed 放到封闭侧。');
    }
    visit(index - 1); visit(index + 1); visit(index - width); visit(index + width);
  }
  if (!touchesStroke) throw new Error('seed 所在区域与新曲线不相邻，请确认曲线和选区内部坐标。');
  const markEdge = (index: number) => {
    if (boundary(index) === area && strokes[index] >= 64) result[index] = 255;
  };
  for (const index of queue.subarray(0, size)) {
    result[index] = 255;
    markEdge(index - 1); markEdge(index + 1); markEdge(index - width); markEdge(index + width);
  }
}

export async function editPartition(base: PartPartition, values: Partial<Record<EditRegion, unknown>>, canvas: Canvas): Promise<PartPartition> {
  const regions = ['preserve', 'regenerate', 'erase'] as const;
  const selections = regions.map(region => selectionPaths(values[region] === undefined ? [] : values[region], canvas));
  const masks = await Promise.all(selections.map(({ closed }) => pathMask(closed, canvas)));
  const open = selections.flatMap(selection => selection.open);
  if (open.length) {
    const strokes = await alpha(header(canvas) + open.map(({ d }) => `<path d="${d}" fill="none" stroke="#000"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`).join('') + '</svg>');
    const areas = empty(canvas);
    for (let i = 0; i < areas.length; i++) {
      areas[i] = Number(base.preserve[i] >= 128) | (Number(base.regenerate[i] >= 128) << 1) |
        (Number(masks[0][i] >= 128) << 2) | (Number(masks[1][i] >= 128) << 3) | (Number(masks[2][i] >= 128) << 4);
    }
    selections.forEach((selection, index) => {
      for (const { seed } of selection.open) markEnclosedArea(seed, areas, strokes, masks[index], canvas, regions[index] === 'erase');
    });
  }
  const [preserve, regenerate, erase] = masks;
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

export type CompletionPath = { d: string; fillRule?: 'nonzero' | 'evenodd' };
export function completionPaths(value: unknown): CompletionPath[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error('补全 paths 须为数组，最多 256 条');
  let size = 0;
  return value.map(raw => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !['d', 'fillRule'].includes(key)) ||
        typeof raw.d !== 'string' || !/^\s*[Mm]/.test(raw.d) || !/[Zz]\s*$/.test(raw.d) ||
        !/^[MmLlHhVvCcSsQqTtAaZz\d\s.,+eE-]+$/.test(raw.d) ||
        (raw.fillRule !== undefined && !['nonzero', 'evenodd'].includes(raw.fillRule))) {
      throw new Error('补全只接受封闭路径 d 与 fillRule，禁止 XML、样式和原形修改');
    }
    size += raw.d.length;
    if (size > 1_000_000) throw new Error('补全路径数据过大');
    return { d: raw.d, ...(raw.fillRule ? { fillRule: raw.fillRule } : {}) };
  });
}
