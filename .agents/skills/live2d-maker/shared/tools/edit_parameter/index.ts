import { appendParameters, formTables, objectTables, poseNames, STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import { standardParameter } from '../../deformer/parameter-defaults.ts';
import type { BindingAxis, BlendShape, KeyformGrid, ObjectSnapshot, ParameterSpec } from '../../deformer/types.js';
import schema from './schema.json' with { type: 'json' };
import { checkFields, editRig, operations, rigTool, type RigToolContext } from '../rig-context.ts';
import { bindingCosts, objectParameterIds, summarizeObject } from '../rig-bindings.ts';
import { formDraft, groupFor, own } from '../rig-form-state.ts';
import { cornerCoverage, editKey, expandAxis, synthesizeCorners, type KeyEdit, type Synthesis } from '../keyform-edit.ts';

type ObjectEdit = { targetIds: string[] } & (
  | { op: 'set_grid'; grid: KeyformGrid }
  | { op: 'set_blend_shape'; blendShape: BlendShape & { parameterId: string } }
  | { op: 'remove_grid' }
  | { op: 'remove_blend_shape'; parameterId: string }
  | { op: 'expand_axis'; axis: BindingAxis }
  | Synthesis | KeyEdit
);
type Operation = ObjectEdit
  | { op: 'create_parameter' | 'set_parameter'; parameter: ParameterSpec }
  | { op: 'remove_parameter'; id: string };

const fieldsByOp = new Map<string, { properties: object; required: string[] }>();
for (const { properties, required } of schema.properties.operations.items.oneOf) {
  for (const op of properties.op.enum ?? [properties.op.const]) fieldsByOp.set(op, { properties, required });
}

function upsertById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  const index = items.findIndex(item => item.id === next.id);
  return index === -1 ? [...items, next] : items.map((item, i) => i === index ? next : item);
}

const localId = (source: string) => source.replace(/^forms\/([^/]+)\.json$/, '$1');
function localGroup(snapshot: ObjectSnapshot, source: string) {
  const id = localId(source);
  return id.includes('/') ? snapshot.forms.get(source) : snapshot.forms.get(id) ?? snapshot.forms.get('forms/' + id + '.json');
}

// A named group can be shared by many targets. Remove only the orphaned
// geometry of a deleted key, after subsequent edits have reused any poses.
type Removed = { source: string; names: string[]; target: string };
function removeUnused(snapshot: ObjectSnapshot, removed: Removed[]) {
  if (!removed.length) return;
  const referenced = new Map<string, Set<string>>();
  for (const table of formTables(snapshot.parameters)) {
    const source = localId(table.source);
    if (!referenced.has(source)) referenced.set(source, new Set());
    for (const name of poseNames(table)) referenced.get(source)!.add(name);
  }
  for (const { source, names, target } of removed) {
    const group = localGroup(snapshot, source);
    if (!group || localId(source).includes('/')) continue;
    const keep = new Set<string>();
    for (const table of objectTables(own(snapshot.parameters.objects, target) ?? {})) {
      if (localId(table.source) === localId(source)) for (const name of poseNames(table)) keep.add(name);
    }
    for (const name of names) {
      if (name === 'rest' || !Object.hasOwn(group.poses, name)) continue;
      if (!keep.has(name)) delete group.poses[name][target];
      if (!referenced.get(localId(source))?.has(name) && !Object.keys(group.poses[name]).length) delete group.poses[name];
    }
  }
}

function changes(before: ObjectSnapshot, after: ObjectSnapshot) {
  const known = new Set(before.parameters.parameters.map(p => p.id));
  const addedParameters = after.parameters.parameters.filter(p => !known.has(p.id));
  const poseChanges = [];
  for (const [source, group] of after.forms) {
    const original = localGroup(before, source);
    if (original === group) continue;
    const previous = original?.poses ?? {};
    const created = Object.keys(group.poses).filter(name => !Object.hasOwn(previous, name));
    const removed = Object.keys(previous).filter(name => !Object.hasOwn(group.poses, name));
    if (created.length || removed.length) poseChanges.push({ source, created, removed });
  }
  return { ...(addedParameters.length && { addedParameters }), ...(poseChanges.length && { poseChanges }) };
}

function unknownParameter(id: string): never {
  throw Error(`参数 ${id} 未注册，请检查 ID，或先用 create_parameter 创建自定义参数`);
}

function ensureParameters({ parameters: doc }: ObjectSnapshot, ids: Iterable<string>) {
  for (const id of ids) {
    if (doc.parameters.some(p => p.id === id)) continue;
    const spec = standardParameter(id, doc.parameters);
    if (!spec) unknownParameter(id);
    doc.parameters = appendParameters(doc, [spec]).parameters;
  }
}

function ensurePoses(snapshot: ObjectSnapshot, table: KeyformGrid | BlendShape) {
  const source = localId(table.source);
  if (source.includes('/')) return;
  const group = groupFor(snapshot, source);
  if (!localGroup(snapshot, source)) snapshot.forms.set(source, group);
  const added = poseNames(table).filter(p => p !== 'rest' && !Object.hasOwn(group.poses, p));
  if (added.length) group.poses = { ...group.poses, ...Object.fromEntries(added.map(name => [name, {}])) };
}

