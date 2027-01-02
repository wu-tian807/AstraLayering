import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import type { ObjectSnapshot } from '../shared/deformer/types.js';
import { readRig } from '../shared/tools/rig-context.ts';

export async function prepareHeadPhysics(taskRoot: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headPhysicsStep);
  const stepDir = taskRoot;
  const materials = await loadRigMaterials(taskRoot, '.', options);
  const { base, seed, check } = await openSnapshotStage(taskRoot, stage, materials);
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base,
    kraPath: materials.kraPath,
    drivers: { x: POSE_AXES.head.X.id, y: POSE_AXES.head.Y.id, angle: POSE_AXES.head.Z.id } };
  if (!await hasFile(join(stepDir, 'physics.json'))) await seed(seedPhysics(context));
  return { context, async verify(snapshot?: ObjectSnapshot) {
    check(snapshot ?? (await readRig(context)).snapshot);
  } };
}
