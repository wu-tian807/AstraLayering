import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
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
  const base = await readFacialModel(taskRoot, options);

  const context: RigToolContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    writableAnimations: [],
  };

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });

  await loadCurrent();

  return {
    context,
    async verify() {
      await loadCurrent();
    },
  };
}
