import { join } from 'node:path';
import { hasFile } from '../shared/step-section.ts';
import type { RigToolContext } from '../shared/tools/rig-context.ts';
import { readFacialModel } from './preparation.ts';

export type FacialExpressionsOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
};

export async function prepareFacialExpressions(
  taskRoot: string,
  _stepDir: string,
  _previousStep: string,
  options: FacialExpressionsOptions = {},
) {
  const kraPath = 'character.kra';
  await readFacialModel(taskRoot, options);

  const context: RigToolContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
  };

  return { context, async verify() {
    if (!await hasFile(join(taskRoot, 'expressions.json'))) throw Error('缺少 expressions.json');
  } };
}
