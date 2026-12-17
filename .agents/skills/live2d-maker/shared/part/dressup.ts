import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readStep } from '../step-chain.ts';
import { stageStep } from './preparation-steps.ts';
import { clothingPreparationStep } from '../step-paths.js';

// The base-subject step either draws a dress-up base body or copies the
// simplified reference. Without a dress-up nothing is worn to strip, so the
// clothing lane, raster step03 and the assembly agent are skipped.
// The decision is delivered alongside the reference in the task root.
export type ClothingMode = 'auto' | 'off';
export function parseClothingMode(value: unknown = 'auto'): ClothingMode {
  if (value !== 'auto' && value !== 'off') throw new Error('衣服拆分选项须为 auto 或 off。');
  return value;
}

export type DressupDecision = { version: 1; dressed: boolean; reason: string; source?: 'agent' | 'off' };
const clothingOffDecision: DressupDecision = { version: 1, dressed: false, reason: '已关闭衣服拆分', source: 'off' };

async function readSavedClothingMode(taskRoot: string): Promise<ClothingMode> {
  try { return parseClothingMode(JSON.parse(await readFile(join(taskRoot, 'run.json'), 'utf8')).clothingMode); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'auto'; throw error; }
}

const baseStep = (taskRoot: string) => join(taskRoot, 'part-layering', stageStep('base'));
export async function clothingModeLocked(taskRoot: string, executionStarted: boolean): Promise<boolean> {
  if (executionStarted) return true;
  for (const path of [baseStep(taskRoot), join(taskRoot, 'raster-layering', 'step01'),
    join(taskRoot, 'clothing-part-layering', clothingPreparationStep), join(taskRoot, 'clothing-raster-layering', 'step01'),
    join(taskRoot, 'character-assembly', 'step01')]) {
    if ((await readStep(path)).status !== 'absent') return true;
  }
  return false;
}
export const dressupDecisionPath = (taskRoot: string) => join(taskRoot, 'dressup.json');

export function checkDressupDecision(value: unknown): asserts value is DressupDecision {
  const decision = value as DressupDecision | null;
  if (!decision || decision.version !== 1 || typeof decision.dressed !== 'boolean' || typeof decision.reason !== 'string'
    || decision.source !== undefined && decision.source !== 'agent' && decision.source !== 'off')
    throw new Error('素体换装判断记录无效：' + JSON.stringify(value));
}

// An automatic decision is authoritative only after the base reference is committed.
export async function readDressupDecision(taskRoot: string): Promise<DressupDecision | undefined> {
  if ((await readStep(baseStep(taskRoot))).status !== 'completed') return;
  try {
    const decision: unknown = JSON.parse(await readFile(dressupDecisionPath(taskRoot), 'utf8'));
    checkDressupDecision(decision);
    return decision;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export async function readClothingDecision(taskRoot: string, mode?: ClothingMode): Promise<DressupDecision | undefined> {
  return (mode ?? await readSavedClothingMode(taskRoot)) === 'off' ? clothingOffDecision : readDressupDecision(taskRoot);
}

export async function readDressup(taskRoot: string): Promise<boolean | undefined> {
  return (await readDressupDecision(taskRoot))?.dressed;
}
