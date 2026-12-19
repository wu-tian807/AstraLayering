import { join } from 'node:path';
import { hasFile } from '../shared/step-section.ts';
import { readStep } from '../shared/step-chain.ts';
import { nativeHeadStep, stepDeliveries } from '../shared/step-deliveries.ts';
import { type ModelSectionId, partFiles, partSteps, shadowStep } from '../shared/step-paths.js';
import { bodyVtubeStep } from '../shared/body-nine-axis.ts';
import { facialRigSteps } from '../shared/facial-rig.ts';
import { defaultMotionActiveIdleStep } from '../shared/default-motion.ts';
import { headJawStep } from '../shared/nine-axis.ts';
import type { SectionId } from '../shared/workflow-graph.ts';

const allPresent = async (paths: readonly string[]) => (await Promise.all(paths.map(hasFile))).every(Boolean);

export function characterReferencesAvailable(root: string): Promise<boolean> {
  return allPresent(['standard.png', 'simplified-subject.png', 'base-subject.png']
    .map(name => join(root, name)));
}

export const modelSectionOutput: Record<ModelSectionId, string> = {
  'nine-axis': 'deformers.json',
  'body-nine-axis': 'vtube.json',
  'facial-rig': 'expressions.json',
  'default-motion': 'motions.json',
};

const lastStep: Record<SectionId, string> = {
  'part-layering': partSteps.occlusion,
  'clothing-part-layering': partSteps.occlusion,
  'raster-layering': 'step03',
  'clothing-raster-layering': 'step02',
  'character-assembly': 'step01',
  shadow: shadowStep('mask'),
  'normal-depth': shadowStep('normal-depth'),
  'nine-axis': headJawStep,
  'body-nine-axis': bodyVtubeStep,
  'facial-rig': facialRigSteps.at(-1)!,
  'default-motion': defaultMotionActiveIdleStep,
};

export async function sectionDeliveryAvailable(root: string, id: SectionId, strict = false): Promise<boolean> {
  const directory = join(root, id), step = lastStep[id];
  if ((await readStep(join(directory, step))).status !== 'completed') return false;
  const outputs = await stepDeliveries(directory, id, step);
  if (id === 'nine-axis' && !await nativeHeadStep(directory, headJawStep)) return false;
  if (id === 'part-layering' || id === 'clothing-part-layering') outputs.push(join(root, partFiles(id).groups));
  if (!outputs.length) return false;
  const present = await Promise.all(outputs.map(hasFile));
  if (present.every(Boolean)) return true;
  if (!strict) return false;
  const missing = outputs.filter((_, i) => !present[i]);
  throw Error(id + '/' + step + ' 缺少交付文件：' + missing.join('、') + '。请恢复文件或重试对应步骤。');
}
