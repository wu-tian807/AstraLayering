// Task-relative paths for the current pipeline.
// Models name their saved KRA source; PNG snapshots are derived data.
import { defineSnapshotChain } from './deformer/snapshot-chain.ts';
import { kraFileNames } from './kra-paths.ts';
export const headAngleModelStep = 'step03_angles';
export const headHairStep = 'step04_hair';
export const headAccessoriesStep = 'step05_head-accessories';
export const headJawStep = 'step07_jaw-line';
export const headPhysicsStep = 'step08_head-physics';
export const headRollStep = 'step06_head-roll';
export const finishingSteps = [headAccessoriesStep, headJawStep] as const;
export type FinishingStep = typeof finishingSteps[number];
export const headAngleSource = 'head-xy';
export const hairSource = 'hair-xy';
export const hairBindingId = 'hairXY';
// Only these steps publish native model snapshots, in inheritance order.
export const headModels = defineSnapshotChain('nine-axis', [
  { id: headAngleModelStep, formGroup: headAngleSource, artwork: kraFileNames.characterNineAxis },
  { id: headHairStep, formGroup: hairSource },
  { id: headAccessoriesStep, formGroup: 'accessories-xy', artwork: kraFileNames.characterNineAxis, shadows: true },
  { id: headRollStep, forms: { headZ: 'head-z' } },
  { id: headJawStep, formGroup: 'jaw-xy', artwork: kraFileNames.characterNineAxis, shadows: true },
  { id: headPhysicsStep, blendForm: 'head-physics', writes: ['physics'] },
]);
export const headModelSteps = headModels.ids;
export const nineAxisSteps = [
  'step01_video',
  'step02_frames',
  'step03_angles',
  headHairStep,
  headAccessoriesStep,
  headRollStep,
  headJawStep,
  headPhysicsStep,
] as const;
export const nineAxisAngleRounds = ['left', 'up', 'down'] as const;
export const nineAxisModelRounds = [...nineAxisAngleRounds, 'xy'] as const;
export const hairYawRounds = ['front', 'side', 'back', 'remaining'] as const;
export const nineAxisHairRounds = [...hairYawRounds, 'up', 'down', 'xy'] as const;
export const nineAxisProgressSteps: readonly string[] = nineAxisSteps;
