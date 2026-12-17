import { createHash } from 'node:crypto';
import { mkdir, readFile, rename } from 'node:fs/promises';
import { partFiles } from '../step-paths.js';
import { basename, dirname, join } from 'node:path';
import { svgSource } from '../xml.ts';

export const svgHash = (bytes: Buffer | string): string => createHash('sha256')
  .update(bytes.toString().replace(/\r\n/g, '\n')).digest('hex');
export function partPath(directory: string, key: keyof ReturnType<typeof partFiles>) {
  const section = basename(directory);
  const root = section === 'part-layering' || section === 'clothing-part-layering' ? dirname(directory) : directory;
  return join(root, partFiles(section)[key]);
}
export const artifactPath = (directory: string, id: string, kind: 'completion' | 'image'): string =>
  join(partPath(directory, 'parts'), `${id}.${kind === 'image' ? 'png' : 'svg'}`);

export async function readOptional(path: string): Promise<Buffer | undefined> {
  try { return await readFile(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
}
export async function readJson(path: string): Promise<any | undefined> {
  const bytes = await readOptional(path);
  return bytes === undefined ? undefined : JSON.parse(bytes.toString());
}
export async function readSvg(path: string): Promise<Buffer | undefined> {
  const bytes = await readOptional(path);
  if (bytes) try {
    if (svgSource(bytes.toString()).root.selfClosing) throw new Error('缺少 SVG 正文');
  }
  catch (error) { throw new Error(`Invalid SVG output: ${path}`, { cause: error }); }
  return bytes;
}
export async function publishSvg(draft: string, output: string): Promise<void> {
  if (!draft.endsWith('.draft.svg') || output.endsWith('.draft.svg') || !output.endsWith('.svg')) {
    throw new Error('正式 SVG 必须从 .draft.svg 发布');
  }
  const bytes = await readSvg(draft);
  if (!bytes) throw new Error(`SVG 草稿未生成：${draft}`);
  await mkdir(dirname(output), { recursive: true });
  await rename(draft, output);
}
