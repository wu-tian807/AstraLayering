import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { editXmlAttributes, svgSource, updateSvgRoot } from '../xml.ts';

export type Canvas = { width: number; height: number };
type SvgCrop = Canvas & { left: number; top: number };
type SvgInput = string | Buffer;
export const alphaThreshold = 128;

const outsideAttribute = 'data-out-of-parent';
export function submittedSvg(draft: string, outOfParent: boolean) {
  return Buffer.from(updateSvgRoot(draft, { [outsideAttribute]: outOfParent ? 'true' : null }));
}

export async function svgDocument(input: SvgInput, canvas: Canvas) {
  const bytes = typeof input === 'string' ? await readFile(input) : input;
  const path = typeof input === 'string' ? input : 'SVG';
  const text = bytes.toString('utf8');
  const parsed = svgSource(text), root = parsed.root;
  const viewBox = root.element.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (!root || !viewBox || viewBox.length !== 4 ||
      viewBox.some((value, i) => value !== [0, 0, canvas.width, canvas.height][i])) {
    throw new Error(`SVG 必须沿用画布 viewBox="0 0 ${canvas.width} ${canvas.height}"：${path}`);
  }
  const metadata = await sharp(bytes).metadata();
  if (metadata.width !== canvas.width || metadata.height !== canvas.height) throw new Error(`SVG 画布尺寸不符：${path}`);
  return { bytes, text, root, elements: parsed.elements };
}

export async function renderSvgAlpha(path: SvgInput, canvas: Canvas, scale = 1): Promise<Buffer> {
  const document = await svgDocument(path, canvas);
  const width = canvas.width * scale, height = canvas.height * scale;
  const bytes = scale === 1 ? document.bytes : Buffer.from(updateSvgRoot(document.text, { width: String(width), height: String(height) }));
  return svgAlpha(bytes, { width, height }, path);
}

// A fractional zoom can round the two pixel dimensions differently. Map the
// crop to that exact viewport for both the visible image and region masks.
export function cropSvg(text: string, crop: SvgCrop, output: Canvas) {
  return Buffer.from(updateSvgRoot(text, {
    width: String(output.width), height: String(output.height),
    viewBox: [crop.left, crop.top, crop.width, crop.height].join(' '), preserveAspectRatio: 'none',
  }));
}

export async function renderSvgCropAlpha(path: string, canvas: Canvas, crop: SvgCrop, output: Canvas): Promise<Buffer> {
  const document = await svgDocument(path, canvas);
  return svgAlpha(cropSvg(document.text, crop, output), output, path);
}

export function svgRegions({ elements }: Pick<ReturnType<typeof svgSource>, 'elements'>) {
  const paths = elements.filter(({ element }) => element.localName === 'path' && element.hasAttribute('data-region'));
  return {
    marked: elements.some(({ element }) => element.getAttribute('data-part-partition') === '1'),
    preserve: paths.filter(({ element }) => element.getAttribute('data-region') === 'preserve'),
    regenerate: paths.filter(({ element }) => element.getAttribute('data-region') === 'regenerate'),
  };
}

// Keep the original viewport, ancestor transforms, clipping and inherited fills.
// Only omit paths from the other region. Never trace the rendered pixels back.
export function regionAlpha(document: Awaited<ReturnType<typeof svgDocument>>, regions: ReturnType<typeof svgRegions>,
  region: 'preserve' | 'regenerate', canvas: Canvas, frame?: { crop: SvgCrop; output: Canvas }) {
  const size = frame?.output ?? canvas;
  if (!regions[region].length) return Buffer.alloc(size.width * size.height);
  let source = document.text;
  for (const path of [...regions[region === 'preserve' ? 'regenerate' : 'preserve']].reverse()) {
    source = source.slice(0, path.start) + source.slice(path.end);
  }
  return svgAlpha(frame ? cropSvg(source, frame.crop, frame.output) : Buffer.from(source), size, region);
}

async function svgAlpha(bytes: Buffer, { width, height }: Canvas, path: SvgInput): Promise<Buffer> {
  const { data, info } = await sharp(bytes)
    .ensureAlpha().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height) throw new Error(`范围检查渲染尺寸不符：${typeof path === 'string' ? path : 'SVG'}`);
  return data;
}

