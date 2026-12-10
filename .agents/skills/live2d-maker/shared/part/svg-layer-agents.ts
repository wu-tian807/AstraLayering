import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { AgentSession, AgentTask } from '../agents/dispatcher.ts';
import { imageGenerationTool } from '../agents/images.ts';
import type { WorkflowEnvironment } from '../harness/environment.ts';
import { checkedTurn, missingSubmit } from '../harness/checked-turn.ts';
import { textResult, type FunctionTool } from '../harness/function-tools.ts';
import { toolDefinition } from '../harness/tool-config.ts';
import { sectionKnowledgeDirectory, stepKnowledge, renderKnowledge } from '../knowledge.ts';
import { beginStep, checkStep, completeStep } from '../step-chain.ts';
import { taskRootOf } from '../task-paths.ts';
import type { ImageProcessingOptions } from '../image-processing.ts';
import { artifactPath, readJson, readOptional, svgHash } from './artifact-facts.ts';
import { createBitmapTool } from './bitmap-tool.ts';
import { decodeChildren } from './children-agent.ts';
import { groupValues, partKnowledge } from './group-prompts.ts';
import { findGroup, normalizeGroups, setGroupProgress, writeAtomic, type GroupStore } from './groups.ts';
import type { GroupNode, GroupSeed } from './layering-types.ts';
import { groupNoteTool } from './outline-agent.ts';
import { groupStep } from './part-steps.ts';
import { blankPartition, editPartition, fitPartImage, pathMask, readPartition, tracePartImage, tracePartition,
  type ImageAlignment } from './layer-geometry.ts';
import { checkParentBounds, createSvgPreviewTool, createSvgReadTool, observedPath, validateGroupSvg, type Canvas } from './svg-tools.ts';

export type LayerEntry = { group: GroupNode; parent?: GroupNode };
export type SvgLayerContext = {
  directory: string; reference: string; canvas: Canvas; store: GroupStore;
  agents: AgentSession; signal?: AbortSignal; progress?: (message: string) => void;
};

const section = 'part-layering';
const outlineStep = 'step09_svg_layer';
const groupStepName = 'step08_layer_groups';
const outlinePaths = (directory: string, id: string) => {
  const step = groupStep(directory, id, 'outline').directory, workspace = join(step, 'workspace');
  return {
    step, workspace, image: join(workspace, 'extracted.png'), draft: join(workspace, 'outline.draft.svg'),
    incoming: join(workspace, 'extracted.incoming.png'), traced: join(workspace, 'outline.extracted.svg'),
    traceInfo: join(workspace, 'outline.extracted.json'),
    output: artifactPath(directory, id, 'completion'), submission: join(step, 'geometry.json'),
    visible: artifactPath(directory, id, 'outline'),
  };
};

const groupId = { type: 'string', minLength: 1 };
function tool(name: string, properties: Record<string, unknown>, required: string[], execute: FunctionTool['execute']): FunctionTool {
  return { name, description: name, inputSchema: { type: 'object', properties, required, additionalProperties: false }, execute };
}
function parameters(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('调用参数须匹配工具定义。');
  }
  return value as Record<string, unknown>;
}

function layerPriorTools(context: SvgLayerContext, entries: LayerEntry[], drawing: boolean) {
  const knowledge = sectionKnowledgeDirectory(section);
  const paths = new Map<string, string>();
  const generic = drawing ? [] : partKnowledge({ id: section }, 'children').files('main')
    .filter(path => path.endsWith('10-直属结构拆分.md') && existsSync(path));
  for (const path of generic) paths.set(path, '');
  const groups = entries.map(({ group, parent }) => {
    const priorFiles = drawing
      ? partKnowledge({ id: section }, 'completion').files('main', group.id)
      : partKnowledge({ id: section }, 'children').files('main', group.id);
    const priors = priorFiles.filter(path => path.startsWith(knowledge) && /[\\/]prompts[\\/]groups[\\/]/.test(path));
    for (const path of priors) paths.set(path, group.id);
    const { draft, incoming, output } = outlinePaths(context.directory, group.id);
    return {
      id: group.id, kind: group.kind ?? 'group', note: group.note,
      hiddenInReference: group.hiddenInReference ?? false, outOfParent: group.outOfParent ?? false, priorFiles: priors,
      ...(parent && { parentId: parent.id, parentSvg: artifactPath(context.directory, parent.id, 'completion') }),
      ...(drawing ? { draft, extraction: incoming, final: output,
        submitted: group.steps.completion.status === 'completed' } : { completedSvg: output }),
    };
  });
  const read = knownTool('read_part_prior', async (value, signal) => {
    signal.throwIfAborted();
    const { path } = parameters(value, ['path']);
    if (typeof path !== 'string' || !paths.has(path)) throw new Error('只读取当前层提供的部件先验路径。');
    const text = await readFile(path, 'utf8');
    const lines = text.split(/【本次输入】/)[0];
    return textResult({ path, text: renderKnowledge(lines, paths.get(path) ? groupValues(paths.get(path)!, context.canvas) : {},
      { section, taskRoot: taskRootOf(context.directory) }) });
  });
  return { groups, generic, read };
}

