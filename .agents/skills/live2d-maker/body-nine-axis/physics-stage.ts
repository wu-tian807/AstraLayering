import { kraFileNames } from '../shared/kra-paths.ts';
import { bodyShadingStep, bodyPhysicsStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep, bodyDistanceStep } from '../shared/body-nine-axis.ts';
import { defineSnapshotChain } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';

export const bodyModels = defineSnapshotChain('body-nine-axis', [
  { id: bodyVerticalStep, blendForm: 'bodyY' },
  { id: bodyTurnStep, blendForm: 'bodyX' },
  { id: bodyTiltStep, blendForm: 'bodyZ' },
  { id: bodyShadingStep, artwork: kraFileNames.characterNineAxis, shadows: true,
    forms: { bodyShadeY: 'bodyShading', bodyShadeX: 'bodyShading', bodyShadeZ: 'bodyShading' } },
  { id: bodyPhysicsStep, blendForm: 'physics', writes: ['physics', 'vtube'] },
  { id: bodyDistanceStep, blendForm: 'bodyDistance', writes: ['physics', 'vtube'] },
], headModels.stage(headPhysicsStep));

export const firstBodyStage = bodyModels.stage(bodyVerticalStep);
