import { selectedHeadFrames } from './head-references.ts';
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
import { headModels, nineAxisAngleRounds } from './nine-axis.ts';
import { bodyModels } from '../body-nine-axis/physics-stage.ts';
import { isNativeBodyStep } from './body-nine-axis.ts';
import { defaultMotionActiveIdleStep, defaultMotionPlanStep } from './default-motion.ts';
import { facialRigSteps } from './facial-rig.ts';
import { activeOutputs, facialOutputs } from './model-deliveries.ts';
import { STEP_FILES } from './deformer/snapshot.js';
import { snapshotFiles } from './deformer/snapshot-chain.ts';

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

export async function nativeHeadStep(root: string, id: string) {
  return headModels.ids.some(model => model === id) && await present(join(dirname(root), STEP_FILES.parameters));
}

export function headSnapshotFiles(root: string, id: string, strict = false) {
  const model = headModels.ids.find(model => model === id);
  if (!model) throw Error('未知的头部模型步骤：' + id);
  return snapshotFiles(dirname(root), headModels.stage(model), strict);
}

export const videoFiles = ['upper-body.png', 'crop.json', 'videos.json', ...nineAxisAngleRounds.map(g => g + '.mp4')]
  .map(name => 'videos/' + name);

export async function frameFiles(task: string) {
  const directory = join(task, 'frames'), manifest = 'selected-frames.json';
  const selected = await present(join(directory, manifest)) ? await selectedHeadFrames(directory, nineAxisAngleRounds) : undefined;
  const images = nineAxisAngleRounds.flatMap(name => [name + '.png', ...(selected?.[name].references ?? []).map(item => item.path)]);
  return [manifest, 'views.json', ...images.flatMap(image => [image, 'frames/' + image])]
    .map(file => 'frames/' + file);
}

async function nineAxisDeliveries(root: string, id: string): Promise<string[]> {
  const task = dirname(root);
  if (id === 'step01_video') return videoFiles.map(file => join(task, file));
  if (id === 'step02_frames') return (await frameFiles(task)).map(file => join(task, file));
  return headModels.ids.some(model => model === id) ? headSnapshotFiles(root, id) : [];
}

export async function stepDeliveries(root: string, section: SectionId, id: string, { includeChildren = true } = {}): Promise<string[]> {
  if (section === 'nine-axis') return nineAxisDeliveries(root, id);
  const task = dirname(root);
  if (section === 'body-nine-axis' && isNativeBodyStep(id)) return snapshotFiles(task, bodyModels.stage(id));
  if (section === 'facial-rig' && facialRigSteps.some(step => step === id)) {
    return (await facialOutputs(task, id)).map(file => join(task, file));
  }
  if (section === 'default-motion') {
    if (id === defaultMotionPlanStep) return [join(task, 'motion-plan.json')];
    if (id === defaultMotionActiveIdleStep) return (await activeOutputs(task)).map(file => join(task, file));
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
