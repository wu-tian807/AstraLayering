import type { ParameterBinding, ParameterSpec, StepSnapshot } from '../../deformer/types.js';
import { editRig, operations, rigTool, type RigToolContext } from '../rig-context.ts';

type Operation =
  | { op: 'set_parameter'; parameter: ParameterSpec }
  | { op: 'remove_parameter'; id: string }
  | { op: 'set_binding'; binding: ParameterBinding }
  | { op: 'remove_binding'; id: string };

function upsertById<T extends { id: string }>(items: readonly T[], next: T): T[] {
  const index = items.findIndex(item => item.id === next.id);
  return index === -1 ? [...items, next] : items.map((item, i) => i === index ? next : item);
}

function edit(snapshot: StepSnapshot, operation: Operation): StepSnapshot {
  const doc = snapshot.parameters;
  switch (operation.op) {
    case 'set_parameter':
      return { ...snapshot, parameters: { ...doc, parameters: upsertById(doc.parameters, operation.parameter) } };
    case 'remove_parameter':
      return { ...snapshot, parameters: { ...doc, parameters: doc.parameters.filter(item => item.id !== operation.id) } };
    case 'set_binding': {
      const binding = operation.binding;
      const forms = new Map(snapshot.forms);
      const sourceId = binding.source;
      if (!sourceId.includes('/')) {
        const existing = forms.get(sourceId) ?? { version: 1 as const, kind: 'form-group' as const, id: sourceId, poses: {} };
        const poses = { ...existing.poses };
        for (const poseName of Object.values(binding.keyforms)) {
          if (poseName !== 'rest' && !(poseName in poses)) poses[poseName] = {};
        }
        forms.set(sourceId, { ...existing, poses });
      }
      return { ...snapshot, forms, parameters: { ...doc, bindings: upsertById(doc.bindings, binding) } };
    }
    case 'remove_binding':
      return { ...snapshot, parameters: { ...doc, bindings: doc.bindings.filter(item => item.id !== operation.id) } };
    default:
      throw Error('Unknown parameter operation');
  }
}

export function createEditParameterTool(context: RigToolContext) {
  return rigTool<{ revision: string; operations: Operation[] }>('edit_parameter', (args, signal) =>
    editRig(context, args.revision, signal, rig => {
      const edits = operations(args.operations);
      const snapshot = edits.reduce(edit, rig.snapshot);
      return { snapshot, result: { applied: edits.map(operation => operation.op) } };
    }));
}
