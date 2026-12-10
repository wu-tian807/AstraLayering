import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import sharp from 'sharp';
import { defaultKnowledgeDirectory } from '../knowledge.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import type { GeneratedImage } from './dispatcher.ts';

function inside(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path);
}

export async function validatedNativePng(path: string, transparent = false): Promise<Buffer> {
  const metadata = await stat(path);
  if (!metadata.isFile() || metadata.size > 64 * 1024 * 1024) throw new Error('原生生图交付须为不超过 64 MiB 的 PNG 文件。');
  const bytes = await readFile(path);
  const image = sharp(bytes, { limitInputPixels: 64 * 1024 * 1024 });
  const { format, hasAlpha } = await image.metadata();
  if (format !== 'png') throw new Error('原生生图交付须为 PNG，不接受仅改扩展名。');
  const { channels } = await image.stats();
  const alpha = hasAlpha ? channels.at(-1) : undefined;
  if (transparent && (!alpha || alpha.min === 255 || alpha.max === 0)) {
    throw new Error('透明部件 PNG 必须同时包含前景和实际透明像素。');
  }
  return bytes;
}

export async function agyImageDelivery(workspace: string, data: string, saved: (image: GeneratedImage) => Promise<void>) {
  const directory = join(workspace, 'agy-image-delivery', randomUUID());
  await mkdir(directory, { recursive: true });
  const roots = await Promise.all([directory, data].map(path => realpath(path)));
  const docs = join(defaultKnowledgeDirectory, 'shared/tools/deliver_agy_image');
  const [description, usage] = await Promise.all(['description.md', 'native-usage.md'].map(file =>
    readFile(join(docs, file), 'utf8')));
  const instructions = `${usage.trim()}\n请子代理把 PNG 保存到 ${directory} 并返回绝对路径。`;
  const started = Date.now();
  const imported = new Map<string, Promise<string>>();
  const tool: FunctionTool = {
    name: 'deliver_agy_image',
    description,
    inputSchema: { type: 'object', additionalProperties: false, required: ['path'], properties: {
      path: { type: 'string', description: 'image-generator 返回的本轮 PNG 绝对路径' },
    } },
    async execute(raw, signal) {
      signal.throwIfAborted();
      const args = raw as { path?: unknown } | undefined;
      if (!args || typeof args.path !== 'string' || !isAbsolute(args.path) || Object.keys(args).length !== 1) {
        throw new Error('须提供本轮图片的绝对路径。');
      }
      const path = await realpath(args.path);
      if (!roots.some(root => inside(root, path))) throw new Error('路径不在本轮生图交付目录或隔离会话内。');
      const { mtimeMs } = await stat(path);
      if (mtimeMs < started - 1000) throw new Error('须使用本轮新生成的 PNG，不能提交以前的图片。');
      const key = path + ':' + mtimeMs;
      let delivery = imported.get(key);
      if (!delivery) {
        delivery = (async () => {
          const bytes = await validatedNativePng(path);
          signal.throwIfAborted();
          const savedPath = join(directory, randomUUID() + '.png');
          await writeFile(savedPath, bytes, { flag: 'wx', mode: 0o600 });
          await saved({ savedPath });
          return savedPath;
        })();
        imported.set(key, delivery);
      }
      try { return textResult({ savedPath: await delivery }); }
      catch (error) { if (imported.get(key) === delivery) imported.delete(key); throw error; }
    },
  };
  return { directory, tool, instructions };
}
