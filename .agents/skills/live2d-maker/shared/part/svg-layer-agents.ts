import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { validatedNativePng } from '../agents/agy-images.ts';
import type { AgentTask } from '../agents/dispatcher.ts';
import { partStep } from '../agents/models.ts';
import { imageGenerationTool } from '../agents/images.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import { checkedTurn, missingSubmit } from '../harness/checked-turn.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import { toolDefinition } from '../harness/tool-config.ts';
import { layerItem, partSteps } from '../step-paths.js';
import { type StepStatus } from '../step-chain.ts';
import { taskRootOf } from '../task-paths.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { artifactPath, readJson, readOptional, svgHash } from './artifact-facts.ts';
import { createBitmapTool } from '../tools/view_bitmap/index.ts';
import { partKnowledge } from './group-prompts.ts';
import { findGroup, groupNoteTool, normalizeGroups, setGroupProgress, writeAtomic, GroupStore } from './groups.ts';
import type { ChildrenAnalysis, GroupNode, GroupSeed } from './layering-types.ts';
import type { PartRoleSession } from './role-session.ts';
import type { PartProfile } from './profile.ts';
import { groupStep, layerTaskName } from './part-steps.ts';
import {
alignPartPngToCanvas, blankPartition, edgeFitLevels, editPartition, fitPartImage, pathMask, readPartition, tracePartImage, tracePartition,
type EdgeFit, type ImageAlignment
} from './layer-geometry.ts';
import { checkParentBounds, validateGroupSvg, type Canvas } from '../tools/svg-render.ts';
import { createSvgPreviewTool, observedPath } from '../tools/preview_svg/index.ts';
import { createReadSvgTool } from '../tools/read_svg/index.ts';

export type LayerEntry = { group: GroupNode; parent?: GroupNode };
export type PendingOutline = { entry: LayerEntry; status: StepStatus };
export type SvgLayerContext = {
  directory: string; reference: string; canvas: Canvas; store: GroupStore;
  profile: PartProfile; roleSession: PartRoleSession; signal?: AbortSignal; progress?: (message: string) => void;
};

const outlinePaths = (directory: string, id: string, assigned?: string) => {
  const step = groupStep(directory, id, 'outline').directory;
  const workspace = assigned ? join(assigned, 'parts', id) : join(step, 'workspace');
  return {
    step, image: join(workspace, 'extracted.png'), draft: join(workspace, 'outline.draft.svg'),
    incoming: join(workspace, 'extracted.incoming.png'), traced: join(workspace, 'outline.extracted.svg'),
    traceInfo: join(workspace, 'outline.extracted.json'),
    output: artifactPath(directory, id, 'completion'), publishedImage: artifactPath(directory, id, 'image'),
  };
};

function parameters(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('调用参数须匹配工具定义。');
  }
  return value as Record<string, unknown>;
}

function formatLayerGroups(context: SvgLayerContext, entries: LayerEntry[], pendingIds: readonly string[], drawing = false): string {
  const pending = new Set(pendingIds);
  return entries.map(({ group, parent }) => {
    const { draft, incoming, output } = outlinePaths(context.directory, group.id, context.roleSession.workspace);
    const status = group.steps.outline.status === 'completed' ? ['submitted']
      : pending.has(group.id) ? ['todo'] : [];
    const flags = [
      group.kind ?? 'group',
      ...(drawing ? status : []),
      ...(group.hiddenInReference ? ['hiddenInReference'] : []),
      ...(group.outOfParent ? ['outOfParent'] : []),
    ];
    const lines = [`- ${group.id} (${flags.join(', ')})`];
    if (group.note) lines.push(`  - note: ${group.note}`);
    if (parent) {
      lines.push(`  - parentId: ${parent.id}`);
      lines.push(`  - parentSvg: ${artifactPath(context.directory, parent.id, 'completion')}`);
    }
    if (drawing) {
      lines.push(`  - draft: ${draft}`);
      lines.push(`  - extraction: ${incoming}`);
      lines.push(`  - final: ${output}`);
    } else {
      lines.push(`  - completedSvg: ${output}`);
    }
    return lines.join('\n');
  }).join('\n');
}

