import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { downloadBytes } from './download.ts';

export const model = 'digital-art-4x';
const modelUrl = 'https://raw.githubusercontent.com/upscayl/upscayl/4f39acfc6f88260d105920a64deff8431d5e1544/resources/models';
export const modelFiles = [
  { name: `${model}.param`, size: 30290, digest: '2b8fb6e0ae4d2d85704ca08c119a2f5ea40add4f2ecd512eb7f4cd44b6127ed4' },
  { name: `${model}.bin`, size: 8943500, digest: 'fe01c269cfd10cdef8e018ab66ebe750cf79c7af4d1f9c16c737e1295229bacc' },
];
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export type UpscaleOptions = { signal?: AbortSignal; progress?: (message: string) => void };

export function modelDirectory(executable: string) {
  return join(dirname(dirname(executable)), 'models');
}

export async function ensureModel(directory: string, { signal, progress, installedOnly }: UpscaleOptions & { installedOnly?: boolean } = {}) {
  if (!installedOnly) await mkdir(directory, { recursive: true });
  for (const { name, size, digest } of modelFiles) {
    const path = join(directory, name);
    const cached = await readFile(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (cached && sha256(cached) === digest) continue;
    if (installedOnly) throw new Error(`Upscayl 模型缺失或 SHA-256 不匹配：${name}`);
    progress?.(`下载 Upscayl Digital Art 模型（${name}）`);
    const timeout = AbortSignal.timeout(300_000);
    const bytes = await downloadBytes(`${modelUrl}/${name}`, { maxBytes: size,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (sha256(bytes) !== digest) throw new Error(`Upscayl 模型 ${name} 的 SHA-256 校验失败。`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes, { flag: 'wx' });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }
}
