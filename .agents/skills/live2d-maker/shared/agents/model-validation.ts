import { dirname } from 'node:path';
import { validateProjectionLayers } from '../projection-validation.ts';
import { loadRigMaterials, readShadowBindings } from '../deformer/materials.ts';
import { validateModelFiles } from '../deformer/snapshot.js';
import type { RigToolContext } from '../tools/rig-context.ts';

export function modelValidator(context: RigToolContext) {
  return async () => {
    const { taskRoot, stepDir } = context;
    const { canvas, layers, raw, kraPath } = await loadRigMaterials(taskRoot, stepDir, context);
    const bindings = await readShadowBindings(dirname(kraPath));
    if (bindings !== undefined) validateProjectionLayers(raw, bindings);
    return validateModelFiles(taskRoot, stepDir, layers, canvas);
  };
}
