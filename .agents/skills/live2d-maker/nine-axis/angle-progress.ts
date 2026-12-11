import { join } from 'node:path';
import { nineAxisAngleRounds, nineAxisModelRounds } from '../shared/nine-axis.ts';
import { continuationPrefix } from '../shared/step-continuation.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readOptionalJson } from './internal.ts';

export const angleRounds = nineAxisModelRounds;
export type AxisRound = typeof nineAxisAngleRounds[number];
export type AngleRound = typeof angleRounds[number];
export type AngleProgress = { version: 2; order: typeof angleRounds; completed: AngleRound[]; next: AngleRound | 'done' };
export const angleRoundLabel = (round: AngleRound) => ({ left: '左右转头', up: '抬头', down: '低头', xy: '二维关键形' })[round];

const progressPath = (directory: string) => join(directory, 'angle-progress.json');

export async function readAngleProgress(directory: string, modelCompleted = false): Promise<AngleProgress> {
  const value = await readOptionalJson(progressPath(directory));
  if (value === undefined) return { version: 2, order: angleRounds, completed: [], next: 'left' };
  const order = value?.version === 1 ? nineAxisAngleRounds : value?.version === 2 ? angleRounds : [];
  const rounds = order.map(id => ({ id }));
  if (order.length === 0 || !Array.isArray(value.order) || value.order.length !== order.length ||
      !Array.isArray(value.completed) || !continuationPrefix(rounds, value.order) ||
      !continuationPrefix(rounds, value.completed) ||
      value.next !== (order[value.completed.length] ?? 'done')) throw Error('头部九轴轮次进度无效');
  // A completed v1 model already has corner geometry, but its agent only ran the axis rounds.
  const completed: AngleRound[] = value.completed;
  const next = value.version === 1 && value.next === 'done' && modelCompleted ? 'done'
    : angleRounds[completed.length] ?? 'done';
  return { version: 2, order: angleRounds, completed, next };
}

export async function completeAngleRound(directory: string, round: AngleRound) {
  const progress = await readAngleProgress(directory);
  if (progress.next !== round) throw Error('头部九轴轮次进度已变化，不能重复完成或跳过轮次');
  progress.completed.push(round);
  progress.next = angleRounds[progress.completed.length] ?? 'done';
  await writeAtomic(progressPath(directory), JSON.stringify(progress, null, 2) + '\n');
}
