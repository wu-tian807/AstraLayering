import type { ObjectSnapshot } from '../shared/deformer/types.js';
import type { RigToolContext } from '../shared/tools/rig-context.ts';
import { readFacialModel } from './preparation.ts';

export type FacialVtubeOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
};

export async function prepareFacialVtube(
  taskRoot: string,
  _stepDir: string,
  _previousStep: string,
  options: FacialVtubeOptions = {},
) {
  const kraPath = 'character.kra';
  await readFacialModel(taskRoot, options);

  const context: RigToolContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
  };

  return { context, async verify(snapshot: ObjectSnapshot) {
    if (!snapshot.vtube) throw Error('缺少 vtube.json');
  } };
}
