import { createFormGroup } from '../../deformer/mutate.js';
import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox } from '../../deformer/types.js';
import { compilePhysics } from '../../physics-compiler.ts';
import { validatePhysics, type PhysicsGroup, type PhysicsScene, type PhysicsInput } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';

export interface PhysicsContext extends RigToolContext {
  base: StepSnapshot;
  source: string;
  angleRange: number;
  drivers: Partial<Record<PhysicsInput['type'], string | readonly string[]>>;
  targets?: ReadonlySet<string>;
}

export type Group = Pick<PhysicsGroup, 'id' | 'primitives' | 'inputs' | 'pendulum'> & { name?: string };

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

export function compileGroups(context: PhysicsContext, groups: Group[], shadows: unknown,
  ranges: ReadonlyMap<string, number> = new Map()) {
  const { base, source, angleRange } = context;
  const { parts, candidates, boxes } = physicsParts(context, shadows);
  const scene: PhysicsScene = { canvas: base.canvas, parts, parameters: base.parameters.parameters,
    headRoll: { pivot: [base.deformers.axis ?? base.canvas[0] / 2, 0] } };
  const recipe = validatePhysics({ version: 1, kind: 'physics', groups: groups.map(group => {
    const { id, name = id, primitives } = group;
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id) || !primitives?.length) throw Error('Expected group id and primitives');
    const { inputs, pendulum } = group;
    if (!inputs?.length || new Set(inputs.map(i => JSON.stringify([i.type, i.param]))).size !== inputs.length ||
      inputs.some(i => !scene.parameters.some(p => p.id === i.param) || i.normalization || (i.type === 'angle' && (i.scale ?? 1) !== 1))) {
      throw Error(id + ': expected distinct channel/parameter pairs with known parameters, angle scale is 1');
    }
    if (!pendulum?.length || pendulum.length > 5) throw Error(id + ': expected 1–5 links');
    for (const link of pendulum) {
      if (link.gain !== undefined && (!Number.isFinite(link.gain) || Math.abs(link.gain) > 10)) {
        throw Error(id + ': gain must be between -10 and 10');
      }
    }
    return { id, name, inputs, pendulum, outputs: [], primitives: primitives.map(p => {
      const exact = candidates.find(c => c.uuid === p.partId);
      const matches = exact ? [exact] : candidates.filter(c => c.name === p.partId || c.path === p.partId);
      if (matches.length !== 1) throw Error('Unknown or ambiguous physics target: ' + p.partId);
      return { ...p, partId: matches[0].uuid, followShadows: true };
    }) };
  }) }, scene);
  const fps = base.physics?.fps || 60;
  const degrees = (id: string) => ranges.get(id) ?? angleRange;
  const { physParams, physBindings, physPoses, physicsGroups, ownership } = compilePhysics(scene, recipe, degrees, boxes, undefined, source, fps);
  const forms = new Map(base.forms);
  const id = source.startsWith('forms/') ? source.slice(6, -5) : source;
  const current = forms.get(source) ?? forms.get(id);
  forms.delete(id);
  forms.set(source, createFormGroup(id, { ...current?.poses, ...physPoses }));
  const snapshot: StepSnapshot = { ...base, forms,
    parameters: { ...base.parameters, parameters: [...base.parameters.parameters, ...physParams],
      bindings: [...base.parameters.bindings, ...physBindings] },
    physics: { version: 2, kind: 'physics3', fps, ...base.physics,
      groups: [...base.physics?.groups ?? [], ...physicsGroups] } };
  const records = groups.map((group, i) => ({
    group: { ...group, primitives: group.primitives.map(({ followShadows: _, ...p }, j) =>
      ({ ...p, partId: recipe.groups[i].primitives[j].partId })) },
    angleRange: degrees(group.id), ...ownership.get(group.id)!,
  }));
  return { snapshot, records };
}

export function authorPhysics(context: PhysicsContext, groups: Group[], shadows: unknown) {
  return compileGroups(context, groups, shadows).snapshot;
}
