import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { expressionsSteps } from '../.agents/skills/live2d-maker/shared/expressions.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';

/** 表情差分步骤的交付文件；用于判断步骤是否已有产物。 */
const stepFiles: Record<string, readonly string[]> = {
  step01_preparation: ['deformers.json', 'parameters.json', 'source.json', 'expressions_parts_manifest.json'],
  step02_artwork: ['deformers.json', 'parameters.json', 'character.kra', 'artwork.json', 'expressions_parts_manifest.json'],
  step03_binding: ['deformers.json', 'parameters.json', 'validation.json'],
  step04_verify: ['deformers.json', 'parameters.json', 'validation.json', 'expressions-overview.svg', 'expressions-overview.png'],
};

/**
 * 只读观察 expressions 产物，供工作台独立卡片显示。
 * 该 section 不参与总调度，steps 保持为空，避免产生继续/恢复动作。
 * @param directory 任务目录
 * @param files 任务内可读文件集合
 * @param errors 收集读取错误
 */
export async function expressionsProgress(directory: string, files: Set<string>, errors: string[]) {
  const states: Record<string, Status> = {};
  const messages: Record<string, string> = {};
  const products: Record<string, boolean> = {};
  const previews: Record<string, { path: string; savedAt: string }> = {};
  const reports: Record<string, ReportPreview> = {};

  for (const id of expressionsSteps) {
    const prefix = `expressions/${id}`;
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
          .filter((item: { severity?: string }) => item?.severity === 'warning' || item?.severity === 'error')
          .map((item: { message?: string }) => String(item.message ?? '')).filter(Boolean);
        if (warnings.length) messages[id] = warnings.join('\n');
      } catch (error) {
        if (!(error instanceof SyntaxError)) errors.push(validation + ': ' + String(error));
      }
    }

    const overview = files.has(`${prefix}/expressions-overview.png`) ? `${prefix}/expressions-overview.png` : `${prefix}/expressions-overview.svg`;
    if (files.has(overview)) {
      try {
        const info = await lstat(await safePath(directory, overview));
        previews[id] = { path: overview, savedAt: info.mtime.toISOString() };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(overview + ': ' + String(error));
      }
    }
  }

  const status: Status = aggregateStatus(expressionsSteps.map(id => states[id]));
  return {
    id: 'expressions',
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
