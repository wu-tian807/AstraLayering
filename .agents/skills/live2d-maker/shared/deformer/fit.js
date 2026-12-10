import { resolveGroup, rigGeometry, validateSnapshot } from './mutate.js';
import { assertGridCapacity, buildRestLattice, checkGridSafety, warpPointUV } from './uv-grid.js';

function point(value, label) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) {
    throw Error(label + ' requires two finite coordinates');
  }
  return value;
}

function cholesky(matrix, rhs) {
  const n = matrix.length;
  const lower = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let value = matrix[i][j];
    for (let k = 0; k < j; k++) value -= lower[i][k] * lower[j][k];
    if (i === j) {
      if (!(value > 1e-12)) throw Error('Insufficient fit constraints; add contour or landmark coverage');
      lower[i][j] = Math.sqrt(value);
    } else lower[i][j] = value / lower[j][j];
  }
  return rhs.map(b => {
    const solution = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let value = b[i];
      for (let j = 0; j < i; j++) value -= lower[i][j] * solution[j];
      solution[i] = value / lower[i][i];
    }
    for (let i = n - 1; i >= 0; i--) {
      let value = solution[i];
      for (let j = i + 1; j < n; j++) value -= lower[j][i] * solution[j];
      solution[i] = value / lower[i][i];
    }
    return solution;
  });
}

function errors(values) {
  const squares = values.reduce((sum, error) => sum + error ** 2, 0);
  const meanError = values.reduce((sum, error) => sum + error, 0) / values.length;
  return { rmsError: Math.sqrt(squares / values.length), maxError: Math.max(...values), meanError };
}

function traceRows(features) {
  if (!Array.isArray(features) || !features.length) throw Error('At least one feature is required');
  const rows = [], names = new Set();
  for (const feature of features) {
    const { id, part, samples, visibility = 'visible', weight = visibility === 'occluded' ? 0.03 : 1 } = feature;
    if (typeof id !== 'string' || !id.trim() || names.has(id)) throw Error('Feature IDs must be nonempty and unique');
    if (!['visible', 'occluded'].includes(visibility)) throw Error(id + ': unknown visibility');
    if (!Array.isArray(samples) || !samples.length || samples.length > 512) throw Error(id + ': expected 1–512 samples');
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) throw Error(id + ': weight must be in (0, 1000]');
    if (rows.length + samples.length > 8192) throw Error('At most 8192 trace samples are supported');
    names.add(id);
    for (const sample of samples) {
      rows.push({
        id, part, from: point(sample.from, id + '.from'), to: point(sample.to, id + '.to'),
        visibility, occluded: visibility === 'occluded', featureWeight: weight,
        weight: weight * Math.max(1, 64 / samples.length),
      });
    }
  }
  return rows;
}

export function projectTraces(snapshot, { features, params }) {
  const geometry = rigGeometry(validateSnapshot(snapshot), params);
  return traceRows(features).map(({ id, part, from, to, occluded }) => ({
    id, to, occluded, from: geometry.point(part, from),
  }));
}

/**
 * Fit one authored lattice. Other active forms contribute a fixed displacement.
 * A draft with zero active weight is solved as a standalone pose.
 */
