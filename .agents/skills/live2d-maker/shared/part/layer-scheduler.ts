import { realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import { defaultAgentConcurrency } from '../agents/runtime.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { beginStep, checkStep, completeStep } from '../step-chain.ts';
import { partSteps } from '../step-paths.js';
import { createStepLoop, includesStep, type StepRange } from '../step-range.ts';
import { artifactPath, publishSvg, readJson, readSvg } from './artifact-facts.ts';
import { publishDepthPreview, depthPreviewPath } from './depth-preview.ts';
import { GroupStore, groupCompleted, normalizeGroups, walkGroups, writeAtomic } from './groups.ts';
import { recognizeInitialGroups } from './initial-groups.ts';
import type { GroupInput, InitialContext, LayeringResult, SvgMerger } from './layering-types.ts';
import { mergePartSvgs } from './merge-svg.ts';
import { planPartOcclusion } from './occlusion-agent.ts';
import { occlusionPath, occlusionSourceHash, restoreOcclusionPlan, validateOcclusionDocument, validateOcclusionPlan } from './occlusion-plan.ts';
import { groupStep, readChildren, readInitialGroups, reconcileLayer } from './part-steps.ts';
import { drawSessionScope, openRoleSession, type PartRoleSession } from './role-session.ts';
import { drawSvgLayer, groupSvgLayer, saveSvgChildren, type PendingOutline } from './svg-layer-agents.ts';

type LayerInput = InitialContext & {
  groups: GroupInput | GroupInput[] | null; mergeSvg?: SvgMerger;
  maxDepth?: number; range?: StepRange; maxRecursiveCounts?: number; agentConcurrency?: number;
  progress?: (message: string) => void; signal?: AbortSignal;
};

// Bound open sessions as well as running calls. AgentRuntime still acquires
// the shared task slot for every turn, including repairs and retries.
async function drawRoots(roots: Map<string, PendingOutline[]>, limit: number,
  draw: (root: string, pending: PendingOutline[]) => Promise<void>) {
  const queue = roots.entries();
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (!failure) {
      const next = queue.next();
      if (next.done) return;
      try { await draw(...next.value); }
      catch (error) { failure ??= { error }; }
    }
  };
  // Drain already-started roots before propagating a failure or releasing the task lock.
  await Promise.all(Array.from({ length: Math.min(limit, roots.size) }, worker));
  if (failure) throw failure.error;
}

export function validateLayeringDepth(maxDepth = Infinity): void {
  if (maxDepth !== Infinity && (!Number.isInteger(maxDepth) || maxDepth < 1)) {
    throw new Error('maxDepth must be a positive integer or Infinity');
  }
}

