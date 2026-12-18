import { bodyModels } from '../.agents/skills/live2d-maker/body-nine-axis/physics-stage.ts';
import { modelProgress, type Activity } from './model-progress.ts';

export async function bodyNineAxisProgress(directory: string, files: Set<string>, errors: string[], active = false, index?: Activity['index']) {
  const ids: string[] = [...bodyModels.ids];
  // This retired step can still have a delivery in an imported task.
  if (index?.steps.step04_zpos) ids.splice(3, 0, 'step04_zpos');
  return (await modelProgress(directory, files, errors, 'body-nine-axis', ids, { active, index })).section;
}
