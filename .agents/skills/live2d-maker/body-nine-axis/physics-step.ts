import { checkBodyTracking, trackingMap, type BodyDirections } from '../shared/deformer/tracking.ts';
import { checkBodyDrives, seedBodyDrives } from './body-drives.ts';
import { bodyVtubeStep, bodyPhysicsStep, type bodyShadingStep, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { seedPhysics, physicsScope, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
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
    kraPath: materials.kraPath, assertEdit(snapshot: import('../shared/deformer/types.js').StepSnapshot) {
      if (id === bodyPhysicsStep) {
        checkBodyDrives(snapshot);
        scope!.checkLocal(snapshot);
      } else if (id !== bodyVtubeStep) {
        check(snapshot);
      }
    } };
  const context: PhysicsContext | import('../shared/tools/rig-context.ts').RigToolContext = id === bodyPhysicsStep
    ? { ...baseContext, drivers }
    : baseContext;
  const scope = id === bodyPhysicsStep ? physicsScope(context as PhysicsContext, await readShadowBindings(taskRoot, stepDir)) : undefined;
  if (id === bodyPhysicsStep) {
    if (!base.physics?.groups.some(g => g.id === 'BodyDriveX') || !base.physics) {
      await seed(seedPhysics({ base: seedBodyDrives(base) }));
    } else if (!await readRig(context).then(r => Boolean(r.snapshot.physics?.groups.some(g => g.id === 'BodyDriveX')))) {
      await seed(seedPhysics({ base }));
    }
  } else if (id !== bodyVtubeStep && !base.parameters.parameters.some(p => p.id === bodyAxes[id])) {
    await seed(seedBodyPose(base, id));
  }
  context.assertEdit!((await readRig(context)).snapshot);
  const verify = async (final = true, directions?: BodyDirections) => {
    const { snapshot } = await readRig(context);
    context.assertEdit!(snapshot);
    if (id === bodyVtubeStep) {
      const result = directions ? await repairTables({ ...snapshot, vtube: trackingMap(snapshot.parameters, directions) }) : snapshot;
      checkBodyTracking(result.parameters, result.vtube);
    } else if (id === bodyPhysicsStep) {
      scope!.checkLocal(snapshot);
    } else {
      const finished = finishBodyPose(snapshot, id);
      if (final) await repairTables(finished);
    }
  };
  return { context, verify, physics: scope && { context: context as PhysicsContext, project: projectPhysicsShadows(scope.parts) } };
}
