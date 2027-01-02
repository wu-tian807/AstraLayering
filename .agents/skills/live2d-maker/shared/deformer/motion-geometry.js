import { prepareGeometrySamples } from './evaluate.js';
import { buildRestLattice, gridJacobianMinimum } from './uv-grid.js';
import { DeformerValidationError } from './model-schema.js';

// A seam can move either end, including through an earlier seam in the chain.
// Independent branches never have to share a parameter product.
function* targets({ nodes, meshes, seams }) {
  for (const node of nodes) if (node.grid) yield { warp: node, meshes: [], seams: [] };
  const groups = new Map(meshes.map(mesh => [mesh.id, { meshes: [mesh], seams: [] }]));
  for (const seam of seams) {
    const a = groups.get(seam.glue.meshA), b = groups.get(seam.glue.meshB);
    if (!a || !b || a === b) continue;
    for (const mesh of b.meshes) groups.set(mesh.id, a);
    a.meshes.push(...b.meshes);
  }
  for (const seam of seams) groups.get(seam.glue.meshA)?.seams.push(seam);
  yield* new Set(groups.values());
}

const interior = (a, b) => [.25, .5, .75].map(t => a + (b - a) * t);

// Sample only declared tables. Visit each segment and joint cell, including
// diagonal interiors, without multiplying unbound dimensions into that table.
function probeCurve(axes, emit) {
  const pose = [];
  function visit(i, interpolated) {
    if (i === axes.length) return emit(pose);
    const { parameterId, keys, interpolation } = axes[i];
    for (let j = 0; j < keys.length; j++) {
      pose[i] = [parameterId, keys[j]];
      visit(i + 1, interpolated);
      if (!j || interpolation === 'step' || interpolated >= 2) continue;
      for (const value of interior(keys[j - 1], keys[j])) {
        pose[i] = [parameterId, value];
        visit(i + 1, interpolated + 1);
      }
    }
  }
  visit(0, 0);
}

function planSamples(rig) {
  const jobs = new Map(), byId = new Map(rig.nodes.map(p => [p.id, p]));
  for (const target of targets(rig)) {
    const paths = new Set(), curves = new Set(), axes = new Map();
    const collect = plan => {
      for (const { curve, channels } of plan.tracks) {
        if (target.seams.length || channels.has('geometry')) curves.add(rig.curves[curve]);
      }
    };
    for (const leaf of target.warp ? [target.warp] : target.meshes) {
      let affine = false;
      for (let p = leaf; p; p = byId.get(p.def?.parent ?? p.parent)) {
        if (p.def) paths.add(p);
        // A common rigid transform cannot fold an unglued lattice. Keep it
        // in the evaluation path to preserve the authored reflection.
        if (p.def?.kind === 'rotation' && !target.seams.length) affine = true;
        if (!affine) collect(p);
      }
    }
    target.seams.forEach(collect);
    if (!curves.size && !target.seams.length) continue;
    target.nodes = paths;
    const emit = entries => {
      const pose = entries.filter(([id, v]) => v !== rig.defaults[id]).sort(([a], [b]) => a < b ? -1 : 1);
      const key = JSON.stringify(pose);
      if (!jobs.has(key)) jobs.set(key, { pose, targets: new Set() });
      jobs.get(key).targets.add(target);
    };
    emit([]);
    for (const curve of curves) {
      probeCurve(curve.axes, emit);
      for (const { parameterId, keys } of [...curve.axes, ...curve.constraints ?? []]) {
        if (!axes.has(parameterId)) axes.set(parameterId, new Set());
        for (const key of keys) axes.get(parameterId).add(key);
      }
    }
    // Look for interactions between different tables on the same path:
    // parent/child, ordinary plus additive, weight limits and glued meshes.
    const entries = [...axes];
    for (const [i, [x, keys]] of entries.entries()) {
      const xs = [...keys].filter(v => v !== rig.defaults[x]);
      for (const v of xs) emit([[x, v]]);
      for (const [y, ys] of entries.slice(i + 1)) {
        for (const a of xs) for (const b of ys) {
          if (b !== rig.defaults[y]) emit([[x, a], [y, b]]);
        }
      }
    }
  }
  return jobs.values();
}

// Finite probes complement the exact per-key orientation test. They are not
// a proof of injectivity throughout the continuous parameter domain.
export function validateMotionGeometry(snapshot) {
  const rig = prepareGeometrySamples(snapshot);
  const order = new Map(rig.nodes.map((n, i) => [n, i]));
  const meshes = new Map(rig.meshes.map(m => [m.id, m]));
  for (const { pose, targets } of planSamples(rig)) {
    const nodes = new Set(), scope = { meshes: [], seams: [] };
    for (const target of targets) {
      for (const plan of target.nodes) nodes.add(plan);
      scope.meshes.push(...target.meshes);
      scope.seams.push(...target.seams);
    }
    scope.nodes = [...nodes].sort((a, b) => order.get(a) - order.get(b));
    const { worlds, drawables } = rig.sample(scope, pose);
    const check = ({ id, grid }, points, world) => {
      const { cols, rows, quad } = grid;
      const { value, row, col } = gridJacobianMinimum(null, points, cols, rows, quad, world?.mirrored);
      if (!(value > 0)) {
        const where = pose.map(([id, v]) => id + '=' + v).join(', ') || 'default';
        throw new DeformerValidationError('LATTICE', id,
          `Inverted, folded or degenerate lattice for ${id} at ${where} (row ${row}, col ${col})`);
      }
    };
    for (const { warp } of targets) if (warp) {
      const world = worlds.get(warp.id);
      if (world.identity) continue;
      let points = world.controls;
      if (!points) {
        const { grid } = warp;
        const rest = grid.rest ??= buildRestLattice(grid.bbox, grid.cols, grid.rows);
        points = world.transformBuf(Float64Array.from(rest), new Float64Array(rest.length), rest.length);
      }
      check(warp, points, world);
    }
    for (const { id, positions } of drawables) {
      const mesh = meshes.get(id);
      check(mesh, positions, worlds.get(mesh.parent));
    }
  }
}
