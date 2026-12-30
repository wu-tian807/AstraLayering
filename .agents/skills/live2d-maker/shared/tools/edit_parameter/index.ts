import { insertKeyform, removeKeyform } from '../../deformer/mutate.js';
import { parameterForDocument, STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import { standardParameter } from '../../deformer/parameter-defaults.ts';
import { compileBlendShape, compileGrid } from '../../deformer/validate.js';
import type { BlendShape, KeyformGrid, ParameterBinding, ParameterSpec, StepSnapshot } from '../../deformer/types.js';
import legacySchema from './schema.v1.json' with { type: 'json' };
import schema from './schema.json' with { type: 'json' };
import { editRig, operations, parameterTool, rigTool, type RigToolContext } from '../rig-context.ts';
import { bindingCosts, bindingParameterIds, bindingTargetIds, summarizeBindings } from '../rig-bindings.ts';
import { withGroup } from '../rig-form-state.ts';
import { cornerCoverage, expandAxis, synthesizeCorners, type Expansion, type Synthesis } from '../keyform-edit.ts';

type Operation =
  | Expansion | Synthesis
  | { op: 'create_parameter' | 'set_parameter'; parameter: ParameterSpec }
  | { op: 'remove_parameter'; id: string }
  | { op: 'set_grid'; grid: KeyformGrid }
  | { op: 'set_blend_shape'; blendShape: BlendShape }
  | { op: 'set_binding'; binding: ParameterBinding }
  | { op: 'insert_key' | 'remove_key' | 'move_key'; id: string; parameterId: string; value: number; to?: number }
  | { op: 'remove_binding'; id: string };

// Some providers pass tool arguments through without enforcing additionalProperties.
// Use the registered operation fields, so a misplaced option never vanishes on save.
const fieldsByOp = new Map<string, object>();
for (const { properties } of schema.properties.operations.items.oneOf) {
  for (const op of properties.op.enum ?? [properties.op.const]) fieldsByOp.set(op, properties);
}

function checkFields(value: object, fields: object, label: string) {
  for (const field of Object.keys(value)) {
    if (!Object.hasOwn(fields, field)) throw Error(label + ' 不接受字段 ' + field);
  }
}

function upsertById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  const index = items.findIndex(item => item.id === next.id);
  return index === -1 ? [...items, next] : items.map((item, i) => i === index ? next : item);
}

const localId = (source: string) => source.replace(/^forms\/([^/]+)\.json$/, '$1');
function localGroup(snapshot: StepSnapshot, source: string) {
  const id = localId(source);
  return id.includes('/') ? snapshot.forms.get(source) : snapshot.forms.get(id) ?? snapshot.forms.get('forms/' + id + '.json');
}

// Resolve removed references only after the whole transaction. A later
// operation can reuse the same geometry under another table or source alias.
function removeUnused(snapshot: StepSnapshot, candidates: Set<ParameterBinding>): StepSnapshot {
  if (!candidates.size) return snapshot;
  for (const previous of candidates) {
    const id = localId(previous.source);
    if (id.includes('/')) continue;
    const existing = localGroup(snapshot, id);
    if (!existing) continue;
    const keep = new Set(snapshot.parameters.bindings.filter(b => localId(b.source) === id).flatMap(b => Object.values(b.keyforms)));
    const poses = { ...existing.poses };
    for (const name of Object.values(previous.keyforms)) {
      if (name !== 'rest' && !keep.has(name)) delete poses[name];
    }
    snapshot = withGroup(snapshot, id, existing, { ...existing, poses });
  }
  return snapshot;
}

