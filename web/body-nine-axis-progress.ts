import { lstat, readFile } from 'node:fs/promises';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { nativeBodyFiles } from '../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { bodyModels } from '../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';
import { isStudioPath } from './studio-project.ts';

// Read-only observation for body-nine-axis artifacts. The section is rendered in
// the workbench after head nine-axis, independently of the orchestrator.
export async function bodyNineAxisProgress(directory: string, files: Set<string>, errors: string[], active = false) {
  const states: Record<string, Status> = {};
  const messages: Record<string, string> = {};
  const products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const reports: Record<string, ReportPreview> = {};
  const foldedFiles = new Map<string, string | null>();
  for (const path of files) {
    const key = path.toLowerCase();
    foldedFiles.set(key, foldedFiles.has(key) ? null : path);
  }
  const listedFile = (path: string) => files.has(path) ? path : foldedFiles.get(path.toLowerCase());

  for (const id of bodyModels.ids) {
    const { path: prefix, artwork } = bodyModels.stage(id);
    let status: Awaited<ReturnType<typeof readStep>>['status'] = 'absent';
    try {
      status = (await readStep(await safePath(directory, prefix))).status;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(prefix + ': ' + String(error)); }

    const required = nativeBodyFiles[id];
    const hasProducts = required.some(path => listedFile(prefix + '/' + path))
      || [...foldedFiles.keys()].some(path => path.startsWith(prefix.toLowerCase() + '/') && !path.includes('/agents/'));
    products[id] = status === 'running' && hasProducts;
    states[id] = executionStatus(status, { active });

    for (const name of ['notes.md', 'report.md']) {
      const path = listedFile(prefix + '/' + name);
      if (path) {
        reports[id] = await reportPreview(directory, path, await readFile(await safePath(directory, path), 'utf8'), files);
      }
    }

    const model = listedFile(prefix + '/deformers.json');
    if (model && artwork) {
      try {
        const kra = listedFile(artwork);
        if (kra && isStudioPath(kra.toLowerCase()) && kra.toLowerCase().endsWith('.kra')) {
          previews[id] = { path: kra, savedAt: (await lstat(await safePath(directory, kra))).mtime.toISOString() };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          errors.push(model + ': ' + String(error));
        }
      }
    }
  }

  const status: Status = aggregateStatus(bodyModels.ids.map(id => states[id]));
  return {
    id: 'body-nine-axis',
    status,
    states,
    messages,
    products,
    // Keep steps empty so orchestrator continue/resume/retry actions ignore this section.
    steps: [] as { id: string; status: string; session: boolean; threadId?: string }[],
    groups: [],
    previews,
    feedback: {} as Record<string, string>,
    reports,
    threadId: null as string | null,
    summary: undefined as string | undefined,
    skipped: undefined as boolean | undefined,
    orchestrator: false,
  };
}
