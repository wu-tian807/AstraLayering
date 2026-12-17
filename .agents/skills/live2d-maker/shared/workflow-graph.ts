import { stepPattern } from './step-paths.js';

export const sectionIds = ['part-layering', 'raster-layering', 'clothing-part-layering', 'clothing-raster-layering', 'character-assembly', 'shadow', 'normal-depth', 'nine-axis'] as const;
export type SectionId = typeof sectionIds[number];

export type WorkflowSectionId = SectionId | 'body-nine-axis' | 'facial-rig' | 'default-motion';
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
};

export const workflowGraph: readonly WorkflowSectionNode[] = [
  ...sectionIds.map(id => ({ id, dependsOn: sectionDependencies[id], orchestrated: true, model: id === 'nine-axis' })),
  { id: 'body-nine-axis', dependsOn: [{ id: 'nine-axis' }], orchestrated: false, model: true },
  { id: 'facial-rig', dependsOn: [{ id: 'nine-axis' }], orchestrated: false, model: true },
  { id: 'default-motion', dependsOn: [{ id: 'facial-rig' }], orchestrated: false, model: true },
];

const modelSections = new Set<string>(workflowGraph.filter(node => node.model).map(node => node.id));
export function isModelStep(key: string) {
  const parts = key.split('/');
  return parts.length === 2 && modelSections.has(parts[0]) && stepPattern.test(parts[1]);
}
