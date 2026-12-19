import { isModelSection, modelSectionIds, stepPattern } from './step-paths.js';

export const sectionIds = ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'normal-depth', ...modelSectionIds] as const;
export type SectionId = typeof sectionIds[number];

export type WorkflowSectionId = SectionId;
export type SectionDependency<T extends string = SectionId> = { id: T; prepared?: true };
export type WorkflowSectionNode = {
  id: WorkflowSectionId;
  dependsOn: readonly SectionDependency<WorkflowSectionId>[];
  orchestrated: boolean;
  model?: boolean;
};

// Single source of truth for cross-section workflow dependencies.
// The character and clothing lanes consume the same prepared character.
export const sectionDependencies: Record<SectionId, readonly SectionDependency[]> = {
  'part-layering': [],
  'raster-layering': [{ id: 'part-layering' }],
  'clothing-part-layering': [{ id: 'part-layering', prepared: true }],
  'clothing-raster-layering': [{ id: 'clothing-part-layering' }],
  'character-assembly': [{ id: 'raster-layering' }, { id: 'clothing-raster-layering' }],
  'shadow': [{ id: 'character-assembly' }],
  'normal-depth': [{ id: 'character-assembly' }],
  'nine-axis': [{ id: 'shadow' }],
  'body-nine-axis': [{ id: 'nine-axis' }],
  'facial-rig': [{ id: 'body-nine-axis' }],
  'default-motion': [{ id: 'facial-rig' }],
};

export const workflowGraph: readonly WorkflowSectionNode[] = sectionIds.map(id => ({
  id, dependsOn: sectionDependencies[id], orchestrated: true, model: isModelSection(id),
}));

export function isModelStep(key: string) {
  const parts = key.split('/');
  return parts.length === 2 && isModelSection(parts[0]) && stepPattern.test(parts[1]);
}
