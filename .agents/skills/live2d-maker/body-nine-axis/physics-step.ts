import { buildParameterCatalog, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { bodyVtubeStep, bodyPhysicsStep, type bodyShadingStep, type NativeBodyStep } from '../shared/body-nine-axis.ts';
import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { readRig } from '../shared/tools/rig-context.ts';
import { bodyModels } from './physics-stage.ts';
import { bodyAxes, drivers, finishBodyPose, isBodyPosePopulated, seedBodyPose } from './body-poses.ts';

export async function prepareBodyStage(taskRoot: string, id: Exclude<NativeBodyStep, typeof bodyShadingStep>, options: RigMaterialOptions) {
  const stage = bodyModels.stage(id);
  const stepDir = taskRoot;
  const materials = await loadRigMaterials(taskRoot, '.', options);
  const { base, seed, check, repairTables } = await openSnapshotStage(taskRoot, stage, materials);
  const baseContext = { ...options, taskRoot, stepDir, base,
    kraPath: materials.kraPath, assertEdit: id === bodyPhysicsStep ? undefined : check };
  const context: PhysicsContext | import('../shared/tools/rig-context.ts').RigToolContext = id === bodyPhysicsStep
    ? { ...baseContext, drivers }
    : baseContext;
  if (id === bodyPhysicsStep) {
    if (!base.physics) await seed(seedPhysics({ base }));
  } else if (id !== bodyVtubeStep && !base.parameters.parameters.some(p => p.id === bodyAxes[id])) {
    await seed(seedBodyPose(base, id));
  }
  context.assertEdit?.((await readRig(context)).snapshot);
  const verify = async (final = true) => {
    const { snapshot } = await readRig(context);
    context.assertEdit?.(snapshot);
    if (id === bodyVtubeStep) {
      if (!final) return;
      const catalog = buildParameterCatalog(snapshot);
      const targets = new Set(snapshot.vtube?.ParameterSettings.map(row => row.OutputLive2D));
      const controlOf = (paramId: string) => catalog.byId.get(paramId)?.driver ?? paramId;
      const required = [
        ...Object.values(POSE_AXES.head).map(axis => controlOf(axis.id)),
        ...(Object.entries(bodyAxes) as [keyof typeof bodyAxes, string][])
          .filter(([stepId, paramId]) => Object.values(POSE_AXES.body).some(axis => axis.id === paramId)
            && isBodyPosePopulated(snapshot, stepId))
          .map(([, paramId]) => controlOf(paramId)),
      ];
      const missing = required.filter(param => !targets.has(param));
      if (missing.length) throw Error('vtube.json 缺少头身输入映射：' + missing.join('、'));
    } else if (id !== bodyPhysicsStep) {
      const finished = finishBodyPose(snapshot, id);
      if (final) await repairTables(finished);
    }
  };
  return { context, verify, physics: 'drivers' in context ? context : undefined };
}
