import { nineAxisSteps, headAngleModelStep, headHairStep, nineAxisModelRounds, nineAxisHairRounds } from '../.agents/skills/live2d-maker/shared/nine-axis.ts';
import { modelProgress, type Activity } from './model-progress.ts';

export async function nineAxisProgress(directory: string, files: Set<string>, errors: string[], activity: Activity = {}) {
  const { section, progress } = await modelProgress(directory, files, errors, 'nine-axis', nineAxisSteps, activity);
  return { ...section, aliases: {} as Record<string, string>, nativeSteps: [...nineAxisSteps],
    angles: progress(headAngleModelStep, nineAxisModelRounds), hair: progress(headHairStep, nineAxisHairRounds) };
}