function knownTool(name: string, execute: FunctionTool['execute'], omitParameters: readonly string[] = []): FunctionTool {
  return { ...toolDefinition(name, undefined, omitParameters), ...(omitParameters.length ? { omitParameters } : {}), execute };
}

function task(context: SvgLayerContext, stage: 'outline' | 'children', depth: number, entries: LayerEntry[],
  pendingIds: string[], tools: FunctionTool[], outputDirectory: string, batchId?: string): AgentTask {
  const knowledge = partKnowledge(context.profile, stage);
  const rounds = knowledge.rounds('main');
  const continued = context.roleSession.isContinued();
  const round = continued ? rounds.find(round => round.repeat) : rounds[0];
  if (!round) throw new Error(`${context.profile.id}/${stage} 缺少分层提示词轮次`);
  const depthName = layerItem(depth);
  const baseValues = {
    width: String(context.canvas.width),
    height: String(context.canvas.height),
    layer_depth: depthName.slice('depth'.length),
    layer_todo: pendingIds.join(', '),
    layer_groups: formatLayerGroups(context, entries, pendingIds, stage === 'outline'),
  };
  const taskRoot = taskRootOf(context.directory);
  return {
    assignment: context.roleSession.assignment, step: partStep(context.profile.id, stage), cwd: context.directory, outputDirectory, shell: false,
    name: layerTaskName(stage, depth, batchId),
    prompt: knowledge.render('main', baseValues, { taskRoot, round, groups: pendingIds }),
    ...(continued && { resumeContext: knowledge.render('main', { ...baseValues, layer_todo: '', layer_groups: '' },
      { taskRoot, round: rounds[0] }) }),
    tools: knowledge.tools('main', tools),
  };
}

export function decodeChildren(parentId: string, value: unknown): ChildrenAnalysis {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('拆分结果必须是对象');
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).some(key => !['children', 'note'].includes(key)) || !Array.isArray(raw.children) || raw.children.length > 64 ||
      typeof raw.note !== 'string' || !raw.note.trim()) throw new Error('须提交直属 children 和拆分或终止依据 note');
  const groups: GroupSeed[] = raw.children.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('子节点必须是对象');
    const child = item as Record<string, unknown>;
    if (Object.keys(child).some(key => !['name', 'kind', 'note', 'hiddenInReference', 'outOfParent'].includes(key)) ||
        typeof child.name !== 'string' || !/^[a-z][a-z0-9_]*$/.test(child.name) ||
        (child.kind !== 'group' && child.kind !== 'part') || typeof child.note !== 'string' || !child.note.trim()) {
      throw new Error('子节点须包含 snake_case name、group/part kind 和具体范围及独立性 note，不提交子树或进度');
    }
    return { id: `${parentId}/${child.name}`, name: child.name, kind: child.kind, note: child.note,
      ...(child.hiddenInReference !== undefined ? { hiddenInReference: child.hiddenInReference as boolean } : {}),
      ...(child.outOfParent !== undefined ? { outOfParent: child.outOfParent as boolean } : {}) };
  });
  normalizeGroups(groups);
  if (groups.length === 1 && groups[0].kind === 'part') throw new Error('不要用 group 包装唯一 part；当前完整形体已不可再拆时提交空 children，并说明终止依据');
  return { groups, note: raw.note };
}