function knownTool(name: string, execute: FunctionTool['execute']): FunctionTool {
  const directory = new URL('../../part-layering/tools/', import.meta.url);
  return { ...toolDefinition(name, fileURLToPath(directory)), execute };
}

function task(context: SvgLayerContext, step: 'part_layer_groups' | 'part_svg_layer', name: string, values: object,
  tools: FunctionTool[], outputDirectory: string, priors?: Record<string, string[]>): AgentTask {
  const knowledge = stepKnowledge(section, step === 'part_layer_groups' ? groupStepName : outlineStep);
  return {
    step, name, cwd: context.directory, outputDirectory, shell: false,
    prompt: knowledge.render('main', { layer_context: JSON.stringify({
      reference: context.reference, canvas: context.canvas, ...values,
    }, null, 2), ...(priors && { extract_context: JSON.stringify(priors, null, 2) }) },
    { taskRoot: taskRootOf(context.directory) }),
    tools: knowledge.tools('main', tools),
  };
}

export async function groupSvgLayer(context: SvgLayerContext, entries: LayerEntry[], depth: number): Promise<void> {
  const pending = new Set(entries.map(({ group }) => group.id));
  const observations = new Set<string>();
  const prior = layerPriorTools(context, entries, false);
  const outputDirectory = join(context.directory, 'step12_children');
  const observationDirectory = join(outputDirectory, 'observations');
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
      const result = decodeChildren(id, { children: args.children, note: args.note }, true);
      const source = await observedPath(artifactPath(context.directory, id, 'completion'));
      if (!observations.has(source + ':blend') || !observations.has(source + ':svg')) {
        throw new Error('提交前须独显和叠加查看当前父组 SVG。');
      }
      await saveSvgChildren(context, id, result.groups, result.note);
      pending.delete(id);
      return textResult({ parentId: id, pending: [...pending] });
    } finally { writing.delete(id); }
  });
  await checkedTurn({ agents: context.agents, signal: context.signal, records: join(outputDirectory, 'checks', `depth-${depth}`),
    task: task(context, 'part_layer_groups', `人物逐层分组-${depth}`, { depth, groups: prior.groups,
      commonPriors: prior.generic }, [prior.read, preview, createBitmapTool(context.directory, observationDirectory), submit], outputDirectory),
    check() {
      if (!pending.size) return;
      const detail = `本层仍有未提交的分组：${[...pending].join(', ')}`;
      throw missingSubmit('submit_layer_groups', detail, detail);
    },
  });
}

export async function saveSvgChildren(context: Pick<SvgLayerContext, 'directory' | 'store'>, id: string,
  groups: GroupSeed[], note?: string) {
  const step = groupStep(context.directory, id, 'children').directory;
  const { status } = await checkStep(step);
  await beginStep(step, status);
  await writeAtomic(join(step, 'children.json'), JSON.stringify({ groupId: id, groups, note }, null, 2) + '\n');
  await completeStep(step);
  await context.store.update(document => {
    const node = findGroup(document, id);
    node.groups = normalizeGroups(groups);
    setGroupProgress(node, 'children', { status: 'completed', output: { ids: groups.map(group => group.id) } });
  });
}

