// Read-only export of parameters.json v1. The inferred parameter roles,
// weighted corrections and synthesized parent grids are specific to this format.
import { randomUUID } from 'node:crypto';
import { MAX_GRID_VERTICES, inverseWarpPoint, warpPointUV } from '../shared/deformer/uv-grid.js';
import { gridSize } from '../shared/deformer/parameter-grid.ts';
import type { Mesh } from './ir-builder.ts';
import type { Bounds } from './mesh-trim.ts';
import type { Deformer } from './poses.ts';
import { checkTableSize, samples, type Frame, type SampleAxis } from './rig-sampling.ts';
import { localPlan, type ParameterCurve } from '../shared/deformer/evaluate.js';
import type { Diagnostic } from './sources.ts';
import type { Mode } from './poses.ts';
import type { BindingAxis, BlendShapeConstraint, EvaluatedDrawable, ParameterBinding, ParameterSpec, LegacySnapshot, NodePoseForm, Vec2 } from '../shared/deformer/types.js';

type CurveAxis = {
  parameterId: string;
  keys: readonly number[];
  outOfRange?: BindingAxis['outOfRange'];
  constraints: readonly BlendShapeConstraint[];
};

type ConstraintRoute = 'native' | 'grid' | 'sampled';

/** A constraint on an existing grid axis can be evaluated without adding a dimension. */
function gridWeighted(binding: ParameterBinding) {
  return !!binding.constraints?.length && binding.constraints.every(c =>
    binding.axes.some(axis => axis.parameterId === c.parameterId));
}

function evalConstraintWeight(c: BlendShapeConstraint, x: number): number {
  const { keys, weights } = c;
  if (x <= keys[0]) return weights[0];
  if (x >= keys.at(-1)!) return weights.at(-1)!;
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i]) {
      const span = keys[i] - keys[i - 1];
      return span ? weights[i - 1] + (weights[i] - weights[i - 1]) * (x - keys[i - 1]) / span : weights[i];
    }
  }
  return weights.at(-1)!;
}

function constraintBreakpoints(constraints: readonly BlendShapeConstraint[], upperCap: number): number[] {
  const knots = [...new Set(constraints.flatMap(c => c.keys))].sort((a, b) => a - b);
  const breakpoints = [...knots];
  // Constraints on the same axis combine via Math.min, and evaluate.js caps
  // effective strength to [0, upperCap]. Add exact crossings so piecewise-linear kinks survive export.
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1], b = knots[i];
    const segments: [number, number][] = [
      ...constraints.map((c): [number, number] => [evalConstraintWeight(c, a), evalConstraintWeight(c, b)]),
      [0, 0],
      [upperCap, upperCap],
    ];
    for (let u = 0; u < segments.length; u++) {
      for (let v = u + 1; v < segments.length; v++) {
        const d0 = segments[u][0] - segments[v][0];
        const d1 = segments[u][1] - segments[v][1];
        if ((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0)) {
          const x = a + (b - a) * (d0 / (d0 - d1));
          if (x > a && x < b) breakpoints.push(x);
        }
      }
    }
  }
  return [...new Set(breakpoints)].sort((a, b) => a - b);
}

