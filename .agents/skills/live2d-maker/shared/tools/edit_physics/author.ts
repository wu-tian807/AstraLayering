import { createFormGroup } from '../../deformer/mutate.js';
import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox, PhysicsInputDef } from '../../deformer/types.js';
import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import type { PhysicsScene } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';
import { externalReferencedParams, isPoseDriveGroup, isWritableForm, POSE_DRIVER_PARAM_IDS } from '../rig-scope.ts';

export interface PhysicsContext extends RigToolContext {
  base: StepSnapshot;
  source: string;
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

export function seedPhysics({ base, source }: PhysicsContext): StepSnapshot {
  const forms = new Map(base.forms);
  const id = source.startsWith('forms/') ? source.slice(6, -5) : source;
  forms.set(source, createFormGroup(id));
  return { ...base, forms, physics: base.physics ?? { version: 2, kind: 'physics3', fps: 60, groups: [] } };
}

/**
 * 纯静态单快照物理边界校验（不对比上游历史快照）：
 * - 仅允许向本步可写的关键形容器 `source` 绑定本地非标准、非循环的物理输出通道；
 * - 仅允许修改候选图层（及关联阴影）在 `source` 中的网格/透明度；
 * - 最终验收要求每个本步本地通道均已接入物理摆链输出。
 */
export function physicsScope(context: PhysicsContext, shadows: unknown) {
  const { source } = context;
  const writableForms = [source];
  const driverParams = new Set<string>(
    Object.values(context.drivers).flatMap(value => Array.isArray(value) ? value : value ? [value] : []),
  );
  const isValidLocalId = (id: string) => /^Param[A-Za-z0-9_]+$/.test(id)
    && !STANDARD_PARAM_IDS.has(id) && !POSE_DRIVER_PARAM_IDS.has(id) && !driverParams.has(id);
  const parts = physicsParts(context, shadows);
  const editable = new Set(parts.candidates.flatMap(p => [p.uuid, ...p.shadows]));

  function checkLocal(next: StepSnapshot, final = false) {
    const external = externalReferencedParams(next, writableForms);
    const local = new Set<string>();
    const localBound = new Set<string>();
    for (const b of next.parameters.bindings) {
      if (!isWritableForm(writableForms, b.source)) continue;
      for (const a of b.axes) localBound.add(a.parameterId);
    }
    for (const p of next.parameters.parameters) {
      if (STANDARD_PARAM_IDS.has(p.id) || POSE_DRIVER_PARAM_IDS.has(p.id) || driverParams.has(p.id) || external.has(p.id)) {
        continue;
      }
      if (!localBound.has(p.id) && !/^Param/.test(p.id)) continue;
      if (!isValidLocalId(p.id) || p.repeat) throw Error('物理通道须使用独立的非循环参数：' + p.id);
      local.add(p.id);
    }
    const outputs = new Set<string>();
    for (const group of next.physics?.groups ?? []) {
      const poseDrive = isPoseDriveGroup(group);
      for (const o of group.outputs) {
        if (!poseDrive && !local.has(o.param) && (!external.has(o.param) || STANDARD_PARAM_IDS.has(o.param))) {
          throw Error('物理输出须使用本地通道或已有物理输出：' + o.param);
        }
        outputs.add(o.param);
      }
    }
    for (const b of next.parameters.bindings) {
      if (!isWritableForm(writableForms, b.source)) continue;
      if (b.mode !== 'blend' || b.axes.some(a => !local.has(a.parameterId))) throw Error('物理关键形须绑定本地增量通道：' + b.id);
    }
    const allowedFields = context.allowOpacity ? ['points', 'cols', 'rows', 'opacity'] : ['points', 'cols', 'rows'];
    for (const pose of Object.values(next.forms.get(source)?.poses ?? {})) {
      for (const [id, form] of Object.entries(pose)) {
        if (!editable.has(id) || Object.keys(form).some(k => !allowedFields.includes(k))) {
          throw Error(context.allowOpacity ? '只能编辑候选图层的局部物理网格或透明度：' + id : '只能编辑候选图层的局部物理网格：' + id);
        }
      }
    }
    if (final) for (const id of local) if (!outputs.has(id)) throw Error('尚未连接摆链的物理通道：' + id);
  }
  return { checkLocal, parts };
}
