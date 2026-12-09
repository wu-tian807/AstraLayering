import { access, lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveLatestKra, stepFilePath, STEP_KRA_NAME } from '../shared/kra/document.ts';
import { upstreamKraDirs } from '../shared/kra/workflow.ts';
import { readStep } from '../shared/step-chain.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import type { HeadNineAxis } from '../shared/nine-axis-model.js';

export const editableKra = (directory: string) => stepFilePath(directory, STEP_KRA_NAME);
export const exists = (file: string, { probe = 'access', ignoreErrors = false }: { probe?: 'access' | 'stat'; ignoreErrors?: boolean } = {}) =>
  (probe === 'stat' ? stat(file) : access(file)).then(() => true, error => {
    if (ignoreErrors || error.code === 'ENOENT') return false;
    throw error;
  });

/** Sources follow the author model's saved KRA reference. */
export function modelDocument(root: string, doc: HeadNineAxis): string | undefined {
  return doc.source?.document ? fromTaskPath(root, doc.source.document) : undefined;
}

export async function upstreamArtwork(root: string, step: string, model: HeadNineAxis) {
  const bound = modelDocument(root, model);
  if (bound) {
    let info;
    try { info = await lstat(bound); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('上游模型绑定的 KRA 不存在：' + bound);
      throw error;
    }
    if (info.isSymbolicLink() || !info.isFile()) throw Error('上游模型绑定的 KRA 不是普通文件：' + bound);
    return bound;
  }
  const dirs = upstreamKraDirs('nine-axis', step);
  const eligible = await Promise.all(dirs.map(async dir =>
    !dir.startsWith('shadow/') || (await readStep(join(root, dir))).status === 'completed' ? dir : null));
  const latest = await resolveLatestKra(root, eligible.filter(dir => dir !== null));
  return latest?.path;
}

export function withDocument(doc: HeadNineAxis, root: string, document: string): HeadNineAxis {
  const source = doc.source, path = toTaskPath(root, document);
  if (source?.document === path) return doc;
  return { ...doc, source: { document: path,
    ...(source && source.document !== path ? { geometryDocument: source.geometryDocument ?? source.document }
      : source?.geometryDocument ? { geometryDocument: source.geometryDocument } : {}) } };
}

export async function modelVersion(root: string, doc: HeadNineAxis, version: string) {
  const document = modelDocument(root, doc);
  if (!document) return version;
  const info = await stat(document);
  return `${version}|${toTaskPath(root, document)}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
}
