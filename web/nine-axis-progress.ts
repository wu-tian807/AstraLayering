import { lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readStep } from '../.agents/skills/live2d-maker/shared/step-chain.ts';
import { readStepSession } from '../.agents/skills/live2d-maker/shared/agents/step-session.ts';
import { legacyHeadSteps, headHairStep, headPhysicsStep, nativeNineAxisSteps, nineAxisSteps, nineAxisProgressSteps, nineAxisPitchSteps } from '../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { hasPreparedHead, preparedHeadAliases, preparedHeadSteps } from '../.agents/skills/live2d-maker/shared/head-archive.ts';
import { safePath } from './files.ts';
import { currentAgentCalls, throttled } from './agent-progress.ts';
import { reportPreview, type ReportPreview } from './report.ts';
import type { Status } from './snapshot.ts';
import { executionStatus, aggregateStatus } from './execution-state.js';
import { modelDocument } from '../.agents/skills/live2d-maker/nine-axis/source.ts';
import { isStudioPath } from './studio-project.ts';
import { resolveStepKraPath } from './rig-materials.ts';
import { hairRounds, hairCallName, readHairState, type HairProgress, type HairRound } from '../.agents/skills/live2d-maker/nine-axis/hair-progress.ts';
import { angleRounds, angleRoundLabel, readAngleProgress, type AngleProgress, type AngleRound } from '../.agents/skills/live2d-maker/nine-axis/angle-progress.ts';
import { toTaskPathReal } from '../.agents/skills/live2d-maker/shared/task-paths.ts';

type Observation = { active?: boolean; failed?: boolean; since?: string; reason?: string };