async function renderBoundsCrop(path: SvgInput, canvas: Canvas, crop: SvgCrop, scale: number): Promise<Buffer> {
  const { text, root } = await svgDocument(path, canvas);
  // Give the original SVG its full viewport so percentages and internal viewBoxes keep their meaning.
  const source = editXmlAttributes(text, root, { x: null, y: null, width: String(canvas.width), height: String(canvas.height) });
  const prolog = source.slice(0, root.start), document = source.slice(root.start);
  const width = crop.width * scale, height = crop.height * scale;
  const viewBox = `${crop.left} ${crop.top} ${crop.width} ${crop.height}`;
  const svg = `${prolog}<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">${document}</svg>`;
  return svgAlpha(Buffer.from(svg), { width, height }, path);
}

function boundsCrop(mask: Buffer, canvas: Canvas): SvgCrop | undefined {
  let left = canvas.width, top = canvas.height, right = -1, bottom = -1;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const x = i % canvas.width, y = Math.floor(i / canvas.width);
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (right < left) return;
  const padding = 2;
  left = Math.max(0, left - padding); top = Math.max(0, top - padding);
  return { left, top, width: Math.min(canvas.width, right + 1 + padding) - left,
    height: Math.min(canvas.height, bottom + 1 + padding) - top };
}

// Compare alpha coverage on the same sample grid before applying the threshold.
export async function checkParentBounds(path: SvgInput, parent: string, canvas: Canvas, childMask?: Buffer) {
  const longest = Math.max(canvas.width, canvas.height);
  const scale = longest <= 1536 ? 4 : longest <= 2560 ? 2 : 1;
  const child = childMask ?? await renderSvgAlpha(path, canvas);
  let outsideSamples = 0, left = Infinity, top = Infinity, right = -1, bottom = -1;

  function compare(candidate: Buffer, allowed: Buffer, crop: SvgCrop) {
    const stride = crop.width * scale, originX = crop.left * scale, originY = crop.top * scale;
    for (let i = 0; i < candidate.length; i++) {
      if (candidate[i] - allowed[i] < alphaThreshold) continue;
      const x = originX + i % stride, y = originY + Math.floor(i / stride);
      outsideSamples++;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }

  if (scale === 1) {
    compare(child, await renderSvgAlpha(parent, canvas), { ...canvas, left: 0, top: 0 });
  } else {
    const crop = boundsCrop(child, canvas);
    if (crop) {
      // The 1536px / 2560px tier limits keep each sampled edge at or below 6144px.
      const [candidate, allowed] = await Promise.all([path, parent].map(file => renderBoundsCrop(file, canvas, crop, scale)));
      compare(candidate, allowed, crop);
    }
  }
  return { status: outsideSamples ? 'fail' : 'pass', parent, scale, alphaThreshold,
    outsideSamples, outsidePixels: outsideSamples / (scale * scale),
    outsideBox: outsideSamples ? [left / scale, top / scale, (right - left + 1) / scale, (bottom - top + 1) / scale] : null };
}

export async function validateSvgDocument(path: SvgInput, id: string, canvas: Canvas, parent?: string, allowEmpty = false) {
  const document = await svgDocument(path, canvas);
  if (document.elements.some(({ element }) => ['image', 'script', 'foreignObject'].includes(element.localName ?? ''))) throw new Error('组 SVG 必须是可编辑矢量，不嵌入位图或脚本');
  const bindings = document.elements.filter(({ element }) => element.hasAttribute('data-group-path'))
    .map(({ element }) => element.getAttribute('data-group-path'));
  if (!bindings.length || bindings.some(value => value !== id) ||
      !document.elements.some(({ element }) => element.localName === 'g' && element.hasAttribute('id') &&
        element.getAttribute('data-group-path') === id)) {
    throw new Error(`SVG 必须仅绑定当前组 data-group-path="${id}"，容器须有 id`);
  }
  const childMask = await svgAlpha(document.bytes, canvas, path);
  if (!allowEmpty && !childMask.some(value => value >= alphaThreshold)) throw new Error('组 SVG 没有可见填色区域');
  if (parent && document.root.element.getAttribute(outsideAttribute) !== 'true') {
    const bounds = await checkParentBounds(path, parent, canvas, childMask);
    if (bounds.status !== 'pass') throw new Error(`子组超出父轮廓：${JSON.stringify(bounds)}`);
  }
  return document;
}

export async function validateGroupSvg(path: string, id: string, canvas: Canvas, parent?: string, allowEmpty = false): Promise<Buffer> {
  return (await validateSvgDocument(path, id, canvas, parent, allowEmpty)).bytes;
}

