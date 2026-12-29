import { acceptRecoveredOutput } from '../agents/work.ts';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import type { AgentDispatcher } from '../agents/dispatcher.ts';
import { defaultAgentConcurrency } from '../agents/runtime.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { readStep } from '../step-chain.ts';
import { runSection } from '../step-section.ts';
import { partFiles, layerItem, partSteps, stepNumber } from '../step-paths.js';
import { taskRootOf, toTaskPath } from '../task-paths.ts';
import { stepDraft, steps } from '../../workflow/executions.ts';
import { readRun } from '../../workflow/state.ts';
import { createStepLoop, includesStep, type StepRange } from '../step-range.ts';
import { partPath, publishSvg, readSvg } from './artifact-facts.ts';
import { publishDepthPreview } from './depth-preview.ts';
import { GroupStore, groupCompleted, normalizeGroups, walkGroups, writeAtomic } from './groups.ts';
import { recognizeInitialGroups } from './initial-groups.ts';
import type { GroupInput, InitialContext, LayeringResult, SvgMerger } from './layering-types.ts';
import { mergePartSvgs } from './merge-svg.ts';
import { planPartOcclusion } from './occlusion-agent.ts';
import { occlusionPath, occlusionSourceHash, restoreOcclusionPlan, validateOcclusionPlan } from './occlusion-plan.ts';
import { readInitialGroups, reconcileLayer } from './part-steps.ts';
import { reuseLayer } from './recovery.ts';
import { drawSessionScope, openRoleSession, type PartRoleSession } from './role-session.ts';
import { drawSvgLayer, groupSvgLayer, type PendingOutline } from './svg-layer-agents.ts';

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
  const files = partFiles(input.profile.id), root = taskRootOf(directory);
  const reference = resolve(directory, input.references.baseSubject);
  const image = toTaskPath(root, reference);

  async function stage(id: string, inputs: string[], outputs: string[], run: () => Promise<boolean | void>,
    depth?: number, optionalOutputs?: string[]) {
    stoppedAt = id;
    let completed = true;
    await runSection({ directory, signal,
      steps: [{ number: stepNumber(id)!, id, inputs, outputs, optionalOutputs,
        ...(depth === undefined ? {} : { occurrence: layerItem(depth) }) }],
      async step(_step, status) {
        if (status === 'completed') return;
        return async () => { completed = await run() !== false;
          if (completed) await acceptRecoveredOutput(); };
      },
      async finished() { return completed; },
    });
    return completed;
  }

  if (allows(partSteps.initial) && input.groups === null) {
    await stage(partSteps.initial, [image], [files.groups], async () => {
      if (await readInitialGroups(directory)) return;
      const role = await openRoleSession(agents, 'initial');
      try { await recognizeInitialGroups(input, role.session); }
      finally { await role.close(); }
    });
  }
  let store = await GroupStore.open(directory);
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
  const { autoOrient } = await sharp(reference).metadata();
  const canvas = { width: autoOrient.width, height: autoOrient.height };
  const context = (roleSession: PartRoleSession) => ({
    directory, profile: input.profile, canvas, reference, store, roleSession, signal, progress: input.progress,
  });
  const svg = (id: string) => files.parts + '/' + id + '.svg';
  for (let depth = firstDepth; (mayDraw || mayGroup) && depth < limit; depth++) {
    signal?.throwIfAborted();
    const layer = layerAt(depth);
    if (!layer.length) break;
    const scoped = layer.filter(({ group }) => inScope(group.id));
    if (!scoped.length) break;
    const complete = scoped.every(({ group }) => groupCompleted(group));
    const nextLayer = (complete || loop.enter(depth).canLoop) && depth + 1 < limit;
    const shapes = layer.map(({ group }) => svg(group.id));
    const sources = [...new Set(scoped.flatMap(({ parent }) => parent ? [svg(parent.id)] : []))];
    const state = async (id: string) => {
      const status = (await readStep(join(directory, id, layerItem(depth)))).status;
      // A replacement can consist entirely of reused siblings. Finish its
      // delivery even when no agent is needed, without starting absent steps.
      if (complete && status === 'absent') {
        const run = steps.getStore()?.run ?? await readRun(root);
        const key = [input.profile.id, id, layerItem(depth)].join('/');
        if (run?.executions?.[key]) return 'pending';
      }
      return status;
    };
    const outline = await state(partSteps.outline);
    if (mayDraw && outline === 'completed') {
      for (const { group } of scoped) await reconcileLayer(directory, group.id, canvas);
    }
    if (mayDraw && (!complete || outline === 'running' || outline === 'pending')) {
      const done = await stage(partSteps.outline, [image, files.groups, ...sources], [files.groups, ...shapes], async () => {
        await reuseLayer(store, depth);
        const waiting: PendingOutline[] = [];
        for (const entry of scoped) {
          const { status, complete } = await reconcileLayer(directory, entry.group.id, canvas);
          if (!complete) waiting.push({ entry, status });
        }
        if (waiting.length) {
          const rootOf = (id: string) => id.split('/')[0];
          const totalRoots = new Set(layer.map(entry => rootOf(entry.group.id))).size;
          const parents = Map.groupBy(layerAt(depth), entry => entry.parent?.id);
          const byRoot = Map.groupBy(waiting, item => depth ? rootOf(item.entry.group.id) : '');
          await drawRoots(byRoot, agentConcurrency, async (rootId, rootWaiting) => {
            signal?.throwIfAborted();
            const scope = depth ? drawSessionScope(depth, totalRoots > 1 ? rootId : undefined) : undefined;
            const role = await openRoleSession(agents, 'draw', scope);
            try {
              for (const [parentId, batch] of Map.groupBy(rootWaiting, item => item.entry.parent?.id)) {
                signal?.throwIfAborted();
                await drawSvgLayer(context(role), parents.get(parentId)!, batch, depth, environment, normalization,
                  parents.size > 1 ? parentId : undefined);
              }
            } finally { await role.close(); }
          });
        }
        return layerAt(depth).every(({ group }) => group.steps.outline.status === 'completed');
      }, depth, layer.map(({ group }) => files.parts + '/' + group.id + '.png'));
      if (!done && !selected) break;
    }
    if (complete && !['running', 'pending'].includes(await state(partSteps.children))) continue;
    if (!mayGroup) break;
    const done = await stage(partSteps.children, [image, files.groups, ...scoped.map(({ group }) => svg(group.id))], [files.groups], async () => {
      if (await reuseLayer(store, depth)) store = await GroupStore.open(directory);
      const split = layerAt(depth).filter(({ group }) => inScope(group.id) && group.steps.children.status !== 'completed');
      if (split.length) {
        const role = await openRoleSession(agents, 'groups');
        try { await groupSvgLayer(context(role), split, depth); }
        finally { await role.close(); }
      }
      return layerAt(depth).every(({ group }) => group.steps.children.status === 'completed');
    }, depth);
    if (!done || !nextLayer) break;
  }

  const { groups } = store.snapshot();
  const entries = walkGroups(groups);
  if (!entries.every(({ group }) => groupCompleted(group))) return pending();
  const previewPath = partPath(directory, 'preview');
  const parts = entries.filter(({ group }) => !group.groups.length)
    .map(({ group }) => ({ groupId: group.id, svg: group.steps.outline.output! }));
  const inputs = [files.groups, ...parts.map(part => svg(part.groupId))];
  if (allows(partSteps.merge)) {
    const merged = await stage(partSteps.merge, inputs, [files.preview], async () => {
      if (await readSvg(previewPath)) return;
      const draft = join(await stepDraft(directory, partSteps.merge), 'preview.draft.svg');
      input.progress?.('最终预览合并：开始');
      const result = await (input.mergeSvg ?? mergePartSvgs)({ directory, outputPath: draft, groups, parts });
      if (result.status === 'pending') {
        input.progress?.(result.message);
        return false;
      }
      const candidate = resolve(directory, result.output.path);
      if (candidate !== draft) {
        const bytes = await readSvg(candidate);
        if (!bytes) throw new Error('合并未生成 SVG：' + candidate);
        await writeAtomic(draft, bytes);
      }
      await publishSvg(draft, previewPath);
      input.progress?.('最终预览合并：完成 ' + previewPath);
    });
    if (!merged) return pending();
    preview = previewPath;
  }
  if (!allows(partSteps.occlusion)) return pending();
  preview = previewPath;
  const planPath = occlusionPath(directory);
  const done = await stage(partSteps.occlusion, [image, files.preview, ...inputs], [files.occlusion, files.depth], async () => {
    const context = { ...input, groups, preview: { path: previewPath } };
    let plan = await restoreOcclusionPlan(context);
    if (!plan) {
      const sourceHash = await occlusionSourceHash(context);
      input.progress?.('遮挡层级规划：开始');
      const role = await openRoleSession(agents, 'occlusion');
      try {
        const result = await planPartOcclusion(context, role.session);
        plan = validateOcclusionPlan(result.output, context, sourceHash);
      } finally { await role.close(); }
    }
    await publishDepthPreview(directory, groups, plan);
    input.progress?.('遮挡层级规划：完成 ' + planPath);
  });
  if (!done) return pending();
  if (!await restoreOcclusionPlan({ ...input, groups, preview: { path: previewPath } })) {
    throw new Error('缺少已交付的层级表，请重试遮挡步骤：' + planPath);
  }
  return { status: 'completed', statePath: directory, groupsPath: store.path, groups, output: previewPath, occlusionPath: planPath };
}
