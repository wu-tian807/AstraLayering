// Build existing recipe-based snapshots for compiler and cross-stage regression fixtures.
import { createFormGroup } from '../deformer/mutate.js';
import type { LegacySnapshot, ObjectSnapshot, StepSnapshot, ParameterSpec, Bbox } from '../deformer/types.js';
import { compilePhysics } from './physics-recipe.ts';
import { validatePhysics, type PhysicsRecipe, type PhysicsScene } from '../physics.js';

import { createShadowVisibility } from '../deformer/shadow-visibility.js';
import { physicsCandidates, type PhysicsContext } from '../tools/edit_physics/author.ts';

export type Group = Pick<PhysicsRecipe['groups'][number], 'id' | 'primitives' | 'inputs' | 'pendulum'> & { name?: string };

type Scene<S> = Omit<PhysicsContext, 'base'> & { base: S; angleRange: number; source?: string };

function sampleRecipe(context: Scene<StepSnapshot>, groups: Group[], shadows: unknown) {
  const { base, source, angleRange } = context;
  const candidates = physicsCandidates(base, shadows);
  const casts = createShadowVisibility(base.layers, shadows).casters;
  const boxes = new Map<string, Bbox>();
  const parts: PhysicsScene['parts'] = [];
  for (const { uuid, nodeType, bbox } of base.layers) {
    if (!bbox || nodeType !== 'paintlayer') continue;
    const casters = casts.get(uuid);
    boxes.set(uuid, bbox);
    if (!casters || casters.length) parts.push({ id: uuid, uuid, bbox, ...(casters && { shadow: { casters } }) });
  }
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
  const parameters: ParameterSpec[] = [...base.parameters.parameters];
  const scene: PhysicsScene = { canvas: base.canvas, parts, parameters,
    headRoll: { pivot: [base.deformers.axis ?? base.canvas[0] / 2, 0] } };
  const fps = base.physics?.fps || 60;
  const channels: ReturnType<typeof compilePhysics>['channels'] = [];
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
    channels.push(...result.channels);
    physicsGroups.push(...result.physicsGroups);
    Object.assign(poses, result.physPoses);
  }
  const formSource = source ?? 'physics';
  const forms = new Map(base.forms);
  const id = formSource.startsWith('forms/') ? formSource.slice(6, -5) : formSource;
  const current = forms.get(formSource) ?? forms.get(id);
  forms.delete(id);
  forms.set(formSource, createFormGroup(id, { ...current?.poses, ...poses }));
  const physics = { version: 2 as const, kind: 'physics3' as const, fps, ...base.physics, groups: physicsGroups };
  return { forms, physics, parameters, poses, channels };
}

// Read-only regressions for historical multi-axis spring responses.
export function legacyPhysicsFixture(context: Scene<LegacySnapshot>, groups: Group[], shadows: unknown): LegacySnapshot {
  const { base } = context;
  const { forms, physics, parameters, channels } = sampleRecipe(context, groups, shadows);
  const bindings = [...base.parameters.bindings, ...channels.map(c => ({ ...c, mode: 'blend' as const }))];
  return { ...base, forms, physics, parameters: { ...base.parameters, parameters, bindings } };
}

export function authorPhysics(context: Scene<ObjectSnapshot>, groups: Group[], shadows: unknown): ObjectSnapshot {
  const { base } = context;
  const { forms, physics, parameters, poses, channels } = sampleRecipe(context, groups, shadows);
  const objects = structuredClone(base.parameters.objects);
  for (const { axes, source, keyforms } of channels) {
    if (axes.length !== 1) throw Error('Expected independent physics channels');
    const [{ parameterId, keys }] = axes;
    const owners = new Set(Object.values(keyforms).flatMap(name => Object.keys(poses[name] ?? {})));
    for (const id of owners) {
      const owner = objects[id] ??= {};
      const deltas = keys.flatMap((value, i) => value && keyforms[i] !== 'rest' ? [{ value, pose: keyforms[i] }] : []);
      (owner.blendShapes ??= {})[parameterId] = { source, deltas };
    }
  }
  const outputs = parameters.slice(base.parameters.parameters.length).map(p => ({ ...p, kind: 'blend_shape' as const }));
  return { ...base, forms, physics, parameters: { ...base.parameters, objects, parameters: [...base.parameters.parameters, ...outputs] } };
}
