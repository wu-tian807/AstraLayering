import { checkBodyTracking, trackingMap, type BodyDirections } from '../shared/deformer/tracking.ts';
import { checkBodyDrives, seedBodyDrives } from './body-drives.ts';
import { join } from 'node:path';
import { bodyVtubeStep, bodyPhysicsStep, type bodyShadingStep, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { seedPhysics, physicsScope, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { readRig } from '../shared/tools/rig-context.ts';
import { bodyModels } from './physics-stage.ts';
import { bodyAxes, drivers, finishBodyPose, seedBodyPose } from './body-poses.ts';

export async function prepareBodyStage(taskRoot: string, id: Exclude<NativeBodyStep, typeof bodyShadingStep>, options: RigMaterialOptions) {
  const stage = bodyModels.stage(id);
  const stepDir = join(taskRoot, stage.path);
  const materials = await loadRigMaterials(taskRoot, stage.previous!.path, options);
  const { base, seed, check, repairTables } = await openSnapshotStage(taskRoot, stage, materials, undefined,
    id === bodyPhysicsStep ? seedBodyDrives : undefined);
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, source: (stage.formGroup ?? stage.blendForm)!,
    editableParameters: id === bodyVtubeStep ? [] : id === bodyPhysicsStep ? undefined : [bodyAxes[id]],
    kraPath: materials.kraPath, writableForms: stage.writableForms, assertEdit(snapshot) {
      check(snapshot);
      if (id !== bodyPhysicsStep && id !== bodyVtubeStep) {
        const owned = bodyAxes[id];
        if (snapshot.parameters.parameters.some(p => p.id !== owned && !base.parameters.parameters.some(old => old.id === p.id))) {
          throw Error('本步骤只负责定义 ' + owned);
        }
      }
      if ((id === bodyPhysicsStep || id === bodyVtubeStep) && !equalJson(snapshot.deformers, base.deformers)) {
        throw Error('物理与面捕步骤必须保留姿势结构');
      }
      if (id === bodyPhysicsStep) {
        checkBodyDrives(base, snapshot);
        scope!.checkLocal(snapshot);
      }
      if (id === bodyVtubeStep && !equalJson(snapshot.parameters, base.parameters)) throw Error('面捕步骤必须保留参数表');
    },
    drivers };
  const scope = id === bodyPhysicsStep ? physicsScope(context, await readShadowBindings(taskRoot, stepDir)) : undefined;
  if (!await hasFile(join(stepDir, 'deformers.json'))) {
    if (id === bodyPhysicsStep) {
      await seed(seedPhysics(context));
    } else if (id === bodyVtubeStep) {
      await seed(base);
    } else {
      await seed(seedBodyPose(base, id, context.source));
    }
  }
  context.assertEdit!((await readRig(context)).snapshot);
  const verify = async (final = true, directions?: BodyDirections) => {
    const { snapshot } = await readRig(context);
    context.assertEdit!(snapshot);
    if (id === bodyVtubeStep) {
      const result = directions ? await repairTables({ ...snapshot, vtube: trackingMap(snapshot.parameters, directions) }) : snapshot;
      checkBodyTracking(result.parameters, result.vtube);
    } else if (id === bodyPhysicsStep) {
      if (final) scope!.checkLocal(snapshot, true);
    } else {
      const finished = finishBodyPose(snapshot, id, context.source);
      if (final) await repairTables(finished);
    }
  };
  return { context, verify, physics: scope && { project: projectPhysicsShadows(context.source, scope.parts) } };
}
