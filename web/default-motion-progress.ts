import { defaultMotionSteps } from '../.agents/skills/live2d-maker/shared/default-motion.ts';
import { modelProgress, type Activity } from './model-progress.ts';

export async function defaultMotionProgress(directory: string, files: Set<string>, errors: string[], active = false, index?: Activity['index']) {
  return (await modelProgress(directory, files, errors, 'default-motion', defaultMotionSteps, { active, index })).section;
}
