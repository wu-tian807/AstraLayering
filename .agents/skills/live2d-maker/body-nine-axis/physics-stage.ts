import { kraFileNames } from '../shared/kra-paths.ts';
import { bodyVtubeStep, bodyShadingStep, bodyPhysicsStep, bodyTiltStep, bodyTurnStep, bodyVerticalStep, bodyZposStep, bodyXposStep } from '../shared/body-nine-axis.ts';
import { defineSnapshotChain } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headJawStep } from '../shared/nine-axis.ts';

const rotations = [
  { id: bodyTurnStep },
  { id: bodyVerticalStep },
  { id: bodyTiltStep },
] as const;
export const bodyModels = defineSnapshotChain('body-nine-axis', [
  ...rotations,
  { id: bodyZposStep },
  { id: bodyXposStep },
  { id: bodyPhysicsStep, writes: ['physics'] },
  { id: bodyShadingStep, artwork: kraFileNames.characterNineAxis, shadows: true },
  { id: bodyVtubeStep, writes: ['vtube'] },
], headModels.stage(headJawStep));

export const bodyStages = bodyModels.ids.map(id => bodyModels.stage(id));
export const firstBodyStage = bodyStages[0];
