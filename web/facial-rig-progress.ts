import { facialRigSteps } from '../.agents/skills/live2d-maker/shared/facial-rig.ts';
import { modelProgress, type Activity } from './model-progress.ts';

export async function facialRigProgress(directory: string, files: Set<string>, errors: string[], active = false, index?: Activity['index']) {
  return (await modelProgress(directory, files, errors, 'facial-rig', facialRigSteps, { active, index })).section;
}
