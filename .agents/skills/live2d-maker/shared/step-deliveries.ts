import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clothingPreparationStep, partSteps, standardReferenceSteps } from './step-paths.js';
import { artifactPath, readJson, readPublishedPartImage } from './part/artifact-facts.ts';
import { occlusionPath } from './part/occlusion-plan.ts';
import { preparationOptionsPath } from './part/preparation-cache.ts';
import type { SectionId } from './paths.ts';
import { steps as personSteps } from '../raster-layering/steps.ts';
import { steps as clothingSteps } from '../clothing-raster-layering/steps.ts';
import { steps as assemblySteps } from '../character-assembly/steps.ts';
import { maskSteps, mapSteps } from '../shadow/steps.ts';
import { nineAxisGroups } from './nine-axis.ts';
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

async function outlineDeliveries(root: string, section: SectionId, id: string) {
  if (section !== 'part-layering' && section !== 'clothing-part-layering') return;
  const [step, ...items] = id.split('/');
  const item = items.join('/');
  if (step !== partSteps.outline || !item) return;
  const group = itemGroup(item);
  const geometry = join(root, id, 'geometry.json');
  const record = await readJson(geometry).catch(error => {
    if (!(error instanceof SyntaxError)) throw error;
  });
  const paths = [artifactPath(root, group, 'completion'), artifactPath(root, group, 'outline'), geometry];
  const image = record?.reuseImage !== undefined
    ? { path: artifactPath(root, group, 'image'), sha256: record.reuseImage?.sha256 } : undefined;
  return { group, paths, image };
}

// These are recoverable file contracts, not visual acceptance; the user still reviews the art.
const axisFiles = (group: string) => [`face-${group}.json`, 'deformers.json', 'source.json', 'face-trace.json', 'fit-report.json'];
async function textureDeliveries(directory: string): Promise<string[]> {
  let document;
  try { document = JSON.parse(await readFile(join(directory, 'deformers.json'), 'utf8')); }
  catch { return []; } // The document itself is already a required delivery.
  return [...new Set<string>((Array.isArray(document.parts) ? document.parts : [])
    .flatMap((part: { texture?: unknown; uuid?: unknown; material?: unknown }) => !part?.uuid && part?.material !== 'transparent' && typeof part?.texture === 'string' ? [join(directory, part.texture)] : []))];
}
async function nineAxisDeliveries(root: string, id: string, includeChildren: boolean): Promise<string[]> {
  const directory = join(root, id), files = (names: string[]) => names.map(name => join(directory, name));
  if (id === 'step01_preparation') return [...files(['crop.json', 'deformers.json', 'source.json', 'export-record.json', 'head_parts_manifest.json']), ...await textureDeliveries(directory)];
  if (id === 'step02_video') return files(['upper-body.png', 'crop.json', ...nineAxisGroups.map(g => `${g}.mp4`)]);
  if (id === 'step03_frames' || id === 'step05_frames') return files(['selected-frames.json', ...id === 'step03_frames' ? ['views.json'] : [],
    ...(id === 'step03_frames' ? nineAxisGroups : ['left-up', 'left-down']).flatMap(g => [`${g}.png`, `frames/${g}.png`])]);
  if (id === 'step04_angles/video') return files(['left-up.mp4', 'left-down.mp4']);
  if (id.startsWith('step04_angles/model/')) {
    const group = id.split('/')[2];
    if ((nineAxisGroups as readonly string[]).includes(group)) return [...files(axisFiles(group)), ...await textureDeliveries(directory)];
  }
  if (id === 'step04_angles/model') {
    const result = [...files(['deformers.json', 'axis-sources.json', 'source.json', 'merged/deformers.json', 'merged/axis-sources.json']), ...await textureDeliveries(directory), ...await textureDeliveries(join(directory, 'merged'))];
    if (includeChildren) for (const group of nineAxisGroups) result.push(...await nineAxisDeliveries(root, id + '/' + group, true));
    return [...new Set(result)];
  }
  if (id === 'step04_angles') return includeChildren
    ? [...await nineAxisDeliveries(root, id + '/model', true), ...await nineAxisDeliveries(root, id + '/video', true)] : [];
  if (id === 'step06_angle-xy') return [...files(['face-xy.json', 'linear.json', 'deformers.json', ...['left-up', 'left-down'].flatMap(c => [`${c}-face-trace.json`, `${c}-fit-report.json`])]), ...await textureDeliveries(directory)];
  if (id === 'step07_jaw-line') return [...files(['jaw.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'export-record.json']), ...await textureDeliveries(directory)];
  if (id === 'step08_hair') return [...files(['hair.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'source.json', 'export-record.json', 'notes.md']), ...await textureDeliveries(directory)];
  if (id === 'step09_head-accessories') return [...files(['accessories.json', 'deformers.json', kraFileNames.characterNineAxis, companionPngPath(kraFileNames.characterNineAxis), 'source.json', 'export-record.json', 'notes.md']), ...await textureDeliveries(directory)];
  if (id === 'step10_head-pitch/up' || id === 'step10_head-pitch/down') return [...files([`head-${id.split('/')[1]}.json`, 'deformers.json', 'source.json', 'notes.md']), ...await textureDeliveries(directory)];
  if (id === 'step10_head-pitch') return [...files(['deformers.json', 'source.json', 'notes.md']),
    ...includeChildren ? [...await nineAxisDeliveries(root, id + '/up', true), ...await nineAxisDeliveries(root, id + '/down', true)] : []];
  if (id === 'step14_head-coupling') return files(['coupling.json', 'source.json']);
  if (id === 'step13_head-physics') return files(['physics.json', 'notes.md', 'source.json']);
  if (id === 'step12_head-roll') return [...files(['deformers.json']), ...await textureDeliveries(directory)];
  if (id === 'step11_head-angle-xy') return [...files(['head-xy.json', 'deformers.json', 'source.json', 'notes.md']), ...await textureDeliveries(directory)];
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
    const outline = await outlineDeliveries(root, section, id);
    if (outline) return outline.image ? [...outline.paths, outline.image.path] : outline.paths;
    if (step === partSteps.children && item) return [join(root, id, 'children.json')];
    if (id === partSteps.merge) return [join(root, 'preview.svg')];
    if (id === partSteps.occlusion) return [occlusionPath(root)];
  }
  return [];
}

export async function missingDeliveries(root: string, section: SectionId, id: string, options?: Parameters<typeof stepDeliveries>[3]): Promise<string[]> {
  const missing: string[] = [];
  const outline = await outlineDeliveries(root, section, id);
  for (const path of outline?.paths ?? await stepDeliveries(root, section, id, options)) {
    if (!await present(path)) missing.push(path);
  }
  if (outline?.image && !await readPublishedPartImage(root, outline.group, outline.image.sha256)) missing.push(outline.image.path);
  return missing;
}
