import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { join } from 'node:path';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { seedPhysics, physicsScope, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths, readRig } from '../shared/tools/rig-context.ts';

export async function prepareHeadPhysics(taskRoot: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headPhysicsStep), source = stage.blendForm!;
  const stepDir = join(taskRoot, stage.path);
  const materials = await loadRigMaterials(taskRoot, stage.previous!.path, options);
  const { base, check, seed } = await openSnapshotStage(taskRoot, stage, materials);
  const paths = layerPaths(base);
  const targets = new Set(base.layers.filter(l => l.effectiveVisible &&
    /(?:^|\/)(hair|head_accessories)\//.test(paths.get(l.uuid)!)).map(l => l.uuid));
  const shadows = await readShadowBindings(taskRoot, stepDir);
  const inheritedGroups = base.physics?.groups ?? [];
  function assertEdit(next: StepSnapshot, final = false) {
    check(next);
    if (!equalJson(next.deformers, base.deformers)) throw Error('物理步骤不能修改三轴模型结构');
    checkLocal(next, final);
    const groups = next.physics!.groups;
    if (!equalJson(groups.slice(0, inheritedGroups.length), inheritedGroups)) throw Error('上游物理已改变');
    const available = new Set<string>([...Object.values(POSE_AXES.head).map(a => a.id),
      ...inheritedGroups.flatMap(g => g.outputs.map(o => o.param))]);
    for (const g of groups.slice(inheritedGroups.length)) {
      for (const input of g.inputs) {
        if (!available.has(input.param)) throw Error('输入须来自姿势或前序摆链：' + input.param);
      }
      for (const { param } of g.outputs) available.add(param);
    }
    if (!final) return;
    const bindings = next.parameters.bindings.filter(b => b.source === source);
    const poses = next.forms.get(source)?.poses ?? {};
    if (parts.candidates.some(p => /(?:^|\/)hair\//.test(p.path!)) &&
        !bindings.some(b => Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).some(id => targets.has(id))))) {
      throw Error('尚未绑定可动头发或头饰的物理关键形');
    }
  }
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, source, targets, assertEdit,
    kraPath: materials.kraPath, writableForms: stage.writableForms,
    drivers: { x: POSE_AXES.head.X.id, y: POSE_AXES.head.Y.id, angle: POSE_AXES.head.Z.id } };
  const { parts, canCreate, checkLocal } = physicsScope(context, shadows);
  if (!await hasFile(join(stepDir, 'deformers.json'))) await seed(seedPhysics(context));
  assertEdit((await readRig(context)).snapshot);
  return { context, canCreate, project: projectPhysicsShadows(source, parts), async verify() {
    assertEdit((await readRig(context)).snapshot, true);
  } };
}
