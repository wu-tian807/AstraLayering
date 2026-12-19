import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import { seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';
import { reserveOutputs } from '../workflow/executions.ts';
import { readFacialModel, type FacialPartsManifest } from './preparation.ts';

export type EyePhysicsOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
  manifest?: FacialPartsManifest;
};

export async function prepareEyePhysics(
  taskRoot: string,
  _stepDir: string,
  _previousStep: string,
  options: EyePhysicsOptions = {},
) {
  const kraPath = 'character.kra';
  const base = await readFacialModel(taskRoot, options);

  const paths = layerPaths(base);
  const manifestEyeIds = new Set((options.manifest?.groups.eye ?? []).map(item => item.uuid));
  const targets = new Set(base.layers.filter(layer =>
    layer.nodeType === 'paintlayer' && layer.effectiveVisible
    && (manifestEyeIds.has(layer.uuid) || /(?:^|\/)eyes?\//.test(paths.get(layer.uuid) ?? '')),
  ).map(layer => layer.uuid));

  const context: PhysicsContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    base,
    targets,
    allowOpacity: true,
    drivers: {
      x: ['ParamEyeBallX', POSE_AXES.head.X.id],
      y: ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallY', POSE_AXES.head.Y.id],
      angle: POSE_AXES.head.Z.id,
    },
  };

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });
  if (!base.physics) {
    await saveStepSnapshot(taskRoot, '.', seedPhysics(context), { beforeWrite: reserveOutputs });
  }

  await loadCurrent();

  return {
    context,
    async verify() {
      await loadCurrent();
    },
  };
}
