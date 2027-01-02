import type { FormGroupDocument, KraLayerSnapshot, NodePoseForm, ObjectSnapshot, StepSnapshot, Vec2 } from './types.js';
export function warpLattices(snapshot: ObjectSnapshot, id: string): Generator<{ group: FormGroupDocument; pose: string; form: NodePoseForm }>;
export const STEP_FILES: Readonly<{
  deformers: 'deformers.json'; parameters: 'parameters.json'; physics: 'physics.json';
  vtube: 'vtube.json'; motions: 'motions.json'; expressions: 'expressions.json';
  formsDir: 'forms'; animationsDir: 'animations'; expressionsDir: 'expressions';
}>;
export function stepFormSource(stepDir: string, source: string): string;
export function stepAnimationSource(stepDir: string, source: string): string;
export function stepExpressionSource(stepDir: string, source: string): string;
export function inheritStepSnapshot(taskRoot: string, fromStep: string, snapshot: ObjectSnapshot): Promise<ObjectSnapshot>;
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
  options?: { canvas?: Vec2; allowEmpty?: boolean; includeLocalForms?: boolean; allowedFiles?: ReadonlySet<string> }): Promise<StepSnapshot>;
export function validateModelFiles(taskRoot: string, stepDir: string, layers: KraLayerSnapshot[], canvas: Vec2): Promise<ObjectSnapshot>;
export function loadAuthoringSnapshot(taskRoot: string, stepDir: string, layers: KraLayerSnapshot[],
  options?: { canvas?: Vec2; allowEmpty?: boolean; includeLocalForms?: boolean }): Promise<ObjectSnapshot>;
/** Referenced forms outside the current forms directory are verified against disk.
 * Omitting an optional document clears its previous file when replacing a saved snapshot. */
export function saveStepSnapshot(taskRoot: string, stepDir: string, snapshot: ObjectSnapshot,
  options?: {
    beforeWrite?: (files: string[]) => Promise<void>;
    writeMotions?: boolean;
    writeExpressions?: boolean;
  }): Promise<void>;
