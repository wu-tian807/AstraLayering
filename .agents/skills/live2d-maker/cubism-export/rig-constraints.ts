import { localPlan, type ParameterCurve } from '../shared/deformer/evaluate.js';
import type { Diagnostic } from './sources.ts';
import type { Mode } from './poses.ts';
import type { BindingAxis, ParameterBinding, LegacySnapshot } from '../shared/deformer/types.js';

/** A constraint on an existing grid axis can be evaluated without adding a dimension. */
export function gridWeighted(binding: ParameterBinding) {
  return !!binding.constraints?.length && binding.constraints.every(c =>
    binding.axes.some(axis => axis.parameterId === c.parameterId));
}

/** Only enrich the export grid. Changing the binding keys would invalidate its pose indices. */
export function gridSamples(binding: ParameterCurve, axis: BindingAxis) {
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
function splitPhysicsBindings(snapshot: LegacySnapshot, ordinary: Set<string>): LegacySnapshot {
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

// V1 alone needs to infer a model-wide type from per-binding intent.
// Keep its split physics channels and local rotation exceptions out of v2.
export function legacyExport(source: LegacySnapshot, mode: Mode, diagnostics: Diagnostic[]) {
  const primaryIds = new Set<string>(), ordinary = new Set<string>();
  for (const b of source.parameters.bindings) for (const { parameterId } of b.axes) {
    if (b.mode === 'primary') primaryIds.add(parameterId);
    if (b.mode === 'primary' || b.axes.length > 1) ordinary.add(parameterId);
  }
  const snapshot = splitPhysicsBindings(source, ordinary);
  const doc = snapshot.parameters, plan = localPlan(doc, snapshot.forms);
  const blendIds = new Set<string>(), separateOpacity = new Set<string>();
  const blendCurves = new Set<ParameterCurve>();
  for (const b of doc.bindings) {
    if (b.mode !== 'blend') continue;
    blendCurves.add(b);
    for (const axis of b.axes) blendIds.add(axis.parameterId);
    if (b.constraints?.length && b.axes.length === 1) separateOpacity.add(b.axes[0].parameterId);
  }
  const meshes = new Set(snapshot.layers.filter(l => l.nodeType === 'paintlayer').map(l => l.uuid));
  const rotations = new Set(snapshot.deformers.deformers.filter(d => d.kind === 'rotation').map(d => d.id));
  const shared = new Set<string>(), needsGrid = new Set<string>();
  const opacityByMesh = new Map<string, Set<string>>();
  const targets = new Map<ParameterCurve, string[]>();
  for (const [id, tracks] of plan.tracks) {
    const opacity = new Set<string>();
    for (const { curve, channels, blend } of tracks) {
      const control = plan.curves[curve];
      if (!rotations.has(id)) for (const axis of control.axes) shared.add(axis.parameterId);
      if (!blend) continue;
      if (control.constraints?.length && control.axes.length === 1) {
        if (!targets.has(control)) targets.set(control, []);
        targets.get(control)!.push(id);
      }
      const style = channels.has('visible') || channels.has('color') || channels.has('drawOrder');
      if (style || (channels.has('opacity') && !meshes.has(id))) {
        for (const axis of control.axes) needsGrid.add(axis.parameterId);
      } else if (channels.has('opacity')) for (const axis of control.axes) opacity.add(axis.parameterId);
    }
    if (opacity.size) opacityByMesh.set(id, opacity);
    if (opacity.size > 1) for (const param of opacity) separateOpacity.add(param);
  }
  for (const ids of opacityByMesh.values()) {
    for (const id of ids) if (!separateOpacity.has(id)) needsGrid.add(id);
  }
  // Sample a constrained rotation on its local grid only when that grid
  // covers every controller and the driver isn't shared with a mesh.
  const localConstraints = new Set<ParameterCurve>();
  if (mode === 'hybrid' && !snapshot.deformers.glues?.length) {
    for (const [track, ids] of targets) {
      if (shared.has(track.axes[0].parameterId)) continue;
      const covered = track.constraints!.every(c => ordinary.has(c.parameterId) && ids.every(id =>
        plan.tracks.get(id)!.some(t => plan.curves[t.curve].axes.some(a => a.parameterId === c.parameterId))));
      if (covered) localConstraints.add(track);
    }
    for (const track of localConstraints) ordinary.add(track.axes[0].parameterId);
  }
  for (const spec of doc.parameters) {
    if (spec.default !== 0 || ordinary.has(spec.id) || needsGrid.has(spec.id)) blendIds.delete(spec.id);
  }
  const bindings = doc.bindings.map(track => {
    if (!track.constraints?.length) return track;
    if (track.axes.length === 1 && blendIds.has(track.axes[0].parameterId)) return { ...track, constraints: [] };
    if (!gridWeighted(track) && !localConstraints.has(track)) {
      diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT', objectId: track.id,
        message: `${track.id} 无法作为原生单轴 BlendShape 保留约束。` });
    }
    return track;
  });
  return { snapshot, plan, samplingParameters: { ...doc, bindings },
    legacy: { primaryIds, blendCurves, localConstraints, blendIds, opacityByMesh } };
}
