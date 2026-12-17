import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox, PhysicsInputDef } from '../../deformer/types.js';
import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import type { PhysicsScene } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';
import { isPoseDriveGroup, POSE_DRIVER_PARAM_IDS } from '../rig-scope.ts';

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
      candidates.push({ uuid, name, path: paths.get(uuid), bbox,
        shadows: [...casts].filter(([, ids]) => ids.includes(uuid)).map(([id]) => id) });
    }
  }
  return { parts, candidates, boxes };
}

export function seedPhysics({ base }: Pick<PhysicsContext, 'base'>): StepSnapshot {
  return { ...base, physics: base.physics ?? { version: 2, kind: 'physics3', fps: 60, groups: [] } };
}

/**
 * 物理结构合法性校验（自由 forms/*.json 模型下不限制关键形文件名）：
 * - 非姿势驱动的物理组输出须使用独立的非标准、非循环参数；
 * - 物理输出参数驱动的绑定须使用 `blend` 增量模式。
 */
export function physicsScope(context: PhysicsContext, shadows: unknown) {
  const parts = physicsParts(context, shadows);

  function checkLocal(next: StepSnapshot) {
    const specs = new Map(next.parameters.parameters.map(p => [p.id, p]));
    const physicsOutputs = new Set<string>();
    for (const group of next.physics?.groups ?? []) {
      if (isPoseDriveGroup(group)) continue;
      for (const o of group.outputs) {
        const spec = specs.get(o.param);
        if (STANDARD_PARAM_IDS.has(o.param) || POSE_DRIVER_PARAM_IDS.has(o.param) || spec?.repeat) {
          throw Error('物理输出须使用独立的非标准非循环参数：' + o.param);
        }
        physicsOutputs.add(o.param);
      }
    }
    for (const b of next.parameters.bindings) {
      if (b.axes.some(a => physicsOutputs.has(a.parameterId)) && b.mode !== 'blend') {
        throw Error('物理输出参数对应的绑定须使用 mode: "blend"：' + b.id);
      }
    }
  }
  return { checkLocal, parts };
}