/** Return sample keys contributed by a binding's constraints on one parameter. */
function constraintSamples(binding: ParameterCurve, parameterId: string): number[] {
  const byController = Map.groupBy(binding.constraints ?? [], c => c.parameterId);
  const matching = byController.get(parameterId);
  if (!matching?.length) return [];
  // Another controller's combined Math.min peak caps effective strength for this parameter.
  const evalGroup = (group: readonly BlendShapeConstraint[], cap: number, x: number) =>
    Math.max(0, Math.min(cap, ...group.map(c => evalConstraintWeight(c, x))));
  let upperCap = 1;
  let hasOtherVaryingConstraint = false;
  for (const [otherId, group] of byController) {
    if (otherId === parameterId) continue;
    const pts = constraintBreakpoints(group, 1);
    const values = pts.map(x => evalGroup(group, 1, x));
    upperCap = Math.min(upperCap, Math.max(...values));
    if (values.some(v => v !== values[0])) hasOtherVaryingConstraint = true;
  }
  const sorted = constraintBreakpoints(matching, upperCap);
  const onBindingAxis = binding.axes.some(axis => axis.parameterId === parameterId);
  const subdivideIntervals = onBindingAxis || hasOtherVaryingConstraint;
  if (!subdivideIntervals) return sorted;
  const keys = [...sorted];
  // A linear displacement times a linear weight on the same axis is quadratic,
  // and distinct varying constraints combine via Math.min across a diagonal crease.
  // Quartering varying intervals reduces interpolation error by 4x-16x.
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1], b = sorted[i];
    if (evalGroup(matching, upperCap, a) === evalGroup(matching, upperCap, b)) continue;
    for (let j = 1; j < 4; j++) keys.push(a + (b - a) * j / 4);
  }
  return keys;
}

/** Only enrich the export grid. Changing the binding keys would invalidate its pose indices. */
function gridSamples(binding: ParameterCurve, axis: BindingAxis) {
  return [...axis.keys, ...constraintSamples(binding, axis.parameterId)];
}

/**
 * Partial-range primary tracks with outOfRange='disable' (the v1 default) hide descendants
 * outside their authored interval. Across hierarchies that contain a sampled constrained track
 * (which newly participate in native warp extraction and joint grid splitting), record those
 * axes as appearance dependencies so visibility cutoffs survive without altering legacy models
 * or unrelated branches that have no sampled constraints.
 */
