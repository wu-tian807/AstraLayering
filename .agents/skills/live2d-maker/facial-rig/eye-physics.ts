import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readShadowBindings } from '../shared/deformer/materials.ts';
import { resolveGroup } from '../shared/deformer/mutate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { physicsScope, seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';
import { isPoseDriveGroup } from '../shared/tools/rig-scope.ts';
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
  stepDir: string,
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

  const shadows = await readShadowBindings(taskRoot, stepDir);

  function assertEdit(next: StepSnapshot, final = false) {
    checkLocal(next);
    if (!final) return;
    const physicsOutputs = new Set(
      (next.physics?.groups ?? []).filter(g => !isPoseDriveGroup(g)).flatMap(g => g.outputs.map(o => o.param)),
    );
    const hasEyePhysicsBinding = next.parameters.bindings.some(b => {
      if (!b.axes.some(a => physicsOutputs.has(a.parameterId))) return false;
      const poses = resolveGroup(next.forms, b.source).poses;
      return Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).some(id => targets.has(id)));
    });
    if (parts.candidates.length && !hasEyePhysicsBinding) {
      throw Error('尚未绑定眼部物理关键形');
    }
  }

  const context: PhysicsContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    base,
    targets,
    allowOpacity: true,
    assertEdit,
    drivers: {
      x: ['ParamEyeBallX', POSE_AXES.head.X.id],
      y: ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallY', POSE_AXES.head.Y.id],
      angle: POSE_AXES.head.Z.id,
    },
  };
  const { parts, checkLocal } = physicsScope(context, shadows);

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });
  if (!base.physics) {
    await saveStepSnapshot(taskRoot, '.', seedPhysics(context), { beforeWrite: reserveOutputs, writableAnimations: [], writableExpressions: [] });
  }

  assertEdit(await loadCurrent());

  return {
    context,
    project: projectPhysicsShadows(parts),
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
