import { stepPattern } from './step-paths.js';
import { isModelSection, modelSectionIds, type ModelSectionId } from './model-sections.ts';

export type SectionId = keyof typeof baseDependencies | ModelSectionId;
export type WorkflowSectionId = SectionId;
export type SectionDependency<T extends string = SectionId> = { id: T; prepared?: true };
export type WorkflowSectionNode = {
  id: WorkflowSectionId;
  dependsOn: readonly SectionDependency[];
  orchestrated: boolean;
  model: boolean;
};

const baseDependencies = {
  'part-layering': [],
  'raster-layering': [{ id: 'part-layering' }],
  'clothing-part-layering': [{ id: 'part-layering', prepared: true }],
  'clothing-raster-layering': [{ id: 'clothing-part-layering' }],
  'character-assembly': [{ id: 'raster-layering' }, { id: 'clothing-raster-layering' }],
  'shadow': [{ id: 'character-assembly' }],
  'normal-depth': [{ id: 'character-assembly' }],
} as const;

// A section can be invoked independently before it joins a workflow.
// Only this ordered list wires model runners into the post-shadow route.
export const liveRoute: readonly ModelSectionId[] = ['nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion'];

export function buildWorkflow(route: readonly ModelSectionId[]) {
  const base = Object.keys(baseDependencies) as (keyof typeof baseDependencies)[];
  const sectionIds: SectionId[] = [...base, ...route];
  const sectionDependencies: Record<SectionId, readonly SectionDependency[]> = {
    ...baseDependencies,
    ...Object.fromEntries(modelSectionIds.map(id => {
      const index = route.indexOf(id);
      return [id, index < 0 ? [] : [{ id: route[index - 1] ?? 'shadow' }]];
    })) as Record<ModelSectionId, SectionDependency[]>,
  };
  const registeredSectionIds: SectionId[] = [...base, ...modelSectionIds];
  const workflowGraph: WorkflowSectionNode[] = registeredSectionIds.map(id => ({
    id, dependsOn: sectionDependencies[id], orchestrated: sectionIds.includes(id), model: isModelSection(id),
  }));
  return { sectionIds, registeredSectionIds, sectionDependencies, workflowGraph };
}
export const { sectionIds, registeredSectionIds, sectionDependencies, workflowGraph } = buildWorkflow(liveRoute);

export function isModelStep(key: string) {
  const parts = key.split('/');
  return parts.length === 2 && isModelSection(parts[0]) && stepPattern.test(parts[1]);
}
