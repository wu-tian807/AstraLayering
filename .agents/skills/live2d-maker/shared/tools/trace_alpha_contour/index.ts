import { isAbsolute } from 'node:path';
import sharp from 'sharp';
import { validatedNativePng } from '../../agents/agy-images.ts';
import { normalizeUuid } from '../../deformer/materials.ts';
import { fromTaskPath, toTaskPath } from '../../task-paths.ts';
import type { Bbox } from '../../deformer/types.js';
import { writeAtomic } from '../../write-atomic.ts';
import { alignPartPngToCanvas, fitPartImage, simplifyClosedPath, traceAlpha, type ImageAlignment } from '../alpha-trace.ts';
import { contourInput, contourMetadata, contourSvg, simplifyTolerance, withContourSvg, type ContourPaths } from '../contour-svg.ts';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';

type Args = {
  layerUuid?: string;
  image?: string;
  space?: 'canvas' | 'view';
  reference?: string;
  bounds?: Bbox;
  alignment?: ImageAlignment;
  simplifyPx?: number;
  outputSvg?: string;
};

export function createTraceAlphaContourTool(options: ContourPaths & { defaultCrop?: Bbox; rigContext?: RigToolContext;
  nativeImages?: ReadonlySet<string> }) {
  return rigTool<Args>('trace_alpha_contour', async (args, signal) => {
    const { layerUuid, image, reference, alignment, outputSvg, space = 'canvas' } = args;
    if ((layerUuid === undefined) === (image === undefined)) throw Error('Provide exactly one of layerUuid and image');
    if (space !== 'canvas' && space !== 'view') throw Error('Unknown contour space');
    if (layerUuid !== undefined && (!options.rigContext || typeof layerUuid !== 'string' || alignment !== undefined)) {
      throw Error('layerUuid requires a rig and uses the native layer alignment');
    }
    if (space === 'canvas' && args.bounds !== undefined) throw Error('bounds is a view-space crop');
    const tolerance = simplifyTolerance(args.simplifyPx);
    const rig = options.rigContext && (layerUuid !== undefined || (space === 'canvas' && !reference))
      ? await readRig(options.rigContext) : undefined;
    const uuid = layerUuid === undefined ? undefined : normalizeUuid(layerUuid);
    const layer = uuid && rig?.layers.find(entry => entry.uuid === uuid);
    const texture = uuid && rig?.textures.get(uuid);
    if (uuid !== undefined && (!texture || !layer || !layer.bbox)) throw Error(`No drawable texture for KRA layer ${uuid}`);
    let bytes: Buffer | undefined;
    if (image !== undefined) {
      if (options.nativeImages?.has(image)) {
        bytes = await validatedNativePng(image, true);
      } else {
        if (options.nativeImages && isAbsolute(toTaskPath(options.taskRoot, fromTaskPath(options.taskRoot, image)))) {
          throw Error('只允许使用任务目录内图片，或本轮原生生图正式返回的透明 PNG 路径');
        }
        bytes = await contourInput(options, image);
      }
    }
    const source = sharp(bytes ?? texture!);
    const metadata = await source.metadata();
    const natural = metadata.autoOrient;
    if (image !== undefined && (metadata.format !== 'png' || !metadata.hasAlpha)) throw Error('Image must be a transparent PNG');
    const refSize = reference === undefined ? undefined : (await sharp(await contourInput(options, reference)).metadata()).autoOrient;
    const fullSize = rig ? { width: rig.canvas[0], height: rig.canvas[1] } : refSize ?? natural;
    const crop = space === 'view' ? args.bounds ?? options.defaultCrop : undefined;
    if (crop && (!Array.isArray(crop) || crop.length !== 4)) throw Error('Invalid contour bounds');
    const [left, top, right, bottom] = crop ?? [0, 0, fullSize.width, fullSize.height];
    if (![left, top, right, bottom].every(Number.isSafeInteger) || right <= left || bottom <= top) throw Error('Invalid contour bounds');
    const canvas = (space === 'view' && refSize) || { width: right - left, height: bottom - top };
    if (canvas.width * canvas.height > 64_000_000) throw Error('Contour canvas is too large');
    let d: string;
    if (texture && layer && layer.bbox) {
      const [x, y, x1, y1] = layer.bbox;
      if (x1 - x !== natural.width || y1 - y !== natural.height) throw Error('Texture and native layer bounds differ');
      const x0 = Math.max(left, x), y0 = Math.max(top, y);
      const width = Math.min(right, x1) - x0, height = Math.min(bottom, y1) - y0;
      if (width <= 0 || height <= 0) throw Error('Layer is outside the contour bounds');
      const alpha = await source.extract({ left: x0 - x, top: y0 - y, width, height }).ensureAlpha().extractChannel('alpha').raw().toBuffer();
      const scaleX = canvas.width / (right - left), scaleY = canvas.height / (bottom - top);
      d = traceAlpha(alpha, { width, height }, [scaleX, scaleY], (x0 - left) * scaleX, (y0 - top) * scaleY);
    } else {
      const alpha = await source.autoOrient().extractChannel('alpha').raw().toBuffer();
      if (!alpha.some(value => value < 128)) throw Error('Image has no transparent background');
      const aligned = await alignPartPngToCanvas(bytes!, canvas, alignment ?? fitPartImage(natural, canvas), { fullResolution: true });
      const { data, info } = await sharp(aligned).autoOrient().extractChannel('alpha').raw().toBuffer({ resolveWithObject: true });
      d = simplifyClosedPath(traceAlpha(data, info), tolerance);
    }
    const result = contourMetadata(d);
    const path = outputSvg === undefined ? undefined : await withContourSvg(options, outputSvg, async file => {
      signal.throwIfAborted();
      await writeAtomic(file, contourSvg(canvas, d));
      return file;
    });
    return { ...result, ...(path && { path }), space, size: [canvas.width, canvas.height] };
  });
}
