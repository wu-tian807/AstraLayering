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
import type { BindingAxis, EvaluatedDrawable, ParameterBinding, LegacySnapshot, NodePoseForm, Vec2 } from '../shared/deformer/types.js';

/** A constraint on an existing grid axis can be evaluated without adding a dimension. */
function gridWeighted(binding: ParameterBinding) {
  return !!binding.constraints?.length && binding.constraints.every(c =>
    binding.axes.some(axis => axis.parameterId === c.parameterId));
}

/** Only enrich the export grid. Changing the binding keys would invalidate its pose indices. */
function gridSamples(binding: ParameterCurve, axis: BindingAxis) {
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
  const bindings = doc.bindings.map(track => {
    if (!track.constraints?.length) return track;
    if (track.axes.length === 1 && blendIds.has(track.axes[0].parameterId)) return { ...track, constraints: [] };
    if (!gridWeighted(track) && !localConstraints.has(track)) {
      diagnostics.push({ severity: 'loss', code: 'RIG_V3_BLEND_CONSTRAINT', objectId: track.id,
        message: `${track.id} 无法作为原生单轴 BlendShape 保留约束。` });
    }
    return track;
  });

  const defaults = new Map(doc.parameters.map(p => [p.id, p.default]));
  function extendKeys(tracks: ParameterCurve[], runtimeId: string, keys: Set<number>) {
    for (const track of tracks) {
      if (!blendIds.has(runtimeId)) for (const axis of track.axes) {
        if (axis.parameterId === runtimeId) for (const key of gridSamples(track, axis)) keys.add(key);
      }
      if (localConstraints.has(track)) {
        for (const c of track.constraints!) if (c.parameterId === runtimeId) for (const k of c.keys) keys.add(k);
      }
    }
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
        if (track.constraints?.length && !localConstraints.has(track)) return;
        for (const axis of track.axes) {
          const value = defaults.get(axis.parameterId)!;
          if (value !== 0 && (blendCurves.has(track) || !axis.keys.includes(value))) return;
        }
      }
      return { ...doc, bindings: doc.bindings.filter(b => tracks.includes(b)) };
    },
  };
  function splitMesh(job: MeshJob) {
    return splitGrids(job, { mode, outputs, blendCurves, localConstraints, primaryIds });
  }
  return { snapshot, plan, samplingParameters: { ...doc, bindings }, blendIds, deltaParameters: undefined,
    native, extendKeys, splitMesh, opacityByMesh };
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
  blendCurves: Set<ParameterCurve>; localConstraints: Set<ParameterCurve>;
}) {
  const { mesh, paintBounds, groupMask, tracks, meshParams, paramDepth, neutral,
    geometry, geometryCurves, localCurves, partialTree, enqueue, finishCorrections, deformers } = job;
  const { mode, outputs, primaryIds, blendCurves, localConstraints } = options;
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
    const ids = new Set(track.axes.map(a => a.parameterId));
    if (localConstraints.has(track)) for (const c of track.constraints!) ids.add(c.parameterId);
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
  const localAxes = new Set([...localCurves ?? []].flatMap(t => t.axes.map(a => a.parameterId)));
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
        const uses = tracks.filter(t => t.axes.some(a => a.parameterId === id));
        const others = new Set(uses.flatMap(t => t.axes.map(a => a.parameterId)).filter(key => key !== id));
        const view = grid.find(a => others.has(a.parameter.runtime_id) && primaryIds.has(a.parameter.runtime_id));
        if (!view || others.size !== 1 || uses.some(t => !blendCurves.has(t))) continue;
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
    const geometry = new Set(geometryCurves()
      .flatMap(t => t.axes.map(a => a.parameterId)));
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
