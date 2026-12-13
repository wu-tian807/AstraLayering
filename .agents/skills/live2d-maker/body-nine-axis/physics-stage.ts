import { bodyPhysicsStep } from '../shared/body-nine-axis.ts';
import { defineSnapshotChain } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';

export const bodyPhysicsStage = defineSnapshotChain('body-nine-axis', [
  { id: bodyPhysicsStep, blendForm: 'physics', writes: ['physics'] },
], headModels.stage(headPhysicsStep)).stage(bodyPhysicsStep);
