// Read-only layout of projects saved before the preparation step was retired.
// Keep this out of the production step order. In particular, step07_jaw-line
// can also be present in a current task and is not a layout discriminator.
import { join } from 'node:path';
import { readStep } from './step-chain.ts';
import { safeTaskPath } from './task-paths.ts';
import { headCouplingStep, headHairStep, headPhysicsStep, headRollStep } from './nine-axis.ts';

export const preparedHeadAliases: Readonly<Record<string, string>> = {
  step01_video: 'step02_video', step02_frames: 'step03_frames', step03_angles: 'step04_angles',
  [headHairStep]: 'step08_hair', 'step06_head-accessories': 'step09_head-accessories',
  'step09_head-pitch': 'step10_head-pitch', 'step10_head-angle-xy': 'step11_head-angle-xy',
  [headRollStep]: 'step12_head-roll', [headPhysicsStep]: 'step13_head-physics', [headCouplingStep]: 'step14_head-coupling',
};
export const preparedHeadSteps = [
  'step01_preparation', 'step02_video', 'step03_frames', 'step04_angles', 'step05_frames', 'step06_angle-xy',
  'step07_jaw-line', 'step08_hair', 'step09_head-accessories', 'step10_head-pitch', 'step11_head-angle-xy',
  'step12_head-roll', 'step13_head-physics', 'step14_head-coupling',
] as const;
export const preparedHeadModels = preparedHeadSteps.slice(6, 12).reverse().map(id => 'nine-axis/' + id + '/deformers.json');
export const preparedHeadRoll = preparedHeadAliases[headRollStep];
export const preparedHeadPhysics = 'nine-axis/' + preparedHeadAliases[headPhysicsStep] + '/physics.json';
export const preparedHeadCoupling = 'nine-axis/' + preparedHeadAliases[headCouplingStep] + '/coupling.json';
export const migratedHeadStep = 'step14_head-cubism-v3';

export async function hasPreparedHead(task: string) {
  try {
    const root = await safeTaskPath(task, 'nine-axis');
    // A trimmed archive can start at the cumulative roll model. Its exact
    // step name is unique to the same generation as step01_preparation.
    if ((await readStep(join(root, preparedHeadSteps[0]))).status !== 'completed'
      && (await readStep(join(root, preparedHeadRoll))).status !== 'completed') return false;
    for (const id of ['step01_video', 'step03_angles', headHairStep]) {
      if ((await readStep(join(root, id))).status !== 'absent') return false;
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
