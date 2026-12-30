// Build existing recipe-based snapshots for compiler and cross-stage regression fixtures.
import { createFormGroup } from '../deformer/mutate.js';
import type { StepSnapshot } from '../deformer/types.js';
import { compilePhysics } from '../physics-compiler.ts';
import { validatePhysics, type PhysicsRecipe, type PhysicsScene } from '../physics.js';

import { physicsParts, type PhysicsContext } from '../tools/edit_physics/author.ts';

export type Group = Pick<PhysicsRecipe['groups'][number], 'id' | 'primitives' | 'inputs' | 'pendulum'> & { name?: string };

export function authorPhysics(context: PhysicsContext & { angleRange: number }, groups: Group[], shadows: unknown) {
  const { base, source, angleRange } = context;
  const { parts, candidates, boxes } = physicsParts(context, shadows);
  // Sample pads directly on at least the inherited render mesh. Upsampling a
  // coarser pad across its edge would move otherwise pinned vertices.
  if (groups.some(g => g.primitives?.some(p => p.type === 'cushion'))) {
    const byId = new Map(parts.map(p => [p.id, p]));
    for (const p of parts) p.mesh = base.deformers.layerOverrides?.[p.id]?.mesh ?? [2, 2];
    for (const group of base.forms.values()) for (const pose of Object.values(group.poses)) {
      for (const [id, form] of Object.entries(pose)) {
        const part = byId.get(id);
        if (!part?.mesh || !form.points) continue;
        part.mesh = [Math.max(part.mesh[0], form.cols!), Math.max(part.mesh[1], form.rows!)];
      }
    }
  }
  const parameters = [...base.parameters.parameters];
  const scene: PhysicsScene = { canvas: base.canvas, parts, parameters,
    headRoll: { pivot: [base.deformers.axis ?? base.canvas[0] / 2, 0] } };
  const fps = base.physics?.fps || 60;
  if (base.parameters.version !== 1) throw Error('The recipe fixture requires legacy parameters');
  const bindings = [...base.parameters.bindings];
  const physicsGroups = [...base.physics?.groups ?? []];
  const poses: ReturnType<typeof compilePhysics>['physPoses'] = {};
  // A later chain in the same edit can use the actual outputs of earlier
  // chains. Nothing is published until the entire edit has been validated.
  for (const group of groups) {
    const { id, name = id, primitives } = group;
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id) || !primitives?.length) throw Error('Expected group id and primitives');
    const { inputs, pendulum } = group;
    if (!inputs?.length || inputs.some(i => !scene.parameters.some(p => p.id === i.param) || i.normalization)) {
      throw Error(id + ': expected known parameter inputs');
    }
    if (!pendulum?.length || pendulum.some(link => !Number.isFinite(link.gain ?? 1))) throw Error(id + ': invalid pendulum');
    const chain = { id, name, inputs, pendulum, outputs: [], primitives: primitives.map(p => {
      const exact = candidates.find(c => c.uuid === p.partId);
      const matches = exact ? [exact] : candidates.filter(c => c.name === p.partId || c.path === p.partId);
      if (matches.length !== 1) throw Error('Unknown or ambiguous physics target: ' + p.partId);
      return { ...p, partId: matches[0].uuid, followShadows: p.followShadows ?? true };
    }) };
    const recipe = validatePhysics({ version: 1, kind: 'physics', groups: [chain] }, scene);
    const result = compilePhysics(scene, recipe, angleRange, boxes, undefined, source, fps);
    parameters.push(...result.physParams);
    bindings.push(...result.physBindings);
    physicsGroups.push(...result.physicsGroups);
    Object.assign(poses, result.physPoses);
  }
  const formSource = source ?? 'physics';
  const forms = new Map(base.forms);
  const id = formSource.startsWith('forms/') ? formSource.slice(6, -5) : formSource;
  const current = forms.get(formSource) ?? forms.get(id);
  forms.delete(id);
  forms.set(formSource, createFormGroup(id, { ...current?.poses, ...poses }));
  const snapshot: StepSnapshot = { ...base, forms,
    parameters: { ...base.parameters, parameters, bindings },
    physics: { version: 2, kind: 'physics3', fps, ...base.physics, groups: physicsGroups } };
  return snapshot;
}
