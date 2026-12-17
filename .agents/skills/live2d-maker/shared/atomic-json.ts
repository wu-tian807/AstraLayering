import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Readers and virus scanners can briefly hold the destination on Windows.
export async function atomicJson(file: string, value: unknown, replace = rename) {
  const temp = join(dirname(file), '.' + basename(file, '.json') + '-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    for (let attempt = 0; ; attempt++) {
      try { await replace(temp, file); return; }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') || attempt >= 4) throw error;
        await delay(20 * 2 ** attempt);
      }
    }
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
