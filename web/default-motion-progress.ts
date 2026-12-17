import { readFile } from 'node:fs/promises';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { defaultMotionSteps } from '../.agents/skills/live2d-maker/shared/default-motion.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';

const stepFiles: Record<string, readonly string[]> = {
  step01_plan: ['source.json', 'plan.json', 'notes.md'],
  'step02_active-idle': ['source.json', 'deformers.json', 'parameters.json', 'physics.json', 'motions.json', 'notes.md'],
};

/**
 * 只读观察 default-motion（默认动画与有源物理）产物，供工作台独立卡片显示。
 */
export async function defaultMotionProgress(directory: string, files: Set<string>, errors: string[]) {
  const states: Record<string, Status> = {};
  const messages: Record<string, string> = {};
  const products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const reports: Record<string, ReportPreview> = {};

  for (const id of defaultMotionSteps) {
    const prefix = `default-motion/${id}`;
    let status: Awaited<ReturnType<typeof readStep>>['status'] = 'absent';
    try {
      status = (await readStep(await safePath(directory, prefix))).status;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(prefix + ': ' + String(error));
    }
    const hasProducts = (stepFiles[id] ?? []).some(file => files.has(`${prefix}/${file}`));
    products[id] = status === 'running' && hasProducts;
    states[id] = executionStatus(status, { active: status === 'running' });

    for (const name of ['notes.md', 'report.md']) {
      const path = `${prefix}/${name}`;
      if (!files.has(path)) continue;
      try {
        reports[id] = await reportPreview(directory, path, await readFile(await safePath(directory, path), 'utf8'), files);
      } catch (error) {
        errors.push(path + ': ' + String(error));
      }
    }
  }

  const status: Status = aggregateStatus(defaultMotionSteps.map(id => states[id]));
  return {
    id: 'default-motion',
    status,
    states,
    messages,
    products,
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