function collectDisablingPrimaryAxes(
  snapshot: LegacySnapshot,
  plan: ReturnType<typeof localPlan>,
  specs: ReadonlyMap<string, ParameterSpec>,
  constraintRoutes: ReadonlyMap<ParameterCurve, ConstraintRoute>,
) {
  const result = new Map<string, Set<string>>();
  const sampledNodes = new Set<string>();
  for (const [id, nodeTracks] of plan.tracks) {
    if (nodeTracks.some(({ curve }) => constraintRoutes.get(plan.curves[curve]) === 'sampled')) sampledNodes.add(id);
  }
  if (!sampledNodes.size) return result;
  const deformerParents = new Map(snapshot.deformers.deformers.map(d => [d.id, d.parent]));
  const parentOf = (id: string) => deformerParents.get(id) ?? snapshot.deformers.parents?.[id];
  const sampledAncestors = new Set<string>();
  for (const id of sampledNodes) {
    for (let cur: string | null | undefined = id; cur && !sampledAncestors.has(cur); cur = parentOf(cur)) {
      sampledAncestors.add(cur);
    }
  }
  const inSampledHierarchy = (id: string) => {
    if (sampledAncestors.has(id)) return true;
    for (let cur = parentOf(id); cur; cur = parentOf(cur)) if (sampledNodes.has(cur)) return true;
    return false;
  };
  for (const [id, nodeTracks] of plan.tracks) {
    if (!inSampledHierarchy(id)) continue;
    for (const { curve, blend } of nodeTracks) {
      if (blend) continue;
      const track = plan.curves[curve];
      for (const axis of track.axes) {
        if ((axis.outOfRange ?? 'disable') !== 'disable') continue;
        const spec = specs.get(axis.parameterId);
        if (!spec || axis.keys[0] > spec.min || axis.keys.at(-1)! < spec.max) {
          if (!result.has(id)) result.set(id, new Set());
          result.get(id)!.add(axis.parameterId);
        }
      }
    }
  }
  return result;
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
  const outputs = new Set(snapshot.physics?.groups.flatMap(group => group.outputs.map(output => output.param)));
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
  const specs = new Map(doc.parameters.map(p => [p.id, p]));
  const constraintRoutes = new Map<ParameterCurve, ConstraintRoute>();
  for (const track of localConstraints) constraintRoutes.set(track, 'sampled');
  for (const track of doc.bindings) {
    if (!track.constraints?.length || constraintRoutes.has(track)) continue;
    if (track.constraints.some(c => !specs.has(c.parameterId))) continue;
    if (track.axes.length === 1 && blendIds.has(track.axes[0].parameterId)) {
      constraintRoutes.set(track, 'native');
    } else if (gridWeighted(track)) {
      constraintRoutes.set(track, 'grid');
    } else if (track.constraints.every(c => !blendIds.has(c.parameterId))) {
      constraintRoutes.set(track, 'sampled');
    }
  }
  const extraAppearanceAxes = collectDisablingPrimaryAxes(snapshot, plan, specs, constraintRoutes);
  const bindings = doc.bindings.map(track => {
    if (!track.constraints?.length) return track;
    const route = constraintRoutes.get(track);
    if (route === 'native') return { ...track, constraints: [] };
    if (route) return track;
    diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT', objectId: track.id,
      message: `${track.id} 无法作为原生单轴 BlendShape 保留约束。` });
    return track;
  });

  const cachedCurveAxes = new Map<ParameterCurve, readonly CurveAxis[]>();
  function curveAxes(track: ParameterCurve): readonly CurveAxis[] {
    let resolved = cachedCurveAxes.get(track);
    if (resolved) return resolved;
    const route = constraintRoutes.get(track);
    const ownIds = new Set(track.axes.map(axis => axis.parameterId));
    const extraIds = route === 'sampled'
      ? [...new Set(track.constraints!.map(c => c.parameterId).filter(id => !ownIds.has(id)))]
      : [];
    resolved = [
      ...track.axes.map((axis): CurveAxis => ({
        parameterId: axis.parameterId,
        keys: blendIds.has(axis.parameterId) ? axis.keys : gridSamples(track, axis),
        outOfRange: axis.outOfRange ?? 'disable',
        constraints: route === 'native' ? track.constraints! : [],
      })),
      ...extraIds.map((parameterId): CurveAxis => ({
        parameterId,
        keys: constraintSamples(track, parameterId),
        outOfRange: undefined,
        constraints: [],
      })),
    ];
    cachedCurveAxes.set(track, resolved);
    return resolved;
  }

  // Legacy warps use a continuous field. A moving Warp parent cannot be
  // represented by sampling only a child's sparse controls.
  const native = {
    warpGrid: (_def: unknown, forms: NodePoseForm[]): Vec2 | undefined => {
      function common(a: number, b: number) {
        let x = a, y = b;
        while (y) [x, y] = [y, x % y];
        return a / x * b;
      }
      let cols = 1, rows = 1, largest = 1024;
      for (const f of forms) {
        if (!f.points) continue;
        cols = common(cols, f.cols!);
        rows = common(rows, f.rows!);
        largest = Math.max(largest, (f.cols! + 1) * (f.rows! + 1));
        if ((cols + 1) * (rows + 1) > MAX_GRID_VERTICES) return;
      }
      if ((cols + 1) * (rows + 1) <= largest) return [cols, rows];
    },
    enabled: (materialized: boolean) => materialized && !snapshot.deformers.glues?.length,
    canParent: (id: string) => rotations.has(id),
    parameters({ tracks, axes, kind, parent, children, hasPaint }: {
      tracks: ParameterCurve[]; axes: SampleAxis[]; kind: 'rotation' | 'warp';
      parent: boolean; children: number; hasPaint: boolean;
    }) {
      if (hasPaint || !axes.length) return;
      const ordinary = axes.filter(a => !blendIds.has(a.parameter.runtime_id));
      if (gridSize(ordinary) > 4096) return;
      if (kind === 'warp' && !parent && children === 1 && ordinary.length === axes.length) return;
      for (const track of tracks) {
        if (track.constraints?.length && constraintRoutes.get(track) !== 'sampled') return;
        for (const axis of track.axes) {
          const value = specs.get(axis.parameterId)!.default;
          if (value !== 0 && (blendCurves.has(track) || !axis.keys.includes(value))) return;
        }
      }
      return { ...doc, bindings: doc.bindings.filter(b => tracks.includes(b)) };
    },
  };
  const trackParams = (track: ParameterCurve) => curveAxes(track).map(axis => axis.parameterId);
  function splitMesh(job: MeshJob) {
    return splitGrids(job, { mode, outputs, blendCurves, trackParams, primaryIds });
  }
  return { snapshot, plan, samplingParameters: { ...doc, bindings }, blendIds, deltaParameters: undefined,
    native, curveAxes, extraAppearanceAxes, splitMesh, opacityByMesh };
}

