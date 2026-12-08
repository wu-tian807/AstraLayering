import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import lockfile from 'proper-lockfile';

export const bodyYWriteMarker = (directory: string) => join(directory, '.y-writing');
export const bodyXWriteMarker = (directory: string) => join(directory, '.x-writing');
export const bodyZWriteMarker = (directory: string) => join(directory, '.z-writing');
export const bodyLeanWriteMarker = (directory: string) => join(directory, '.lean-writing');

// The parametric solver and the editor both replace the cumulative model.
// Hold the same lock while checking the revision and publishing either write.
export async function withBodyModelWrite<T>(directory: string, write: () => Promise<T>): Promise<T> {
  const root = resolve(directory);
  await mkdir(root, { recursive: true });
  const release = await lockfile.lock(root, { lockfilePath: join(root, '.model-write.lock') }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw Error('身体模型正在保存，请重新读取最新 revision', { cause: error });
    throw error;
  });
  try { return await write(); }
  finally { await release(); }
}
