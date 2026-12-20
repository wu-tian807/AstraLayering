// Task-relative paths for the current pipeline.
// Models name their saved KRA source; PNG snapshots are derived data.
import { defineSnapshotChain } from './deformer/snapshot-chain.ts';
import { kraFileNames } from './kra-paths.ts';
export const headAngleModelStep = 'step02_angles';
export const headHairStep = 'step03_hair';
export const headAccessoriesStep = 'step04_head-accessories';
export const headPhysicsStep = 'step06_head-physics';
export const headJawStep = 'step07_jaw-line';
export const headRollStep = 'step05_head-roll';
export const finishingSteps = [headAccessoriesStep, headJawStep] as const;
export type FinishingStep = typeof finishingSteps[number];
export const headAngleSource = 'head-xy';
export const hairSource = 'hair-xy';
export const hairBindingId = 'hairXY';
// Only these steps publish native model snapshots, in inheritance order.
export const headModels = defineSnapshotChain('nine-axis', [
  { id: headAngleModelStep, artwork: kraFileNames.characterNineAxis },
  { id: headHairStep },
  { id: headAccessoriesStep, artwork: kraFileNames.characterNineAxis },
  { id: headRollStep },
  { id: headPhysicsStep, writes: ['physics'] },
  { id: headJawStep, artwork: kraFileNames.characterNineAxis, shadows: true },
]);
export const headModelSteps = headModels.ids;
export const nineAxisSteps = ['step01_video', ...headModelSteps] as const;
export const nineAxisAngleRounds = ['left', 'up', 'down'] as const;
export const nineAxisModelRounds = [...nineAxisAngleRounds, 'xy'] as const;
export const hairYawRounds = ['front', 'side', 'back', 'remaining'] as const;
export const nineAxisHairRounds = [...hairYawRounds, 'up', 'down', 'xy'] as const;
export const nineAxisProgressSteps: readonly string[] = nineAxisSteps;
