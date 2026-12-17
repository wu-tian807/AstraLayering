import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { resolveGroup } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { seedPhysics, physicsScope, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths, readRig } from '../shared/tools/rig-context.ts';
import { isPoseDriveGroup } from '../shared/tools/rig-scope.ts';

export async function prepareHeadPhysics(taskRoot: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headPhysicsStep);
  const stepDir = taskRoot;
  const materials = await loadRigMaterials(taskRoot, '.', options);
  const { base, seed } = await openSnapshotStage(taskRoot, stage, materials);
  const paths = layerPaths(base);
  const targets = new Set(base.layers.filter(l => l.effectiveVisible &&
    /(?:^|\/)(hair|head_accessories)\//.test(paths.get(l.uuid)!)).map(l => l.uuid));
  const shadows = await readShadowBindings(taskRoot, stepDir);
  function assertEdit(next: StepSnapshot, final = false) {
    checkLocal(next);
    if (!final) return;
    const physicsOutputs = new Set(
      (next.physics?.groups ?? []).filter(g => !isPoseDriveGroup(g)).flatMap(g => g.outputs.map(o => o.param)),
    );
    const hasPhysicsBinding = next.parameters.bindings.some(b => {
      if (!b.axes.some(a => physicsOutputs.has(a.parameterId))) return false;
      const poses = resolveGroup(next.forms, b.source).poses;
      return Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).some(id => targets.has(id)));
    });
    if (parts.candidates.some(p => /(?:^|\/)hair\//.test(p.path!)) && !hasPhysicsBinding) {
      throw Error('尚未绑定可动头发或头饰的物理关键形');
    }
  }
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, targets, assertEdit,
    kraPath: materials.kraPath,
    drivers: { x: POSE_AXES.head.X.id, y: POSE_AXES.head.Y.id, angle: POSE_AXES.head.Z.id } };
  const { parts, checkLocal } = physicsScope(context, shadows);
  if (!await hasFile(join(stepDir, 'physics.json'))) await seed(seedPhysics(context));
  assertEdit((await readRig(context)).snapshot);
  return { context, project: projectPhysicsShadows(parts), async verify() {
    assertEdit((await readRig(context)).snapshot, true);
  } };
}
