import type { PromptRound } from '../shared/prompt-rounds.ts';
import { headAccessoriesStep, headAngleModelStep, headHairStep, headJawStep, headPhysicsStep } from '../shared/nine-axis.ts';
import { angleRounds, angleRoundLabel } from './angle-progress.ts';
import { hairRounds, hairRoundLabel } from './hair-progress.ts';

const physicsTitles: Record<string, string> = {
  initial: '头发物理', ears: '兽耳物理', accessories: '头部挂件物理与整头验收',
};

// The first prompt is always "initial". The model and saved executions use
// the actual view or hair region instead. Resolve it before dispatch or display.
export function anglePlan(rounds: PromptRound[]) {
  const expected = ['initial', ...angleRounds.slice(1)];
  if (rounds.map(round => round.id).join(',') !== expected.join(',')) throw Error('Step 02 requires rounds ' + expected.join(', '));
  return angleRounds.map((id, index) => ({ ...rounds[index], id, title: angleRoundLabel(id) }));
}

export function hairPlan(rounds: PromptRound[]) {
  if (rounds.length !== hairRounds.length || rounds.some((r, i) => i && r.id !== hairRounds[i])) {
    throw Error('头发先验须依次包含左右四轮、抬头、低头和二维斜角。');
  }
  return hairRounds.map((id, index) => ({ ...rounds[index], id, title: hairRoundLabel(id) }));
}

export function headPlan(step: string, rounds: PromptRound[]) {
  if (step === headAngleModelStep) return anglePlan(rounds);
  if (step === headHairStep) return hairPlan(rounds);
  return rounds.map((round, i) => {
    const title = step === headAccessoriesStep ? (i === 0 ? '头部贴合与随动件' : '头部强纵深立体件')
      : step === headJawStep ? (i === 0 ? '头部投影挂载与修形' : '下颌线与转面明暗')
      : step === headPhysicsStep ? physicsTitles[round.id] : undefined;
    return { ...round, title };
  });
}
