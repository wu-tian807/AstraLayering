import { readSubjectChoice } from '../.agents/skills/live2d-maker/part-layering/subject.ts';
import { lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { stepKnowledge } from '../.agents/skills/live2d-maker/shared/knowledge.ts';
import { mapSteps, maskSteps } from '../.agents/skills/live2d-maker/shadow/steps.ts';
import { partFiles, shadowStep } from '../.agents/skills/live2d-maker/shared/step-paths.js';
import { clothingModeLocked, readClothingDecision } from '../.agents/skills/live2d-maker/shared/part/dressup.ts';
import { kraTaskPaths } from '../.agents/skills/live2d-maker/shared/kra-paths.ts';
import { isModelSection, modelSectionIds, modelSections, type ModelRound, type ModelSectionId } from '../.agents/skills/live2d-maker/shared/model-sections.ts';
import { sectionIds } from '../.agents/skills/live2d-maker/shared/workflow-graph.ts';
import { visibleTaskFile } from '../.agents/skills/live2d-maker/shared/run-layout.ts';
import { listSteps } from '../.agents/skills/live2d-maker/workflow/step-actions.ts';
import { assertProductionModel, observeRun, readRun, type TaskRun } from '../.agents/skills/live2d-maker/workflow/state.ts';
import { archivedSteps, LayoutError } from '../.agents/skills/live2d-maker/workflow/layout.ts';
import { steps as personSteps } from '../.agents/skills/live2d-maker/raster-layering/steps.ts';
import { steps as clothingSteps } from '../.agents/skills/live2d-maker/clothing-raster-layering/steps.ts';
import { steps as assemblySteps } from '../.agents/skills/live2d-maker/character-assembly/steps.ts';

import { inventory, jsonFile, safePath } from './files.ts';
import { partProgress } from './part-progress.ts';
import { currentAgentCalls, throttled } from './agent-progress.ts';
import { readTaskLog } from '../.agents/skills/live2d-maker/workflow/log.ts';
import { projectDisplayName } from './project-metadata.ts';
import { canStopTask } from '../.agents/skills/live2d-maker/workflow/control.ts';
import { exportableRun } from '../.agents/skills/live2d-maker/workflow/export.ts';
import { kritaRecordFile, kritaSlotsInUse, readKritaRecord } from '../.agents/skills/live2d-maker/shared/krita/section-krita.ts';
import { reviewRounds } from '../.agents/skills/live2d-maker/shared/raster/review.ts';
import { modelProgress } from './model-progress.ts';
import { executionIndex } from './execution-index.ts';
import { executionStatus, aggregateStatus, type ExecutionStatus } from './execution-state.js';

export { phases } from './part-progress.ts';
export const rasterDefinitions = { 'raster-layering': personSteps, 'clothing-raster-layering': clothingSteps, 'character-assembly': assemblySteps };
export type Status = ExecutionStatus;
export const statusOf = (value?: string): Status => value === 'completed' ? 'done' : value === 'ready' ? 'pending' : ['running', 'failed', 'blocked', 'interrupted'].includes(value ?? '') ? value as Status : 'pending';
const workflowDefinitions = { ...rasterDefinitions, shadow: maskSteps, 'normal-depth': mapSteps };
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
type UnitPlan = {
  kind: 'fixed' | 'review';
  rounds: { id: string; title: string; conditional?: boolean }[];
};
const reviewPhases = [
  { id: 'draw', title: '分件绘制与对齐' },
  ...reviewRounds.flatMap(({ round, review, repair }) => [
    { id: review, title: `第 ${round} 轮轮廓复核`, conditional: round > 1 },
    { id: repair, title: `第 ${round} 轮修复`, conditional: true },
  ]),
];

function plannedRounds(section: string, knowledge?: string) {
  const plans: Record<string, UnitPlan> = {};
  if (!isModelSection(section)) {
    for (const step of workflowDefinitions[section as keyof typeof workflowDefinitions] ?? []) {
      if ('review' in step && step.review) plans[step.id] = { kind: 'review', rounds: reviewPhases };
    }
    return plans;
  }
  const { steps, resolveRounds } = modelSections[section];
  for (const step of steps) {
    try {
      const configured = stepKnowledge(section, step, knowledge).rounds('main');
      if (configured.length < 2 || configured.some(round => round.repeat)) continue;
      const rounds: ModelRound[] = resolveRounds?.(step, configured) ?? configured;
      plans[step] = { kind: 'fixed', rounds: rounds.map(round => ({
        id: round.id, title: round.title ?? basename(round.prompts[0], '.md'),
      })) };
    } catch {
      // An unavailable or incompatible knowledge directory must not hide saved executions.
    }
  }
  return plans;
}

export async function snapshot(directory: string, name: string, dir: string, knowledge?: string) {
  const errors: string[] = [];
  const record = await summary(directory, name).catch(error => {
    errors.push(String(error)); return { name, status: 'failed', directory, run: undefined as TaskRun | undefined, runnerAlive: false, lockHeld: false };
  });
  const fileVersions: Record<string, string> = {};
  const files = await inventory(directory, fileVersions), fileSet = new Set(files);
  const archive = record.run?.archive ? record.run : undefined;
  const modelReadOnly = !archive && fileSet.has('parameters.json')
    ? await assertProductionModel(directory).then(() => undefined, error => String(error.message)) : undefined;
  const completedKeys = archive && new Set(archivedSteps(archive));
  const indexed = await executionIndex(directory, record.run?.executions ?? {}, fileSet, errors,
    completedKeys && Object.fromEntries([...completedKeys].map(key => [key, archive?.delivered?.[key] ?? []])))
    .catch(error => { errors.push(String(error)); return new Map<string, never>(); });
  const optional = async (path: string) => jsonFile(directory, path).catch(error => { errors.push(String(error)); return undefined; });
  const exists = async (path: string) => {
    try { return (await lstat(await safePath(directory, path))).isFile(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(String(error)); return false; }
  };
  const clothingMode = record.run?.clothingMode ?? 'auto';
  const clothing = await readClothingDecision(directory, clothingMode).catch(error => { errors.push(String(error)); return undefined; });
  const clothesLocked = await clothingModeLocked(directory, !!record.run?.runner).catch(error => { errors.push(String(error)); return true; });
  const markedNoClothing = clothingMode === 'auto' && clothing?.dressed === false && clothing.source === 'agent';
  const subject = fileSet.has('selection.json')
    ? await readSubjectChoice(join(directory, 'part-layering')).catch(error => { errors.push(String(error)); return undefined; }) : undefined;
  const fusedImage = 'subject.png';
  const subjectSelection = subject && { mode: subject.mode, reason: subject.reason,
    image: subject.mode === 'fuse' && fileSet.has(fusedImage) ? fusedImage : undefined };
  const sections = [];
  // Slots held machine-wide, read once a section of this task holds or awaits one.
  let kritaInUse: number | undefined;
  for (const id of sectionIds) {
    if (isModelSection(id)) continue; // Model sections also expose round progress below.
    // The character and clothing lanes run side by side: several sections can be active at once.
    const current = !!record.run?.activeSections?.includes(id);
    const saved = record.run?.sections[id];
    // A lane that failed stays listed as the one that stopped the run, while the other lane may still be running.
    const active = record.runnerAlive && record.lockHeld && current && saved?.status !== 'failed' && saved?.status !== 'blocked' && saved?.status !== 'interrupted';
    // A stopped sibling's unfinished execution remains resumable.
    const failed = saved?.status === 'failed' || saved?.status === 'blocked';
    const shadowMode = id === 'shadow' ? 'mask' : id === 'normal-depth' ? 'normal-depth' : undefined;
    const states: Record<string, Status> = {};
    const messages: Record<string, string> = {};
    const products: Record<string, boolean> = {};
    const observed = (value?: string): Status => value === 'running' ? (active ? 'running' : failed ? 'failed' : 'interrupted') : statusOf(value);
    // Why the lane failed, for the step it left mid-way.
    const reason = !active && failed && saved?.summary ? saved.summary : undefined;
    let groups: any[] = [];
    let stepCalls: Awaited<ReturnType<typeof currentAgentCalls>> = [];
    const isPart = id === 'part-layering' || id === 'clothing-part-layering';
    if (isPart) {
      const document = await optional(partFiles(id).groups);
      try { validateGroups(document?.groups ?? []); groups = document?.groups ?? []; }
      catch (error) { errors.push(id + ': ' + String(error)); }
      const failedSince = !active && failed && current ? record.run?.runner?.startedAt : undefined;
      const progress = await partProgress(directory, id, groups, fileSet, errors, active ? record.run?.runner?.startedAt : undefined, failedSince, failed, indexed.get(id), completedKeys);
      Object.assign(states, progress.states); Object.assign(messages, progress.messages);
      if (id === 'part-layering' && subject?.mode === 'blocked') {
        states.subject = states.preparation = 'failed';
        messages.subject = subject.reason;
      }
    } else {
      stepCalls = active ? await currentAgentCalls(directory, id, fileSet, errors, record.run?.runner?.startedAt, true, indexed.get(id)?.requests) : [];
      for (const step of workflowDefinitions[id]) {
        const entry = indexed.get(id);
        const execution = entry?.steps[step.id];
        const completed = execution?.state === 'completed';
        const running = !!execution && !completed && execution.state !== 'pending';
        const marker = completed ? 'completed' : running ? 'running' : 'unmarked';
        const prefix = entry?.workspaces[step.id] ?? 'workspace/' + id + '/' + step.id;
        const hasProducts = running && (step.requiredFiles.some(path => fileSet.has(path))
          || files.some(path => path.startsWith(prefix + '/')));
        const call = running ? stepCalls.findLast(item => execution.units.some(unit =>
          unit.requestId && item.request.endsWith('/' + unit.requestId + '/request.json'))) : undefined;
        const settling = active && running && !completed && call?.finished && call === stepCalls.at(-1);
        states[step.id] = completed ? 'done' : execution?.state === 'blocked' || execution?.state === 'failed' ? execution.state : call?.failed ? 'failed' : active && call && !call.finished
          ? throttled(call) ? 'throttled' : 'running'
          : settling ? 'running' : running && active ? hasProducts ? 'available' : 'pending'
            : executionStatus(marker, { failed: !active && failed });
        products[step.id] = hasProducts;
        if (settling) messages[step.id] = '模型回合已结束，正在收尾和校验产物。';
        if (states[step.id] === 'throttled') messages[step.id] = call!.retryError!;
        if ('review' in step && step.review) {
          for (const { id: phase } of reviewPhases) {
            const unit = execution?.units.find(item => item.id === phase);
            states[phase] = unit?.state === 'completed' ? 'done' : completed && !archive ? 'skipped'
              : !unit ? 'pending' : unit.state === 'running' ? states[step.id] : statusOf(unit.state);
            if (states[phase] === 'throttled' || settling && states[phase] === 'running') messages[phase] = messages[step.id];
          }
          const lastRepair = reviewRounds.at(-1)!.repair;
          if (completed && states[lastRepair] === 'done') messages[lastRepair] = '已修复，未经再次审阅';
        }
        if (reason && running && !completed) {
          const phase = states.draw === 'done' ? reviewPhases.find(({ id }) => states[id] === 'failed' || states[id] === 'blocked')?.id : undefined;
          messages[phase ?? step.id] ??= reason;
        }
      }
    }
    if (shadowMode) {
      const step = shadowStep(shadowMode);
      for (const entries of [states, products, messages] as Record<string, unknown>[]) {
        if (step in entries) { entries.step01 = entries[step]; delete entries[step]; }
      }
    }
    // One agent runs a raster or shadow section at a time: while it waits out a 429, its running steps wait too.
    const waiting = active && !isPart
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
    const sectionDirectory = join(directory, id);
    const steps = skipped || clothingMode === 'off' && id.startsWith('clothing-') ? []
      : await listSteps(sectionDirectory, id).catch(error => { errors.push(id + ': ' + String(error)); return []; });
    const threadId = steps.find(step => step.status === 'running' && step.threadId)?.threadId
      ?? steps.findLast(step => step.threadId)?.threadId ?? null;
    // The section's machine-wide Krita slot: queued for, held, or held with Krita running.
    sections.push({ id, ...(id === 'shadow' ? { mode: 'mask' } : {}), status, states, messages, products, groups, steps,
      threadId, summary: skipped ? clothing?.reason ?? saved?.summary : saved?.summary, ...(skipped ? { skipped: true } : {}) });
  }
  const bodyKrita = await readKritaRecord(join(directory, 'body-nine-axis', kritaRecordFile));
  const modelActivity = (id: ModelSectionId) => {
    const saved = record.run?.sections[id];
    const failed = saved?.status === 'failed' || saved?.status === 'blocked';
    const index = indexed.get(id) ?? null;
    const standalone = !record.runnerAlive && (id === 'body-nine-axis' && !!bodyKrita ||
      record.lockHeld && Object.values(index?.steps ?? {}).some(entry => entry.state === 'running' || entry.state === 'saving'));
    const active = standalone || (record.runnerAlive && record.lockHeld && !failed && !!record.run?.activeSections?.includes(id));
    return { index, archive: !!archive, active, failed: !active && failed, since: standalone ? undefined : record.run?.runner?.startedAt,
      reason: failed ? saved?.summary : undefined };
  };
  for (const id of modelSectionIds) {
    const saved = record.run?.sections[id], activity = modelActivity(id);
    const section = await modelProgress(directory, fileSet, errors, id, activity);
    sections.push({ ...section, summary: saved?.summary, ...(saved?.skipped ? { skipped: true } : {}) });
  }
  // Every section, including nine-axis, reads the existing machine-wide slot
  // record. Artifacts and runner history cannot establish a Krita reservation.
  const blocked = new Set(Object.entries(record.run?.sections ?? {}).filter(([, saved]) => saved?.status === 'blocked').map(([id]) => id));
  const stopped = !record.runnerAlive && !record.lockHeld;
  const observedSections = await Promise.all(sections.map(async section => {
    if (archive) {
      const saved = archive.sections[section.id as keyof typeof archive.sections];
      if (saved?.status === 'completed') section.status = saved.skipped ? 'skipped' : 'done';
      for (const [key, status] of Object.entries(section.states)) {
        if (status === 'pending') section.states[key] = saved?.skipped ? 'skipped' : 'unrecorded';
      }
    }
    const record = section.id === 'body-nine-axis' ? bodyKrita : await readKritaRecord(section.id in workflowDefinitions ? join(directory, 'agents', section.id + '-' + kritaRecordFile) : join(directory, section.id, kritaRecordFile));
    const krita = !record ? null : { state: record.state, since: record.since, limit: record.limit,
      ...(record.state === 'running' ? { pid: record.pid, version: record.version, startedAt: record.startedAt } : {}) };
    const observed = indexed.get(section.id);
    const outputs = observed ? Object.fromEntries(Object.entries(observed.steps).filter(([, entry]) => entry.outputs?.length).map(([stepId, entry]) => [stepId, entry.outputs!])) : undefined;
    const unitPlans = archive ? {} : plannedRounds(section.id, knowledge);
    const view = { ...section, krita, unitPlans, ...(observed && { versions: observed.versions, units: observed.units, replies: observed.replies, workspaces: observed.workspaces, latest: observed.latest,
      ...(outputs && Object.keys(outputs).length && { outputs }),
      ...(observed.threadId && { threadId: observed.threadId }) }) };
    // A stopped publisher can finish the same commit without another agent turn.
    if (observed?.saving && stopped) {
      const phase = observed.saving;
      const states = { ...section.states, [phase]: 'saving' as const };
      if (['original', 'options', 'subject', 'standard', 'cutout', 'passthrough', 'simplified', 'base', 'ready', 'clothing'].includes(phase)) {
        states.preparation = 'saving';
      }
      if (phase === 'outline' || phase === 'children') states.layers = 'saving';
      return { ...view, states, status: 'saving' as const, messages: { ...section.messages,
        [phase]: '产物已通过校验。继续运行会核对并完成本步提交，无需重新制作。' } };
    }
    if (!blocked.has(section.id)) return view;
    const states = { ...section.states };
    for (const key of Object.keys(states)) if (states[key] === 'failed') states[key] = 'blocked';
    return { ...view, states, status: 'blocked' as const };
  }));
  if (observedSections.some(section => section.krita)) kritaInUse = await kritaSlotsInUse();
  const log = await readTaskLog(directory, undefined, record.run?.runner?.id);
  // Server-side readers above may use agent records; the page only gets readable artifacts.
  const servedFiles = files.filter(visibleTaskFile);
  const servedVersions = Object.fromEntries(servedFiles.flatMap(path => fileVersions[path] ? [[path, fileVersions[path]]] : []));
  const savedClothes = record.run?.sections['clothing-raster-layering'];
  const clothingSkipReason = clothing?.dressed === false && (clothing.source || savedClothes?.skipped) ? clothing.reason
    : savedClothes?.skipped ? savedClothes.summary : undefined;
  const clothingRequired = clothingMode !== 'off' && (clothing?.dressed ?? (!savedClothes?.skipped
    && (fileSet.has('clothing.png') || fileSet.has(kraTaskPaths.clothingSoftEdges)
      || !!record.run?.activeSections?.some(id => id.startsWith('clothing-')))));
  return { ...record, modelReadOnly, clothingModeLocked: clothesLocked, clothingSkipReason, clothingRequired, subjectSelection, files: servedFiles, ...(kritaInUse !== undefined ? { kritaInUse } : {}), fileVersions: servedVersions, sections: observedSections, errors, logs: log.text,
    canExport: stopped && !!await exportableRun(directory, record.run),
    logPath: log.path, logUpdatedAt: log.updatedAt, lastLogMessage: log.message, preparations: log.preparations,
    canStop: canStopTask(record.run?.runner, record.runnerAlive, record.lockHeld),
    original: files.find(path => /^input\/original\.(png|jpe?g|webp)$/i.test(path)),
    reference: files.find(path => /^simplified-subject\.png$/i.test(path)),
  };
}