export async function groupSvgLayer(context: SvgLayerContext, entries: LayerEntry[], depth: number): Promise<void> {
  const pending = new Set(entries.map(({ group }) => group.id));
  const observations = new Set<string>();
  const outputDirectory = join(context.directory, partSteps.children);
  const workspace = context.roleSession.workspace ?? join(outputDirectory, 'workspace');
  const observationDirectory = join(workspace, 'observations');
  const preview = createSvgPreviewTool({ directory: context.directory, reference: context.reference,
    canvas: context.canvas, observationDirectory, observed: entry => observations.add(entry.source + ':' + entry.mode) });
  const writing = new Set<string>();
  const submit = knownTool('submit_layer_groups', async (value, signal) => {
    signal.throwIfAborted();
    const args = parameters(value, ['parentId', 'children', 'note']);
    const id = args.parentId;
    if (typeof id !== 'string' || !pending.has(id) || writing.has(id)) throw new Error('父组不在本轮待提交名单中，或正在提交。');
    writing.add(id);
    try {
      const result = decodeChildren(id, { children: args.children, note: args.note });
      const source = await observedPath(artifactPath(context.directory, id, 'completion'));
      if (!observations.has(source + ':blend') || !observations.has(source + ':svg')) {
        throw new Error('提交前须独显和叠加查看当前父组 SVG。');
      }
      await recordChildren(context.store, id, result.groups, result.note);
      pending.delete(id);
      return textResult({ parentId: id, pending: [...pending] });
    } finally { writing.delete(id); }
  });
  await checkedTurn({ agents: context.roleSession.session, signal: context.signal, records: join(workspace, 'checks', layerItem(depth)),
    work: { unit: layerTaskName('children', depth), targets: [...pending] },
    task: task(context, 'children', depth, entries,
      [...pending], [preview, createBitmapTool(context.directory, observationDirectory), submit], outputDirectory),
    check() {
      if (!pending.size) return;
      const detail = `本层仍有未提交的分组：${[...pending].join(', ')}`;
      throw missingSubmit('submit_layer_groups', detail, detail);
    },
  });
  context.roleSession.markTurnComplete();
}

async function recordChildren(store: GroupStore, id: string, groups: GroupSeed[], note: string) {
  await store.update(document => {
    const node = findGroup(document, id);
    if (node.kind === 'part' && groups.length) throw new Error('终止部件不能拆分：' + id);
    node.groups = normalizeGroups(groups);
    node.splitReason = note;
    setGroupProgress(node, 'children', { status: 'completed', output: { ids: groups.map(group => group.id) } });
  });
}

export async function saveSvgChildren(directory: string, id: string, groups: GroupSeed[], note: string) {
  return recordChildren(await GroupStore.open(directory), id, groups, note);
}

