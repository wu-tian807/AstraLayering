import * as mutate from '../deformer/mutate.js';
import type { BindingAxis, ParameterBinding, ParameterSpec, StepSnapshot } from '../deformer/types.js';
import { editRig, operations, rigTool, type RigToolContext } from './rig-context.ts';
import { groupFor, withGroup } from './rig-form-state.ts';

export interface ParameterToolOptions {
  name: string;
  toolOverridesDir: string;
  allowedParameters?: readonly string[];
  allowedBindings?: readonly string[];
  allowDefineParameter?: boolean;
  allowedModes?: readonly ParameterBinding['mode'][];
  allowedInterpolations?: readonly NonNullable<BindingAxis['interpolation']>[];
  forcedSource?: string;
}

type Operation =
  | { op: 'define_parameter'; parameter: ParameterSpec }
  | { op: 'update_parameter_range'; parameterId: string; patch: Partial<Omit<ParameterSpec, 'id'>> }
  | { op: 'remove_parameter'; parameterId: string }
  | { op: 'set_binding'; binding: Omit<ParameterBinding, 'source'> & { source?: string } }
  | { op: 'remove_binding'; bindingId: string }
  | { op: 'insert_keyform'; bindingId: string; axisIndex: number; keyValue: number; posePrefix?: string }
  | { op: 'expand_binding_axis'; bindingId: string; axis: BindingAxis; defaultKeyIndex?: number }
  | { op: 'remove_keyform'; bindingId: string; axisIndex: number; keyIndex: number };

export function createParameterBindingTool(context: RigToolContext, options: ParameterToolOptions) {
  function parameter(id: string) {
    if (options.allowedParameters && !options.allowedParameters.includes(id)) throw Error('Parameter outside step scope: ' + id);
  }
  function axis(value: BindingAxis) {
    parameter(value.parameterId);
    if (options.allowedInterpolations && !options.allowedInterpolations.includes(value.interpolation ?? 'linear')) {
      throw Error('Interpolation outside step scope: ' + value.interpolation);
    }
  }
  function authorize(binding: ParameterBinding) {
    if (options.allowedBindings && !options.allowedBindings.includes(binding.id)) throw Error('Binding outside step scope: ' + binding.id);
    if (options.forcedSource && binding.source !== options.forcedSource) throw Error('Binding must use source ' + options.forcedSource);
    if (options.allowedModes && !options.allowedModes.includes(binding.mode)) throw Error('Mode outside step scope: ' + binding.mode);
    binding.axes.forEach(axis);
    (binding.constraints ?? []).forEach(constraint => parameter(constraint.parameterId));
  }
  function apply(snapshot: StepSnapshot, op: Operation): StepSnapshot {
    const parameters = snapshot.parameters;
    const previous = (id: string, optional = false) => {
      const binding = parameters.bindings.find(b => b.id === id);
      if (binding) authorize(binding);
      else if (!optional) throw Error('Unknown binding: ' + id);
    };
    switch (op.op) {
      case 'define_parameter':
        if (!options.allowDefineParameter) throw Error('Defining parameters is outside step scope');
        parameter(op.parameter.id);
        if (parameters.parameters.some(p => p.id === op.parameter.id)) throw Error('Parameter already exists: ' + op.parameter.id);
        return { ...snapshot, parameters: mutate.defineParameter(parameters, op.parameter) };
      case 'update_parameter_range':
        parameter(op.parameterId);
        return { ...snapshot, parameters: mutate.updateParameterRange(parameters, op.parameterId, op.patch) };
      case 'remove_parameter':
        parameter(op.parameterId);
        return mutate.removeParameter(snapshot, op.parameterId);
      case 'set_binding': {
        const source = op.binding.source ?? options.forcedSource;
        if (!source) throw Error('Binding requires a form source');
        const binding = { ...op.binding, source } as ParameterBinding;
        authorize(binding);
        previous(binding.id, true);
        const group = groupFor(snapshot, source);
        const next = withGroup(snapshot, source, group, group);
        return { ...next, parameters: mutate.setBinding(parameters, binding, {
          formGroups: next.forms, deformerTree: next.deformers, layers: next.layers,
        }) };
      }
      case 'remove_binding':
        previous(op.bindingId);
        return { ...snapshot, parameters: mutate.removeBinding(parameters, op.bindingId) };
      case 'insert_keyform':
        previous(op.bindingId);
        return mutate.insertKeyform(snapshot, op.bindingId, op.axisIndex, op.keyValue, op);
      case 'expand_binding_axis':
        previous(op.bindingId);
        axis(op.axis);
        return mutate.expandBindingAxis(snapshot, op.bindingId, op.axis, op);
      case 'remove_keyform':
        previous(op.bindingId);
        return mutate.removeKeyform(snapshot, op.bindingId, op.axisIndex, op.keyIndex);
      default: throw Error('Unknown parameter operation');
    }
  }
  return rigTool<{ revision: string; operations: Operation[] }>(options.name, (args, signal) =>
    editRig(context, args.revision, signal, rig => {
      const snapshot = operations(args.operations).reduce(apply, rig.snapshot);
      return { snapshot, result: snapshot.parameters };
    }), options.toolOverridesDir);
}
