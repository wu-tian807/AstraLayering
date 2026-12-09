import { artworkSections, kraStepDirs, primaryArtworkSections, rasterDefinitions, rasterWorkflowSteps as workflowDefinitions } from '../.agents/skills/live2d-maker/shared/kra/workflow.ts';
import { resolveLatestKra } from '../.agents/skills/live2d-maker/shared/kra/document.ts';
import { readSubjectChoice } from '../.agents/skills/live2d-maker/part-layering/subject.ts';
import { lstat, readFile } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { shadowStep } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import { clothingModeLocked, readClothingDecision } from '../.agents/skills/live2d-maker/shared/part/dressup.ts';
import { sectionIds } from '../.agents/skills/live2d-maker/shared/paths.ts';
import { listSteps } from '../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { currentSession } from '../.agents/skills/live2d-maker/shared/agents/step-session.ts';
import { observeRun, readRun, type TaskRun } from '../.agents/skills/live2d-maker/workflow/state.ts';
import { LayoutError } from '../.agents/skills/live2d-maker/workflow/layout.ts';
import { nextReviewTask } from '../.agents/skills/live2d-maker/shared/raster/review.ts';
import { agentRecord, inventory, jsonFile, safePath } from './files.ts';
import { partProgress, phases } from './part-progress.ts';
import { currentAgentCalls, throttled, type AgentCall } from './agent-progress.ts';
import { readTaskLog } from '../.agents/skills/live2d-maker/workflow/log.ts';
import { projectDisplayName } from './project-metadata.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import { canStopTask } from '../.agents/skills/live2d-maker/workflow/control.ts';
import { section as characterRaster } from '../.agents/skills/live2d-maker/raster-layering/run.ts';
import { section as clothingRaster } from '../.agents/skills/live2d-maker/clothing-raster-layering/run.ts';
import { section as assembly } from '../.agents/skills/live2d-maker/character-assembly/run.ts';
import { makeSection as shadowSection } from '../.agents/skills/live2d-maker/shadow/run.ts';
import type { KritaSection } from '../.agents/skills/live2d-maker/shared/raster/workflow.ts';
import { completeRun } from '../.agents/skills/live2d-maker/workflow/export.ts';
import { copiedInput, inputKras, isWorkflowKra, projectStepKra } from './kra-inputs.ts';
import { kritaRecordFile, kritaSlotsInUse, readKritaRecord } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { nineAxisProgress } from './nine-axis-progress.ts';
import { bodyNineAxisProgress } from './body-nine-axis-progress.ts';
import { executionStatus, aggregateStatus, type ExecutionStatus } from './execution-state.js';

