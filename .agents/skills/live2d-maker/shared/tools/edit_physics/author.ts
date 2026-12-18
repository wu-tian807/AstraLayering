import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox, PhysicsInputDef } from '../../deformer/types.js';
import type { PhysicsScene } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';

export interface PhysicsContext extends RigToolContext {
  base: StepSnapshot;
  source?: string;
  drivers: Partial<Record<PhysicsInputDef['type'], string | readonly string[]>>;
  targets?: ReadonlySet<string>;
  allowOpacity?: boolean;
}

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
      candidates.push({ uuid, name, path: paths.get(uuid), bbox, parent: base.deformers.parents?.[uuid] ?? null,
        shadows: [...casts].filter(([, ids]) => ids.includes(uuid)).map(([id]) => id) });
    }
  }
  return { parts, candidates, boxes };
}

export function seedPhysics({ base }: Pick<PhysicsContext, 'base'>): StepSnapshot {
  return { ...base, physics: base.physics ?? { version: 2, kind: 'physics3', fps: 60, groups: [] } };
}