export async function runSvgLayering(input: LayerInput, agents: Pick<AgentDispatcher, 'createSession'>,
  environment: WorkflowEnvironment, normalization?: ImageProcessingOptions): Promise<LayeringResult> {
  validateLayeringDepth(input.maxDepth);
  const { directory, signal, agentConcurrency = defaultAgentConcurrency } = input;
  if (!Number.isSafeInteger(agentConcurrency) || agentConcurrency < 1) throw new Error('agentConcurrency 必须是正整数');
  const loop = createStepLoop(partSteps.outline, partSteps.children, input.range, input.maxRecursiveCounts);
  const allows = (id: string) => includesStep(input.range, id);
  const mayDraw = allows(partSteps.outline), mayGroup = allows(partSteps.children);
  const limit = input.maxDepth ?? Infinity;
  let stoppedAt: string = partSteps.initial;
  let preview: string | undefined;
  signal?.throwIfAborted();
  const initial = join(directory, partSteps.initial);
  const check = await checkStep(initial);
  if (check.status !== 'completed' && allows(partSteps.initial) && input.groups === null) {
    await beginStep(initial, check.status);
    if (!await readInitialGroups(directory)) {
      const role = await openRoleSession(directory, agents, 'initial');
      try { await recognizeInitialGroups(input, role.session); }
      finally { await role.close(); }
    }
    await completeStep(initial);
  }
  let store = await GroupStore.open(directory);
  await store.update(() => {});
  const refresh = async () => {
    store = await GroupStore.open(directory);
    await store.update(() => {});
  };
  const pending = (): LayeringResult => ({
    status: 'pending', stoppedAt, statePath: directory, groupsPath: store.path,
    groups: store.snapshot().groups, ...(preview && { output: preview }),
  });
  if (!store.snapshot().groups.length) throw new Error('初始分组尚未完成。');

  let firstDepth = 0;
  let selected: string[] | undefined;
  if (input.groups !== null) {
    const requested = normalizeGroups(Array.isArray(input.groups) ? input.groups : [input.groups]);
    if (!requested.length) throw new Error('显式 groups 不能为空。');
    const entries = walkGroups(store.snapshot().groups);
    const byId = new Map(entries.map(entry => [entry.group.id, entry]));
    for (const { group, parent } of walkGroups(requested)) {
      const saved = byId.get(group.id);
      if (!saved || (parent && saved.parent?.id !== parent.id)) throw new Error(`指定组或父子关系尚未登记：${group.id}`);
    }
    selected = requested.map(group => group.id);
    firstDepth = Math.min(...selected.map(id => byId.get(id)!.depth));
    if (entries.some(entry => entry.depth < firstDepth && !groupCompleted(entry.group))) {
      throw new Error('指定组的前层尚未全部完成。');
    }
  }
  const inScope = (id: string) => !selected || selected.some(root => id === root || id.startsWith(root + '/'));
  const layerAt = (depth: number) => walkGroups(store.snapshot().groups).filter(entry => entry.depth === depth);
  let drawing: PartRoleSession | undefined, structure: PartRoleSession | undefined;
  try {
    const reference = await realpath(resolve(directory, input.references.baseSubject));
    const { autoOrient } = await sharp(reference).metadata();
    const canvas = { width: autoOrient.width, height: autoOrient.height };
    const context = (roleSession: PartRoleSession) => ({
      directory, profile: input.profile, canvas, reference, store, roleSession, signal, progress: input.progress,
    });
    for (let depth = firstDepth; (mayDraw || mayGroup) && depth < limit; depth++) {
      signal?.throwIfAborted();
      let layer = layerAt(depth);
      if (!layer.length) break;
      let scoped = layer.filter(({ group }) => inScope(group.id));
      const waiting: PendingOutline[] = [];
      if (mayDraw) {
        let promoted = false;
        for (const entry of scoped) {
          const { status, complete } = await reconcileLayer(directory, entry.group.id, canvas);
          if (!complete) waiting.push({ entry, status });
          else if (status !== 'completed') promoted = true;
        }
        if (promoted) {
          await refresh();
          layer = layerAt(depth);
          scoped = layer.filter(({ group }) => inScope(group.id));
        }
      }
      if (scoped.every(({ group }) => groupCompleted(group))) continue;
      const nextLayer = loop.enter(depth).canLoop && depth + 1 < limit;
      if (mayDraw) {
        stoppedAt = partSteps.outline;
        if (waiting.length) {
          if (depth === 0) {
            drawing ??= await openRoleSession(directory, agents, 'draw');
            await drawSvgLayer(context(drawing), layer, waiting, depth, environment, normalization);
          } else {
            // Scope identities depend on the whole layer, even when resuming just one root.
            const rootOf = (id: string) => id.split('/')[0];
            const totalRoots = new Set(layer.map(entry => rootOf(entry.group.id))).size;
            const parents = Map.groupBy(layer, entry => entry.parent!.id);
            const byRoot = Map.groupBy(waiting, item => rootOf(item.entry.group.id));
            await drawRoots(byRoot, agentConcurrency, async (rootId, rootWaiting) => {
              signal?.throwIfAborted();
              const scope = drawSessionScope(depth, totalRoots > 1 ? rootId : undefined);
              const depthSession = await openRoleSession(directory, agents, 'draw', scope);
              try {
                // A root shares one thread; its parent batches must remain sequential.
                const byParent = Map.groupBy(rootWaiting, item => item.entry.parent!.id);
                for (const [parentId, batchWaiting] of byParent) {
                  signal?.throwIfAborted();
                  await drawSvgLayer(context(depthSession), parents.get(parentId)!, batchWaiting, depth, environment, normalization,
                    parents.size > 1 ? parentId : undefined);
                }
              } finally {
                await depthSession.close();
              }
            });
          }
          // All note edits must share the same GroupStore write queue until the layer joins.
          await refresh();
          scoped = layerAt(depth).filter(({ group }) => inScope(group.id));
        }
      }
      if (!mayGroup) break;
      if (scoped.some(({ group }) => group.steps.outline.status !== 'completed')) {
        throw new Error('本层仍有未完成的 SVG，须先完成轮廓和补形。');
      }
      stoppedAt = partSteps.children;
      const split = [];
      for (const entry of scoped) {
        const { group } = entry;
        if (group.steps.children.status === 'completed') continue;
        const step = groupStep(directory, group.id, 'children').directory;
        const { status } = await checkStep(step);
        const saved = await readChildren(directory, group.id);
        if (saved) {
          if (group.kind === 'part' && saved.groups.length) throw new Error(`${group.id} 是终止 part，不能包含子组。`);
          await beginStep(step, status);
          await completeStep(step);
        } else if (status === 'completed') throw new Error(`${group.id} 缺少 children.json，请对该步骤重试。`);
        else if (group.kind === 'part') await saveSvgChildren(directory, group.id, [], '终止 part');
        else {
          await beginStep(step, status);
          split.push(entry);
        }
      }
      if (split.length) {
        structure ??= await openRoleSession(directory, agents, 'groups');
        await groupSvgLayer(context(structure), split, depth);
      }
      await refresh();
      if (!nextLayer) break;
    }
  } finally {
    await Promise.allSettled([structure?.close(), drawing?.close()]);
  }

  const { groups } = store.snapshot();
  const entries = walkGroups(groups);
  if (!entries.every(({ group }) => groupCompleted(group))) return pending();
  const previewPath = join(directory, 'preview.svg');
  const mergeStep = join(directory, partSteps.merge);
  const merge = await checkStep(mergeStep);
  signal?.throwIfAborted();
  if (allows(partSteps.merge)) {
    stoppedAt = partSteps.merge;
    if (merge.action !== 'keep') {
      await beginStep(mergeStep, merge.status);
      if (!await readSvg(previewPath)) {
        const draft = join(directory, 'preview.draft.svg');
        const parts = entries.filter(({ group }) => !group.groups.length)
          .map(({ group }) => ({ groupId: group.id, svg: group.steps.outline.output! }));
        input.progress?.('最终预览合并：开始');
        const result = await (input.mergeSvg ?? mergePartSvgs)({ directory, outputPath: draft, groups, parts });
        if (result.status === 'pending') {
          input.progress?.(result.message);
          return pending();
        }
        const candidate = resolve(directory, result.output.path);
        if (candidate !== draft) {
          const bytes = await readSvg(candidate);
          if (!bytes) throw new Error(`合并未生成 SVG：${candidate}`);
          await writeAtomic(draft, bytes);
        }
        await publishSvg(draft, previewPath);
      }
      await completeStep(mergeStep);
      input.progress?.(`最终预览合并：完成 ${previewPath}`);
    }
    if (!await readSvg(previewPath)) throw new Error(`合并预览缺失，请重试 ${partSteps.merge}：${previewPath}`);
    preview = previewPath;
  }
  if (!allows(partSteps.occlusion)) return pending();
  if (!preview && (merge.action !== 'keep' || !await readSvg(previewPath))) {
    throw new Error(`前置步骤 ${partSteps.merge} 尚未完成或交付缺失`);
  }
  preview = previewPath;

  signal?.throwIfAborted();
  stoppedAt = partSteps.occlusion;
  const depthStep = join(directory, partSteps.occlusion);
  const depth = await checkStep(depthStep);
  const planPath = occlusionPath(directory);
  if (depth.action === 'keep') {
    const plan = validateOcclusionDocument(await readJson(planPath));
    if (!await readSvg(depthPreviewPath(directory))) await publishDepthPreview(directory, groups, plan);
  } else {
    await beginStep(depthStep, depth.status);
    const context = { ...input, groups, preview: { path: previewPath } };
    let plan = await restoreOcclusionPlan(context);
    if (!plan) {
      const sourceHash = await occlusionSourceHash(context);
      input.progress?.('遮挡层级规划：开始');
      const role = await openRoleSession(directory, agents, 'occlusion');
      try {
        const result = await planPartOcclusion(context, role.session);
        if (result.status === 'pending') {
          input.progress?.(result.message);
          return pending();
        }
        if (await occlusionSourceHash(context) !== sourceHash) throw new Error('层级规划期间输入发生变化');
        plan = validateOcclusionPlan(result.output, context, sourceHash);
        await writeAtomic(planPath, JSON.stringify(plan, null, 2) + '\n');
      } finally { await role.close(); }
    }
    await publishDepthPreview(directory, groups, plan);
    await completeStep(depthStep);
    input.progress?.(`遮挡层级规划：完成 ${planPath}`);
  }
  return { status: 'completed', statePath: directory, groupsPath: store.path, groups, output: previewPath, occlusionPath: planPath };
}
