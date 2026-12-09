import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileHash } from './input.ts';

// Studio polls large, read-only assets. Share pending reads as well as completed
// results, and only publish a result if its input revisions survived the read.
export function cacheFileRevisions<T>(read: (...paths: string[]) => Promise<T>, limit = 64) {
  const cache = new Map<string, Promise<T>>();
  async function key(paths: string[]) {
    return JSON.stringify(await Promise.all(paths.map(async path => {
      const { mtimeMs, ctimeMs, size } = await stat(path);
      return [path, mtimeMs, ctimeMs, size];
    })));
  }
  return async (...files: string[]) => {
    const paths = files.map(file => resolve(file));
    const revision = await key(paths);
    let pending = cache.get(revision);
    if (!pending) {
      pending = (async () => {
        const result = await read(...paths);
        if (await key(paths) !== revision) throw Error('读取期间素材版本已更新');
        return result;
      })();
    }
    cache.delete(revision);
    cache.set(revision, pending);
    if (cache.size > limit) cache.delete(cache.keys().next().value!);
    try { return await pending; }
    catch (error) {
      if (cache.get(revision) === pending) cache.delete(revision);
      throw error;
    }
  };
}

export const previewFileHash = cacheFileRevisions(fileHash);
