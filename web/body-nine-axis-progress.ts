import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { bodyNineAxisArtifacts, bodyNineAxisRounds, bodyNineAxisSteps, bodyStepFiles, isNativeBodyStep, nativeBodyFiles } from '../.agents/skills/live2d-maker/shared/body-nine-axis.ts';
import { bodyStages, firstBodyStage } from '../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { bodyRoundLabel, readBodyProgress, type BodyProgress } from '../.agents/skills/live2d-maker/body-nine-axis/body-progress.ts';
import { bodyPlanRunning } from '../.agents/skills/live2d-maker/body-nine-axis/plan-runner-lock.ts';
import { bodyModelDocument } from '../.agents/skills/live2d-maker/body-nine-axis/kra-materials.ts';
import { toTaskPathReal } from '../.agents/skills/live2d-maker/shared/task-paths.ts';
import { safePath } from './files.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { aggregateStatus, executionStatus } from './execution-state.js';
import { isStudioPath } from './studio-project.ts';

// Read-only observation for body-nine-axis artifacts. The section is rendered in
// the workbench after head nine-axis, independently of the orchestrator.
export async function bodyNineAxisProgress(directory: string, files: Set<string>, errors: string[], active = false) {
  const root = join(directory, 'body-nine-axis');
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

  const bodyFiles = [...files].filter(path => path.startsWith('body-nine-axis/step'));
  const native = !bodyFiles.length || bodyFiles.some(path => path.startsWith(firstBodyStage.path + '/'));
  const stages = bodyStages;
  const route = native ? stages.map(stage => stage.path.split('/')[1]) : bodyNineAxisSteps;
  for (const id of route) {
    const prefix = `body-nine-axis/${id}`;
    let status: Awaited<ReturnType<typeof readStep>>['status'] = 'absent';
    let stepActive = active;
    try {
      const step = await safePath(directory, prefix);
      status = (await readStep(step)).status;
      if (id === 'step03_body-plan') stepActive = status === 'running' && await bodyPlanRunning(step);
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(prefix + ': ' + String(error)); }

    const required = isNativeBodyStep(id) ? nativeBodyFiles[id] : bodyStepFiles[id as keyof typeof bodyStepFiles] ?? ['deformers.json'];
    const hasProducts = required.some(path => listedFile(prefix + '/' + path))
      || [...foldedFiles.keys()].some(path => path.startsWith(prefix.toLowerCase() + '/') && !path.includes('/agents/'));
    products[id] = status === 'running' && hasProducts;
    states[id] = executionStatus(status, { active: stepActive });

    for (const name of ['notes.md', 'report.md']) {
      const path = listedFile(prefix + '/' + name);
      if (path) {
        reports[id] = await reportPreview(directory, path, await readFile(await safePath(directory, path), 'utf8'), files);
      }
    }

    const upstreamModel = id === 'step02_body-y' ? bodyNineAxisArtifacts.preparationDeformers
      : id === 'step04_body-x' ? bodyNineAxisArtifacts.bodyYDeformers
      : id === 'step05_body-z' ? bodyNineAxisArtifacts.bodyXDeformers
      : id === 'step06_body-lean' ? bodyNineAxisArtifacts.bodyZDeformers : undefined;
    const model = listedFile(prefix + '/deformers.json') ?? (upstreamModel && status !== 'absent' ? listedFile(upstreamModel) : undefined);
    if (model) {
      try {
        const document = native ? stages.find(stage => stage.path === prefix)?.artwork
          : bodyModelDocument(directory, JSON.parse(await readFile(await safePath(directory, model), 'utf8')));
        const source = document && await toTaskPathReal(directory, document);
        const kra = source && listedFile(source);
        if (kra && isStudioPath(kra.toLowerCase()) && kra.toLowerCase().endsWith('.kra')) {
          previews[id] = { path: kra, savedAt: (await lstat(await safePath(directory, kra))).mtime.toISOString() };
        }
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
          errors.push(model + ': ' + String(error));
        }
      }
    }
  }

  const yStep = 'step02_body-y';
  let progress: BodyProgress | undefined;
  try { if (!native) progress = await readBodyProgress(join(root, yStep)); }
  catch (error) { errors.push('body-nine-axis/' + yStep + '/body-progress.json: ' + String(error)); }
  const order = progress?.rounds.map(round => round.id) ?? bodyNineAxisRounds;
  const next = progress?.next ?? order[0];
  const body = {
    next,
    rounds: order.map(id => ({ id, title: bodyRoundLabel(id), status: progress?.completed.includes(id) ? 'done'
      : id === next && ['running', 'interrupted', 'failed'].includes(states[yStep]) ? states[yStep] : 'pending' })),
  };
  const status: Status = aggregateStatus(route.map(id => states[id]));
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
    body,
    threadId: null as string | null,
    summary: undefined as string | undefined,
    skipped: undefined as boolean | undefined,
    orchestrator: false,
  };
}