// Rebase one sample on the view-only surface. Start at its known rest UV.
// Small displacements converge quickly. Use the shared inverse for larger bends.
function localUV(surface: Vec2[], columns: number, rows: number, target: Vec2, index: number): Vec2 {
  const initialUV: Vec2 = [(index % (columns + 1)) / columns, Math.floor(index / (columns + 1)) / rows];
  let [u, v] = initialUV;
  for (let step = 0; step < 16; step++) {
    const [x, y] = warpPointUV(surface, columns, rows, u, v);
    const dx = target[0] - x, dy = target[1] - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 1e-6) return [u, v];
    u += dx;
    v += dy;
  }
  return inverseWarpPoint([0, 0, 1, 1], surface, columns, rows, ...target, { initialUV });
}

type Geometry = Pick<EvaluatedDrawable, 'positions' | 'uvs'>;
type MeshJob = {
  mesh: Mesh; groupMask: boolean; paintBounds: Bounds; tracks: ParameterCurve[]; primary: SampleAxis[];
  meshParams: Set<string>; paramDepth: Map<string, number>; neutral: Geometry;
  geometry: (frame: Frame) => Geometry;
  geometryCurves: () => ParameterCurve[]; localCurves?: Set<ParameterCurve>; partialTree: boolean;
  project: (frame: Pick<EvaluatedDrawable, 'positions'>) => Vec2[];
  enqueue: (values: [string, number][], callback: (frame: Frame) => void) => void;
  finishCorrections: (() => void)[]; deformers: Deformer[];
};

