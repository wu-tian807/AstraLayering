import { kraFileNames } from '../shared/kra-paths.ts';
import { bodyShadingStep, bodyPhysicsStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep, bodyZposStep, bodyXposStep, bodyVtubeStep } from '../shared/body-nine-axis.ts';
import { defineSnapshotChain } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';

const rotations = [
  { id: bodyTurnStep, formGroup: 'bodyX' },
  { id: bodyVerticalStep, formGroup: 'bodyY' },
  { id: bodyTiltStep, formGroup: 'bodyZ' },
] as const;
export const bodyModels = defineSnapshotChain('body-nine-axis', [
  ...rotations,
  { id: bodyZposStep, formGroup: 'bodyPosZ' },
  { id: bodyXposStep, formGroup: 'bodyPosX' },
  { id: bodyShadingStep, artwork: kraFileNames.characterNineAxis, shadows: true,
    formGroup: 'bodyShading' },
  { id: bodyPhysicsStep, blendForm: 'body-physics', writes: ['physics'] },
  { id: bodyVtubeStep, writes: ['vtube'] },
], headModels.stage(headPhysicsStep));

export const bodyStages = bodyModels.ids.map(id => bodyModels.stage(id));
export const firstBodyStage = bodyStages[0];
