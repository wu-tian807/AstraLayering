import { join } from 'node:path';
import sharp from 'sharp';
import { readStep, type ChainStep } from '../step-chain.ts';
import { groupDepth, groupStepId, layerItem, parentGroupId, partSteps } from '../step-paths.js';
import { partPath, artifactPath, readJson, readOptional, readSvg } from './artifact-facts.ts';
import { GroupStore, nodeSeed, normalizeGroups, walkGroups } from './groups.ts';
import type { GroupSeed } from './layering-types.ts';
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
  const document = (await GroupStore.open(directory)).snapshot();
  const group = walkGroups(document.groups).find(entry => entry.group.id === id)?.group;
  if (!group || group.steps.children.status !== 'completed') return;
  return { groupId: id, groups: group.groups.map(nodeSeed), note: group.splitReason };
}

export async function readInitialGroups(directory: string): Promise<{ groups: GroupSeed[] } | undefined> {
  const path = partPath(directory, 'groups');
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
  const status = (await readOptional(artifactPath(directory, id, 'completion'))) ? 'completed' as const : 'absent' as const;
  if (status === 'absent') {
    if ((await readStep(join(directory, partSteps.outline, layerItem(groupDepth(id))))).status === 'completed') throw invalidLayerDelivery(id);
    return { status, complete: false };
  }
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
    throw invalidLayerDelivery(id, error);
  }
  return { status, complete: true };
}

// Structure and split decisions live together. Only tool-approved SVGs are
// published here. Work-in-progress images never determine node completion.
export async function readStepTree(directory: string, _saved?: Map<string, GroupSeed>) {
  const input = await readJson(partPath(directory, 'groups'));
  if (!input) return { groups: [], merged: false };
  if (input.version !== undefined && input.version !== 1) throw new Error('Unsupported groups document version');
  const groups = normalizeGroups(input.groups);
  for (const { group, parent } of walkGroups(groups)) {
    if (parentGroupId(group.id) !== parent?.id) throw new Error('分组直属关系不匹配：' + group.id);
    const path = artifactPath(directory, group.id, 'completion');
    group.steps.outline = await readSvg(path) ? { status: 'completed', output: { path } } : { status: 'pending' };
    group.steps.children = group.groups.length || group.kind === 'part' || group.splitReason
      ? { status: 'completed', output: { ids: group.groups.map(item => item.id) } } : { status: 'pending' };
  }
  const merged = (await readStep(join(directory, partSteps.merge))).status === 'completed';
  return { groups, merged };
}