function editObjects(snapshot: ObjectSnapshot, op: ObjectEdit, removed: Removed[]) {
  const ids = op.targetIds, { objects } = snapshot.parameters;
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) ||
      ids.length !== new Set(ids).size) throw Error('targetIds 需要非空、不重复的对象 ID');
  function target(id: string) {
    if (!Object.hasOwn(objects, id)) {
      Object.defineProperty(objects, id, { value: {}, configurable: true, enumerable: true, writable: true });
    }
    return objects[id];
  }
  switch (op.op) {
    case 'set_grid':
      ensureParameters(snapshot, op.grid.axes.map(a => a.parameterId));
      ensurePoses(snapshot, op.grid);
      for (const id of ids) target(id).grid = structuredClone(op.grid);
      break;
    case 'set_blend_shape': {
      const { parameterId, ...shape } = op.blendShape;
      ensureParameters(snapshot, [parameterId, ...(shape.constraints ?? []).map(c => c.parameterId)]);
      ensurePoses(snapshot, shape);
      for (const id of ids) {
        const object = target(id);
        object.blendShapes = { ...object.blendShapes, [parameterId]: structuredClone(shape) };
      }
      break;
    }
    case 'remove_grid':
    case 'remove_blend_shape':
      for (const id of ids) {
        const object = own(objects, id);
        if (!object) continue;
        if (op.op === 'remove_grid') delete object.grid;
        else delete object.blendShapes?.[op.parameterId];
        if (!Object.keys(object.blendShapes ?? {}).length) delete object.blendShapes;
        if (!object.grid && !object.blendShapes) delete objects[id];
      }
      break;
    case 'expand_axis':
      ensureParameters(snapshot, [op.axis.parameterId]);
      for (const id of ids) expandAxis(snapshot, id, op.axis);
      break;
    case 'synthesize_corners':
      return ids.map(targetId => ({ targetId, slots: synthesizeCorners(snapshot, targetId, op) }));
    default:
      for (const id of ids) {
        const deleted = editKey(snapshot, id, op);
        if (deleted) removed.push(deleted);
      }
  }
  return [];
}

function editSpec(snapshot: ObjectSnapshot, operation: Exclude<Operation, ObjectEdit>) {
  const doc = snapshot.parameters;
  switch (operation.op) {
    case 'create_parameter':
    case 'set_parameter': {
      const { id } = operation.parameter;
      const known = STANDARD_PARAM_IDS.has(id) || doc.parameters.some(item => item.id === id);
      if (operation.op === 'create_parameter') {
        if (known) throw Error(`参数 ${id} 已定义，请用 set_parameter 编辑`);
      } else if (!known) unknownParameter(id);
      const existing = doc.parameters.find(p => p.id === id);
      doc.parameters = existing ? upsertById(doc.parameters, { ...existing, ...operation.parameter })
        : appendParameters(doc, [operation.parameter]).parameters;
      break;
    }
    case 'remove_parameter': {
      const id = operation.id;
      if (STANDARD_PARAM_IDS.has(id)) throw Error(`内置标准参数 ${id} 不可删除`);
      if (!doc.parameters.some(item => item.id === id)) throw Error(`当前快照中没有参数 ${id}`);
      doc.parameters = doc.parameters.filter(item => item.id !== id);
      break;
    }
  }
}

export function createEditParameterTool(context: RigToolContext) {
  const base = rigTool<{ revision: string; operations: Operation[]; dryRun?: boolean }>('edit_parameter', (args, signal) =>
    editRig<object>(context, args.revision, signal, rig => {
      const edits = operations(args.operations);
      const snapshot = formDraft(rig.snapshot);
      const synthesized: { targetId: string; slots: string[] }[] = [];
      const removed: Removed[] = [];
      const touched = new Set<string>(), params = new Set<string>();
      checkFields(args, schema.properties, 'edit_parameter');
      for (const operation of edits) {
        const fields = fieldsByOp.get(operation.op);
        if (!fields) throw Error('当前工程不支持操作 ' + operation.op);
        checkFields(operation, fields.properties, operation.op);
        for (const key of fields.required) if (!Object.hasOwn(operation, key)) throw Error(operation.op + ' 缺少 ' + key);
        if ('parameter' in operation || operation.op === 'remove_parameter') {
          editSpec(snapshot, operation);
          if ('parameter' in operation) params.add(operation.parameter.id);
        } else {
          const results = editObjects(snapshot, operation, removed);
          for (const targetId of operation.targetIds) touched.add(targetId);
          for (const result of results) synthesized.push(result);
        }
      }
      removeUnused(snapshot, removed);
      const doc = snapshot.parameters;
      const applied = { [args.dryRun ? 'planned' : 'applied']: edits.map(operation => operation.op) };
      const objects = Object.entries(doc.objects).filter(([id, object]) => touched.has(id) ||
        (params.size && [...objectParameterIds(object)].some(p => params.has(p))));
      for (const [id] of objects) touched.add(id);
      return { snapshot, result: { ...applied, ...changes(rig.snapshot, snapshot),
        ...(touched.size && { objects: Object.fromEntries(objects.map(([id, obj]) => [id, summarizeObject(obj)])),
          costs: bindingCosts(snapshot, touched), ...cornerCoverage(snapshot, touched) }),
        ...(synthesized.length && { synthesized }) } };
    }, { dryRun: args.dryRun }));
  return {
    ...base,
    async execute(value: unknown, signal: AbortSignal) {
      try {
        return await base.execute(value, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        return { success: false, contentItems: [{ type: 'inputText' as const, text: JSON.stringify({ error: message }) }] };
      }
    },
  };
}
