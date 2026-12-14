import { seedBodyDistanceDrive, seedBodyDrives, setBodyDirections, type BodyDirections } from './body-drives.ts';
import { join } from 'node:path';
import { bodyDistanceStep, bodyPhysicsStep, type bodyShadingStep, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { BODY_AXIS_LIMIT } from '../shared/body-nine-axis-model.js';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { authorPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { readRig } from '../shared/tools/rig-context.ts';
import { bodyModels } from './physics-stage.ts';
import { drivers, finishBodyPose, seedBodyPose } from './body-poses.ts';

export async function prepareBodyStage(taskRoot: string, id: Exclude<NativeBodyStep, typeof bodyShadingStep>, options: RigMaterialOptions) {
  const stage = bodyModels.stage(id);
  const stepDir = join(taskRoot, stage.path);
  const materials = await loadRigMaterials(taskRoot, stage.previous!.path, options);
  const { base, seed, check, repairTables } = await openSnapshotStage(taskRoot, stage, materials, undefined,
    id === bodyPhysicsStep ? seedBodyDrives : id === bodyDistanceStep ? seedBodyDistanceDrive : undefined);
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, source: stage.blendForm!,
    kraPath: materials.kraPath, writableForms: stage.writableForms, assertEdit: check,
    angleRange: BODY_AXIS_LIMIT, drivers };
  if (!await hasFile(join(stepDir, 'deformers.json'))) {
    if (id === bodyPhysicsStep) {
      await seed(authorPhysics(context, [], await readShadowBindings(taskRoot, stepDir)));
    } else {
      await seed(seedBodyPose(base, id, context.source));
    }
  }
  check((await readRig(context)).snapshot);
  const verify = async (final = true, directions?: BodyDirections) => {
    const { snapshot } = await readRig(context);
    check(snapshot);
    if (id === bodyPhysicsStep) {
      if (directions) await repairTables(setBodyDirections(snapshot, directions));
    } else {
      const finished = finishBodyPose(snapshot, id, context.source);
      if (final) await repairTables(finished);
    }
  };
  return { context, verify };
}
