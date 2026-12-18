import { seedBodyDrives } from './body-drives.ts';
import { bodyPhysicsStep, type bodyShadingStep, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { readRig } from '../shared/tools/rig-context.ts';
import { bodyModels } from './physics-stage.ts';
import { bodyAxes, drivers, finishBodyPose, seedBodyPose } from './body-poses.ts';

export async function prepareBodyStage(taskRoot: string, id: Exclude<NativeBodyStep, typeof bodyShadingStep>, options: RigMaterialOptions) {
  const stage = bodyModels.stage(id);
  const stepDir = taskRoot;
  const materials = await loadRigMaterials(taskRoot, '.', options);
  const { base, seed, check, repairTables } = await openSnapshotStage(taskRoot, stage, materials, undefined,
    id === bodyPhysicsStep ? seedBodyDrives : undefined);
  const baseContext = { ...options, taskRoot, stepDir, base,
    kraPath: materials.kraPath, assertEdit: id === bodyPhysicsStep ? undefined : check };
  const context: PhysicsContext | import('../shared/tools/rig-context.ts').RigToolContext = id === bodyPhysicsStep
    ? { ...baseContext, drivers }
    : baseContext;
  if (id === bodyPhysicsStep) {
    if (!base.physics?.groups.some(g => g.id === 'BodyDriveX') || !base.physics) {
      await seed(seedPhysics({ base: seedBodyDrives(base) }));
    } else if (!await readRig(context).then(r => Boolean(r.snapshot.physics?.groups.some(g => g.id === 'BodyDriveX')))) {
      await seed(seedPhysics({ base }));
    }
  } else if (!base.parameters.parameters.some(p => p.id === bodyAxes[id])) {
    await seed(seedBodyPose(base, id));
  }
  context.assertEdit?.((await readRig(context)).snapshot);
  const verify = async (final = true) => {
    const { snapshot } = await readRig(context);
    context.assertEdit?.(snapshot);
    if (id !== bodyPhysicsStep) {
      const finished = finishBodyPose(snapshot, id);
      if (final) await repairTables(finished);
    }
  };
  return { context, verify, physics: 'drivers' in context ? context : undefined };
}
