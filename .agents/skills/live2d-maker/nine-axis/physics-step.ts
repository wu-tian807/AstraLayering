import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { seedPhysics, physicsParts, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths, readRig } from '../shared/tools/rig-context.ts';

export async function prepareHeadPhysics(taskRoot: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headPhysicsStep);
  const stepDir = taskRoot;
  const materials = await loadRigMaterials(taskRoot, '.', options);
  const { base, seed } = await openSnapshotStage(taskRoot, stage, materials);
  const paths = layerPaths(base);
  const targets = new Set(base.layers.filter(l => l.effectiveVisible &&
    /(?:^|\/)(hair|head_accessories)\//.test(paths.get(l.uuid)!)).map(l => l.uuid));
  const shadows = await readShadowBindings(taskRoot, stepDir);
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, targets,
    kraPath: materials.kraPath,
    drivers: { x: POSE_AXES.head.X.id, y: POSE_AXES.head.Y.id, angle: POSE_AXES.head.Z.id } };
  const parts = physicsParts(context, shadows);
  if (!await hasFile(join(stepDir, 'physics.json'))) await seed(seedPhysics(context));
  await readRig(context);
  return { context, project: projectPhysicsShadows(parts), async verify() {
    await readRig(context);
  } };
}