function splitGrids(job: MeshJob, options: {
  mode: Mode; outputs: Set<string>; primaryIds: Set<string>;
  blendCurves: Set<ParameterCurve>; trackParams: (track: ParameterCurve) => string[];
}) {
  const { mesh, paintBounds, groupMask, tracks, meshParams, paramDepth, neutral,
    geometry, geometryCurves, localCurves, partialTree, enqueue, finishCorrections, deformers } = job;
  const { mode, outputs, primaryIds, blendCurves, trackParams } = options;
  let { primary, project } = job;
  const [px, py, pw, ph] = paintBounds;
  const totalForms = gridSize(primary);
  // A parameter's Cubism type is model-wide, but only a joint physics
  // track on this mesh or its ancestors requires a split. An unrelated
  // track sharing its view axis must not flatten a curved local grid.
  const hasMultiAxisDriven = tracks.some(t => blendCurves.has(t) && t.axes.length > 1 &&
    t.axes.some(a => outputs.has(a.parameterId)));
  if (!hasMultiAxisDriven && (mode === 'bake' || totalForms <= 64)) return;
  const groups = primary.map(a => [a]);
  for (const track of tracks) {
    const ids = new Set(trackParams(track));
    const touched = groups.filter(group => group.some(a => ids.has(a.parameter.runtime_id)));
    if (touched.length < 2) continue;
    for (const other of touched.slice(1)) {
      touched[0].push(...other);
      groups.splice(groups.indexOf(other), 1);
    }
  }
  const columns = neutral.uvs.indexOf(1) / 2;
  const rows = mesh.vertices.length / (columns + 1) - 1;
  // Warp child coordinates are normalized in the parent's regular rest grid.
  const regular = columns > 0 && rows > 0 && Number.isInteger(rows) && mesh.vertices.every((_, i) =>
    Math.abs(neutral.positions[2 * i] - px - pw * (i % (columns + 1)) / columns) < 0.001 &&
    Math.abs(neutral.positions[2 * i + 1] - py - ph * Math.floor(i / (columns + 1)) / rows) < 0.001);
  const canSplit = regular || (groupMask && columns > 0 && rows > 0 && Number.isInteger(rows));
  const localAxes = new Set([...localCurves ?? []].flatMap(trackParams));
  // Cropping a mask can leave uneven cells along its edges. A Cubism Warp
  // assumes uniform spacing, so keep those local keys on the mask vertices.
  if (groupMask && !regular) {
    for (const axis of localAxes) meshParams.add(axis);
  }
  // A common view axis can condition several independent physics offsets.
  // Keep each (driver, view) pair intact without crossing every driver
  // with its siblings. The underlying pose belongs to the main grid.
  const corrections = new Map<SampleAxis[], SampleAxis>();
  if (canSplit && hasMultiAxisDriven && totalForms > 64) {
    for (const grid of [...groups]) {
      const byView = new Map<SampleAxis, SampleAxis[]>();
      for (const driver of grid) {
        const id = driver.parameter.runtime_id;
        if (!outputs.has(id) || primaryIds.has(id) || meshParams.has(id)) continue;
        const uses = tracks.filter(t => trackParams(t).includes(id));
        const others = new Set(uses.flatMap(trackParams).filter(key => key !== id));
        const view = grid.find(a => others.has(a.parameter.runtime_id) && primaryIds.has(a.parameter.runtime_id));
        if (!view || others.size !== 1 || uses.some(t => !blendCurves.has(t) || !t.axes.some(a => a.parameterId === id))) continue;
        if (!byView.has(view)) byView.set(view, []);
        byView.get(view)!.push(driver);
      }
      for (const [view, drivers] of byView) {
        if (drivers.length < 2) continue;
        for (const driver of drivers) {
          grid.splice(grid.indexOf(driver), 1);
          const pair = [driver, view];
          groups.push(pair);
          corrections.set(pair, view);
        }
      }
    }
  }
  if (groups.length <= 1 || !canSplit) return;
  // Bind intersecting axes in one table when separating a dense
  // local surface would resample its deformation at the wrong pose.
  if (!corrections.size && (groupMask || columns > 1 || rows > 1)) {
    const geometry = new Set(geometryCurves().flatMap(trackParams));
    const geometric = groups.filter(g => g.some(a => geometry.has(a.parameter.runtime_id)));
    const fits = (axes: SampleAxis[]) => {
      const keys = gridSize(axes);
      return keys <= 576 && keys * mesh.vertices.length <= 600_000;
    };
    // Do not detach a joint axis from its moving pivot. Keep the full
    // geometry on one grid if possible. Otherwise isolate independent
    // physics outputs before considering the remaining primary grid.
    const surfaces = fits(geometric.flat()) && (partialTree || localAxes.size)
      ? geometric
      : geometric.filter(g => !g.some(a => outputs.has(a.parameter.runtime_id) && !primaryIds.has(a.parameter.runtime_id)));
    const combined = surfaces.flat();
    if (surfaces.length > 1 && fits(combined)) {
      for (const g of surfaces) groups.splice(groups.indexOf(g), 1);
      groups.push(combined);
    }
  }
  // Nest ancestor deformers (Body -> Head -> local) strictly outside leaf grids so
  // child warps stay inside [0, 1] without Bezier extrapolation distortion.
  const groupDepth = (g: SampleAxis[]) => Math.max(...g.map(a => paramDepth.get(a.parameter.runtime_id) ?? 0));
  groups.sort((a, b) =>
    (groupDepth(b) - groupDepth(a))
    || (Number(a.some(x => outputs.has(x.parameter.runtime_id))) - Number(b.some(x => outputs.has(x.parameter.runtime_id)))));
  // Keep connected axes together when any one needs ArtMesh keyforms.
  const absolute = groups.filter(grid => !corrections.has(grid));
  const onMesh = absolute.filter(grid => grid.some(a => meshParams.has(a.parameter.runtime_id)));
  if (!onMesh.length) onMesh.push(absolute.at(-1)!);
  primary = onMesh.flat();
  // Each physics offset is authored at a particular view. The outer
  // surface owns this common view once. Child keys are expressed in
  // that surface's UV coordinates, not at shifted canvas positions.
  const views = new Set(corrections.values());
  const shared = views.size === 1 ? [...views][0] : undefined;
  const viewIndex = shared ? primary.indexOf(shared) : -1;
  const outer = groups.find(g => !onMesh.includes(g));
  const rebase = regular && (columns > 1 || rows > 1) && viewIndex >= 0 && outer && corrections.has(outer);
  const surfaceByKey = new Map<number, Vec2[]>();
  const normalized = (drawable: Pick<EvaluatedDrawable, 'positions'>) =>
    Array.from({ length: drawable.positions.length / 2 }, (_, i): Vec2 =>
      [(drawable.positions[2 * i] - px) / pw, (drawable.positions[2 * i + 1] - py) / ph]);
  if (rebase && shared) {
    for (const key of shared.keys) enqueue([[shared.parameter.runtime_id, key]], frame => {
      surfaceByKey.set(key, normalized(geometry(frame)));
    });
    finishCorrections.push(() => {
      for (const form of mesh.forms) {
        const surface = surfaceByKey.get(form.keys[viewIndex])!;
        form.positions = form.positions.map((p, i) => localUV(surface, columns, rows, p, i));
      }
    });
  }
  const cornerIndices = regular ? null
    : [0, columns, rows * (columns + 1), rows * (columns + 1) + columns];
  for (const grid of groups) {
    if (onMesh.includes(grid)) continue;
    const corners = cornerIndices;
    const warpCols = corners ? 1 : columns;
    const warpRows = corners ? 1 : rows;
    const sampleWarp = (pts: Vec2[]) => corners ? corners.map(i => pts[i]) : pts;
    const warpId = randomUUID(), toParent = project;
    checkTableSize(mesh.name, grid, (warpCols + 1) * (warpRows + 1));
    const forms = Array.from(samples(grid), keys => ({ keys, positions: [] as Vec2[] }));
    const view = corrections.get(grid);
    const references = new Map<number, Vec2[]>();
    const origin = sampleWarp(toParent(neutral));
    // A reference pose can be queued after its offset by a different mesh.
    // Resolve the differences after all shared samples have been evaluated.
    if (view && !rebase) for (const key of view.keys) {
      enqueue([[view.parameter.runtime_id, key]], frame => {
        references.set(key, sampleWarp(toParent(geometry(frame))));
      });
    }
    for (const form of forms) {
      enqueue(grid.map((a, i) => [a.parameter.runtime_id, form.keys[i]]), frame => {
        form.positions = sampleWarp(toParent(geometry(frame)));
      });
    }
    if (view && rebase && grid !== outer) finishCorrections.push(() => {
      for (const form of forms) {
        const surface = surfaceByKey.get(form.keys[1])!;
        form.positions = form.positions.map((p, i) => localUV(surface, columns, rows, p, i));
      }
    });
    if (view && !rebase) finishCorrections.push(() => {
      for (const form of forms) {
        const reference = references.get(form.keys[1])!;
        form.positions = form.positions.map(([x, y], i) => [
          origin[i][0] + (x - reference[i][0]), origin[i][1] + (y - reference[i][1]),
        ]);
      }
    });
    deformers.push({ id: warpId, runtimeId: 'Warp_' + warpId.replaceAll('-', ''), name: mesh.name + ' · ' + grid.map(a => a.parameter.name).join(' / '),
      kind: 'warp', columns: warpCols, rows: warpRows, quad: true, partId: mesh.partId, parentId: mesh.parentId, forms,
      axes: grid.map(({ parameter, keys }, index) => ({ parameter: parameter.id, keys, native: keys, index })) });
    mesh.parentId = warpId;
    project = normalized;
  }
  mesh.vertices = project(neutral);
  return { primary, project };
}