async function maskAlignedPng(image: Buffer, mask: Buffer, canvas: Canvas): Promise<Buffer> {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const resized = info.width === canvas.width && info.height === canvas.height
    ? mask
    : await sharp(mask, { raw: { width: canvas.width, height: canvas.height, channels: 1 } })
      .resize(info.width, info.height, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  for (let i = 0; i < resized.length; i++) {
    const offset = i * 4;
    if (resized[i] === 0) {
      data[offset] = data[offset + 1] = data[offset + 2] = data[offset + 3] = 0;
    } else if (resized[i] < 255) {
      data[offset + 3] = Math.round(data[offset + 3] * (resized[i] / 255));
    }
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

export async function drawSvgLayer(context: SvgLayerContext, layer: LayerEntry[], waiting: PendingOutline[], depth: number,
  environment: WorkflowEnvironment, normalization?: ImageProcessingOptions, batchId?: string) {
  const previous = context.roleSession.previousWorkspace;
  if (previous && context.roleSession.workspace) for (const { entry: { group } } of waiting) {
    const from = outlinePaths(context.directory, group.id, previous);
    const to = outlinePaths(context.directory, group.id, context.roleSession.workspace);
    // Only the unfinished node's editable drafts transfer to its replacement.
    // Keep the old session and the original extraction intact.
    for (const key of ['image', 'incoming', 'draft', 'traced', 'traceInfo'] as const) {
      if (existsSync(to[key])) continue;
      const data = await readOptional(from[key]);
      if (data) await writeAtomic(to[key], data);
    }
  }
  const pending = new Map(waiting.map(({ entry }) => [entry.group.id, entry]));
  const observations = new Map<string, Set<string>>();
  const active = new Set<string>();
  const outputDirectory = join(context.directory, partSteps.outline);
  const workspace = context.roleSession.workspace ?? join(outputDirectory, 'workspace');
  const observationDirectory = join(workspace, 'observations', batchId ?? '');
  const step = partStep(context.profile.id, 'outline');
  const imagegen = imageGenerationTool(environment, step, context.roleSession.workspace ?? outputDirectory, normalization);
  const nativeImages = new Map<string, string | undefined>();
  const preview = createSvgPreviewTool({ directory: context.directory, reference: context.reference, canvas: context.canvas,
    observationDirectory, observed: (entry, sourceHash) => {
      const modes = observations.get(entry.source) ?? new Set();
      modes.add(sourceHash + ':' + entry.mode);
      observations.set(entry.source, modes);
    } });
  type Paths = ReturnType<typeof outlinePaths>;
  type Action = (entry: LayerEntry, paths: Paths, input: Record<string, unknown>, signal: AbortSignal) => ReturnType<FunctionTool['execute']>;
  const grouped = (keys: string[], action: Action): FunctionTool['execute'] => async (value, signal) => {
    signal.throwIfAborted();
    const input = parameters(value, ['groupId', ...keys]), id = input.groupId as string;
    const entry = pending.get(id);
    if (!entry || active.has(id)) throw new Error('本层没有该待制作节点，或它正在执行另一个写入。');
    active.add(id);
    const paths = outlinePaths(context.directory, id, context.roleSession.workspace);
    try { return await action(entry, paths, input, signal); }
    finally { active.delete(id); }
  };
  const saveDraft = async (paths: Paths, svg: string) => {
    await writeAtomic(paths.draft, svg);
    observations.delete(await observedPath(paths.draft));
    return textResult({ path: paths.draft });
  };
  const hasExtraction = (paths: Paths) => existsSync(paths.incoming) || existsSync(paths.image);
  const clearDraft = async (paths: Paths) => {
    if (existsSync(paths.draft)) observations.delete(await observedPath(paths.draft));
    await rm(paths.draft, { force: true });
    await rm(paths.traced, { force: true });
    await rm(paths.traceInfo, { force: true });
  };
  const checkDirect = (group: GroupNode, paths: Paths, reason: unknown) => {
    if (hasExtraction(paths)) throw new Error('已走生图提取，请沿用透明轮廓修边，或修改英文说明重新提取。');
    if (group.hiddenInReference) return;
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000) {
      throw new Error('可见部件请先提取并追踪。只有边界简单明确的部件可填写 directReason 直接起稿。');
    }
  };
  const traceOmit = imagegen ? ['imagePath'] : [];
  const trace = knownTool('trace_part_alpha', grouped(imagegen ? ['alignment', 'crop', 'edgeFit'] : ['alignment', 'crop', 'edgeFit', 'imagePath'], async ({ group }, paths, { alignment, crop, edgeFit, imagePath }) => {
    if (group.hiddenInReference) throw new Error('完全遮挡部件直接手描。');
    if (alignment !== undefined && crop !== undefined) throw new Error('alignment 与 crop 只能二选一。');
    if (edgeFit !== undefined && (typeof edgeFit !== 'string' || !(edgeFit in edgeFitLevels))) {
      throw new Error('edgeFit 须为 tight、normal 或 loose。');
    }
    const requestedFit = edgeFit as EdgeFit | undefined;
    if (imagePath !== undefined) {
      if (typeof imagePath !== 'string' || !nativeImages.has(imagePath) ||
          (nativeImages.get(imagePath) !== undefined && nativeImages.get(imagePath) !== group.id)) {
        throw new Error('只允许使用此轮原生生图正式返回且未交给其他部件的路径。');
      }
      // Validate the source and keep the existing draft until the normal trace succeeds.
      if (nativeImages.get(imagePath) === undefined) {
        nativeImages.set(imagePath, group.id);
        try { await writeAtomic(paths.incoming, await validatedNativePng(imagePath, true)); }
        catch (error) { nativeImages.set(imagePath, undefined); throw error; }
      }
    }
    const incoming = await readOptional(paths.incoming);
    const image = incoming ?? await readOptional(paths.image);
    if (!image) throw new Error('请先保存本组透明提取图。');
    const imageSha256 = createHash('sha256').update(image).digest('hex');
    const original = await readOptional(paths.traced);
    const previous = original && await readJson(paths.traceInfo);
    const previousFit: EdgeFit = previous?.edgeFit && previous.edgeFit in edgeFitLevels ? previous.edgeFit : 'tight';
    const effectiveFit: EdgeFit = requestedFit ?? (alignment === undefined && crop === undefined && !incoming ? previousFit : 'tight');
    if (alignment === undefined && crop === undefined && original && previous?.alignment && previous.sha256 === svgHash(original) &&
        previous.imageSha256 === imageSha256 && effectiveFit === previousFit) {
      if (incoming) await rename(paths.incoming, paths.image);
      return existsSync(paths.draft) ? textResult({ path: paths.draft, reused: true }) : saveDraft(paths, original.toString());
    }
    const { autoOrient: source } = await sharp(image).metadata();
    let registration: ImageAlignment | undefined;
    if (alignment !== undefined) {
      const values = parameters(alignment, ['x', 'y', 'scale']);
      const [x, y, scale] = [values.x, values.y, values.scale] as number[];
      if (![x, y, scale].every(Number.isFinite) || scale <= 0 || scale > 100) throw new Error('对齐须给出场景坐标 x、y 和正数 scale。');
      registration = { x, y, scale };
    } else if (crop !== undefined) {
      if (!Array.isArray(crop) || crop.length !== 4 || crop.some(n => !Number.isSafeInteger(n) || n < 0) ||
          !crop[2] || !crop[3] || crop[0] + crop[2] > context.canvas.width || crop[1] + crop[3] > context.canvas.height) {
        throw new Error('crop 须为画布内有效的 [x,y,width,height] 整数选框，宽高大于零。');
      }
      const [cx, cy, cw, ch] = crop as number[];
      if (Math.abs((source.width / source.height) / (cw / ch) - 1) > 0.08) {
        throw new Error('提取图与 crop 选框的宽高比差异过大，请用相近比例的 crop 重新提取，或提供核对过的 alignment。');
      }
      const fit = fitPartImage(source, { width: cw, height: ch });
      registration = { x: cx + fit.x, y: cy + fit.y, scale: fit.scale };
    } else if (!incoming && requestedFit !== undefined && previous?.alignment && previous.imageSha256 === imageSha256) {
      registration = previous.alignment as ImageAlignment;
    }
    const svg = await tracePartImage(image, group.id, context.canvas, registration, effectiveFit);
    const traceInfo = JSON.stringify({ sha256: svgHash(svg), imageSha256,
      alignment: registration ?? fitPartImage(source, context.canvas), edgeFit: effectiveFit }) + '\n';
    if (original?.toString() === svg && !incoming) {
      await writeAtomic(paths.traceInfo, traceInfo);
      if (existsSync(paths.draft)) return textResult({ path: paths.draft, reused: true });
    } else if (!incoming && alignment === undefined && crop === undefined && requestedFit === undefined && original && existsSync(paths.draft) &&
        (!previous?.imageSha256 || previous.imageSha256 === imageSha256)) {
      // Keep a saved, explicitly aligned draft from before placement records existed.
      return textResult({ path: paths.draft, reused: true });
    }
    await clearDraft(paths);
    if (incoming) await rename(paths.incoming, paths.image);
    await writeAtomic(paths.traceInfo, traceInfo);
    await writeAtomic(paths.traced, svg);
    return saveDraft(paths, svg);
  }), traceOmit);
  const edit = knownTool('edit_part_svg', grouped(['preserve', 'regenerate', 'erase', 'directReason', 'preview'], async ({ group }, paths, input, signal) => {
    const edits = { preserve: input.preserve, regenerate: input.regenerate, erase: input.erase };
    const hasDraft = existsSync(paths.draft), mode = input.preview;
    if (mode !== undefined && mode !== 'svg' && mode !== 'blend' && mode !== 'edge') throw new Error('无效的预览模式。');
    if (Object.values(edits).some(value => value !== undefined)) {
      if (!hasDraft) checkDirect(group, paths, input.directReason);
      const base = hasDraft ? await readPartition(paths.draft, context.canvas) : blankPartition(context.canvas);
      const edited = await editPartition(base, edits, context.canvas);
      if (!edited.preserve.some(value => value >= 128) && !edited.regenerate.some(value => value >= 128)) {
        throw new Error('编辑结果没有任何形体，请保留当前部件的有效区域。');
      }
      await saveDraft(paths, tracePartition(group.id, context.canvas, edited));
    } else if (!mode || !hasDraft) throw new Error('请提供区域路径，或预览已经保存的草稿。');
    if (!mode) return textResult({ path: paths.draft });
    const shown = await preview.execute({ path: paths.draft, mode }, signal);
    return { ...shown, contentItems: [...textResult({ path: paths.draft, preview: mode }).contentItems, ...shown.contentItems] };
  }));
  const copy = knownTool('copy_parent_region',
    grouped(['source', 'keep', 'directReason'], async ({ group, parent }, paths, { source = 'parent', keep, directReason }) => {
      if ((source !== 'parent' && source !== 'candidate') || source === 'parent' && !parent) throw new Error('须有可裁取的父稿或本组提取稿。');
      if (source === 'parent') checkDirect(group, paths, directReason);
      const sourcePath = source === 'candidate' ? paths.draft : artifactPath(context.directory, parent!.id, 'completion');
      const [base, mask] = await Promise.all([readPartition(sourcePath, context.canvas), pathMask(keep, context.canvas)]);
      const smooth = Math.max(context.canvas.width, context.canvas.height) >= 512;
      for (let i = 0; i < mask.length; i++) {
        if (smooth) {
          base.preserve[i] = Math.min(base.preserve[i], mask[i]);
          base.regenerate[i] = Math.min(base.regenerate[i], mask[i]);
        } else if (mask[i] < 128) {
          base.preserve[i] = base.regenerate[i] = 0;
        }
      }
      if (!base.preserve.some(pixel => pixel >= 128) && !base.regenerate.some(pixel => pixel >= 128)) {
        throw new Error('裁取范围与部件无交集，请调整选区。');
      }
      return saveDraft(paths, tracePartition(group.id, context.canvas, base));
    }));
  const groupNote = knownTool('update_group_note', grouped(['oldText', 'newText'], (entry, _paths, { oldText, newText }, signal) =>
      groupNoteTool({ group: entry.group, store: context.store })
        .execute({ oldText, newText }, signal)));
  const submit = knownTool('submit_part_svg', grouped(['reuseExtraction'], async ({ group, parent }, paths, { reuseExtraction }, signal) => {
    if (reuseExtraction !== undefined && typeof reuseExtraction !== 'boolean') throw new Error('reuseExtraction 须为布尔值。');
    const bytes = await validateGroupSvg(paths.draft, group.id, context.canvas);
    const modes = observations.get(await observedPath(paths.draft));
    const sourceHash = createHash('sha256').update(bytes).digest('hex');
    const needsEdge = !group.hiddenInReference;
    if (!modes?.has(sourceHash + ':svg') || (needsEdge ? !modes.has(sourceHash + ':edge') : !modes.has(sourceHash + ':blend'))) {
      throw new Error(needsEdge ? '请先独显（svg）并看边线对照（edge）核对当前草稿。' : '请先独显（svg）并叠加（blend）查看当前草稿。');
    }
    let approved: Buffer | undefined;
    if (hasExtraction(paths)) {
      if (existsSync(paths.incoming)) throw new Error('已有新提取图，请追踪并核对后再提交。');
      const [source, edited] = await Promise.all([readPartition(paths.traced, context.canvas), readPartition(paths.draft, context.canvas)]);
      const isInDraft = (i: number) => edited.preserve[i] >= 128 || edited.regenerate[i] >= 128;
      if (!source.preserve.some((value, i) => value >= 128 && isInDraft(i))) {
        throw new Error('草稿须保留提取轮廓的有效区域。请修正当前稿，或改写说明重新提取。');
      }
      if (reuseExtraction) {
        const [info, trace, image] = await Promise.all([
          readJson(paths.traceInfo), readFile(paths.traced), readFile(paths.image),
        ]);
        if (info?.sha256 !== svgHash(trace) || !info.alignment) throw new Error('提取图缺少可复用的配准记录。');
        const sha256 = createHash('sha256').update(image).digest('hex');
        if (sha256 !== info.imageSha256) throw new Error('提取图在追踪后发生变化，请重新追踪再附带原图。');
        const hasRegenerate = edited.regenerate.some(value => value >= 128);
        const smoothCanvas = Math.max(context.canvas.width, context.canvas.height) >= 512;
        const { width, height } = context.canvas;
        const extendsOutside = edited.preserve.some((value, i) => {
          if (value < 128 || source.preserve[i] >= 128) return false;
          if (!smoothCanvas) return true;
          const x = i % width, y = Math.floor(i / width);
          return !((x > 0 && source.preserve[i - 1] >= 128) || (x + 1 < width && source.preserve[i + 1] >= 128) ||
            (y > 0 && source.preserve[i - width] >= 128) || (y + 1 < height && source.preserve[i + width] >= 128));
        });
        if (hasRegenerate || extendsOutside) {
          throw new Error('正式轮廓和原提取图的形体不同（含待补全或新增区域），请提交修过的 SVG。');
        }
        const aligned = await alignPartPngToCanvas(image, context.canvas, info.alignment);
        const trimmed = source.preserve.some((value, i) => value >= 128 && edited.preserve[i] < 128);
        approved = trimmed ? await maskAlignedPng(aligned, edited.preserve, context.canvas) : aligned;
      }
    } else if (reuseExtraction) {
      throw new Error('附带原图须有当前部件的透明提取 PNG。');
    }
    if (group.hiddenInReference && bytes.includes('data-region="preserve"')) throw new Error('完全遮挡部件应全部标为待补全。');
    const bounds = parent ? await checkParentBounds(paths.draft, artifactPath(context.directory, parent.id, 'completion'), context.canvas) : undefined;
    if (bounds?.status === 'fail' && !group.outOfParent) throw new Error(`子组超出已批准的父轮廓：${JSON.stringify(bounds.outsideBox)}`);
    signal.throwIfAborted();
    // Publish the required SVG last so recovery sees the final PNG decision.
    if (approved) await writeAtomic(paths.publishedImage, approved);
    else await rm(paths.publishedImage, { force: true });
    await writeAtomic(paths.output, bytes);
    await context.store.update(doc => setGroupProgress(findGroup(doc, group.id), 'outline', { status: 'completed', output: { path: paths.output } }));
    pending.delete(group.id);
    context.progress?.(`[${group.id}] ${approved ? 'SVG 与 PNG' : '三态 SVG'}：完成`);
    return textResult({ path: paths.output, reuseExtraction: !!approved,
      ...(approved && { reuseImagePath: paths.publishedImage }), remaining: [...pending.keys()] });
  }));
  const records = join(workspace, 'checks', layerItem(depth), batchId ?? '');
  await checkedTurn({ agents: context.roleSession.session, signal: context.signal, records,
    work: { unit: layerTaskName('outline', depth, batchId), targets: [...pending.keys()] },
    task: { ...task(context, 'outline', depth, layer, [...pending.keys()],
      [...(imagegen ? [imagegen] : []), trace, edit, copy, preview, groupNote, submit, createReadSvgTool(context.directory),
        createBitmapTool(context.directory, observationDirectory)], outputDirectory, batchId),
      onImageSaved: async ({ savedPath }) => { if (!nativeImages.has(savedPath)) nativeImages.set(savedPath, undefined); },
    },
    check() {
      if (!pending.size) return;
      const detail = `本层仍有未提交的部件：${[...pending.keys()].join(', ')}`;
      throw missingSubmit('submit_part_svg', detail, detail);
    },
  });
  context.roleSession.markTurnComplete();
}
