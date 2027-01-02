import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { ObjectSnapshot, PhysicsInputDef } from '../../deformer/types.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';

export interface PhysicsContext extends RigToolContext {
  base: ObjectSnapshot;
  drivers: Partial<Record<PhysicsInputDef['type'], string | readonly string[]>>;
}

export function physicsCandidates(base: Pick<ObjectSnapshot, 'layers' | 'deformers'>, shadows: unknown) {
  const paths = layerPaths(base);
  const casts = createShadowVisibility(base.layers, shadows).casters;
  return base.layers.flatMap(({ uuid, name, nodeType, bbox }) => {
    if (!bbox || nodeType !== 'paintlayer' || casts.has(uuid)) return [];
    return [{ uuid, name, path: paths.get(uuid), bbox, parent: base.deformers.parents?.[uuid] ?? null,
      shadows: [...casts].filter(([, ids]) => ids.includes(uuid)).map(([id]) => id) }];
  });
}

export function seedPhysics({ base }: Pick<PhysicsContext, 'base'>): ObjectSnapshot {
  return { ...base, physics: base.physics ?? { version: 2, kind: 'physics3', fps: 60, groups: [] } };
}
