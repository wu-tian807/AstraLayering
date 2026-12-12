import { join } from 'node:path';
import { writeAtomic } from '../shared/part/groups.ts';
import { isPromptRounds, type PromptRound } from '../shared/prompt-rounds.ts';
import { continuationPrefix } from '../shared/step-continuation.ts';
import { hairYawRounds, nineAxisHairRounds } from '../shared/nine-axis.ts';
import { readOptionalJson } from './internal.ts';

export const hairRounds = nineAxisHairRounds;
export type HairRound = typeof hairRounds[number];
export type HairPromptRound = PromptRound & { id: HairRound };
export const isYawRound = (round: HairRound) => hairYawRounds.some(id => id === round);
export const hairRoundLabel = (round: HairRound) => ({
  front:'前发', side:'侧发', back:'后发', remaining:'其余头发', up:'头发抬头', down:'头发低头', xy:'头发二维斜角',
})[round];
export const hairCallName = (round: HairRound) => hairRoundLabel(round) + (isYawRound(round) ? '左右制作' : '制作');
export type HairProgress = { version: 2; completed: HairRound[]; next: HairRound | 'done' };
const initial = ():HairProgress => ({version:2,completed:[],next:'front'});
const progressPath = (directory:string) => join(directory,'hair-progress.json');

export function isHairPromptPlan(rounds: unknown): rounds is HairPromptRound[] {
  return isPromptRounds(rounds) && rounds[0]?.id === 'front'
    && rounds.every(round => hairRounds.some(id => id === round.id));
}

function parseProgress(value:any) {
  const plan = value?.rounds;
  if (plan !== undefined && (value.version !== 2 || !isHairPromptPlan(plan))) throw Error('头发轮次进度无效');
  // A v2 task without a stored plan was authored before pitch and corners existed.
  const order: readonly HairRound[] = plan ? plan.map((round: HairPromptRound) => round.id)
    : value?.next === 'done' && value?.completed?.length === hairYawRounds.length ? hairYawRounds : hairRounds;
  if (value?.version !== 2 || !Array.isArray(value.completed)
    || !continuationPrefix(order.map(id => ({ id })), value.completed)
    || value.next !== (order[value.completed.length] ?? 'done')) throw Error('头发轮次进度必须使用当前 version:2 格式');
  const progress: HairProgress = { version: 2, completed: value.completed, next: value.next };
  return { progress, order, plan: plan as HairPromptRound[] | undefined };
}

export async function readHairState(directory: string) {
  const value = await readOptionalJson(progressPath(directory));
  if (value !== undefined) return parseProgress(value);
}

export async function readHairProgress(directory: string): Promise<HairProgress> {
  return (await readHairState(directory))?.progress ?? initial();
}

async function saveProgress(directory:string,value:HairProgress, plan?: readonly HairPromptRound[]) {
  await writeAtomic(progressPath(directory), JSON.stringify({ ...value, ...(plan ? { rounds: plan } : {}) },null,2)+'\n',
    { createParent: false, cleanupTemporary: false });
}

export async function saveHairPlan(directory: string, plan: readonly HairPromptRound[], completed: HairRound[]) {
  if (!continuationPrefix(plan, completed)) throw Error('头发轮次进度无效');
  await saveProgress(directory, { version: 2, completed, next: plan[completed.length]?.id ?? 'done' }, plan);
}

export async function completeHairRound(directory:string,round:HairRound) {
  const state = await readHairState(directory);
  const progress=state?.progress ?? initial();
  if(progress.next!==round)throw Error('头发轮次进度已变化，不能重复完成或跳过轮次');
  const completed=[...progress.completed,round];
  await saveProgress(directory,{version:2,completed,next:(state?.order ?? hairRounds)[completed.length] ?? 'done'},state?.plan);
}
