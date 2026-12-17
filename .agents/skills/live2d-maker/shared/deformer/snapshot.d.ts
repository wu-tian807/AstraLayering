import type { FormGroupDocument, KraLayerSnapshot, StepPolicy, StepSnapshot, Vec2 } from './types.js';
export { assertStepPolicy } from './mutate.js';
export const STEP_FILES: Readonly<{
  deformers: 'deformers.json'; parameters: 'parameters.json'; physics: 'physics.json';
  vtube: 'vtube.json'; motions: 'motions.json'; expressions: 'expressions.json';
  formsDir: 'forms'; animationsDir: 'animations'; expressionsDir: 'expressions';
}>;
export function stepFormSource(stepDir: string, source: string): string;
export function stepAnimationSource(stepDir: string, source: string): string;
export function stepExpressionSource(stepDir: string, source: string): string;
export function inheritMotions(fromStep: string, snapshot: StepSnapshot): Required<Pick<StepSnapshot, 'motions' | 'animations'>>;
export function inheritExpressions(fromStep: string, snapshot: StepSnapshot): Required<Pick<StepSnapshot, 'expressions' | 'expressionDocs'>>;
export function inheritStepSnapshot(taskRoot: string, fromStep: string, snapshot: StepSnapshot): Promise<StepSnapshot>;
export function readStepTable(taskRoot: string, stepDir: string,
  key: 'deformers' | 'parameters' | 'physics' | 'vtube' | 'motions' | 'expressions'): Promise<unknown>;
export function stepFormFiles(taskRoot: string, stepDir: string): Promise<string[]>;
export function stepMotionFiles(taskRoot: string, stepDir: string): Promise<string[]>;
export function readStepAnimation(taskRoot: string, stepDir: string, source: string): Promise<unknown>;
export function stepExpressionFiles(taskRoot: string, stepDir: string): Promise<string[]>;
export function readStepExpression(taskRoot: string, stepDir: string, source: string): Promise<unknown>;
export function readStepForm(taskRoot: string, stepDir: string, source: string): Promise<FormGroupDocument | undefined>;
/** stepDir may be absolute or task-relative. Omitted canvas dimensions are the ceiling
 * of the largest layer right/bottom edges, each at least one pixel. */
export function loadStepSnapshot(taskRoot: string, stepDir: string, layers: KraLayerSnapshot[],
  options?: { canvas?: Vec2; allowEmpty?: boolean; includeLocalForms?: boolean }): Promise<StepSnapshot>;
/** Referenced forms outside the current forms directory are verified against disk.
 * Omitting an optional document clears its previous file when replacing a saved snapshot. */
export function saveStepSnapshot(taskRoot: string, stepDir: string, snapshot: StepSnapshot,
  options?: {
    beforeWrite?: (files: string[]) => Promise<void>;
    writableForms?: readonly string[];
    writableAnimations?: readonly string[];
    writeMotions?: boolean;
    writableExpressions?: readonly string[];
    writeExpressions?: boolean;
    upstream?: StepSnapshot;
    policy?: StepPolicy;
  }): Promise<void>;
