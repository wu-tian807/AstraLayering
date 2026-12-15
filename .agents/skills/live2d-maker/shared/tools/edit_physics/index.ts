import { readShadowBindings } from '../../deformer/materials.ts';
import type { StepSnapshot, PhysicsGroupDef } from '../../deformer/types.js';
import { editRig, readRig, rigTool } from '../rig-context.ts';
import { authorPhysics, physicsParts, type Group, type PhysicsContext } from './author.ts';

type Args = { action: 'inspect' | 'set' | 'replace'; revision: string; groups?: Group[]; native?: (Partial<PhysicsGroupDef> & { id: string })[]; remove?: string[] };

export function createEditPhysicsTool(context: PhysicsContext, readOnly = false) {
  const tool = rigTool<Args>('edit_physics', async (args, signal) => {
    const rig = await readRig(context), { snapshot, revision } = rig;
    const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
    const current = snapshot.physics?.groups ?? [];
    if (args.action === 'inspect') {
      return { revision, canvas: snapshot.canvas, drivers: context.drivers, angleRange: context.angleRange,
        parameters: snapshot.parameters.parameters, candidates: physicsParts({ ...context, base: snapshot }, shadows).candidates,
        native: current };
    }
    if (readOnly) throw Error('此步骤只允许 inspect');
    if (args.action !== 'replace' && args.action !== 'set') throw Error('Unknown edit_physics action');
    if (args.revision !== revision) throw Error('Stale revision, inspect physics again');
    const edits = args.groups ?? [], native = args.native ?? [], remove = args.remove ?? [];
    if (!Array.isArray(edits) || !Array.isArray(native) || !Array.isArray(remove) || !(edits.length || native.length || remove.length) ||
        new Set([...edits.map(g => g.id), ...native.map(g => g.id), ...remove]).size !== edits.length + native.length + remove.length) {
      throw Error('Expected distinct group IDs');
    }
    return editRig(context, revision, signal, ({ snapshot }) => {
      const next = updatePhysics(context, snapshot, edits, native, remove, args.action === 'replace', shadows);
      return { snapshot: next, result: { groups: next.physics!.groups.map(g => g.id), nativeGroups: next.physics!.groups.length } };
    });
  });
  if (!readOnly) return tool;
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: {
    action: { type: 'string', enum: ['inspect'] },
  } } };
}

// Native patches change only the supplied fields. In particular, adding inputs
// never resamples a mesh, changes a group's order or needs an authoring recipe.
export function updatePhysics(context: PhysicsContext, snapshot: StepSnapshot, edits: Group[],
  native: (Partial<PhysicsGroupDef> & { id: string })[], remove: string[], replace: boolean, shadows: unknown) {
  const current = new Map(snapshot.physics?.groups.map(g => [g.id, g]));
  const keep = new Set(context.base.physics?.groups.map(g => g.id));
  const drop = new Set(remove);
  for (const id of remove) if (!current.has(id)) throw Error('Unknown group: ' + id);
  if (replace) for (const id of current.keys()) if (!keep.has(id)) drop.add(id);
  for (const { id } of edits) if (current.has(id)) drop.add(id);

  // Primitive compilation emits one main chain and named secondary filters.
  // Only remove companions that actually produce their own generated parameter.
  for (const id of [...drop]) {
    if (!current.get(id)?.outputs.some(o => o.param === 'ParamSwing_' + id + '_0')) continue;
    const lift = 'ParamLift_' + id + '_';
    for (const g of current.values()) {
      if ((g.id === 'ParamShapeLag_' + id || g.id === 'ParamSideLag_' + id ||
          g.id.startsWith(lift) && /^\d+$/.test(g.id.slice(lift.length))) &&
          g.outputs.some(o => o.param === g.id)) drop.add(g.id);
    }
  }
  for (const patch of native) {
    const prior = current.get(patch.id);
    if (!prior) throw Error('Unknown native group: ' + patch.id);
    current.set(patch.id, { ...prior, ...patch });
    drop.delete(patch.id);
  }
  const removed = new Set<string>();
  for (const id of drop) {
    for (const output of current.get(id)!.outputs) removed.add(output.param);
    current.delete(id);
  }
  for (const g of current.values()) for (const o of g.outputs) removed.delete(o.param);
  const physics = { version: 2 as const, kind: 'physics3' as const, ...snapshot.physics, groups: [...current.values()] };
  if (!edits.length && !removed.size) return { ...snapshot, physics };

  const bindings = snapshot.parameters.bindings.filter(b =>
    b.mode !== 'blend' || !b.axes.some(a => removed.has(a.parameterId)));
  const forms = new Map(snapshot.forms);
  const used = new Set(bindings.map(b => b.source));
  for (const b of snapshot.parameters.bindings) {
    if (!used.has(b.source) && b.source.includes('/forms/')) forms.delete(b.source);
  }
  const local = forms.get(context.source);
  if (local) {
    const poses = new Set(bindings.filter(b => b.source === context.source).flatMap(b => Object.values(b.keyforms)));
    forms.set(context.source, { ...local, poses: Object.fromEntries(Object.entries(local.poses).filter(([id]) => poses.has(id))) });
  }
  const parameters = { ...snapshot.parameters, bindings,
    parameters: snapshot.parameters.parameters.filter(p => !removed.has(p.id)) };
  const next = authorPhysics({ ...context, base: { ...snapshot, physics, parameters, forms } }, edits, shadows);
  if (!replace && edits.some(g => drop.has(g.id))) {
    // The solver reads outputs in file order. A local rebuild must not move
    // a driver behind its consumers. The compiler emits each chain followed
    // by its filters, including any new filters added by this edit.
    const order = new Map(snapshot.physics!.groups.map((g, i) => [g.id, i]));
    const chains = new Set(edits.map(g => g.id));
    const groups = next.physics!.groups;
    const end = order.size;
    let slot = end;
    for (const g of groups.slice(current.size)) {
      if (chains.has(g.id)) slot = order.get(g.id) ?? end;
      order.set(g.id, slot);
    }
    groups.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }
  return next;
}
