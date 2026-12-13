import { lstat, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { clothingPreparationStep, partSteps, standardReferenceSteps } from './step-paths.js';
import { artifactPath } from './part/artifact-facts.ts';
import { occlusionPath } from './part/occlusion-plan.ts';
import { preparationOptionsPath } from './part/preparation-cache.ts';
import type { SectionId } from './paths.ts';
import { steps as personSteps } from '../raster-layering/steps.ts';
import { steps as clothingSteps } from '../clothing-raster-layering/steps.ts';
import { steps as assemblySteps } from '../character-assembly/steps.ts';
import { maskSteps, mapSteps } from '../shadow/steps.ts';
import { headRollStep, headAngleModelStep, headHairStep, headModels, headSnapshotSteps, legacyHairStage, legacyHairStep, canonicalHeadStep, headMouseMappingStep, nineAxisAngleRounds } from './nine-axis.ts';
import { readStepTable, STEP_FILES } from './deformer/snapshot.js';
import { snapshotFiles } from './deformer/snapshot-chain.ts';
import { companionPngPath, kraFileNames } from './kra-paths.ts';

// The files a completed step must still hold. A run refuses to keep a completed
// step that lost one; retry is how such a step is redone. Paths are absolute;
// some part products live outside the step directory.
const rasterSteps: Partial<Record<SectionId, readonly { id: string; requiredFiles: readonly string[] }[]>> = {
  'raster-layering': personSteps, 'clothing-raster-layering': clothingSteps,
  'character-assembly': assemblySteps, shadow: maskSteps, 'normal-depth': mapSteps,
};
const references = (root: string, name: string) => join(root, 'references', name);
const itemGroup = (item: string) => item.split('/children/').join('/');
const present = (path: string) => lstat(path).then(info => info.isFile() && info.size > 0, () => false);

// These are recoverable file contracts, not visual acceptance; the user still reviews the art.
async function textureDeliveries(directory: string): Promise<string[]> {
  let document;
  try { document = JSON.parse(await readFile(join(directory, 'deformers.json'), 'utf8')); }
  catch { return []; } // The document itself is already a required delivery.
  return [...new Set<string>((Array.isArray(document.parts) ? document.parts : [])
    .flatMap((part: { texture?: unknown; uuid?: unknown; material?: unknown }) => !part?.uuid && part?.material !== 'transparent' && typeof part?.texture === 'string' ? [join(directory, part.texture)] : []))];
}

export const nativeHairSaved = (root: string) => nativeHeadStep(root, headHairStep);

// Step03 and Step07 also exist in legacy tasks. A damaged v3 table pair
// should still be identified as native instead of falling back to a v2 model.
export async function nativeHeadStep(root: string, id: typeof headSnapshotSteps[number]) {
  if (id === headMouseMappingStep) return true;
  const dir = join(root, id);
  if (await present(join(dir, STEP_FILES.parameters))) return true;
  for (const group of (id === legacyHairStep ? legacyHairStage : headModels.stage(id)).writableForms) {
    if (await present(join(dir, STEP_FILES.formsDir, group + '.json'))) return true;
  }
  if (id === headHairStep || id === legacyHairStep) {
    if (await present(join(dir, 'hair.json'))) return false;
    if (await present(join(dir, 'hair-progress.json')) || await present(join(dir, STEP_FILES.vtube))) return true;
  }
  // Delivery planning can run before the task directory exists. Only open
  // a snapshot to disambiguate an existing tree without other model files.
  if (!await present(join(dir, STEP_FILES.deformers))) return false;
  const tree = await readStepTable(dirname(root), dir, 'deformers') as { version?: number } | undefined;
  return tree?.version === 3;
}

export function headSnapshotFiles(root: string, id: typeof headSnapshotSteps[number], strict = false) {
  return snapshotFiles(dirname(root), id === legacyHairStep ? legacyHairStage : headModels.stage(id), strict);
}

async function nineAxisDeliveries(root: string, id: string, includeChildren: boolean): Promise<string[]> {
  const directory = join(root, id), files = (names: string[]) => names.map(name => join(directory, name));
  if (id === 'step01_video') return files(['upper-body.png', 'crop.json', ...nineAxisAngleRounds.map(g => `${g}.mp4`)]);
  if (id === 'step02_frames' || id === 'step04_frames') return files(['selected-frames.json', ...id === 'step02_frames' ? ['views.json'] : [],
    ...(id === 'step02_frames' ? nineAxisAngleRounds : ['left-up', 'left-down']).flatMap(g => [`${g}.png`, `frames/${g}.png`])]);
  if (id === 'step03_angles/video') return files(['left-up.mp4', 'left-down.mp4']);
  if (id === headAngleModelStep) return [...await headSnapshotFiles(root, id), ...files(['angle-progress.json', 'notes.md'])];
  if (id === 'step03_angles') return includeChildren
    ? nineAxisDeliveries(root, id + '/model', true) : [];
  if (id !== legacyHairStep) id = canonicalHeadStep(id);
  const model = headSnapshotSteps.find(step => step === id);
  if (model && id !== headHairStep && id !== legacyHairStep) {
    if (model === headMouseMappingStep) return headSnapshotFiles(root, model);
    if (await nativeHeadStep(root, model)) {
      const snapshot = await headSnapshotFiles(root, model);
      return model === headRollStep ? snapshot : [...snapshot, ...files(['notes.md'])];
    }
  }
  if (id === 'step05_angle-xy') return [...files(['face-xy.json', 'linear.json', 'deformers.json', ...['left-up', 'left-down'].flatMap(c => [`${c}-face-trace.json`, `${c}-fit-report.json`])]), ...await textureDeliveries(directory)];
  if (id === 'step07_jaw-line') return [...files(['jaw.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'export-record.json']), ...await textureDeliveries(directory)];
  if (id === headHairStep || id === legacyHairStep) {
    if (await nativeHeadStep(root, id)) {
      return [...await headSnapshotFiles(root, id), ...files(['hair-progress.json', 'notes.md'])];
    }
    return [...files(['hair.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'source.json', 'export-record.json', 'notes.md']), ...await textureDeliveries(directory)];
  }
  if (id === 'step06_head-accessories') return [...files(['accessories.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'source.json', 'export-record.json', 'notes.md']), ...await textureDeliveries(directory)];
  if (id === 'step09_head-pitch/up' || id === 'step09_head-pitch/down') return [...files([`head-${id.split('/')[1]}.json`, 'deformers.json', 'source.json', 'notes.md']), ...await textureDeliveries(directory)];
  if (id === 'step09_head-pitch') return [...files(['deformers.json', 'source.json', 'notes.md']),
    ...includeChildren ? [...await nineAxisDeliveries(root, id + '/up', true), ...await nineAxisDeliveries(root, id + '/down', true)] : []];
  if (id === 'step10_head-coupling') return files(['coupling.json', 'source.json']);
  if (id === 'step09_head-physics') return files(['physics.json', 'notes.md', 'source.json']);
  if (id === 'step08_head-roll') return [...files(['deformers.json']), ...await textureDeliveries(directory)];
  if (id === 'step10_head-angle-xy') return [...files(['head-xy.json', 'deformers.json', 'source.json', 'notes.md']), ...await textureDeliveries(directory)];
  return [];
}

export async function stepDeliveries(root: string, section: SectionId, id: string, { includeChildren = true } = {}): Promise<string[]> {
  if (section === 'nine-axis') return nineAxisDeliveries(root, id, includeChildren);
  const raster = rasterSteps[section];
  if (raster) return raster.find(step => step.id === id)?.requiredFiles.map(file => join(root, id, file)) ?? [];
  const [step, ...items] = id.split('/'), item = items.join('/');
  if (section === 'clothing-part-layering' && step === clothingPreparationStep) return [references(root, 'clothing.png')];
  if (section === 'part-layering') {
    if (step === partSteps.subject) return [join(root, step, 'selection.json'), references(root, 'subject.png')];
    if (step === partSteps.options) return [preparationOptionsPath(join(root, 'references'))];
    if (standardReferenceSteps.some(id => id === step)) return [references(root, 'standard.png')];
    if (step === partSteps.simplified) return [references(root, 'simplified-subject.png')];
    if (step === partSteps.base) return [references(root, 'base-subject.png')];
  }
  if (section === 'part-layering' || section === 'clothing-part-layering') {
    if (id === partSteps.initial) return [join(root, id, 'groups.json')];
    if (step === partSteps.outline && item) return [artifactPath(root, itemGroup(item), 'completion')];
    if (step === partSteps.children && item) return [join(root, id, 'children.json')];
    if (id === partSteps.merge) return [join(root, 'preview.svg')];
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
