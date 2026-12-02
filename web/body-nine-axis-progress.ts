import { lstat, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { bodyNineAxisSteps } from '../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { bodyStepDeliveries } from '../.agents/skills/live2d-maker/body-nine-axis/run.ts';
import { bodyModelDocument } from '../.agents/skills/live2d-maker/body-nine-axis/kra-materials.ts';
import { toTaskPathReal } from '../.agents/skills/live2d-maker/shared/task-paths.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';
import { isStudioPath } from './studio-project.ts';

// Read-only observation for body-nine-axis artifacts. The section is rendered in
// the workbench after head nine-axis, while remaining decoupled from orchestrator
// scheduling until its interactive authoring steps are ready.
export async function bodyNineAxisProgress(directory: string, files: Set<string>, errors: string[]) {
  const root = join(directory, 'body-nine-axis');
  const states: Record<string, Status> = {};
  const messages: Record<string, string> = {};
  const products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const reports: Record<string, ReportPreview> = {};

  for (const id of bodyNineAxisSteps) {
    const prefix = `body-nine-axis/${id}`;
    let status: Awaited<ReturnType<typeof readStep>>['status'] = 'absent';
    try { status = (await readStep(await safePath(directory, prefix))).status; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(prefix + ': ' + String(error)); }

    const deliveries = await bodyStepDeliveries(root, id);
    const hasProducts = deliveries.some(path => files.has('body-nine-axis/' + relative(root, path).replaceAll('\\', '/')))
      || [...files].some(path => path.startsWith(prefix + '/') && !path.includes('/agents/'));
    products[id] = status === 'running' && hasProducts;
    states[id] = status === 'completed' ? 'done' : executionStatus(status);

    for (const name of ['notes.md', 'report.md']) {
      const path = prefix + '/' + name;
      if (files.has(path)) {
        reports[id] = await reportPreview(directory, path, await readFile(await safePath(directory, path), 'utf8'), files);
      }
    }

    const model = prefix + '/deformers.json';
    if (files.has(model)) {
      try {
        const path = await safePath(directory, model);
        const doc = JSON.parse(await readFile(path, 'utf8'));
        const document = bodyModelDocument(directory, doc);
        const source = document && await toTaskPathReal(directory, document);
        if (source && isStudioPath(source) && files.has(source) && source.endsWith('.kra')) {
          previews[id] = { path: source, savedAt: (await lstat(await safePath(directory, source))).mtime.toISOString() };
        }
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
          errors.push(model + ': ' + String(error));
        }
      }
    }
  }

  const status: Status = aggregateStatus(bodyNineAxisSteps.map(id => states[id]));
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
