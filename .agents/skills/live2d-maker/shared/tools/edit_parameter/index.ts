import { insertKeyform, removeKeyform } from '../../deformer/mutate.js';
import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import { standardParameter } from '../../deformer/parameter-defaults.ts';
import type { ParameterBinding, ParameterSpec, StepSnapshot } from '../../deformer/types.js';
import { editRig, operations, rigTool, type RigToolContext } from '../rig-context.ts';
import { bindingParameterIds, summarizeBinding } from '../rig-bindings.ts';
import { isProtectedParameter, isWritableForm, POSE_DRIVER_PARAM_IDS } from '../rig-scope.ts';

type Operation =
  | { op: 'create_parameter' | 'set_parameter'; parameter: ParameterSpec }
  | { op: 'remove_parameter'; id: string }
  | { op: 'set_binding'; binding: ParameterBinding }
  | { op: 'insert_key' | 'remove_key' | 'move_key'; id: string; parameterId: string; value: number; to?: number }
  | { op: 'remove_binding'; id: string };

function upsertById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  const index = items.findIndex(item => item.id === next.id);
  return index === -1 ? [...items, next] : items.map((item, i) => i === index ? next : item);
}

function pruneOrphanedPoses(
  forms: Map<string, NonNullable<ReturnType<StepSnapshot['forms']['get']>>>,
  bindings: readonly ParameterBinding[],
  previous: ParameterBinding | undefined,
): void {
  if (!previous || (previous.source.includes('/') && !previous.source.startsWith('forms/'))) return;
  const existing = forms.get(previous.source);
  if (!existing) return;
  const stillReferenced = new Set(
    bindings.filter(item => item.source === previous.source).flatMap(item => Object.values(item.keyforms)),
  );
  const poses = { ...existing.poses };
  let changed = false;
  for (const oldPose of Object.values(previous.keyforms)) {
    if (oldPose !== 'rest' && !stillReferenced.has(oldPose) && oldPose in poses) {
      delete poses[oldPose];
      changed = true;
    }
  }
  if (changed) forms.set(previous.source, { ...existing, poses });
}

function unknownParameter(id: string): never {
  throw Error(`参数 ${id} 未注册，请检查 ID，或先用 create_parameter 创建自定义参数`);
}

function edit(snapshot: StepSnapshot, operation: Operation): StepSnapshot {
  const doc = snapshot.parameters;
  switch (operation.op) {
    case 'create_parameter':
    case 'set_parameter': {
      const { id } = operation.parameter;
      const known = STANDARD_PARAM_IDS.has(id) || doc.parameters.some(item => item.id === id);
      if (operation.op === 'create_parameter') {
        if (known) throw Error(`参数 ${id} 已定义，请用 set_parameter 编辑`);
      } else if (!known) unknownParameter(id);
      return { ...snapshot, parameters: { ...doc, parameters: upsertById(doc.parameters, { ...doc.parameters.find(p => p.id === id), ...operation.parameter }) } };
    }
    case 'remove_parameter': {
      const id = operation.id;
      if (!doc.parameters.some(item => item.id === id)) throw Error(`当前快照中没有参数 ${id}`);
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
        return edit(snapshot, { op: 'set_binding', binding: { ...b, axes } });
      }
      const next = removeKeyform(snapshot, id, axisIndex, index);
      const forms = new Map(next.forms);
      pruneOrphanedPoses(forms, next.parameters.bindings, b);
      return { ...next, forms };
    }
    case 'set_binding': {
      const binding = operation.binding;
      const parameters = [...doc.parameters];
      for (const { parameterId } of [...binding.axes, ...(binding.constraints ?? [])]) {
        if (parameters.some(p => p.id === parameterId)) continue;
        const spec = standardParameter(parameterId, parameters);
        if (!spec) unknownParameter(parameterId);
        parameters.push(spec);
      }
      const previous = doc.bindings.find(item => item.id === binding.id);
      const bindings = upsertById(doc.bindings, binding);
      const forms = new Map(snapshot.forms);
      const sourceId = binding.source;
      if (!sourceId.includes('/') || /^forms\/[^/]+\.json$/.test(sourceId)) {
        // Until its first binding, a local forms/<id>.json is loaded by bare id.
        const id = sourceId.startsWith('forms/') ? sourceId.slice(6, -5) : sourceId;
        const existing = forms.get(sourceId) ?? forms.get(id) ?? { version: 1 as const, kind: 'form-group' as const, id, poses: {} };
        if (id !== sourceId) forms.delete(id);
        const poses = { ...existing.poses };
        for (const poseName of Object.values(binding.keyforms)) {
          if (poseName !== 'rest' && !(poseName in poses)) poses[poseName] = {};
        }
        forms.set(sourceId, { ...existing, poses });
      }
      pruneOrphanedPoses(forms, bindings, previous);
      return { ...snapshot, forms, parameters: { ...doc, parameters, bindings } };
    }
    case 'remove_binding': {
      const previous = doc.bindings.find(item => item.id === operation.id);
      const bindings = doc.bindings.filter(item => item.id !== operation.id);
      const forms = new Map(snapshot.forms);
      pruneOrphanedPoses(forms, bindings, previous);
      return { ...snapshot, forms, parameters: { ...doc, bindings } };
    }
    default:
      throw Error('Unknown parameter operation');
  }
}

