import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkflowEnvironment } from '../shared/harness/environment.ts';
import { nineAxisAngleRounds } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { missingDeliveries } from '../shared/step-deliveries.ts';
import { stepNeedsRecovery } from '../shared/step-paths.js';
import { requireVideoApi } from '../shared/video.ts';

// A receipt without a nonempty MP4 still needs the service to finish the download.
export async function savedVideoBytes(path: string): Promise<number> {
  const file = await stat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return file?.isFile() ? file.size : 0;
}

export async function preflightTurnVideo(task: string, environment: WorkflowEnvironment, retry?: 'step' | 'task') {
  const root = join(task, 'nine-axis'), directory = join(task, 'videos');
  const { status } = await readStep(join(root, 'step01_video'));
  // Targeted retry clears this step. Task retry only clears recovery candidates.
  const missing = retry === 'task' && status === 'completed'
    ? await missingDeliveries(root, 'nine-axis', 'step01_video') : [];
  const reset = retry === 'step' || retry === 'task' && stepNeedsRecovery({ status, missing }, 'retry');
  if (!reset) {
    if (status === 'completed') return;
    const sizes = await Promise.all(nineAxisAngleRounds.map(view => savedVideoBytes(join(directory, view + '.mp4'))));
    if (sizes.every(size => size > 0)) return;
  }
  requireVideoApi(environment);
}