// Project the existing step/group facts. Only a current agent call is running;
// saved partial products remain available without implying completion.
export async function nineAxisProgress(directory: string, files: Set<string>, errors: string[], observation: Observation = {}) {
  const root = join(directory, 'nine-axis'), states: Record<string, Status> = {}, messages: Record<string, string> = {};
  const angleStep = 'step03_angles', modelStep = 'step03_angles/model';
  const calls = await currentAgentCalls(directory, 'nine-axis', files, errors, observation.since, true);
  const steps = [], products: Record<string, boolean> = {}, previews: Record<string, { path: string; savedAt: string }> = {}, reports: Record<string, ReportPreview> = {};
  const directories = new Set([...files].filter(path => path.startsWith('nine-axis/')).map(path => path.split('/')[1]));
  const prepared = await hasPreparedHead(directory);
  const aliases: Record<string, string> = {};
  const storageId = (id: string) => {
    const [parent, ...child] = id.split('/');
    const alias = preparedHeadAliases[parent];
    if (prepared) {
      if (alias) aliases[id] = [alias, ...child].join('/');
      return aliases[id] ?? id;
    }
    const old = legacyHeadSteps[id as keyof typeof legacyHeadSteps];
    if (old && !directories.has(id) && directories.has(old)) aliases[id] = old;
    return aliases[id] ?? id;
  };
  const historical = ['step09_head-pitch', ...nineAxisPitchSteps, 'step10_head-angle-xy'];
  if (prepared) historical.push('step01_preparation', 'step05_frames', 'step06_angle-xy');
  for (const id of [...nineAxisProgressSteps, ...historical]) {
    if (id === modelStep) continue;
    const storageStep = id === angleStep ? storageId(id) + '/model' : storageId(id);
    const prefix = `nine-axis/${storageStep}`;
    let status: Awaited<ReturnType<typeof readStep>>['status'] = 'absent';
    try {
      status = (await readStep(await safePath(directory, prefix))).status;
      if (id === angleStep && status === 'absent' && (await readStep(join(root, angleStep))).status === 'running') status = 'running';
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(prefix + ': ' + String(error)); }
    // Upstream references are not progress in the current step.
    const hasProducts = [...files].some(path => path.startsWith(prefix + '/') && !path.includes('/agents/'));
    products[id] = status === 'running' && hasProducts;
    const ownCalls = calls.filter(call => call.outputDirectory === prefix || call.outputDirectory?.startsWith(prefix + '/'));
    const call = ownCalls.filter(call => throttled(call)).at(-1) ?? ownCalls.filter(call => !call.finished).at(-1) ?? ownCalls.at(-1);
    states[id] = status === 'completed' ? 'done' : call?.failed ? 'failed' : observation.active && call && !call.finished
      ? throttled(call) ? 'throttled' : 'running'
      : status === 'running' && observation.active ? hasProducts ? 'available' : 'pending'
        : executionStatus(status, { failed: !observation.active && observation.failed });
    if (states[id] === 'throttled') messages[id] = call!.retryError!;
    else if (['failed', 'interrupted'].includes(states[id]) && observation.reason) messages[id] = observation.reason;
    if (status !== 'absent') {
      const session = await readStepSession(root, storageStep).catch(error => { errors.push(prefix + ': ' + String(error)); return undefined; });
      steps.push({ id, status, session: !!session?.threadId, ...(session?.threadId ? { threadId: session.threadId } : {}) });
    }
    for (const name of ['notes.md', 'report.md']) {
      const path = prefix + '/' + name;
      if (files.has(path)) reports[id] = await reportPreview(directory, path, await readFile(await safePath(directory, path), 'utf8'), files);
    }
    const image = ['original-full-face.png', 'character-nine-axis.png'].map(name => prefix + '/' + name).find(path => files.has(path));
    if (image) previews[id] = { path: image, savedAt: (await lstat(await safePath(directory, image))).mtime.toISOString() };
    const model = prefix + '/deformers.json';
    if (files.has(model)) {
      try {
        const path = await safePath(directory, model), doc = JSON.parse(await readFile(path, 'utf8'));
        const document = doc.version === 3 ? await resolveStepKraPath(directory, prefix) : modelDocument(directory, doc);
        const source = document && await toTaskPathReal(directory, document);
        if (source && isStudioPath(source) && files.has(source) && source.endsWith('.kra')) previews[id] = {
          path: source, savedAt: (await lstat(await safePath(directory,source))).mtime.toISOString(),
        };
      } catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(model + ': ' + String(error)); }
    }
  }
  const parents = [['step09_head-pitch', nineAxisPitchSteps]] as const;
  for (const [parent, children] of parents) if (states[parent] !== 'done') {
    // Children may explain an in-progress parent, but cannot complete its merge.
    const status = aggregateStatus(children.map(id => states[id]));
    if (status !== 'pending' && status !== 'done') states[parent] = aggregateStatus([states[parent], status]);
  }
  let hair: { rounds: Partial<Record<HairRound, Status>>; next: HairProgress['next']; awaitingContinue: boolean } | undefined;
  const hairDirectory = `nine-axis/${storageId(headHairStep)}`;
  const hairFile = hairDirectory + '/hair-progress.json';
  if (files.has(hairFile) || ['running', 'throttled', 'failed', 'interrupted'].includes(states[headHairStep])) {
    try {
      // Snapshot reads never migrate progress or change completion markers.
      const saved = files.has(hairFile) ? await readHairState(dirname(await safePath(directory, hairFile))) : undefined;
      const progress: Pick<HairProgress, 'completed' | 'next'> = saved?.progress ?? { completed: [], next: hairRounds[0] };
      const ownCalls = calls.filter(call => call.outputDirectory === hairDirectory);
      const call = ownCalls.filter(call => !call.finished).at(-1) ?? ownCalls.at(-1);
      const currentCall = progress.next !== 'done' && call?.name === hairCallName(progress.next);
      const rounds = Object.fromEntries((saved?.order ?? hairRounds).map(round => [round, progress.completed.includes(round) ? 'done'
        : round === progress.next && currentCall && states[headHairStep] !== 'done' ? states[headHairStep] : 'pending'])) as Partial<Record<HairRound, Status>>;
      hair = { rounds, next: progress.next, awaitingContinue: progress.next !== 'done' && progress.completed.length > 0
        && ['interrupted', 'done'].includes(states[headHairStep]) && rounds[progress.next] === 'pending' };
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(hairFile + ': ' + String(error)); }
  }
  let angles: { rounds: Record<AngleRound, Status>; next: AngleProgress['next']; awaitingContinue: boolean } | undefined;
  const angleFile = `nine-axis/${modelStep}/angle-progress.json`;
  if (files.has(angleFile) || ['running', 'throttled', 'failed', 'interrupted'].includes(states[angleStep])) {
    try {
      const path = files.has(angleFile) ? dirname(await safePath(directory, angleFile)) : join(root, modelStep);
      const { completed, next } = await readAngleProgress(path, states[angleStep] === 'done');
      const ownCalls = calls.filter(call => call.outputDirectory === `nine-axis/${modelStep}`);
      const call = ownCalls.filter(call => !call.finished).at(-1) ?? ownCalls.at(-1);
      const current = next !== 'done' && call?.name === angleRoundLabel(next);
      const rounds = Object.fromEntries(angleRounds.map(round => [round, completed.includes(round) ? 'done'
        : next === 'done' ? 'available'
        : round === next && current && states[angleStep] !== 'done' ? states[angleStep] : 'pending'])) as Record<AngleRound, Status>;
      angles = { rounds, next, awaitingContinue: next !== 'done' && completed.length > 0
        && states[angleStep] === 'interrupted' && rounds[next] === 'pending' };
    } catch (error) { errors.push(angleFile + ': ' + String(error)); }
  }
  if (prepared) for (const [id, original] of Object.entries(aliases)) states[original] = states[id];
  const nativeSteps = !prepared && files.has('nine-axis/' + headPhysicsStep + '/parameters.json')
    ? nativeNineAxisSteps : undefined;
  const summary = aggregateStatus((prepared ? preparedHeadSteps : nativeSteps ?? nineAxisSteps).map(id => states[id]));
  const status: Status = summary === 'done' ? 'done' : observation.active ? summary === 'throttled' ? 'throttled' : 'running'
    : observation.failed ? 'failed' : summary;
  return { id: 'nine-axis', nativeSteps, status, states, messages, products, steps, groups: [], previews, aliases,
    feedback: {} as Record<string, string>, reports, hair, angles, threadId: [...steps].reverse().find(step => step.threadId)?.threadId ?? null };
}
