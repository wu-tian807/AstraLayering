import { join } from 'node:path';
import { readOutline } from './outline.ts';
import { readStep, type ChainStep } from '../step-chain.ts';
import { groupDepth, groupStepId, layerItem, parentGroupId, partSteps } from '../step-paths.js';
import { partPath, artifactPath, readJson, readOptional } from './artifact-facts.ts';
import { validateGroupTree, walkGroups } from './groups.ts';
import type { GroupSeed } from './layering-types.ts';
import type { Canvas } from '../tools/svg-render.ts';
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

export function childSplitIssue(groups: GroupSeed[]) {
  if (groups.length === 1 && groups[0].kind === 'part') {
    return '不要用 group 包装唯一 part；当前完整形体已不可再拆时提交空 children，并说明终止依据';
  }
}

export function validateInitialGroups(value: { groups: GroupSeed[]; version?: unknown }) {
  const groups = validateGroupTree(value);
  if (!groups.length || groups.some(g => parentGroupId(g.id) || g.groups.length || g.kind === 'part' ||
      !/^[a-z][a-z0-9_]*$/.test(g.id))) {
    throw Error('首次分组记录须为非空的顶层分组，使用 snake_case 名称，不包含 part 或子组。');
  }
  return { groups: value.groups };
}

export async function readInitialGroups(directory: string) {
  const value = await readJson(partPath(directory, 'groups'));
  if (value !== undefined) return validateInitialGroups(value);
}

export class InvalidLayerDelivery extends Error {
  constructor(id: string, cause?: unknown) {
    super(`${id} 的分层产物缺失或损坏，请对该步骤重试。${cause instanceof Error ? cause.message : ''}`, { cause });
  }
}

export async function reconcileLayer(directory: string, input: GroupSeed | string, canvas: Canvas) {
  const group = typeof input === 'string'
    ? walkGroups(await readGroupTree(directory)).find(entry => entry.group.id === input)?.group : input;
  if (!group) throw new InvalidLayerDelivery(String(input));
  try {
    if (await readOutline(directory, group, canvas)) return { status: 'completed' as const, complete: true };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== 'ENOENT' && code !== 'EISDIR') throw error;
    throw new InvalidLayerDelivery(group.id, error);
  }
  if ((await readStep(join(directory, partSteps.outline, layerItem(groupDepth(group.id))))).status === 'completed') {
    throw new InvalidLayerDelivery(group.id);
  }
  return { status: 'absent' as const, complete: false };
}

export async function readGroupTree(directory: string) {
  const input = await readJson(partPath(directory, 'groups'));
  return input === undefined ? [] : validateGroupTree(input);
}

// The tree records presence. Validate the contents against the canvas at
// dispatch and recovery, where an unfinished batch can repair a damaged SVG.
export async function readStepTree(directory: string) {
  const groups = await readGroupTree(directory);
  if (!groups.length) return { groups, merged: false };
  for (const { group } of walkGroups(groups)) {
    const path = artifactPath(directory, group.id, 'completion');
    group.steps.outline = await readOptional(path) ? { status: 'completed', output: { path } } : { status: 'pending' };
    group.steps.children = group.groups.length || group.kind === 'part' || group.splitReason
      ? { status: 'completed', output: { ids: group.groups.map(item => item.id) } } : { status: 'pending' };
  }
  const merged = (await readStep(join(directory, partSteps.merge))).status === 'completed';
  return { groups, merged };
}
