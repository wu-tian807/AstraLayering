import sharp from 'sharp';
import type { Canvas } from './svg-render.ts';

export type ImageAlignment = { x: number; y: number; scale: number };
const directions = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
export const emptyMask = ({ width, height }: Canvas) => Buffer.alloc(width * height);
export const svgHeader = ({ width, height }: Canvas) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;

// Trace the directed pixel edges, keeping the filled side on the right.
// Right turns at diagonal contacts keep separate islands separate. Both outer
// edges and hole edges become closed subpaths of a single even-odd path.
export function traceAlpha(mask: Buffer, { width, height }: Canvas, scale: number | [number, number] = 1, xOffset = 0, yOffset = 0): string {
  const [scaleX, scaleY] = typeof scale === 'number' ? [scale, scale] : scale;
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
    return `${Number((x * scaleX + xOffset).toFixed(4))} ${Number((y * scaleY + yOffset).toFixed(4))}`;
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

export function fitPartImage(source: Canvas, canvas: Canvas): ImageAlignment {
  const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
  return { x: (canvas.width - source.width * scale) / 2, y: (canvas.height - source.height * scale) / 2, scale };
}

export async function alignPartPngToCanvas(image: Buffer, canvas: Canvas, { x, y, scale }: ImageAlignment,
  { fullResolution = false }: { fullResolution?: boolean } = {}): Promise<Buffer> {
  if (![x, y, scale].every(Number.isFinite) || scale <= 0) throw new Error('提取图配准无效。');
  const source = sharp(image);
  const { format, hasAlpha, autoOrient } = await source.metadata();
  if (format !== 'png' || !hasAlpha) throw new Error('提取图须为带透明通道的 PNG。');
  const { width: srcWidth, height: srcHeight } = autoOrient;
  if (fullResolution && x === 0 && y === 0 && scale === 1 && srcWidth === canvas.width && srcHeight === canvas.height) return image;
  if (!fullResolution && Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(srcWidth * scale - canvas.width) < 1 &&
      Math.abs(srcHeight * scale - canvas.height) < 1) return image;

  const canvasUnitsPerPixel = fullResolution ? 1 : Math.max(1, scale);
  const width = Math.max(1, Math.round(canvas.width / canvasUnitsPerPixel));
  const height = Math.max(1, Math.round(canvas.height / canvasUnitsPerPixel));
  const left = Math.round(x * (width / canvas.width)), top = Math.round(y * (height / canvas.height));
  const resizeScale = fullResolution ? scale : Math.min(1, scale);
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

function alpha(svg: string) {
  return sharp(Buffer.from(svg)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
}

export type PartitionFrame = { crop: Canvas & { left: number; top: number }; output: Canvas };

export async function pathMask(value: unknown, canvas: Canvas, frame?: PartitionFrame): Promise<Buffer> {
  const paths = completionPaths(value);
  if (!paths.length) return emptyMask(frame?.output ?? canvas);
  if (paths.some(({ d }) => !pathIsClosed(d))) {
    throw new Error('每段选区路径须以 Z 闭合。');
  }
  const viewport = frame ? `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.output.width}" height="${frame.output.height}" ` +
    `viewBox="${frame.crop.left} ${frame.crop.top} ${frame.crop.width} ${frame.crop.height}" preserveAspectRatio="none">` : svgHeader(canvas);
  return alpha(viewport + paths.map(({ d, fillRule }) =>
    `<path d="${d}" fill-rule="${fillRule ?? 'nonzero'}"/>`).join('') + '</svg>');
}

function pathIsClosed(d: string): boolean {
  return d.split(/(?=[Mm])/).every(part => !part.trim() || /[Zz]\s*$/.test(part));
}

type OpenSelection = { d: string; seed: number };
export function selectionPaths(value: unknown, canvas: Canvas) {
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
export function markEnclosedArea(seed: number, strokes: Buffer, result: Buffer, { width }: Canvas, boundary: (index: number) => number) {
  if (strokes[seed] >= 64) throw new Error('seed 须位于选区内部，避开新画的边线。');
  const filled = Buffer.alloc(result.length);
  const queue = new Int32Array(result.length);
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
    if (x === 0 || x === width - 1 || index < width || index >= result.length - width) {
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

// Both authoring modes use the same path rasterization and flood fill.
// The caller supplies the region boundaries that a cut is allowed to follow.
export async function selectionMasks(values: unknown[], canvas: Canvas,
  boundaries: (masks: Buffer[]) => (index: number, selection: number) => number): Promise<Buffer[]> {
  const selections = values.map(value => selectionPaths(value === undefined ? [] : value, canvas));
  const masks = await Promise.all(selections.map(({ closed }) => pathMask(closed, canvas)));
  const open = selections.flatMap(selection => selection.open);
  if (open.length) {
    const strokes = await alpha(svgHeader(canvas) + open.map(({ d }) => `<path d="${d}" fill="none" stroke="#000"
      stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`).join('') + '</svg>');
    const boundary = boundaries(masks);
    selections.forEach((selection, index) => {
      for (const { seed } of selection.open) markEnclosedArea(seed, strokes, masks[index], canvas, i => boundary(i, index));
    });
  }
  return masks;
}

export async function editBinaryMask(base: Buffer, edits: { add?: unknown; erase?: unknown }, canvas: Canvas): Promise<Buffer> {
  if (base.length !== canvas.width * canvas.height) throw Error('Mask size does not match the canvas');
  const result = Buffer.from(base);
  for (let i = 0; i < result.length; i++) result[i] = result[i] >= 128 ? 255 : 0;
  for (const [value, fill] of [[edits.add, 255], [edits.erase, 0]] as const) {
    if (value === undefined) continue;
    const [mask] = await selectionMasks([value], canvas, ([closed]) => {
      const areas = result.map((alpha, i) => Number(alpha >= 128) | (Number(closed[i] >= 128) << 1));
      return i => areas[i];
    });
    for (let i = 0; i < mask.length; i++) if (mask[i] >= 128) result[i] = fill;
  }
  return result;
}

type Point = [number, number];

export function closedPathPoints(d: string): Point[][] {
  return Array.from(d.matchAll(/M([^Z]+)Z/g), ([, path]) => path.split('L').map(point => point.trim().split(/[\s,]+/).map(Number) as Point));
}

function segmentDistance([x, y]: Point, [ax, ay]: Point, [bx, by]: Point) {
  const dx = bx - ax, dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
  return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
}

export function simplifyClosedPath(d: string, tolerancePx = 0): string {
  if (!(tolerancePx > 0)) return d;
  return closedPathPoints(d).map(points => {
    const ring = [...points, points[0]];
    const keep = new Set([0]), stack = [[0, points.length]];
    while (stack.length) {
      const [start, end] = stack.pop()!;
      let furthest = -1, distance = tolerancePx ** 2;
      for (let i = start + 1; i < end; i++) {
        const candidate = segmentDistance(ring[i], ring[start], ring[end]);
        if (candidate > distance) { distance = candidate; furthest = i; }
      }
      if (furthest !== -1) {
        keep.add(furthest);
        stack.push([start, furthest], [furthest, end]);
      }
    }
    const simplified = keep.size >= 3 ? points.filter((_, i) => keep.has(i)) : points;
    return simplified.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join('') + 'Z';
  }).join('');
}
