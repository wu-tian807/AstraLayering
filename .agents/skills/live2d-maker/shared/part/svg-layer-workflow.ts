import { realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { AgentDispatcher, AgentSession } from '../agents/dispatcher.ts';
import { readStepSession, writeStepSession } from '../agents/step-session.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { beginStep, checkStep, completeStep } from '../step-chain.ts';
import { partSteps, stepNumber } from '../step-paths.js';
import { createStepLoop, includesStep } from '../step-range.ts';
import { readOptional } from './artifact-facts.ts';
import { findGroup, GroupStore, groupCompleted, normalizeGroups, walkGroups } from './groups.ts';
import { recognizeInitialGroups } from './initial-groups.ts';
import { runLayering } from './layering.ts';
import { createLayeringSteps } from './layering-steps.ts';
import { groupStep, readChildren, readInitialGroups } from './part-steps.ts';
import { drawSvgLayer, groupSvgLayer, saveSvgChildren } from './svg-layer-agents.ts';
import { svgLayerSession } from './svg-layer-route.ts';
import type { LayeringResult } from './layering-types.ts';

async function resumeLayerSession(directory: string, agents: Pick<AgentDispatcher, 'createSession'>, key: string): Promise<AgentSession> {
  const saved = await readStepSession(directory, key);
  return agents.createSession(saved?.threadId, {
    resumeHarness: saved?.harness,
    async onSessionStarted(threadId, harness) { await writeStepSession(directory, key, { threadId, harness }); },
    async onThreadReplacement(_threadId, reason) { await writeStepSession(directory, key, {}, reason); },
  });
}

type LayerInput = Omit<Parameters<typeof runLayering>[0], 'steps'>;
export async function runSvgLayering(input: LayerInput, agents: Pick<AgentDispatcher, 'createSession' | 'run'>,
  environment: WorkflowEnvironment, normalization?: ImageProcessingOptions): Promise<LayeringResult> {
  const { directory, signal } = input;
  const reference = await realpath(resolve(directory, input.references.baseSubject));
  const metadata = await sharp(reference).metadata();
  const canvas = { width: metadata.autoOrient.width, height: metadata.autoOrient.height };
  let structure: AgentSession | undefined;
  const drawing = await resumeLayerSession(directory, agents, svgLayerSession.draw);
  let store = await GroupStore.open(directory);
  const context = (session: AgentSession) => ({ directory, canvas, reference, store, agents: session, signal, progress: input.progress });
  const refresh = async () => {
    store = await GroupStore.open(directory);
    await store.update(() => {});
  };
  const loop = createStepLoop(partSteps.outline, partSteps.children, input.range, input.maxRecursiveCounts);
  const allows = (id: string) => includesStep(input.range, id);
  const mayDraw = allows(partSteps.outline), mayGroup = allows(partSteps.children);
  const limit = input.maxDepth ?? Infinity;
  let firstDepth = 0, stoppedAt = partSteps.initial as string;
  let selected: Set<string> | undefined;
  const inScope = (id: string) => !selected || [...selected].some(root => root === id || id.startsWith(root + '/'));
  try {
    signal?.throwIfAborted();
    const initial = join(directory, partSteps.initial);
    const check = await checkStep(initial);
    if (check.status !== 'completed' && allows(partSteps.initial) && input.groups === null) {
      await beginStep(initial, check.status);
      if (await readOptional(join(initial, 'groups.json'))) await readInitialGroups(directory);
      else {
        // Codex resumes with the tools registered when the thread was created.
        const initialSession = await resumeLayerSession(directory, agents, svgLayerSession.initial);
        try { await recognizeInitialGroups(input, initialSession); }
        finally { await initialSession.close(); }
      }
      await completeStep(initial);
      await refresh();
    }
    if (!store.snapshot().groups.length) throw new Error('初始分组尚未完成。');
    if (input.groups !== null) {
      const requested = normalizeGroups(Array.isArray(input.groups) ? input.groups : [input.groups]);
      if (!requested.length) throw new Error('显式 groups 不能为空。');
      const entries = walkGroups(store.snapshot().groups), all = new Map(entries.map(entry => [entry.group.id, entry]));
      for (const { group, parent } of walkGroups(requested)) {
        const saved = all.get(group.id);
        if (!saved || (parent && saved.parent?.id !== parent.id)) throw new Error(`指定组或父子关系尚未登记：${group.id}`);
      }
      selected = new Set(requested.map(group => group.id));
      firstDepth = Math.min(...requested.map(group => all.get(group.id)!.depth));
      if (entries.some(entry => entry.depth < firstDepth && !groupCompleted(entry.group))) {
        throw new Error('指定组的前层尚未全部完成。');
      }
      await stat(resolve(directory, input.references.simplifiedSubject));
    }
    for (let depth = firstDepth; (mayDraw || mayGroup) && depth < limit; depth++) {
      signal?.throwIfAborted();
      let layer = walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth);
      if (!layer.length || !layer.some(({ group }) => inScope(group.id))) break;
      if (layer.every(({ group }) => groupCompleted(group))) continue;
      const nextLayer = loop.enter(depth).canLoop && depth + 1 < limit;
      const draw = layer.filter(({ group }) => inScope(group.id) && group.steps.completion.status !== 'completed');
      if (draw.length && mayDraw) {
        await drawSvgLayer(context(drawing), layer, draw, depth, environment, normalization);
        await refresh();
      }
      stoppedAt = partSteps.outline;
      if (!mayGroup) break;
      layer = walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth);
      if (layer.some(({ group }) => group.steps.completion.status !== 'completed')) {
        if (!mayDraw) throw new Error('本层仍有未完成的 SVG，须先完成轮廓和补形。');
        break;
      }
      if (layer.some(({ group }) => !inScope(group.id) && !groupCompleted(group))) break;
      for (const { group } of layer) {
        if (group.steps.children.status === 'completed') continue;
        const step = groupStep(directory, group.id, 'children').directory;
        const check = await checkStep(step);
        if (await readOptional(join(step, 'children.json'))) {
          await readChildren(directory, group.id);
          await beginStep(step, check.status);
          await completeStep(step);
        } else if (group.kind === 'part') await saveSvgChildren({ directory, store }, group.id, [], '终止 part');
      }
      await refresh();
      const split = walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth && entry.group.steps.children.status !== 'completed');
      if (split.length) {
        for (const { group } of split) {
          const step = groupStep(directory, group.id, 'children').directory;
          await beginStep(step, (await checkStep(step)).status);
        }
        structure ??= await resumeLayerSession(directory, agents, svgLayerSession.groups);
        await groupSvgLayer(context(structure), split, depth);
        await refresh();
      }
      stoppedAt = partSteps.children;
      if (!nextLayer) break;
    }
  } finally {
    await Promise.allSettled([structure?.close(), drawing.close()]);
  }
  const { groups } = store.snapshot();
  if (groups.length && walkGroups(groups).every(({ group }) => groupCompleted(group)) &&
    (allows(partSteps.merge) || allows(partSteps.occlusion))) {
    return runLayering({ ...input, groups: null, steps: createLayeringSteps(agents),
      range: { from: Math.max(stepNumber(partSteps.merge)!, input.range?.from ?? 0), to: input.range?.to ?? stepNumber(partSteps.occlusion)! } });
  }
  if (!mayDraw && !mayGroup && (allows(partSteps.merge) || allows(partSteps.occlusion))) {
    throw new Error('逐层分组与 SVG 制作未完成，无法生成合并和遮挡产物。');
  }
  return { status: 'pending', stoppedAt, statePath: directory, groupsPath: store.path, groups };
}
