import { join } from 'node:path';
import { nineAxisAngleRounds } from '../shared/nine-axis.ts';
import { continuationPrefix } from '../shared/step-continuation.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readOptionalJson } from './internal.ts';

export const angleRounds = nineAxisAngleRounds;
export type AngleRound = typeof angleRounds[number];
export type AngleProgress = { version: 1; order: typeof angleRounds; completed: AngleRound[]; next: AngleRound | 'done' };
export const angleRoundLabel = (round: AngleRound) => ({ left: '左右转头', up: '抬头', down: '低头' })[round];

const progressPath = (directory: string) => join(directory, 'angle-progress.json');

export async function readAngleProgress(directory: string): Promise<AngleProgress> {
  const value = await readOptionalJson(progressPath(directory));
  if (value === undefined) return { version: 1, order: angleRounds, completed: [], next: 'left' };
  if (value?.version !== 1 || !Array.isArray(value.order) || value.order.length !== angleRounds.length ||
      !Array.isArray(value.completed) || !continuationPrefix(angleRounds.map(id => ({ id })), value.order) ||
      !continuationPrefix(angleRounds.map(id => ({ id })), value.completed) ||
      value.next !== (angleRounds[value.completed.length] ?? 'done')) throw Error('头部单轴轮次进度无效');
  return { version: 1, order: angleRounds, completed: value.completed, next: value.next };
}

export async function completeAngleRound(directory: string, round: AngleRound) {
  const progress = await readAngleProgress(directory);
  if (progress.next !== round) throw Error('头部单轴轮次进度已变化，不能重复完成或跳过轮次');
  progress.completed.push(round);
  progress.next = angleRounds[progress.completed.length] ?? 'done';
  await writeAtomic(progressPath(directory), JSON.stringify(progress, null, 2) + '\n');
}
