import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import type { ObjectSnapshot } from '../shared/deformer/types.js';
import { saveStepSnapshot } from '../shared/deformer/snapshot.js';
import { seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { reserveOutputs } from '../workflow/executions.ts';
import { readFacialModel, type FacialPartsManifest } from './preparation.ts';

export type EyePhysicsOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
  manifest?: FacialPartsManifest;
};

export async function prepareEyePhysics(
  taskRoot: string,
  _stepDir: string,
  _previousStep: string,
  options: EyePhysicsOptions = {},
) {
  const kraPath = 'character.kra';
  const base = await readFacialModel(taskRoot, options);

  const context: PhysicsContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    base,
    drivers: {
      x: ['ParamEyeBallX', POSE_AXES.head.X.id],
      y: ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallY', POSE_AXES.head.Y.id],
      angle: POSE_AXES.head.Z.id,
    },
  };

  if (!base.physics) {
    await saveStepSnapshot(taskRoot, '.', seedPhysics(context), { beforeWrite: reserveOutputs });
  }

  return { context, async verify(snapshot: ObjectSnapshot) {
    if (!snapshot.physics) throw Error('缺少 physics.json');
  } };
}