function changes(before: StepSnapshot, after: StepSnapshot) {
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

function edit(snapshot: StepSnapshot, operation: Exclude<Operation, Synthesis>): StepSnapshot {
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
      const spec = parameterForDocument(doc, { ...existing, ...operation.parameter });
      if (existing && spec.kind !== existing.kind && doc.bindings.some(b => b.axes.some(a => a.parameterId === id))) {
        throw Error(id + ' 已设键，不能更改参数类型');
      }
      return { ...snapshot, parameters: { ...doc, parameters: upsertById(doc.parameters, spec) } };
    }
    case 'remove_parameter': {
      const id = operation.id;
      if (STANDARD_PARAM_IDS.has(id)) throw Error(`内置标准参数 ${id} 不可删除`);
      if (!doc.parameters.some(item => item.id === id)) throw Error(`当前快照中没有参数 ${id}`);
      const usedInBindings = doc.bindings.some(binding => bindingParameterIds(binding).includes(id));
      if (usedInBindings) throw Error(`参数 ${id} 仍被绑定引用，不能删除`);
      const usedInPhysics = snapshot.physics?.groups.some(group =>
        group.inputs.some(input => input.param === id) || group.outputs.some(output => output.param === id));
      if (usedInPhysics) throw Error(`参数 ${id} 仍被 physics 引用，不能删除`);
      const usedInVtube = snapshot.vtube?.ParameterSettings?.some(setting => setting.OutputLive2D === id);
      if (usedInVtube) throw Error(`参数 ${id} 仍被 vtube.json 引用，不能删除`);
      const usedInExpressions = [...(snapshot.expressionDocs?.values() ?? [])].some(exp =>
        exp.Parameters.some(param => param.Id === id));
      if (usedInExpressions) throw Error(`参数 ${id} 仍被 expressions 引用，不能删除`);
      return { ...snapshot, parameters: { ...doc, parameters: doc.parameters.filter(item => item.id !== id) } };
    }
    case 'expand_axis': {
      const id = operation.axis.parameterId;
      if (!doc.parameters.some(spec => spec.id === id)) {
        const spec = standardParameter(id, doc.parameters);
        if (!spec) unknownParameter(id);
        snapshot = edit(snapshot, { op: 'set_parameter', parameter: spec });
      }
      return expandAxis(snapshot, operation);
    }
    case 'insert_key':
    case 'remove_key':
    case 'move_key': {
      const { id, parameterId, value, to } = operation;
      const b = doc.bindings.find(item => item.id === id);
      const axisIndex = b?.axes.findIndex(a => a.parameterId === parameterId) ?? -1;
      if (!b || axisIndex < 0) throw Error('绑定中找不到指定轴 ' + id + '/' + parameterId);
      if (operation.op !== 'move_key' && to !== undefined) throw Error('只有 move_key 接受 to');
      if (operation.op === 'insert_key') return insertKeyform(snapshot, id, axisIndex, value);
      const axis = b.axes[axisIndex], index = axis.keys.indexOf(value);
      if (index < 0) throw Error('找不到键值 ' + value);
      if (operation.op === 'move_key') {
        if (to === undefined || !Number.isFinite(to)) throw Error('move_key 需要目标键值 to');
        const axes = b.axes.with(axisIndex, { ...axis, keys: axis.keys.with(index, to) });
        return { ...snapshot, parameters: { ...doc, bindings: upsertById(doc.bindings, { ...b, axes }) } };
      }
      return removeKeyform(snapshot, id, axisIndex, index);
    }
    case 'set_grid':
    case 'set_blend_shape':
    case 'set_binding': {
      if ((doc.version === 1) !== (operation.op === 'set_binding')) {
        throw Error(operation.op + ' 不属于当前 v' + doc.version + ' 工程');
      }
      const binding = operation.op === 'set_grid' ? compileGrid(operation.grid)
        : operation.op === 'set_blend_shape' ? compileBlendShape(operation.blendShape)
        : operation.binding;
      const parameters = [...doc.parameters];
      for (const { parameterId } of [...binding.axes, ...(binding.constraints ?? [])]) {
        if (parameters.some(p => p.id === parameterId)) continue;
        const spec = standardParameter(parameterId, parameters);
        if (!spec) unknownParameter(parameterId);
        parameters.push(parameterForDocument(doc, spec));
      }
      const bindings = upsertById(doc.bindings, binding);
      const sourceId = binding.source;
      const id = localId(sourceId);
      if (!id.includes('/')) {
        const existing = localGroup(snapshot, id) ?? { version: 1 as const, kind: 'form-group' as const, id, poses: {} };
        const poses = { ...existing.poses };
        for (const poseName of Object.values(binding.keyforms)) {
          if (poseName !== 'rest' && !Object.hasOwn(poses, poseName)) {
            Object.defineProperty(poses, poseName, { value: {}, enumerable: true, writable: true, configurable: true });
          }
        }
        snapshot = withGroup(snapshot, sourceId, existing, { ...existing, poses });
      }
      return { ...snapshot, parameters: { ...doc, parameters, bindings } };
    }
    case 'remove_binding': {
      const bindings = doc.bindings.filter(item => item.id !== operation.id);
      return { ...snapshot, parameters: { ...doc, bindings } };
    }
    default:
      throw Error('Unknown parameter operation');
  }
}

