import type { KraLayerSnapshot, StepPolicy, StepSnapshot, Vec2 } from './types.js';
export { assertStepPolicy } from './mutate.js';
export const STEP_FILES: Readonly<{
  deformers: 'deformers.json'; parameters: 'parameters.json'; physics: 'physics.json';
  vtube: 'vtube.json'; formsDir: 'forms';
}>;
/** stepDir may be absolute or task-relative. Omitted canvas dimensions are the ceiling
 * of the largest layer right/bottom edges, each at least one pixel. */
export function loadStepSnapshot(taskRoot: string, stepDir: string, layers: KraLayerSnapshot[],
  options?: { canvas?: Vec2; allowEmpty?: boolean; includeLocalForms?: boolean }): Promise<StepSnapshot>;
/** Referenced forms outside the current forms directory are verified against disk.
 * Omitting an optional document clears its previous file when replacing a saved snapshot. */
export function saveStepSnapshot(taskRoot: string, stepDir: string, snapshot: StepSnapshot,
  options?: { writableForms?: readonly string[]; upstream?: StepSnapshot; policy?: StepPolicy }): Promise<void>;
