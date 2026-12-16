import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { facialRigSteps } from '../.agents/skills/live2d-maker/shared/facial-rig.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';

/** 五官步骤的交付文件；用于判断步骤是否已有产物。 */
const stepFiles: Record<string, readonly string[]> = {
  step01_artwork: ['character-facial.kra', 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  'step02_clean-overlays': ['character-facial.kra', 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  step03_mouth: ['deformers.json', 'parameters.json', 'validation.json'],
  step04_brows: ['deformers.json', 'parameters.json', 'validation.json'],
  'step05_eye-detail': ['character-facial.kra', 'deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json', 'notes.md'],
  step06_eyes: ['deformers.json', 'parameters.json', 'validation.json'],
  'step07_eye-physics': ['deformers.json', 'parameters.json', 'physics.json', 'notes.md'],
  'step08_facial-vtube': ['deformers.json', 'parameters.json', 'vtube.json', 'notes.md'],
  step09_expressions: ['deformers.json', 'parameters.json', 'expressions.json', 'notes.md'],
  'step91_legacy-preparation': ['deformers.json', 'parameters.json', 'source.json', 'facial_parts_manifest.json'],
  'step92_legacy-eyes': ['deformers.json', 'parameters.json', 'validation.json'],
  'step94_legacy-smile': ['deformers.json', 'parameters.json', 'validation.json'],
  'step95_legacy-verify': ['deformers.json', 'parameters.json', 'validation.json'],
};

/**
 * 只读观察 facial-rig 产物，供工作台独立卡片显示。
 * 该 section 不参与总调度，因此 steps 保持为空，避免产生继续/恢复动作。
 */
export async function facialRigProgress(directory: string, files: Set<string>, errors: string[]) {
  const states: Record<string, Status> = {};
  const messages: Record<string, string> = {};
  const products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const reports: Record<string, ReportPreview> = {};

  for (const id of facialRigSteps) {
    const prefix = `facial-rig/${id}`;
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

    const validation = `${prefix}/validation.json`;
    if (files.has(validation)) {
      try {
        const doc = JSON.parse(await readFile(await safePath(directory, validation), 'utf8'));
        const warnings = (Array.isArray(doc?.diagnostics) ? doc.diagnostics : [])
          .filter((item: { severity?: string }) => item?.severity === 'warning')
          .map((item: { message?: string }) => String(item.message ?? '')).filter(Boolean);
        if (warnings.length) messages[id] = warnings.join('\n');
      } catch (error) {
        if (!(error instanceof SyntaxError)) errors.push(validation + ': ' + String(error));
      }
    }

    const source = `${prefix}/source.json`;
    if (!files.has(source)) continue;
    try {
      const doc = JSON.parse(await readFile(await safePath(directory, source), 'utf8'));
      const document = typeof doc?.document === 'string' ? doc.document : undefined;
      if (!document || !files.has(document)) continue;
      const info = await lstat(await safePath(directory, document));
      previews[id] = { path: document, savedAt: info.mtime.toISOString() };
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        errors.push(source + ': ' + String(error));
      }
    }
  }

  const status: Status = aggregateStatus(facialRigSteps.map(id => states[id]));
  return {
    id: 'facial-rig',
    status,
    states,
    messages,
    products,
    // 独立 section 不向总调度暴露恢复动作。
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
