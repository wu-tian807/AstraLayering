import { createFormGroup, equalJson } from '../../deformer/mutate.js';
import { createShadowVisibility } from '../../deformer/shadow-visibility.js';
import type { StepSnapshot, Bbox, PhysicsInputDef } from '../../deformer/types.js';
import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import type { PhysicsScene } from '../../physics.js';
import { layerPaths, type RigToolContext } from '../rig-context.ts';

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

// Only local additive forms are writable. Existing physics may be retuned when
// the stage owns the drivers, but its upstream parameters and shapes stay put.
export function physicsScope(context: PhysicsContext, shadows: unknown) {
  const { base, source } = context;
  const inherited = new Set(base.parameters.parameters.map(p => p.id));
  const canCreate = (id: string) => /^Param[A-Za-z0-9_]+$/.test(id) && !STANDARD_PARAM_IDS.has(id) && !inherited.has(id);
  const parts = physicsParts(context, shadows);
  const editable = new Set(parts.candidates.flatMap(p => [p.uuid, ...p.shadows]));
  const previousOutputs = new Set(base.physics?.groups.flatMap(g => g.outputs.map(o => o.param)));

  function checkLocal(next: StepSnapshot, final = false) {
    const params = new Map(next.parameters.parameters.map(p => [p.id, p]));
    const bindings = new Map(next.parameters.bindings.map(b => [b.id, b]));
    for (const p of base.parameters.parameters) {
      if (!equalJson(p, params.get(p.id))) throw Error('上游参数已改变：' + p.id);
    }
    for (const b of base.parameters.bindings) {
      if (!equalJson(b, bindings.get(b.id))) throw Error('上游绑定已改变：' + b.id);
    }
    const local = new Set<string>();
    for (const p of params.values()) {
      if (inherited.has(p.id)) continue;
      if (!canCreate(p.id) || p.repeat) throw Error('物理通道须使用独立的非循环参数：' + p.id);
      local.add(p.id);
    }
    const outputs = new Set<string>();
    for (const group of next.physics!.groups) {
      for (const o of group.outputs) {
        if (!local.has(o.param) && !previousOutputs.has(o.param)) throw Error('物理输出须使用本地通道或已有物理输出：' + o.param);
        outputs.add(o.param);
      }
    }
    for (const id of previousOutputs) if (!outputs.has(id)) throw Error('须保留上游物理输出：' + id);
    for (const b of bindings.values()) {
      if (b.source !== source) continue;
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
