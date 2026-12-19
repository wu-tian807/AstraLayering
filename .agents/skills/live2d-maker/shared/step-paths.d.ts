import type { SectionId } from './workflow-graph.ts';

export const stepPattern: RegExp;
export function stepNumber(name: string): number | undefined;
export function stepName(number: number, note?: string): string;
export function stepPath(name: string, ...items: string[]): string;
export function stepNeedsRecovery(step: { status: string; missing?: readonly string[] }, action: string): boolean;
export const modelSectionIds: readonly ['nine-axis', 'body-nine-axis', 'facial-rig', 'default-motion'];
export type ModelSectionId = typeof modelSectionIds[number];
export function isModelSection(id: string): id is ModelSectionId;
export function defaultTaskEnd(from: SectionId, savedEnd: SectionId | undefined, live: boolean | undefined): SectionId;
export const partSteps: {
  readonly original: 'step01_original'; readonly options: 'step02_options'; readonly subject: 'step03_subject';
  readonly standard: 'step04_standard'; readonly simplified: 'step05_simplified'; readonly base: 'step06_base';
  readonly cutout: 'step04_cutout'; readonly passthrough: 'step04_passthrough';
  readonly ready: 'step07_ready'; readonly initial: 'step08_initial'; readonly outline: 'step09_outline';
  readonly children: 'step12_children';
  readonly merge: 'step13_merge'; readonly occlusion: 'step14_occlusion';
};
export const standardReferenceSteps: readonly [typeof partSteps.standard, typeof partSteps.cutout, typeof partSteps.passthrough];
export type PartStep = keyof typeof partSteps;
export const clothingPreparationStep: 'step01_preparation';
export function shadowStep(mode: string): string;
export function groupDepth(id: string): number;
export function groupItem(id: string): string;
export function layerItem(depth: number): string;
export function parentGroupId(id: string): string | undefined;
export function groupStepId(id: string, step: 'outline' | 'children'): string;
export function partFiles(section: string): {
  groups: string; occlusion: string; parts: string; preview: string; depth: string; reference: string;
};