function assertStaticScope(context: RigToolContext, snapshot: StepSnapshot, operation: Operation): void {
  const { writableForms, editableParameters } = context;
  switch (operation.op) {
    case 'create_parameter':
    case 'set_parameter': {
      const { id } = operation.parameter;
      if (editableParameters !== undefined) {
        if (!editableParameters.includes(id)) {
          throw Error(`当前步骤不允许编辑参数 ${id}（允许范围：${editableParameters.length ? editableParameters.join('、') : '只读'}）`);
        }
      } else if (writableForms !== undefined) {
        if (operation.op === 'create_parameter' && POSE_DRIVER_PARAM_IDS.has(id)) {
          throw Error(`参数 ${id} 属于保留驱动参数，不能作为自定义参数创建`);
        }
        if (operation.op === 'set_parameter' && isProtectedParameter(snapshot, id, writableForms)) {
          throw Error(`参数 ${id} 属于标准参数或上游已引用参数，当前步骤禁止修改`);
        }
      }
      return;
    }
    case 'remove_parameter': {
      const { id } = operation;
      if (editableParameters !== undefined) {
        if (!editableParameters.includes(id)) {
          throw Error(`当前步骤不允许删除参数 ${id}`);
        }
      } else if (writableForms !== undefined && isProtectedParameter(snapshot, id, writableForms)) {
        throw Error(`参数 ${id} 属于标准参数或上游已引用参数，当前步骤禁止删除`);
      }
      return;
    }
    case 'set_binding': {
      if (writableForms === undefined) return;
      const previous = snapshot.parameters.bindings.find(item => item.id === operation.binding.id);
      if (previous && !isWritableForm(writableForms, previous.source)) {
        throw Error(`绑定 ${previous.id} 归属于只读关键形组 ${previous.source}，当前步骤禁止修改`);
      }
      if (!isWritableForm(writableForms, operation.binding.source)) {
        throw Error(`绑定 ${operation.binding.id} 只能写入本步可写关键形组（${writableForms.join('、') || '无'}），不能写入 ${operation.binding.source}`);
      }
      return;
    }
    case 'remove_binding': {
      if (writableForms === undefined) return;
      const previous = snapshot.parameters.bindings.find(item => item.id === operation.id);
      if (previous && !isWritableForm(writableForms, previous.source)) {
        throw Error(`绑定 ${previous.id} 归属于只读关键形组 ${previous.source}，当前步骤禁止删除`);
      }
      return;
    }
    case 'insert_key':
    case 'remove_key':
    case 'move_key': {
      if (writableForms === undefined) return;
      const previous = snapshot.parameters.bindings.find(item => item.id === operation.id);
      if (previous && !isWritableForm(writableForms, previous.source)) {
        throw Error(`绑定 ${previous.id} 归属于只读关键形组 ${previous.source}，当前步骤禁止编辑键值`);
      }
      return;
    }
  }
}

export function createEditParameterTool(context: RigToolContext) {
  const base = rigTool<{ revision: string; operations: Operation[] }>('edit_parameter', (args, signal) =>
    editRig(context, args.revision, signal, rig => {
      const edits = operations(args.operations);
      const snapshot = edits.reduce((current, op) => {
        const next = edit(current, op);
        assertStaticScope(context, current, op);
        return next;
      }, rig.snapshot);
      const touchedBindings = new Set<string>();
      const touchedParams = new Set<string>();
      for (const operation of edits) {
        if (operation.op === 'set_binding') touchedBindings.add(operation.binding.id);
        else if ('parameterId' in operation) touchedBindings.add(operation.id);
        else if (operation.op === 'create_parameter' || operation.op === 'set_parameter') touchedParams.add(operation.parameter.id);
      }
      const bindings = snapshot.parameters.bindings
        .filter(binding => touchedBindings.has(binding.id) || bindingParameterIds(binding).some(id => touchedParams.has(id)))
        .map(summarizeBinding);
      return { snapshot, result: { applied: edits.map(operation => operation.op), ...(bindings.length ? { bindings } : {}) } };
    }));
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
