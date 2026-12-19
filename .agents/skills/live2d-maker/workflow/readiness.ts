import { join } from 'node:path';
import { hasFile } from '../shared/step-section.ts';
import { readStep } from '../shared/step-chain.ts';
import { stepDeliveries } from '../shared/step-deliveries.ts';
import { partFiles, partSteps, shadowStep } from '../shared/step-paths.js';
import { isModelSection, modelSections, type ModelSectionId } from '../shared/model-sections.ts';
import type { SectionId } from '../shared/workflow-graph.ts';

const allPresent = async (paths: readonly string[]) => (await Promise.all(paths.map(hasFile))).every(Boolean);

export function characterReferencesAvailable(root: string): Promise<boolean> {
  return allPresent(['standard.png', 'simplified-subject.png', 'base-subject.png']
    .map(name => join(root, name)));
}

const lastStep: Record<Exclude<SectionId, ModelSectionId>, string> = {
  'part-layering': partSteps.occlusion,
  'clothing-part-layering': partSteps.occlusion,
  'raster-layering': 'step03',
  'clothing-raster-layering': 'step02',
  'character-assembly': 'step01',
  shadow: shadowStep('mask'),
  'normal-depth': shadowStep('normal-depth'),
};

export async function sectionDeliveryAvailable(root: string, id: SectionId, strict = false): Promise<boolean> {
  const directory = join(root, id), step = isModelSection(id) ? modelSections[id].steps.at(-1)! : lastStep[id];
  if ((await readStep(join(directory, step))).status !== 'completed') return false;
  const outputs = await stepDeliveries(directory, id, step);
  const hasSnapshot = isModelSection(id) && modelSections[id].hasSnapshot;
  if (hasSnapshot && !await hasSnapshot(directory, step)) return false;
  if (id === 'part-layering' || id === 'clothing-part-layering') outputs.push(join(root, partFiles(id).groups));
  if (!outputs.length) return false;
  const present = await Promise.all(outputs.map(hasFile));
  if (present.every(Boolean)) return true;
  if (!strict) return false;
  const missing = outputs.filter((_, i) => !present[i]);
  throw Error(id + '/' + step + ' 缺少交付文件：' + missing.join('、') + '。请恢复文件或重试对应步骤。');
}
