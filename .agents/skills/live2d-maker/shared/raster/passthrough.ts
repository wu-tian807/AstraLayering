import { copyFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Passthrough } from './workflow.ts';
import { copyAsPng } from '../png.ts';

// Copies upstream files into the step under their delivery names, then writes
// the report; each file is replaced atomically.
export function copyDelivery(output: string, reason: string, copies: readonly (readonly [source: string, name: string])[]): Passthrough {
  return { reason, async deliver() {
    for (const [source, name] of copies) await atomically(join(output, name), temporary => (/\.png$/i.test(name) ? copyAsPng : copyFile)(source, temporary));
  } };
}

async function atomically(path: string, write: (temporary: string) => Promise<void>) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await write(temporary); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
