import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const normalizeUuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();

export async function readOptionalJson(path: string) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export async function sameImagePixels(pathA: string, pathB: string): Promise<boolean> {
  const pixels = (path: string) => sharp(path).ensureAlpha().raw().toBuffer();
  const [a, b] = await Promise.all([pixels(pathA), pixels(pathB)]);
  return a.equals(b);
}