export { phases } from './part-progress.ts';
export { rasterDefinitions };
export type Status = ExecutionStatus;
export const statusOf = (value?: string): Status => value === 'completed' ? 'done' : value === 'ready' ? 'pending' : ['running', 'failed', 'interrupted'].includes(value ?? '') ? value as Status : 'pending';
const flatten = (nodes: any[]): any[] => nodes.flatMap(node => [node, ...flatten(node.groups ?? [])]);
// A raster step uses the same output directory for draw, review and repair.
// Match the live call to the last phase started before its request was written.
async function rasterCallPhase(directory: string, path: string, call: AgentCall, errors: string[]) {
  try {
    const lines = (await readFile(await safePath(directory, path), 'utf8')).trim().split('\n').reverse();
    for (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (typeof entry.phase === 'string' && typeof entry.startedAt === 'string' && Date.parse(entry.startedAt) <= call.mtime) return entry.phase;
      } catch { /* The writer may still be appending the last line. */ }
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(path + ': ' + String(error)); }
}
function validateGroups(nodes: any[], depth = 0) {
  if (depth > 40 || !Array.isArray(nodes)) throw new Error('groups 层级无效');
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id || node.id.startsWith('/') || /[\\\0]/.test(node.id)
      || node.id.split('/').some((segment: string) => !segment || segment === '.' || segment === '..')) throw new Error('group id 无效');
    if (node.groups !== undefined) validateGroups(node.groups, depth + 1);
  }
}
export async function summary(directory: string, name: string) {
  const displayName = await projectDisplayName(directory, name);
  const run = await readRun(directory).catch(error => { if (error instanceof LayoutError) return error; throw error; });
  if (run instanceof LayoutError)
    return { name, displayName, status: 'layout', message: run.message, directory, run: undefined, runnerAlive: false, lockHeld: false };
  if (!run) return { name, displayName, status: 'untracked', directory, run: undefined, runnerAlive: false, lockHeld: false };
  return { name, displayName, directory, run, ...await observeRun(directory, run) };
}
export async function snapshot(directory: string, name: string, dir: string) {
  const errors: string[] = [];
  const record = await summary(directory, name).catch(error => {
    errors.push(String(error)); return { name, status: 'failed', directory, run: undefined as TaskRun | undefined, runnerAlive: false, lockHeld: false };
  });
  const fileVersions: Record<string, string> = {};
  const files = await inventory(directory, fileVersions), fileSet = new Set(files);
  const stepKras: Record<string, string> = {};
  for (const prefix of new Set(files.filter(isWorkflowKra).map(path => posix.dirname(path)))) {
    try {
      const path = await projectStepKra(directory, prefix);
      if (path) stepKras[prefix] = path;
    } catch (error) { errors.push(prefix + ': ' + String(error)); }
  }
  const optional = async (path: string) => jsonFile(directory, path).catch(error => { errors.push(String(error)); return undefined; });
  const exists = async (path: string) => {
    try { return (await lstat(await safePath(directory, path))).isFile(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(String(error)); return false; }
  };
  const clothingMode = record.run?.clothingMode ?? 'auto';
  const clothing = await readClothingDecision(directory, clothingMode, { inferLegacy: false }).catch(error => { errors.push(String(error)); return undefined; });
  const clothesLocked = await clothingModeLocked(directory, !!record.run?.runner).catch(error => { errors.push(String(error)); return true; });
  const markedNoClothing = clothingMode === 'auto' && clothing?.dressed === false && clothing.source === 'agent';
  const subject = fileSet.has('part-layering/step03_subject/selection.json')
    ? await readSubjectChoice(join(directory, 'part-layering')).catch(error => { errors.push(String(error)); return undefined; }) : undefined;
  const fusedImage = 'part-layering/references/subject.png';
  const subjectSelection = subject && { mode: subject.mode, reason: subject.reason,
    image: subject.mode === 'fuse' && fileSet.has(fusedImage) ? fusedImage : undefined };
  const sections = [];
  // Slots held machine-wide, read once a section of this task holds or awaits one.
  let kritaInUse: number | undefined;
  for (const id of sectionIds) {
    if (id === 'nine-axis') continue; // Parallel child observation is handled below.
    // The character and clothing lanes run side by side: several sections can be active at once.
    const current = !!record.run?.activeSections?.includes(id);
    const saved = record.run?.sections[id];
    // A lane that failed stays listed as the one that stopped the run, while the other lane may still be running.
    const active = record.runnerAlive && record.lockHeld && current && saved?.status !== 'failed';
    // Only the lane that failed marks its unfinished step failed; a step another lane
    // left marked .running was stopped or interrupted, and continues on the next run.
    const failed = saved?.status === 'failed';
    const shadowMode = id === 'shadow' ? 'mask' : id === 'normal-depth' ? 'normal-depth' : undefined;
    // The section's inputs, resolved from its upstream as a run would; none while the upstream is unfinished.
    const section: { resolveInput(name: string, root: string): Promise<unknown> } | undefined = shadowMode ? shadowSection(shadowMode)
      : ({ 'raster-layering': characterRaster, 'clothing-raster-layering': clothingRaster, 'character-assembly': assembly } as Record<string, KritaSection<any>>)[id];
    const sourceInput = await section?.resolveInput(name, dir).catch(() => undefined);
    const states: Record<string, Status> = {};
    const messages: Record<string, string> = {};
    const products: Record<string, boolean> = {};
    const previews: Record<string, { path: string; savedAt: string }> = {};
    const feedback: Record<string, string> = {};
    const reports: Record<string, ReportPreview> = {};
    const loadReport = async (key: string, path: string) => {
      const source = fileSet.has(path) ? path : fileSet.has(path + '.tmp') ? path + '.tmp' : undefined;
      if (!source) return;
      try {
        const text = await readFile(await safePath(directory, source), 'utf8');
        reports[key] = await reportPreview(directory, source, text, fileSet);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(source + ': ' + String(error)); }
    };
    const observed = (value?: string): Status => value === 'running' ? (active ? 'running' : failed ? 'failed' : 'interrupted') : statusOf(value);
    // Why the lane failed, for the step it left mid-way.
    const reason = !active && saved?.status === 'failed' && saved.summary ? saved.summary.split('\n')[0].slice(0, 400) : undefined;
    let groups: any[] = [];
    let stepCalls: Awaited<ReturnType<typeof currentAgentCalls>> = [];
    if (id === 'part-layering' || id === 'clothing-part-layering') {
      const document = await optional(id + '/groups.json');
      try { validateGroups(document?.groups ?? []); groups = document?.groups ?? []; }
      catch (error) { errors.push(id + ': ' + String(error)); }
      const all = flatten(groups);
      const failedSince = !active && failed && current ? record.run?.runner?.startedAt : undefined;
      const progress = await partProgress(directory, id, groups, fileSet, optional, errors, active ? record.run?.runner?.startedAt : undefined, failedSince, failed);
      Object.assign(states, progress.states); Object.assign(messages, progress.messages);
      if (id === 'part-layering' && subject?.mode === 'blocked') {
        states.subject = states.preparation = 'failed';
        messages.subject = subject.reason;
      }
      for (const phase of phases) states[phase] = aggregateStatus(all.map(node => node.webPhases[phase]));
      states.layers = aggregateStatus(phases.map(phase => states[phase]));
    } else {
      stepCalls = active ? await currentAgentCalls(directory, id, fileSet, errors, record.run?.runner?.startedAt) : [];
      for (const step of workflowDefinitions[id]) {
        const prefix = id + '/' + step.id;
        await loadReport(step.id, prefix + '/report.md');
        const own = stepKras[prefix];
        if (own) {
          previews[step.id] = { path: own, savedAt: (await lstat(await safePath(directory, own))).mtime.toISOString() };
        } else {
          // Old in-progress tasks sometimes kept only a workspace draft.
          const drafts = files.filter(path => path.startsWith(prefix + '/workspace/') && /\.kra$/i.test(path)
            && !/-autosave\.kra$/i.test(path) && !path.split('/').some(name => ['recovery', 'archive'].includes(name)));
          const inputs = inputKras(sourceInput, directory);
          for (const path of drafts) {
            const absolute = await safePath(directory, path);
            if (await copiedInput(absolute, inputs)) continue;
            const savedAt = (await lstat(absolute)).mtime.toISOString();
            if (!previews[step.id] || savedAt > previews[step.id].savedAt) previews[step.id] = { path, savedAt };
          }
        }
        const completed = await exists(prefix + '/.completed');
        const running = await exists(prefix + '/.running');
        const marker = completed ? 'completed' : running ? 'running' : 'unmarked';
        const hasProducts = running && !completed && (step.requiredFiles.some(path => fileSet.has(prefix + '/' + path))
          || files.some(path => path.startsWith(prefix + '/') && !path.includes('/agents/')));
        const call = stepCalls.filter(call => call.outputDirectory === prefix || call.outputDirectory?.startsWith(prefix + '/')
          || call.step === step.id || call.request.startsWith(`${id}/agents/steps/${step.id}/`)).at(-1);
        const settling = active && running && !completed && call?.finished && call === stepCalls.at(-1);
        states[step.id] = completed ? 'done' : call?.failed ? 'failed' : active && call && !call.finished
          ? throttled(call) ? 'throttled' : 'running'
          : settling ? 'running' : running && active ? hasProducts ? 'available' : 'pending'
            : executionStatus(marker, { failed: !active && failed });
        products[step.id] = hasProducts;
        if (settling) messages[step.id] = '模型回合已结束，正在收尾和校验产物。';
        if (states[step.id] === 'throttled') messages[step.id] = call!.retryError!;
        if ('review' in step && step.review) {
          if (reports[step.id]) reports.draw = reports[step.id];
          states.draw = completed ? 'done' : running && fileSet.has(prefix + '/report.md') ? 'done' : states[step.id];
          const sequence = ['review-01', 'repair-01', 'review-02', 'repair-02'];
          let next: Awaited<ReturnType<typeof nextReviewTask>>;
          try { next = await nextReviewTask(await safePath(directory, prefix)); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              errors.push(prefix + ': ' + String(error));
            }
          }
          const livePhase = active && call && (!call.finished || settling) && next
            ? await rasterCallPhase(directory, `${id}/agents/steps/${step.id}/attempts.jsonl`, call, errors) : undefined;
          for (const phase of sequence) {
            const report = prefix + '/' + phase + '.md';
            await loadReport(phase, report);
            const draft = !fileSet.has(report) && fileSet.has(report + '.tmp');
            if (fileSet.has(report) || draft) {
              feedback[phase] = (draft ? '草稿（尚未完成）\n' : '')
                + (await readFile(await safePath(directory, report + (draft ? '.tmp' : '')), 'utf8')).trim().slice(0, 600);
            }
            states[phase] = completed ? fileSet.has(report) ? 'done' : 'skipped' : !running ? 'pending' : fileSet.has(report) ? 'done'
              : next?.filename === phase + '.md' && states.draw === 'done' && running
                ? !active ? observed('running') : livePhase === phase && call ? throttled(call) ? 'throttled' : 'running' : 'pending'
              : !next && fileSet.has(prefix + '/review-01.md') ? 'skipped' : !active ? states[step.id] : 'pending';
            if (states[phase] === 'throttled') messages[phase] = call!.retryError!;
            else if (settling && states[phase] === 'running') messages[phase] = messages[step.id];
          }
        }
        if (reason && running && !completed) {
          const phase = states.draw === 'done' ? ['review-01', 'repair-01', 'review-02', 'repair-02'].find(key => states[key] === 'failed') : undefined;
          messages[phase ?? step.id] ??= reason;
        }
      }
    }
    if (shadowMode) {
      const step = shadowStep(shadowMode);
      for (const entries of [states, products, messages, previews, reports] as Record<string, unknown>[]) {
        if (step in entries) { entries.step01 = entries[step]; delete entries[step]; }
      }
    }
    // One agent runs a raster or shadow section at a time: while it waits out a 429, its running steps wait too.
    const waiting = active && id !== 'part-layering' && id !== 'clothing-part-layering'
      ? stepCalls.find(call => throttled(call)) : undefined;
    if (waiting) for (const key of Object.keys(states)) if (states[key] === 'running') { states[key] = 'throttled'; messages[key] = waiting.retryError!; }
    const sectionSteps = shadowMode ? [states.step01] : id in rasterDefinitions
      ? rasterDefinitions[id as keyof typeof rasterDefinitions].map(step => states[step.id])
      : ['preparation', 'initial', 'layers', 'merge', 'occlusion'].map(key => states[key]);
    const summary = aggregateStatus(sectionSteps);
    let status: Status = summary === 'done' ? 'done' : active ? summary === 'throttled' ? 'throttled' : 'running'
      : failed ? 'failed' : summary;
    // A clothing lane skipped for lack of a dress-up is complete with nothing to make.
    const skipped = !active && (saved?.skipped || markedNoClothing && id.startsWith('clothing-'));
    if (skipped) {
      status = 'skipped';
      for (const key of Object.keys(states)) if (states[key] === 'pending') states[key] = 'skipped';
    }
    // Every marked step, for the continue / resume / retry actions.
    const steps = skipped || clothingMode === 'off' && id.startsWith('clothing-') ? []
      : await listSteps(join(directory, id), id).catch(error => { errors.push(id + ': ' + String(error)); return []; });
    // The thread of the running step, else of the last step that kept one.
    const threadId = (await currentSession(join(directory, id), steps).catch(() => undefined))?.threadId ?? null;
    // The section's machine-wide Krita slot: queued for, held, or held with Krita running.
    sections.push({ id, ...(id === 'shadow' ? { mode: 'mask' } : {}), status, states, messages, products, previews, feedback, reports, groups, steps,
      threadId, summary: skipped ? clothing?.reason ?? saved?.summary : saved?.summary, ...(skipped ? { skipped: true } : {}) });
  }
  const nineSaved = record.run?.sections['nine-axis'];
  sections.push({ ...await nineAxisProgress(directory, fileSet, errors, {
    active: record.runnerAlive && record.lockHeld && record.run?.activeSections?.includes('nine-axis') && nineSaved?.status !== 'failed',
    failed: nineSaved?.status === 'failed',
    since: record.run?.runner?.startedAt, reason: nineSaved?.status === 'failed' ? nineSaved.summary : undefined,
  }, stepKras), summary: nineSaved?.summary, ...(nineSaved?.skipped ? { skipped: true } : {}) });
  const bodyKrita = await readKritaRecord(join(directory, 'body-nine-axis', kritaRecordFile));
  sections.push(await bodyNineAxisProgress(directory, fileSet, errors, !!bodyKrita, stepKras));
  // Every section, including nine-axis, reads the existing machine-wide slot
  // record. Artifacts and runner history cannot establish a Krita reservation.
  const observedSections = await Promise.all(sections.map(async section => {
    const record = section.id === 'body-nine-axis' ? bodyKrita : await readKritaRecord(join(directory, section.id, kritaRecordFile));
    const krita = !record ? null : { state: record.state, since: record.since, limit: record.limit,
      ...(record.state === 'running' ? { pid: record.pid, version: record.version, startedAt: record.startedAt } : {}) };
    const id = artworkSections.find(id => id === section.id)!;
    const latest = await resolveLatestKra(directory, kraStepDirs(id).filter(dir => stepKras[dir]));
    const latestPreview = latest && { path: relative(directory, latest.path).split(sep).join('/'),
      stepId: id === 'shadow' || id === 'normal-depth' ? 'step01' : relative(join(directory, id), latest.stepDir).split(sep).join('/') };
    return { ...section, krita, latestPreview };
  }));
  if (observedSections.some(section => section.krita)) kritaInUse = await kritaSlotsInUse();
  const log = await readTaskLog(directory, undefined, record.run?.runner?.id);
  // Server-side readers above may use agent records; the page only gets readable artifacts.
  const servedFiles = files.filter(path => !agentRecord(path));
  const servedVersions = Object.fromEntries(servedFiles.flatMap(path => fileVersions[path] ? [[path, fileVersions[path]]] : []));
  const savedClothes = record.run?.sections['clothing-raster-layering'];
  const clothingSkipReason = clothing?.dressed === false && (clothing.source || savedClothes?.skipped) ? clothing.reason
    : savedClothes?.skipped ? savedClothes.summary : undefined;
  const clothingRequired = clothingMode !== 'off' && (clothing?.dressed ?? (!savedClothes?.skipped
    && (fileSet.has('clothing-part-layering/references/clothing.png') || !!stepKras[kraStepDirs('clothing-raster-layering').at(-1)!]
      || !!record.run?.activeSections?.some(id => id.startsWith('clothing-')))));
  const latest = await resolveLatestKra(directory, primaryArtworkSections.flatMap(kraStepDirs).filter(dir => stepKras[dir]));
  return { ...record, stepKras, latestKra: latest && relative(directory, latest.path).split(sep).join('/'), clothingModeLocked: clothesLocked, clothingSkipReason, clothingRequired, subjectSelection, files: servedFiles, ...(kritaInUse !== undefined ? { kritaInUse } : {}), fileVersions: servedVersions, sections: observedSections, errors, logs: log.text,
    canExport: completeRun(record.run) && !record.runnerAlive && !record.lockHeld,
    logPath: log.path, logUpdatedAt: log.updatedAt, lastLogMessage: log.message, preparations: log.preparations,
    canStop: canStopTask(record.run?.runner, record.runnerAlive, record.lockHeld),
    original: files.find(path => /^input\/original\.(png|jpe?g|webp)$/i.test(path)),
    reference: files.find(path => /^part-layering\/references\/simplified-subject\.png$/i.test(path)),
  };
}
