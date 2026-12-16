import { dirname } from 'node:path';
import { equalExpressions, equalJson, equalMotions } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { STEP_FILES } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, headMouseMappingStep } from '../shared/nine-axis.ts';
import { angleCatalog, headBinding } from './angles-step.ts';

const tables = ['parameters', 'deformers', 'physics', 'vtube'] as const;

export async function writeHeadMouseMapping(directory: string) {
  const task = dirname(directory), stage = headModels.stage(headMouseMappingStep);
  const catalog = await angleCatalog(task);
  const { base, seed } = await openSnapshotStage(task, stage, catalog, headBinding);
  const snapshot = await seed(base);
  verifyHeadMouseMapping(snapshot, base);
  return { snapshot, artwork: catalog.artwork };
}

export function verifyHeadMouseMapping(snapshot: StepSnapshot, expected: StepSnapshot) {
  if (!equalMotions(snapshot, expected)) throw Error('Step04 动画已变化');
  if (!equalExpressions(snapshot, expected)) throw Error('Step04 表情已变化');
  for (const key of tables) {
    if (!equalJson(snapshot[key], expected[key])) throw Error('Step04 快照已变化：' + STEP_FILES[key]);
  }
  for (const [source, form] of expected.forms) {
    if (!equalJson(snapshot.forms.get(source), form)) throw Error('Step04 引用的关键形已变化：' + source);
  }
}
