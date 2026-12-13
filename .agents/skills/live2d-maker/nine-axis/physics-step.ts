import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRigMaterials, readShadowBindings, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { headModels, headPhysicsStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { authorPhysics, physicsParts, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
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
  const editable = new Set(targets);
  function assertEdit(next: StepSnapshot) {
    check(next);
    if (!equalJson(next.deformers, base.deformers)) throw Error('物理步骤不能修改三轴模型结构');
    const outputs = new Set(next.physics!.groups.flatMap(g => g.outputs.map(o => o.param)));
    for (const binding of next.parameters.bindings) {
      if (binding.source === source && binding.axes.some(axis => !outputs.has(axis.parameterId))) {
        throw Error('物理关键形须由物理输出驱动：' + binding.id);
      }
    }
    for (const pose of Object.values(next.forms.get(source)?.poses ?? {})) {
      for (const id of Object.keys(pose)) if (!editable.has(id)) throw Error('超出头部物理范围：' + id);
    }
  }
  const context: PhysicsContext = { ...options, taskRoot, stepDir, base, source, targets, assertEdit,
    kraPath: materials.kraPath, writableForms: stage.writableForms, angleRange: HEAD_ROLL_LIMIT,
    drivers: { x: 'ParamAngleX', y: 'ParamAngleY', angle: 'ParamAngleZ' } };
  const { candidates } = physicsParts(context, shadows);
  for (const part of candidates) for (const cast of part.shadows) editable.add(cast);
  if (!await hasFile(join(stepDir, 'deformers.json'))) await seed(authorPhysics(context, [], shadows));
  assertEdit((await readRig(context)).snapshot);
  return { context, async verify() {
    const { snapshot } = await readRig(context);
    assertEdit(snapshot);
    if (candidates.some(p => /(?:^|\/)hair\//.test(p.path!)) && !snapshot.parameters.bindings.some(b => b.source === source)) throw Error('尚未绑定可动头发或头饰');
    if (!(await readFile(join(stepDir, 'notes.md'), 'utf8')).trim()) throw Error('缺少头部物理制作记录');
  } };
}
