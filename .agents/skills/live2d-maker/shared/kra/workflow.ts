import { basename, dirname, extname, join } from 'node:path';
import { steps as character } from '../../raster-layering/steps.ts';
import { steps as clothing } from '../../clothing-raster-layering/steps.ts';
import { steps as assembly } from '../../character-assembly/steps.ts';
import { mapSteps, maskSteps } from '../../shadow/steps.ts';
import { nineAxisProgressSteps } from '../nine-axis.ts';
import { bodyNineAxisSteps } from '../body-nine-axis.ts';
import {
  workflowGraph,
  workflowSectionIds,
  type WorkflowSectionId,
  type WorkflowSectionSpec,
} from '../paths.ts';
import { resolveLatestKra } from './document.ts';

export const rasterDefinitions = {
  'raster-layering': character, 'clothing-raster-layering': clothing, 'character-assembly': assembly,
};
export const rasterWorkflowSteps = { ...rasterDefinitions, shadow: maskSteps, 'normal-depth': mapSteps };
export const artworkSections: readonly WorkflowSectionId[] = workflowSectionIds;
export const primaryArtworkSections: readonly WorkflowSectionId[] = workflowSectionIds.filter(
  id => (workflowGraph[id] as WorkflowSectionSpec).primaryArtwork !== false,
);

export function kraStepDirs(section: WorkflowSectionId) {
  let steps: readonly string[];
  switch (section) {
    case 'part-layering': case 'clothing-part-layering': case 'normal-depth': return [];
    case 'nine-axis': steps = nineAxisProgressSteps; break;
    case 'body-nine-axis': steps = bodyNineAxisSteps; break;
    default: steps = rasterWorkflowSteps[section].map(step => step.id);
  }
  return steps.map(step => section + '/' + step);
}

const isAggregationSection = (section: WorkflowSectionId) => workflowGraph[section].dependsOn.length > 1;

// Walk the canonical workflow DAG backwards to collect real KRA ancestors.
// Parallel branches stay isolated, and multi-input aggregation nodes (such as
// character-assembly) act as the root boundary for downstream single-KRA chains:
// if an aggregation node has not produced a merged KRA, downstream sections do
// not silently fall back past it into raw unassembled lanes.
export function upstreamKraDirs(section: WorkflowSectionId, step?: string) {
  const ownDirs = kraStepDirs(section);
  let ownPrefix: string[] = [];
  if (step) {
    const boundary = section + '/' + step;
    const index = ownDirs.indexOf(boundary);
    if (index < 0) throw Error('未知 KRA 步骤：' + boundary);
    ownPrefix = ownDirs.slice(0, index);
  }
  const ancestors = new Set<WorkflowSectionId>();
  if (!isAggregationSection(section)) {
    const visit = (current: WorkflowSectionId) => {
      for (const dependency of workflowGraph[current].dependsOn) {
        const parent = dependency.id;
        if (ancestors.has(parent)) continue;
        ancestors.add(parent);
        if (!isAggregationSection(parent)) visit(parent);
      }
    };
    visit(section);
  }
  const upstreamSections = workflowSectionIds.filter(id => ancestors.has(id));
  return [...upstreamSections.flatMap(kraStepDirs), ...ownPrefix];
}

export function latestWorkflowKra(root: string, sections: readonly WorkflowSectionId[] = primaryArtworkSections) {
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
