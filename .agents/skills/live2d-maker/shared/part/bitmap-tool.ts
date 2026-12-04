import { toolDefinition } from '../codex/tool-config.ts';
import { mkdir, realpath, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import type { FunctionTool } from '../codex/function-tools.ts';
import { fromTaskPath, taskRootOf, toAgentPath } from '../task-paths.ts';

export async function bitmapPreview(bytes: Buffer, selection: unknown, scale: number, signal: AbortSignal, format?: 'png') {
  const source = sharp(bytes, { limitInputPixels: 100_000_000 });
  const meta = await source.metadata().catch(error => { throw Error('无法读取图片尺寸或格式', { cause: error }); });
  if (format && meta.format !== format) throw Error('图片须为 PNG');
  const { width, height } = meta.autoOrient;
  const crop = selection === undefined ? [0, 0, width, height] : selection;
  if (!Array.isArray(crop) || crop.length !== 4 || crop.some(v => !Number.isSafeInteger(v) || v < 0) || !crop[2] || !crop[3]) {
    throw Error('crop 须为 [x,y,width,height] 整数选框，宽高大于零');
  }
  const [left, top, cropWidth, cropHeight] = crop as number[];
  if (left + cropWidth > width || top + cropHeight > height) throw Error('裁剪选框超出原图范围');
  const outputWidth = Math.max(1, Math.round(cropWidth * scale));
  const outputHeight = Math.max(1, Math.round(cropHeight * scale));
  if (outputWidth * outputHeight > 16_000_000) throw Error('预览过大，请缩小选框或 scale');
  signal.throwIfAborted();
  const normalized = await source.autoOrient().png().toBuffer()
    .catch(error => { throw Error('无法读取图片像素', { cause: error }); });
  const data = await sharp(normalized).extract({ left, top, width: cropWidth, height: cropHeight })
    .resize(outputWidth, outputHeight, { fit: 'fill', kernel: 'lanczos3' }).png().toBuffer();
  if (data.length > 10 * 1024 * 1024) throw Error('预览文件过大，请缩小选框或 scale');
  signal.throwIfAborted();
  return { source: { width, height }, crop, width: outputWidth, height: outputHeight, data };
}

export function createBitmapTool(directory: string, observationDirectory: string): FunctionTool {
  return {
    ...toolDefinition('view_bitmap'),
    async execute(value, signal, context) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('位图参数须为对象');
      const args = value as { path?: unknown; crop?: unknown; scale?: unknown };
      if (typeof args.path !== 'string' || !args.path.trim()) throw new Error('path 须为图片路径');
      const scale = args.scale ?? 1;
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 1 || scale > 8) throw new Error('scale 须为 1 至 8');
      const root = context?.root ?? taskRootOf(directory);
      const source = await realpath(fromTaskPath(root, args.path));
      const { data, ...preview } = await bitmapPreview(await readFile(source), args.crop ?? undefined, scale, signal);
      const destination = context ? join(context.workspace, 'bitmaps') : observationDirectory;
      await mkdir(destination, { recursive: true });
      const savedPath = join(destination, `${randomUUID()}.png`);
      await writeFile(savedPath, data);
      return { success: true, contentItems: [
        { type: 'inputText', text: JSON.stringify({ path: await toAgentPath(root, source), ...preview, scale,
          savedPath: await toAgentPath(root, savedPath) }) },
        { type: 'inputImage', imageUrl: `data:image/png;base64,${data.toString('base64')}` },
      ] };
    },
  };
}
