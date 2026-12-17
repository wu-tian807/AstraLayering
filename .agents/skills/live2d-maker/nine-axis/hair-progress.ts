import { hairYawRounds, nineAxisHairRounds } from '../shared/nine-axis.ts';

export const hairRounds = nineAxisHairRounds;
export type HairRound = typeof hairRounds[number];

export const isYawRound = (round: HairRound) => hairYawRounds.some(id => id === round);
export const hairRoundLabel = (round: HairRound) => ({
  front:'前发', side:'侧发', back:'后发', remaining:'其余头发', up:'头发抬头', down:'头发低头', xy:'头发二维斜角',
})[round];
export const hairCallName = (round: HairRound) => hairRoundLabel(round) + (isYawRound(round) ? '左右制作' : '制作');
