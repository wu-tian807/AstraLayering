import type { BindingAxis, ParameterBinding, StepSnapshot } from '../shared/deformer/types.js';

/** A constraint on an existing grid axis can be evaluated without adding a dimension. */
export function gridWeighted(binding: ParameterBinding) {
  return !!binding.constraints?.length && binding.constraints.every(c =>
    binding.axes.some(axis => axis.parameterId === c.parameterId));
}

/** Only enrich the export grid. Changing the binding keys would invalidate its pose indices. */
export function gridSamples(binding: ParameterBinding, axis: BindingAxis) {
  const keys = [...axis.keys];
  for (const c of binding.constraints ?? []) {
    if (c.parameterId !== axis.parameterId) continue;
    keys.push(...c.keys);
    // A linear displacement times a linear weight is quadratic. Quartering
    // the varying intervals reduces linear interpolation error by 16x.
    for (let i = 1; i < c.keys.length; i++) {
      if (c.weights[i - 1] === c.weights[i]) continue;
      const a = c.keys[i - 1], b = c.keys[i];
      for (let j = 1; j < 4; j++) keys.push(a + (b - a) * j / 4);
    }
  }
  return keys;
}

/**
 * A Cubism parameter has one type. A physics output can drive both a regular
 * grid and independently constrained BlendShapes by writing the same result
 * to separate destinations. Never duplicate a pendulum or rewire its inputs.
 */
export function splitPhysicsBindings(snapshot: StepSnapshot, ordinary: Set<string>): StepSnapshot {
  const { physics, parameters } = snapshot;
  if (!physics) return snapshot;
  const outputs = new Set(physics.groups.flatMap(group => group.outputs.map(o => o.param)));
  const specs = new Map(parameters.parameters.map(p => [p.id, p]));
  const links = new Map<string, Map<string, string>>();
  const occupied = new Set(specs.keys());
  const extras: typeof parameters.parameters = [];
  let next = 1;
  // Leave unconstrained uses on the original channel regardless of track order.
  const reserved = new Set(ordinary);
  for (const b of parameters.bindings) {
    if (!b.constraints?.length) for (const axis of b.axes) reserved.add(axis.parameterId);
  }
  const bindings = parameters.bindings.map(binding => {
    if (binding.axes.length !== 1 || !binding.constraints?.length) return binding;
    const [axis] = binding.axes;
    const source = axis.parameterId, spec = specs.get(source)!;
    if (!outputs.has(source) || spec.default !== 0 || (ordinary.has(source) && gridWeighted(binding))) return binding;
    if (!links.has(source)) links.set(source, new Map());
    const channels = links.get(source)!;
    const profile = JSON.stringify(binding.constraints.map(c => [c.parameterId, c.keys, c.weights]));
    let id = channels.get(profile);
    if (!id) {
      if (!reserved.has(source) && !channels.size) id = source;
      else {
        do { id = 'ParamBlendLink' + next++; } while (occupied.has(id));
        occupied.add(id);
        extras.push({ ...spec, id, name: (spec.name ?? source) + ' · ' + binding.id });
      }
      channels.set(profile, id);
    }
    return id === source ? binding : { ...binding, axes: [{ ...axis, parameterId: id }] };
  });
  if (!extras.length) return snapshot;
  const groups = physics.groups.map(group => {
    // Copy all contributing writes in source order, including partial weights.
    const copies = group.outputs.flatMap(output =>
      [...(links.get(output.param)?.values() ?? [])].filter(id => id !== output.param).map(param => ({ ...output, param })));
    return copies.length ? { ...group, outputs: [...group.outputs, ...copies] } : group;
  });
  return { ...snapshot, parameters: { ...parameters, parameters: [...parameters.parameters, ...extras], bindings },
    physics: { ...physics, groups } };
}