export async function createEditParameterTool(context: RigToolContext) {
  const base = rigTool<{ revision: string; operations: Operation[]; dryRun?: boolean }>('edit_parameter', (args, signal) =>
    editRig(context, args.revision, signal, rig => {
      const edits = operations(args.operations);
      if (rig.snapshot.parameters.version === 2) {
        checkFields(args, schema.properties, 'edit_parameter');
        for (const op of edits) {
          const fields = fieldsByOp.get(op.op);
          if (!fields) throw Error('当前工程不支持操作 ' + op.op);
          checkFields(op, fields, op.op);
        }
      }
      const synthesized: { id: string; slots: string[] }[] = [];
      const candidates = new Set<ParameterBinding>();
      const edited = edits.reduce((current, op) => {
        // A v2 replacement or unbind never deletes the author's named drafts.
        if (op.op === 'remove_key' || (current.parameters.version === 1 && (op.op === 'set_binding' || op.op === 'remove_binding'))) {
          const id = op.op === 'set_binding' ? op.binding.id : op.id;
          const previous = current.parameters.bindings.find(b => b.id === id);
          if (previous) candidates.add(previous);
        }
        if (op.op !== 'synthesize_corners') return edit(current, op);
        const { snapshot, updated } = synthesizeCorners(current, op, context.latticeJacobianFloors);
        synthesized.push({ id: op.id, slots: updated });
        return snapshot;
      }, rig.snapshot);
      const snapshot = removeUnused(edited, candidates);
      const touchedBindings = new Set<string>();
      const touchedParams = new Set<string>();
      for (const operation of edits) {
        if (operation.op === 'set_grid') touchedBindings.add(operation.grid.id);
        else if (operation.op === 'set_blend_shape') touchedBindings.add(operation.blendShape.id);
        else if (operation.op === 'set_binding') touchedBindings.add(operation.binding.id);
        else if (operation.op === 'expand_axis' || operation.op === 'synthesize_corners') {
          touchedBindings.add(operation.id);
          if (operation.op === 'expand_axis' && operation.newId) touchedBindings.add(operation.newId);
        } else if ('parameterId' in operation) touchedBindings.add(operation.id);
        else if (operation.op === 'create_parameter' || operation.op === 'set_parameter') touchedParams.add(operation.parameter.id);
      }
      const touched = snapshot.parameters.bindings
        .filter(binding => touchedBindings.has(binding.id) || bindingParameterIds(binding).some(id => touchedParams.has(id)));
      const costs = snapshot.parameters.version === 2 && touched.length
        ? bindingCosts(snapshot, touched.flatMap(b => bindingTargetIds(snapshot, b))) : undefined;
      return { snapshot, result: { [args.dryRun ? 'planned' : 'applied']: edits.map(operation => operation.op),
        ...(snapshot.parameters.version === 2 && changes(rig.snapshot, snapshot)),
        ...(touched.length ? { ...summarizeBindings(touched, snapshot.parameters.version), costs, ...cornerCoverage(snapshot, touched) } : {}),
        ...(synthesized.length ? { synthesized } : {}) } };
    }, { dryRun: args.dryRun }));
  return parameterTool(context, {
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
  }, { schema: () => structuredClone(legacySchema), descriptionFile: 'description.v1.md' });
}
