import { kraFileNames } from '../shared/kra-paths.ts';
import { bodyShadingStep, bodyPhysicsStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep, bodyDistanceStep, bodyTranslationStep, bodyVtubeStep } from '../shared/body-nine-axis.ts';
import { defineSnapshotChain } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';

const rotations = [
  { id: bodyTurnStep, blendForm: 'bodyX' },
  { id: bodyVerticalStep, blendForm: 'bodyY' },
  { id: bodyTiltStep, blendForm: 'bodyZ' },
] as const;
const shades = { bodyShadeY: 'bodyShading', bodyShadeX: 'bodyShading', bodyShadeZ: 'bodyShading' };
export const bodyModels = defineSnapshotChain('body-nine-axis', [
  ...rotations,
  { id: bodyDistanceStep, blendForm: 'bodyDistance' },
  { id: bodyTranslationStep, blendForm: 'bodyTranslation' },
  { id: bodyShadingStep, artwork: kraFileNames.characterNineAxis, shadows: true,
    forms: { ...shades,
      bodyShadeDistance: 'bodyShading', bodyShadePosX: 'bodyShading', bodyShadePosY: 'bodyShading' } },
  { id: bodyPhysicsStep, blendForm: 'physics', writes: ['physics'] },
  { id: bodyVtubeStep, writes: ['vtube'] },
], headModels.stage(headPhysicsStep));

export const bodyStages = bodyModels.ids.map(id => bodyModels.stage(id));
export const firstBodyStage = bodyStages[0];
