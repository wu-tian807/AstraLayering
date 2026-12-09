import { ensureStepKra, openKra, stepFilePath } from '../kra/document.ts';
import { rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { taskRootOf, toTaskPath } from '../task-paths.ts';
import { randomUUID } from 'node:crypto';
import type { Passthrough } from './workflow.ts';
import { copyAsPng } from '../png.ts';

// Resolve the upstream lazily: earlier steps may still be running when planned.
export function copyDelivery(output: string, reason: string, document: string, preview: string, previewName: string): Passthrough {
  return { reason, async deliver() {
    const root = taskRootOf(dirname(output));
    const upstream = await stepFilePath(dirname(document), basename(document));
    const kra = await ensureStepKra({ stepDir: output, upstreamKra: upstream, hasKritaTool: true });
    await atomically(join(output, previewName), async temporary => {
      if (kra.copied) await copyAsPng(preview, temporary);
      else await writeFile(temporary, (await openKra(kra.path).nativeSnapshot()).merged);
    });
    const lines = [reason, basename(kra.path) + ' ← ' + toTaskPath(root, kra.copied ? upstream : kra.path),
      previewName + ' ← ' + toTaskPath(root, kra.copied ? preview : kra.path)];
    await atomically(join(output, 'report.md'), temporary => writeFile(temporary, '# 直接沿用上游结果\n\n' + lines.join('\n') + '\n'));
  } };
}

async function atomically(path: string, write: (temporary: string) => Promise<void>) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { await write(temporary); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
