import { createFormGroup } from '../../deformer/mutate.js';
import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox } from '../../deformer/types.js';
import { compilePhysics } from '../../physics-compiler.ts';
import { validatePhysics, type PhysicsRecipe, type PhysicsScene, type PhysicsInput } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';

export interface PhysicsContext extends RigToolContext {
  base: StepSnapshot;
  source: string;
  angleRange: number;
  drivers: Partial<Record<PhysicsInput['type'], string | readonly string[]>>;
  targets?: ReadonlySet<string>;
}

export type Group = Pick<PhysicsRecipe['groups'][number], 'id' | 'primitives' | 'inputs' | 'pendulum'> & { name?: string };

export function physicsParts(context: PhysicsContext, shadows: unknown) {
  const { base, targets } = context, paths = layerPaths(base);
  const casts = createShadowVisibility(base.layers, shadows).casters;
  const boxes = new Map<string, Bbox>();
  const parts: PhysicsScene['parts'] = [];
  const candidates = [];
  for (const { uuid, name, nodeType, bbox } of base.layers) {
    if (!bbox || nodeType !== 'paintlayer') continue;
    const casters = casts.get(uuid);
    boxes.set(uuid, bbox);
    if (!casters && targets && !targets.has(uuid)) continue;
    if (casters) {
      if (casters.length) parts.push({ id: uuid, uuid, bbox, shadow: { casters } });
    } else {
      parts.push({ id: uuid, uuid, bbox });
      candidates.push({ uuid, name, path: paths.get(uuid), bbox,
        shadows: [...casts].filter(([, ids]) => ids.includes(uuid)).map(([id]) => id) });
    }
  }
  return { parts, candidates, boxes };
}

export function authorPhysics(context: PhysicsContext, groups: Group[], shadows: unknown) {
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
  const forms = new Map(base.forms);
  const id = source.startsWith('forms/') ? source.slice(6, -5) : source;
  const current = forms.get(source) ?? forms.get(id);
  forms.delete(id);
  forms.set(source, createFormGroup(id, { ...current?.poses, ...poses }));
  const snapshot: StepSnapshot = { ...base, forms,
    parameters: { ...base.parameters, parameters, bindings },
    physics: { version: 2, kind: 'physics3', fps, ...base.physics, groups: physicsGroups } };
  return snapshot;
}
