import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bodyNineAxisRounds } from '../shared/body-nine-axis.ts';
import { isPromptRounds, type PromptRound } from '../shared/prompt-rounds.ts';
import { continuationPrefix } from '../shared/step-continuation.ts';

export type BodyRound = typeof bodyNineAxisRounds[number];
export type BodyRoundPlan = PromptRound & { id: BodyRound };
export type BodyProgress = { version: 1; rounds: readonly BodyRoundPlan[]; completed: BodyRound[]; next: BodyRound | 'done' };
const progressPath = (directory: string) => join(directory, 'body-progress.json');
export const bodyRoundLabel = (round: BodyRound) => ({ body_y: '身体 Y 轴', body_x: '身体 X 轴', body_z: '身体 Z 轴' })[round];

export function isBodyRoundPlan(value: unknown): value is BodyRoundPlan[] {
  return isPromptRounds(value) && value[0]?.id === 'body_y' &&
    value.every(round => bodyNineAxisRounds.some(id => id === round.id));
}

export async function readBodyProgress(directory: string): Promise<BodyProgress | undefined> {
  let value;
  try { value = JSON.parse(await readFile(progressPath(directory), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (value?.version !== 1 || !isBodyRoundPlan(value.rounds) || !Array.isArray(value.completed) ||
      !continuationPrefix(value.rounds, value.completed) || value.next !== (value.rounds[value.completed.length]?.id ?? 'done')) {
    throw Error('身体九轴轮次记录无效：' + progressPath(directory));
  }
  return value;
}

export async function saveBodyProgress(directory: string, rounds: readonly BodyRoundPlan[], completed: BodyRound[]) {
  if (!isBodyRoundPlan(rounds) || !continuationPrefix(rounds, completed)) throw Error('身体九轴轮次计划无效');
  const state: BodyProgress = { version: 1, rounds, completed, next: rounds[completed.length]?.id ?? 'done' };
  const path = progressPath(directory), temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}
