import { basename, dirname, extname, join } from 'node:path';
import { steps as character } from '../../raster-layering/steps.ts';
import { steps as clothing } from '../../clothing-raster-layering/steps.ts';
import { steps as assembly } from '../../character-assembly/steps.ts';
import { mapSteps, maskSteps } from '../../shadow/steps.ts';
import { nineAxisProgressSteps } from '../nine-axis.ts';
import { bodyNineAxisSteps } from '../body-nine-axis.ts';
import { sectionIds, type SectionId } from '../paths.ts';
import { resolveLatestKra } from './document.ts';

export const rasterDefinitions = {
  'raster-layering': character, 'clothing-raster-layering': clothing, 'character-assembly': assembly,
};
export const rasterWorkflowSteps = { ...rasterDefinitions, shadow: maskSteps, 'normal-depth': mapSteps };
type Section = SectionId | 'body-nine-axis';
export const artworkSections: readonly Section[] = [...sectionIds, 'body-nine-axis'];

export function kraStepDirs(section: Section) {
  let steps: readonly string[];
  switch (section) {
    case 'part-layering': case 'clothing-part-layering': return [];
    case 'nine-axis': steps = nineAxisProgressSteps; break;
    case 'body-nine-axis': steps = bodyNineAxisSteps; break;
    default: steps = rasterWorkflowSteps[section].map(step => step.id);
  }
  return steps.map(step => section + '/' + step);
}

// Limit an upstream search to actual predecessors in the production order.
export function upstreamKraDirs(section: Section, step?: string) {
  const dirs = artworkSections.flatMap(kraStepDirs);
  const boundary = step ? section + '/' + step : kraStepDirs(section)[0];
  const index = dirs.indexOf(boundary);
  if (index < 0) throw Error('未知 KRA 步骤：' + boundary);
  return dirs.slice(0, index);
}

export function latestWorkflowKra(root: string, sections: readonly Section[] = artworkSections) {
  return resolveLatestKra(root, sections.flatMap(kraStepDirs));
}

// A composite belongs to its step, independently of the native document name.
export function companionPng(document: string) {
  const directory = dirname(document), step = basename(directory);
  const section = basename(dirname(directory));
  const definition = Object.entries(rasterWorkflowSteps).find(([id]) => id === section)?.[1].find(row => row.id === step);
  if (definition) {
    const preview = section === 'normal-depth' ? undefined : definition.requiredFiles.find(file => file.endsWith('.png'));
    return join(directory, preview ?? 'composite.png');
  }
  // Archived body documents can have an optional composite; body steps do not require one.
  if (section === 'body-nine-axis') return join(directory, 'character-body-nine-axis.png');
  if (section === 'nine-axis' || nineAxisProgressSteps.some(id => directory.endsWith(join('nine-axis', id)))) return join(directory, 'character-nine-axis.png');
  // Standalone callers may supply a document outside a workflow step.
  return join(directory, basename(document, extname(document)) + '.png');
}
