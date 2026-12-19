import { bodyModels } from '../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { modelProgress, type Activity } from './model-progress.ts';

export async function bodyNineAxisProgress(directory: string, files: Set<string>, errors: string[], activity: Activity = {}) {
  return (await modelProgress(directory, files, errors, 'body-nine-axis', bodyModels.ids, activity)).section;
}
