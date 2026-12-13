import { join } from 'node:path';
import { BODY_AXIS_LIMIT } from '../shared/body-nine-axis-model.js';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { hasFile } from '../shared/step-section.ts';
import { authorPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { readRig } from '../shared/tools/rig-context.ts';
import { bodyPhysicsStage as stage } from './physics-stage.ts';

const drivers = { x: 'ParamBodyAngleX', y: 'ParamBodyAngleY', angle: 'ParamBodyAngleZ' };

export async function prepareBodyPhysics(taskRoot: string, options: RigMaterialOptions) {
  const stepDir = join(taskRoot, stage.path);
  const materials = await loadRigMaterials(taskRoot, stage.previous!.path, options);
  const { base, seed, check } = await openSnapshotStage(taskRoot, stage, materials);
  for (const id of Object.values(drivers)) {
    if (!base.parameters.parameters.some(p => p.id === id)) {
      base.parameters.parameters.push({ id, min: -BODY_AXIS_LIMIT, max: BODY_AXIS_LIMIT, default: 0 });
    }
  }
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, source: stage.blendForm!,
    kraPath: materials.kraPath, writableForms: stage.writableForms, assertEdit: check,
    angleRange: BODY_AXIS_LIMIT, drivers };
  if (!await hasFile(join(stepDir, 'deformers.json'))) {
    await seed(authorPhysics(context, [], await readShadowBindings(taskRoot, stepDir)));
  }
  const verify = async () => check((await readRig(context)).snapshot);
  await verify();
  return { context, verify };
}
