import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { beginStep, completeStep, readStep, type ChainStep } from '../step-chain.ts';
import { groupStepId, layerItem, parentGroupId, partSteps } from '../step-paths.js';
import { artifactPath, readJson, readOptional, readSvg } from './artifact-facts.ts';
import { GroupStore, normalizeGroups } from './groups.ts';
import type { GroupProgress, GroupSeed } from './layering-types.ts';
import { validateGroupSvg, type Canvas } from '../tools/svg-render.ts';
export { groupDepth, groupStepId, parentGroupId } from '../step-paths.js';

export const groupSteps = ['outline', 'children'] as const;
export type GroupStep = typeof groupSteps[number];

// The workbench matches the recorded request to either a whole layer or a parent batch.
export function layerTaskName(stage: GroupStep, depth: number, batchId?: string): string {
  const suffix = batchId ? `-${batchId.replaceAll('/', '-')}` : '';
  return `${stage === 'outline' ? '分层SVG制作' : '逐层结构拆分'}-${layerItem(depth)}${suffix}`;
}

export function groupStep(directory: string, id: string, step: GroupStep): ChainStep {
  const stepId = groupStepId(id, step);
  return { id: stepId, directory: join(directory, stepId) };
}

type ChildrenFile = { groupId: string; groups: GroupSeed[]; note?: string };
export async function readChildren(directory: string, id: string): Promise<ChildrenFile | undefined> {
  const path = join(directory, groupStepId(id, 'children'), 'children.json');
  const value = await readJson(path) as ChildrenFile | null | undefined;
  if (value === undefined) return;
  if (value?.groupId !== id || !Array.isArray(value.groups) || (value.note !== undefined && typeof value.note !== 'string')) {
    throw new Error(`子组记录损坏：${path}`);
  }
  for (const child of normalizeGroups(value.groups)) {
    if (parentGroupId(child.id) !== id || child.groups.length) throw new Error(`子组记录必须只包含 ${id} 的直属子组：${path}`);
  }
  return value;
}

export async function readInitialGroups(directory: string): Promise<{ groups: GroupSeed[] } | undefined> {
  const path = join(directory, partSteps.initial, 'groups.json');
  const value = await readJson(path);
  if (value === undefined) return;
  if (!Array.isArray(value?.groups) || !value.groups.length ||
      normalizeGroups(value.groups).some(group => parentGroupId(group.id) !== undefined || group.groups.length)) {
    throw new Error(`首次分组记录须包含非空的顶层分组：${path}`);
  }
  return { groups: value.groups };
}

export const invalidLayerDelivery = (id: string, cause?: unknown) =>
  new Error(`${id} 的分层产物缺失或损坏，请对该步骤重试。`, { cause });

export async function reconcileLayer(directory: string, id: string, canvas: Canvas) {
  const step = groupStep(directory, id, 'outline').directory;
  const { status } = await readStep(step);
  if (status === 'absent') return { status, complete: false };
  try {
    await validateGroupSvg(artifactPath(directory, id, 'completion'), id, canvas);
    const png = await readOptional(artifactPath(directory, id, 'image'));
    if (png) {
      const { format, hasAlpha } = await sharp(png).metadata();
      if (format !== 'png' || !hasAlpha) throw new Error('正式部件 PNG 须有透明通道。');
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== 'ENOENT' && code !== 'EISDIR') throw error;
    if (status !== 'completed') return { status, complete: false };
    throw invalidLayerDelivery(id, error);
  }
  if (status !== 'completed') {
    await beginStep(step, status);
    await completeStep(step);
  }
  return { status, complete: true };
}

// Rebuild the tree from completed per-node deliveries, using editable names
// and notes from groups.json.
async function readGroupTree(directory: string, seed: GroupSeed, saved: Map<string, GroupSeed>): Promise<unknown> {
  const id = seed.id;
  const steps: Partial<GroupProgress> = {};
  let groups: unknown[] = [];
  if ((await readStep(groupStep(directory, id, 'outline').directory)).status === 'completed') {
    const path = artifactPath(directory, id, 'completion');
    const svg = await readSvg(path).catch(error => {
      if (!(error as Error).message.startsWith('Invalid SVG output:')) throw error;
    });
    if (svg) steps.outline = { status: 'completed', output: { path } };
  }
  if ((await readStep(groupStep(directory, id, 'children').directory)).status === 'completed') {
    const split = await readChildren(directory, id);
    if (split) {
      groups = await Promise.all(split.groups.map(child => readGroupTree(directory, child, saved)));
      steps.children = { status: 'completed', output: { ids: split.groups.map(child => child.id) } };
    }
  }
  const { id: _id, kind: _kind, ...edited } = saved.get(id) ?? {};
  return { ...seed, ...edited, groups, steps };
}

export async function readStepTree(directory: string, saved: Map<string, GroupSeed>): Promise<{ groups: unknown[]; merged: boolean }> {
  if ((await readStep(join(directory, partSteps.initial))).status !== 'completed') return { groups: [], merged: false };
  const initial = await readInitialGroups(directory);
  if (!initial) throw new Error('首次分组缺少 groups.json，请对该步骤重试。');
  const groups = await Promise.all(initial.groups.map(seed => readGroupTree(directory, seed, saved)));
  const merged = (await readStep(join(directory, partSteps.merge))).status === 'completed';
  return { groups, merged };
}

export async function invalidatePartArtifacts(root: string, step: string): Promise<void> {
  const merge = [partSteps.merge, 'preview.svg', 'preview.draft.svg', partSteps.occlusion, 'occlusion.json'];
  const [phase, ...items] = step.split('/');
  let paths: string[];
  let refresh = false;
  if (step === partSteps.initial) {
    paths = [partSteps.initial, partSteps.outline, partSteps.children, 'parts', 'groups.json', ...merge];
  } else if ((phase === partSteps.outline || phase === partSteps.children) && items.length &&
      items.every((item, index) => index % 2 ? item === 'children' : /^[\p{L}\p{N}_-]+$/u.test(item)) && items.length % 2 === 1) {
    const branch = items.join('/');
    const id = items.filter((_, index) => index % 2 === 0).join('/');
    paths = [step, join('parts', id), ...merge];
    if (phase === partSteps.outline) paths.push(join(partSteps.children, branch),
      artifactPath('', id, 'completion'), artifactPath('', id, 'image'));
    else paths.push(join(partSteps.outline, branch, 'children'));
    refresh = true;
  } else if (step === partSteps.merge) paths = merge;
  else if (step === partSteps.occlusion) paths = [partSteps.occlusion, 'occlusion.json'];
  else throw new Error(`不支持的分层重试步骤：${step}`);

  for (const path of paths) await rm(join(root, path), { recursive: true, force: true });
  if (refresh) await (await GroupStore.open(root)).update(() => {});
}