export function fitFormToTraces(snapshot, { source, pose, targetId, params, features, cols, rows, smoothness = 0.02 }) {
  snapshot = validateSnapshot(snapshot);
  if (typeof pose !== 'string' || !pose || pose === 'rest') throw Error('Choose a named pose other than rest');
  if (!Number.isFinite(smoothness) || smoothness < 0 || smoothness > 10) throw Error('smoothness must be between 0 and 10');
  const def = snapshot.deformers.deformers.find(d => d.id === targetId);
  const layer = snapshot.layers.find(l => l.uuid === targetId && l.nodeType === 'paintlayer');
  const bbox = def?.kind === 'warp' ? def.bbox : layer?.bbox, quad = def?.quad ?? true;
  if (!bbox) throw Error('Expected a Warp or paint layer with bounds: ' + targetId);
  const group = resolveGroup(snapshot.forms, source, { createLocal: true });
  const entries = Object.hasOwn(group.poses, pose) ? group.poses[pose] : {};
  const previous = Object.hasOwn(entries, targetId) ? entries[targetId] : {};
  cols ??= previous.cols ?? 2;
  rows ??= previous.rows ?? 2;
  assertGridCapacity(cols, rows);
  const count = (cols + 1) * (rows + 1);
  if (count > 256) throw Error('Fit at most 256 control points; resample for finer adjustments afterward');
  const rest = buildRestLattice(bbox, cols, rows);
  const current = previous.points && previous.cols === cols && previous.rows === rows ? previous.points.flat() : Array.from(rest);
  if (previous.points && (previous.cols !== cols || previous.rows !== rows)) {
    throw Error('Resample the existing lattice before fitting at a different density');
  }
  const makeSnapshot = values => {
    const form = { ...previous, cols, rows, points: values };
    const updated = { ...group, poses: { ...group.poses, [pose]: { ...entries, [targetId]: form } } };
    const forms = new Map(snapshot.forms);
    let found = false;
    for (const [key, document] of forms) {
      if (document === group) { forms.set(key, updated); found = true; }
    }
    if (!found) forms.set(source, updated);
    return { snapshot: { ...snapshot, forms }, form };
  };
  const start = makeSnapshot(current);
  const posed = rigGeometry(start.snapshot, params);
  const terms = posed.terms(targetId);
  const weight = terms.find(([form]) => form === start.form)?.[1] ?? 0;
  const active = Math.abs(weight) > 1e-8;
  const coefficient = active ? weight : 1;
  const fixed = active ? terms.filter(([form]) => form !== start.form && form.points) : [];
  const override = values => ({ id: targetId, form: { cols, rows, points: values } });
  const geometry = active ? posed : rigGeometry(snapshot, params, override(current));
  const parent = geometry.parentSpace(targetId);
  const [left, top, right, bottom] = bbox;
  const samples = traceRows(features);
  if (!samples.some(sample => !sample.occluded)) throw Error('Fit needs at least one visible trace or landmark');
  const impulse = new Float64Array(rest.length);
  const design = samples.map(sample => {
    const local = geometry.pointBefore(sample.part, targetId, sample.from);
    const u = (local[0] - left) / (right - left), v = (local[1] - top) / (bottom - top);
    const constant = local.map(value => value * (1 - coefficient));
    for (const [form, amount] of fixed) {
      const hit = warpPointUV(form.points, form.cols, form.rows, u, v, quad);
      for (let k = 0; k < 2; k++) constant[k] += (hit[k] - local[k]) * amount;
    }
    const start = warpPointUV(current, cols, rows, u, v, quad);
    const target = parent.inverse(sample.to);
    const basis = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      impulse[2 * i] = 1;
      basis[i] = coefficient * warpPointUV(impulse, cols, rows, u, v, quad)[0];
      impulse[2 * i] = 0;
    }
    return { ...sample, basis, residual: target.map((value, k) => value - constant[k] - start[k] * coefficient) };
  });

  // Regularize incremental displacement. Uniform translation pays no
  // membrane or curvature penalty.
  const hasParent = Boolean(def ? def.parent : snapshot.deformers.parents?.[targetId]);
  const isSecondary = fixed.length > 0;
  const membrane = Math.max(0.0005, smoothness * (hasParent || isSecondary ? 0.3 : 0.2));
  const penalties = [], stride = cols + 1;
  for (let row = 0; row <= rows; row++) for (let col = 0; col <= cols; col++) {
    const i = row * stride + col;
    for (const step of [col < cols ? 1 : 0, row < rows ? stride : 0]) if (step) {
      penalties.push({ indices: [i, i + step], coefficients: [-1, 1], weight: membrane });
    }
    for (const step of [col > 0 && col < cols ? 1 : 0, row > 0 && row < rows ? stride : 0]) if (step) {
      penalties.push({ indices: [i - step, i, i + step], coefficients: [1, -2, 1], weight: smoothness });
    }
  }

  function solve(occludedWeightScale) {
    const matrix = Array.from({ length: count }, () => new Float64Array(count));
    const rhs = [new Float64Array(count), new Float64Array(count)];
    for (const sample of design) {
      const weight = sample.weight * (sample.occluded ? occludedWeightScale : 1);
      const indices = [];
      for (let i = 0; i < count; i++) if (sample.basis[i]) indices.push(i);
      for (const i of indices) {
        const wi = weight * sample.basis[i];
        rhs[0][i] += wi * sample.residual[0];
        rhs[1][i] += wi * sample.residual[1];
        for (const j of indices) {
          if (j > i) break;
          matrix[i][j] += wi * sample.basis[j];
        }
      }
    }
    for (const { indices, coefficients, weight } of penalties) {
      for (const [i, row] of indices.entries()) for (let j = 0; j <= i; j++) {
        matrix[row][indices[j]] += weight * coefficients[i] * coefficients[j];
      }
    }
    for (let i = 0; i < count; i++) matrix[i][i] += 1e-4;
    const delta = cholesky(matrix, rhs);
    return current.map((value, i) => value + delta[i % 2][Math.floor(i / 2)]);
  }

  const safe = values => checkGridSafety(rest, values, cols, rows, undefined, quad);
  const worldPoints = values => {
    const fitted = active ? rigGeometry(makeSnapshot(values).snapshot, params) : rigGeometry(snapshot, params, override(values));
    return design.map(sample => fitted.point(sample.part, sample.from));
  };
  const residuals = values => worldPoints(values).map((hit, i) =>
    Math.hypot(hit[0] - design[i].to[0], hit[1] - design[i].to[1]));

  const defs = new Map(snapshot.deformers.deformers.map(def => [def.id, def]));
  function followsRotation(id) {
    while (id !== targetId) {
      const def = defs.get(id);
      if (def?.kind === 'rotation') return true;
      id = def ? def.parent : snapshot.deformers.parents?.[id];
    }
    return false;
  }

  // A Rotation below the fitted Warp follows the Warp's position and tangent
  // at its pivot. Its effect is nonlinear in the controls. Refine against the
  // actual world coordinates when that composition occurs.
  function refine(initial, scale) {
    if (!design.some(sample => followsRotation(sample.part))) return initial;
    const weights = design.map(sample => sample.weight * (sample.occluded ? scale : 1));
    const objective = (values, projected) => {
      let cost = 0;
      for (const [i, sample] of design.entries()) {
        cost += weights[i] * ((sample.to[0] - projected[i][0]) ** 2 + (sample.to[1] - projected[i][1]) ** 2);
      }
      for (const { indices, coefficients, weight } of penalties) for (let k = 0; k < 2; k++) {
        const delta = indices.reduce((sum, i, j) => sum + coefficients[j] * (values[2 * i + k] - current[2 * i + k]), 0);
        cost += weight * delta * delta;
      }
      return cost;
    };
    let values = safe(initial) ? initial : current;
    let projected = worldPoints(values), cost = objective(values, projected);
    const dimensions = values.length;
    for (let iteration = 0; iteration < 8 && cost > 1e-10; iteration++) {
      const columns = values.map((value, i) => {
        const probe = values.slice(), step = Math.max(0.0001, Math.abs(value) * 1e-6);
        probe[i] += step;
        return Float64Array.from(worldPoints(probe).flat(), (v, j) => (v - projected[j >> 1][j % 2]) / step);
      });
      const matrix = Array.from({ length: dimensions }, () => new Float64Array(dimensions));
      const rhs = new Float64Array(dimensions);
      for (let i = 0; i < dimensions; i++) {
        for (const [k, sample] of design.entries()) {
          rhs[i] += weights[k] * (
            columns[i][2 * k] * (sample.to[0] - projected[k][0]) +
            columns[i][2 * k + 1] * (sample.to[1] - projected[k][1]));
        }
        for (let j = 0; j <= i; j++) {
          for (let k = 0; k < design.length; k++) {
            matrix[i][j] += weights[k] * (columns[i][2 * k] * columns[j][2 * k] + columns[i][2 * k + 1] * columns[j][2 * k + 1]);
          }
        }
        matrix[i][i] += 1e-4;
      }
      for (const { indices, coefficients, weight } of penalties) for (let k = 0; k < 2; k++) {
        const residual = indices.reduce((sum, i, j) => sum + coefficients[j] * (current[2 * i + k] - values[2 * i + k]), 0);
        for (const [i, row] of indices.entries()) {
          rhs[2 * row + k] += weight * coefficients[i] * residual;
          for (let j = 0; j <= i; j++) matrix[2 * row + k][2 * indices[j] + k] += weight * coefficients[i] * coefficients[j];
        }
      }
      const [delta] = cholesky(matrix, [rhs]);
      let improved = false;
      for (let step = 1; step >= 1 / 32; step /= 2) {
        const candidate = values.map((value, i) => value + step * delta[i]);
        if (!safe(candidate)) continue;
        const next = worldPoints(candidate), nextCost = objective(candidate, next);
        if (nextCost >= cost - 1e-10) continue;
        values = candidate;
        projected = next;
        cost = nextCost;
        improved = true;
        break;
      }
      if (!improved) break;
    }
    return values;
  }
  const visibleMax = values => Math.max(...residuals(values).filter((_, i) => !design[i].occluded));
  const solveAt = scale => refine(solve(scale), scale);
  const beforeErrors = residuals(current);
  let occludedWeightScale = 1, fitted = solveAt(1);
  if (design.some(sample => sample.occluded)) {
    const visibleOnly = solveAt(0), visibleSafe = safe(visibleOnly);
    const baseline = visibleSafe ? visibleMax(visibleOnly) : 0;
    const limit = visibleSafe ? baseline + Math.max(0.1, baseline * 0.25) : 1.5;
    let error = visibleMax(fitted);
    while ((!safe(fitted) || error > limit) && occludedWeightScale > 1e-8) {
      const nextScale = occludedWeightScale * 0.1, next = solveAt(nextScale), nextError = visibleMax(next);
      if (safe(fitted) && (!safe(next) || (!visibleSafe && nextError >= error * 0.8))) break;
      occludedWeightScale = nextScale;
      fitted = next;
      error = nextError;
    }
    if (visibleSafe && (!safe(fitted) || error > limit)) { occludedWeightScale = 0; fitted = visibleOnly; }
  }
  if (!safe(fitted)) throw Error('Fit would produce an inverted, folded or degenerate lattice: ' + targetId);
  const afterErrors = residuals(fitted), before = errors(beforeErrors);
  let startIndex = 0;
  const byFeature = features.map(({ id, samples }) => {
    const { visibility, featureWeight: weight } = design[startIndex];
    const end = startIndex + samples.length;
    const before = errors(beforeErrors.slice(startIndex, end));
    const after = errors(afterErrors.slice(startIndex, end));
    startIndex = end;
    return { id, visibility, weight, samples: samples.length, sampleCount: samples.length,
      beforeMeanError: before.meanError, beforeMaxError: before.maxError,
      afterMeanError: after.meanError, afterMaxError: after.maxError, rmsError: after.rmsError, maxError: after.maxError };
  });
  return { points: fitted, cols, rows, occludedWeightScale, ...errors(afterErrors),
    beforeRmsError: before.rmsError, beforeMaxError: before.maxError, beforeMeanError: before.meanError,
    features: byFeature,
  };
}
