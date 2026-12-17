import { nineAxisAngleRounds, nineAxisModelRounds } from '../shared/nine-axis.ts';
export const angleRounds = nineAxisModelRounds;
export type AxisRound = typeof nineAxisAngleRounds[number];
export type AngleRound = typeof angleRounds[number];
export type AngleProgress = { version: 2; order: typeof angleRounds; completed: AngleRound[]; next: AngleRound | 'done' };
export const angleRoundLabel = (round: AngleRound) => ({ left: '左右转头', up: '抬头', down: '低头', xy: '二维关键形' })[round];
