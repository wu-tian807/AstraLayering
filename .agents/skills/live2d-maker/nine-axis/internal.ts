import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export async function readOptionalJson(path: string) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}
