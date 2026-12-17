import { kraFileNames } from '../shared/kra-paths.ts';
import { bodyShadingStep, bodyPhysicsStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep, bodyXposStep, bodyVtubeStep } from '../shared/body-nine-axis.ts';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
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
  { id: bodyXposStep, blendForm: 'bodyPosX' },
  { id: bodyShadingStep, artwork: kraFileNames.characterNineAxis, shadows: true,
    forms: { ...shades, bodyShadePosX: 'bodyShading' },
    whenParameter: { bodyShadePosX: POSE_AXES.position.PosX.id } },
  { id: bodyPhysicsStep, blendForm: 'physics', writes: ['physics'] },
  { id: bodyVtubeStep, writes: ['vtube'] },
], headModels.stage(headPhysicsStep));

export const bodyStages = bodyModels.ids.map(id => bodyModels.stage(id));
export const firstBodyStage = bodyStages[0];
