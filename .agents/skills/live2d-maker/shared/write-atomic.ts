import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function writeAtomic(path: string, content: string | Buffer,
  { createParent = true, cleanupTemporary = true }: { createParent?: boolean; cleanupTemporary?: boolean } = {},
): Promise<void> {
  if (createParent) await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } finally {
    if (cleanupTemporary) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