export async function drawSvgLayer(context: SvgLayerContext, layer: LayerEntry[], targets: LayerEntry[], depth: number,
  environment: WorkflowEnvironment, normalization?: ImageProcessingOptions) {
  const pending = new Map(targets.map(entry => [entry.group.id, entry]));
  const prior = layerPriorTools(context, layer, true);
  const observations = new Map<string, Set<string>>();
  const active = new Set<string>();
  const outputDirectory = join(context.directory, 'step09_outline');
  const observationDirectory = join(outputDirectory, 'observations');
  const imagegen = imageGenerationTool(environment, 'part_svg_layer', outputDirectory, normalization);
  if (!imagegen) throw new Error('人物 SVG 拆分未配置 API 生图模型。');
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
    const paths = outlinePaths(context.directory, id);
    try {
      const { status } = await checkStep(paths.step);
      await beginStep(paths.step, status);
      return await action(entry, paths, input, signal);
    } finally { active.delete(id); }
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
  const directReason = { type: 'string', minLength: 1, maxLength: 2000 };
  const trace = knownTool('trace_part_alpha', grouped(['alignment'], async ({ group }, paths, { alignment }) => {
    if (group.hiddenInReference) throw new Error('完全遮挡部件直接手描。');
    const incoming = await readOptional(paths.incoming);
    const image = incoming ?? await readOptional(paths.image);
    if (!image) throw new Error('请先保存本组透明提取图。');
    const imageSha256 = createHash('sha256').update(image).digest('hex');
    const original = await readOptional(paths.traced);
    const previous = original && await readJson(paths.traceInfo);
    if (alignment === undefined && original && previous?.alignment && previous.sha256 === svgHash(original) &&
        previous.imageSha256 === imageSha256) {
      if (incoming) await rename(paths.incoming, paths.image);
      return existsSync(paths.draft) ? textResult({ path: paths.draft, reused: true }) : saveDraft(paths, original.toString());
    }
    let registration: ImageAlignment | undefined;
    if (alignment !== undefined) {
      const values = parameters(alignment, ['x', 'y', 'scale']);
      const [x, y, scale] = [values.x, values.y, values.scale] as number[];
      if (![x, y, scale].every(Number.isFinite) || scale <= 0 || scale > 100) throw new Error('对齐须给出场景坐标 x、y 和正数 scale。');
      registration = { x, y, scale };
    }
    const svg = await tracePartImage(image, group.id, context.canvas, registration);
    const { autoOrient: source } = await sharp(image).metadata();
    const traceInfo = JSON.stringify({ sha256: svgHash(svg), imageSha256,
      alignment: registration ?? fitPartImage(source, context.canvas) }) + '\n';
    if (original?.toString() === svg && !incoming) {
      await writeAtomic(paths.traceInfo, traceInfo);
      if (existsSync(paths.draft)) return textResult({ path: paths.draft, reused: true });
    } else if (!incoming && alignment === undefined && original && existsSync(paths.draft) &&
        (!previous?.imageSha256 || previous.imageSha256 === imageSha256)) {
      // Keep a saved, explicitly aligned draft from before placement records existed.
      return textResult({ path: paths.draft, reused: true });
    }
    await clearDraft(paths);
    if (incoming) await rename(paths.incoming, paths.image);
    await writeAtomic(paths.traceInfo, traceInfo);
    await writeAtomic(paths.traced, svg);
    return saveDraft(paths, svg);
  }));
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
  const keepPaths = { type: 'array', maxItems: 256, items: { type: 'object', additionalProperties: false,
    properties: { d: { type: 'string' }, fillRule: { enum: ['nonzero', 'evenodd'] } }, required: ['d'] } };
  const copy = tool('copy_parent_region', { groupId, source: { enum: ['parent', 'candidate'] }, keep: keepPaths, directReason }, ['groupId', 'keep'],
    grouped(['source', 'keep', 'directReason'], async ({ group, parent }, paths, { source = 'parent', keep, directReason }) => {
      if ((source !== 'parent' && source !== 'candidate') || source === 'parent' && !parent) throw new Error('须有可裁取的父稿或本组提取稿。');
      if (source === 'parent') checkDirect(group, paths, directReason);
      const sourcePath = source === 'candidate' ? paths.draft : artifactPath(context.directory, parent!.id, 'completion');
      const [base, mask] = await Promise.all([readPartition(sourcePath, context.canvas), pathMask(keep, context.canvas)]);
      for (let i = 0; i < mask.length; i++) if (mask[i] < 128) base.preserve[i] = base.regenerate[i] = 0;
      if (!base.preserve.some(pixel => pixel >= 128) && !base.regenerate.some(pixel => pixel >= 128)) {
        throw new Error('裁取范围与部件无交集，请调整选区。');
      }
      return saveDraft(paths, tracePartition(group.id, context.canvas, base));
    }));
  const groupNote = tool('update_group_note', { groupId, oldText: { type: 'string' }, newText: { type: 'string' } },
    ['groupId', 'oldText', 'newText'], grouped(['oldText', 'newText'], (entry, _paths, { oldText, newText }, signal) =>
      groupNoteTool({ group: entry.group, store: context.store })
        .execute({ oldText, newText }, signal)));
  const submit = knownTool('submit_part_svg', grouped(['reuseExtraction'], async ({ group, parent }, paths, { reuseExtraction }, signal) => {
    if (reuseExtraction !== undefined && typeof reuseExtraction !== 'boolean') throw new Error('reuseExtraction 须为布尔值。');
    const bytes = await validateGroupSvg(paths.draft, group.id, context.canvas);
    const modes = observations.get(await observedPath(paths.draft));
    const sourceHash = createHash('sha256').update(bytes).digest('hex');
    if (!modes?.has(sourceHash + ':svg') || !modes.has(sourceHash + ':blend')) throw new Error('请先独显并叠加查看当前草稿。');
    let reuseImage: (ImageAlignment & Canvas & { sha256: string }) | undefined;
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
        if (source.preserve.some((value, i) => (value >= 128) !== isInDraft(i))) {
          throw new Error('正式轮廓和原提取图的形体不同，请提交修过的 SVG。');
        }
        const { format, autoOrient } = await sharp(image).metadata();
        if (format !== 'png') throw new Error('提取图须为 PNG。');
        reuseImage = { ...info.alignment, width: autoOrient.width, height: autoOrient.height, sha256 };
      }
    } else if (reuseExtraction) {
      throw new Error('附带原图须有当前部件的透明提取 PNG。');
    }
    if (group.hiddenInReference && bytes.includes('data-region="preserve"')) throw new Error('完全遮挡部件应全部标为待补全。');
    const bounds = parent ? await checkParentBounds(paths.draft, artifactPath(context.directory, parent.id, 'completion'), context.canvas) : undefined;
    if (bounds?.status === 'fail' && !group.outOfParent) throw new Error(`子组超出已批准的父轮廓：${JSON.stringify(bounds.outsideBox)}`);
    signal.throwIfAborted();
    await writeAtomic(paths.output, bytes);
    await writeAtomic(paths.visible, bytes.toString().replace(/<path data-region="regenerate" [^>]*\/>/g, ''));
    await writeAtomic(paths.submission, JSON.stringify({ groupId: group.id, sha256: svgHash(bytes), bounds, reuseImage }, null, 2) + '\n');
    await completeStep(paths.step);
    pending.delete(group.id);
    context.progress?.(`[${group.id}] ${reuseImage ? 'SVG 与 PNG' : '三态 SVG'}：完成`);
    return textResult({ path: paths.output, reuseExtraction: !!reuseImage,
      ...(reuseImage && { reuseImagePath: paths.image }), remaining: [...pending.keys()] });
  }));
  for (const { group } of targets) {
    const paths = outlinePaths(context.directory, group.id);
    const { status } = await checkStep(paths.step);
    const [record, svg, visible] = await Promise.all([readOptional(paths.submission), readOptional(paths.output), readOptional(paths.visible)]);
    const saved = record && JSON.parse(record.toString());
    if (!saved || !svg || !visible || saved.groupId !== group.id || saved.sha256 !== svgHash(svg)) {
      if (status === 'completed') throw new Error(`${group.id} 的分层几何缺失或改变，请对该步骤重试。`);
      continue;
    }
    if (status === 'absent') continue;
    if (status !== 'completed') {
      await beginStep(paths.step, status);
      await completeStep(paths.step);
    }
    pending.delete(group.id);
  }
  if (!pending.size) return;
  const groups = prior.groups.map(({ priorFiles, ...group }) => group);
  const priors = Object.fromEntries(prior.groups.filter(group => pending.has(group.id) && group.priorFiles.length)
    .map(group => [group.id, group.priorFiles]));
  await checkedTurn({ agents: context.agents, signal: context.signal, records: join(outputDirectory, 'checks', `depth-${depth}`),
    task: task(context, 'part_svg_layer', `人物逐层 SVG-${depth}`, { depth, groups, todo: [...pending.keys()] },
      [imagegen, trace, edit, copy, preview, groupNote, prior.read, submit, createSvgReadTool(context.directory),
        createBitmapTool(context.directory, observationDirectory)], outputDirectory, priors),
    check() {
      if (!pending.size) return;
      const detail = `本层仍有未提交的部件：${[...pending.keys()].join(', ')}`;
      throw missingSubmit('submit_part_svg', detail, detail);
    },
  });
}
