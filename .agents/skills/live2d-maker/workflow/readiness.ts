import { join } from 'node:path';
import { hasFile } from '../shared/step-section.ts';
import { readStep } from '../shared/step-chain.ts';
import { nativeHeadStep, stepDeliveries } from '../shared/step-deliveries.ts';
import { partSteps, shadowStep } from '../shared/step-paths.js';
import { headCouplingStep, headPhysicsStep } from '../shared/nine-axis.ts';
import type { SectionId } from '../shared/paths.ts';

const allPresent = async (paths: readonly string[]) => (await Promise.all(paths.map(hasFile))).every(Boolean);

export function characterReferencesAvailable(root: string): Promise<boolean> {
  return allPresent(['standard.png', 'simplified-subject.png', 'base-subject.png']
    .map(name => join(root, 'part-layering', 'references', name)));
}

const lastStep: Record<SectionId, string> = {
  'part-layering': partSteps.occlusion,
  'clothing-part-layering': partSteps.occlusion,
  'raster-layering': 'step03',
  'clothing-raster-layering': 'step02',
  'character-assembly': 'step01',
  shadow: shadowStep('mask'),
  'normal-depth': shadowStep('normal-depth'),
  'nine-axis': headPhysicsStep,
};

export async function sectionDeliveryAvailable(root: string, id: SectionId): Promise<boolean> {
  const directory = join(root, id), step = lastStep[id];
  if ((await readStep(join(directory, step))).status !== 'completed') return false;
  const outputs = await stepDeliveries(directory, id, step);
  if (id === 'nine-axis' && !await nativeHeadStep(directory, headPhysicsStep)) {
    if ((await readStep(join(directory, headCouplingStep))).status !== 'completed') return false;
    outputs.push(...await stepDeliveries(directory, id, headCouplingStep));
  }
  if (id === 'part-layering' || id === 'clothing-part-layering') outputs.push(join(directory, 'groups.json'));
  if (id === 'normal-depth') outputs.push(join(root, 'lighting', 'normal.png'), join(root, 'lighting', 'depth.png'));
  return outputs.length > 0 && await allPresent(outputs);
}
