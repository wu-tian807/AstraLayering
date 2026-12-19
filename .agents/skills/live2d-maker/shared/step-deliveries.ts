import { lstat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { clothingPreparationStep, partSteps, standardReferenceSteps } from './step-paths.js';
import { partPath, artifactPath } from './part/artifact-facts.ts';
import { occlusionPath } from './part/occlusion-plan.ts';
import type { SectionId } from './workflow-graph.ts';
import { steps as personSteps } from '../raster-layering/steps.ts';
import { steps as clothingSteps } from '../clothing-raster-layering/steps.ts';
import { steps as assemblySteps } from '../character-assembly/steps.ts';
import { maskSteps, mapSteps } from '../shadow/steps.ts';
import { isModelSection, modelSections } from './model-sections.ts';
export { frameFiles, headSnapshotFiles, videoFiles } from './model-deliveries.ts';

// The files a completed step must still hold. A run refuses to keep a completed
// step that lost one; retry is how such a step is redone. Paths are absolute;
// some part products live outside the step directory.
const rasterSteps: Partial<Record<SectionId, readonly { id: string; requiredFiles: readonly string[] }[]>> = {
  'raster-layering': personSteps, 'clothing-raster-layering': clothingSteps,
  'character-assembly': assemblySteps, shadow: maskSteps, 'normal-depth': mapSteps,
};
const references = (root: string, name: string) => join(dirname(root), name);
const itemGroup = (item: string) => item.split('/children/').join('/');
const present = (path: string) => lstat(path).then(info => info.isFile() && info.size > 0, () => false);

export async function stepDeliveries(root: string, section: SectionId, id: string, { includeChildren = true } = {}): Promise<string[]> {
  if (isModelSection(section)) {
    const model = modelSections[section];
    return model.steps.includes(id) ? model.deliveries(root, id) : [];
  }
  const raster = rasterSteps[section];
  if (raster) return raster.find(step => step.id === id)?.requiredFiles.map(file => join(dirname(root), file)) ?? [];
  const [step, ...items] = id.split('/'), item = items.join('/');
  if (section === 'clothing-part-layering' && step === clothingPreparationStep) return [references(root, 'clothing.png')];
  if (section === 'part-layering') {
    if (step === partSteps.subject) return [references(root, 'selection.json'), references(root, 'subject.png')];
    if (step === partSteps.options) return [join(dirname(root), 'run.json')];
    if (standardReferenceSteps.some(id => id === step)) return [references(root, 'standard.png')];
    if (step === partSteps.simplified) return [references(root, 'simplified-subject.png')];
    if (step === partSteps.base) return [references(root, 'base-subject.png')];
  }
  if (section === 'part-layering' || section === 'clothing-part-layering') {
    if (id === partSteps.initial) return [partPath(root, 'groups')];
    if (step === partSteps.outline && item) return [artifactPath(root, itemGroup(item), 'completion')];
    if (step === partSteps.children && item) return [partPath(root, 'groups')];
    if (id === partSteps.merge) return [partPath(root, 'preview')];
    if (id === partSteps.occlusion) return [occlusionPath(root)];
  }
  return [];
}

export async function missingDeliveries(root: string, section: SectionId, id: string, options?: Parameters<typeof stepDeliveries>[3]): Promise<string[]> {
  const missing: string[] = [];
  for (const path of await stepDeliveries(root, section, id, options)) {
    if (!await present(path)) missing.push(path);
  }
  return missing;
}
