function isMapLike(table) {
  return typeof table?.get === 'function' && typeof table?.values === 'function';
}

function lookup(table, id) {
  if (isMapLike(table)) return table.get(id);
  if (table && Object.hasOwn(table, id)) return table[id];
}

// UVs are the row-major regular render lattice. Resolve authored UVs to
// the nearest render vertex; ties select the increasing row or column.
function prepare(drawable) {
  const { positions, uvs } = drawable;
  const tolerance = 1e-5;
  let stride = 1;
  // A row boundary resets U from 1 to 0, even when adjacent V values round very close together.
  while (2 * stride < uvs.length &&
      !(Math.abs(uvs[2 * stride - 2] - 1) <= tolerance && Math.abs(uvs[2 * stride]) <= tolerance)) stride++;
  const rows = uvs.length / (2 * stride) - 1, cols = stride - 1;
  if (positions.length !== uvs.length || cols < 1 || !Number.isInteger(rows) || rows < 1) {
    throw new RangeError('Invalid regular render lattice on ' + drawable.id);
  }
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const i = 2 * (row * stride + col);
      if (!(Math.abs(uvs[i] - col / cols) <= tolerance && Math.abs(uvs[i + 1] - row / rows) <= tolerance)) {
        throw new RangeError('Unexpected UV at render vertex ' + i / 2 + ' on ' + drawable.id);
      }
    }
  }
  return { drawable, positions: positions.slice(), cols, rows };
}

function offset(grid, [u, v]) {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) throw new RangeError('Glue UV outside the render lattice');
  return 2 * (Math.round(v * grid.rows) * (grid.cols + 1) + Math.round(u * grid.cols));
}

function checkPositions(positions, id) {
  if (!positions.every(Number.isFinite)) throw new RangeError('Nonfinite evaluated positions on ' + id);
}

export function evaluateGlues(drawablesById, glues, { intensityByGlueId, includeHidden = false } = {}) {
  // Read the latest pair result in author order, including both ends of a self seam.
  // Publish only after all affected Float32 buffers pass the finite-coordinate check.
  const pending = new Map();
  function grid(drawable) {
    if (!pending.has(drawable)) pending.set(drawable, prepare(drawable));
    return pending.get(drawable);
  }
  for (const glue of glues) {
    const a = lookup(drawablesById, glue.meshA), b = lookup(drawablesById, glue.meshB);
    if (!a?.enabled || !a.visible || !b?.enabled || !b.visible) continue;
    const value = lookup(intensityByGlueId, glue.id) ?? glue.intensity;
    const intensity = Math.max(0, Math.min(1, value));
    if (intensity <= 0) continue;
    const ga = grid(a), gb = grid(b);
    for (const pair of glue.pairs) {
      const ia = offset(ga, pair.uvA), ib = offset(gb, pair.uvB);
      const weightA = intensity * pair.weightA, weightB = intensity * pair.weightB;
      for (let k = 0; k < 2; k++) {
        const delta = gb.positions[ib + k] - ga.positions[ia + k];
        ga.positions[ia + k] += delta * weightA;
        gb.positions[ib + k] -= delta * weightB;
      }
    }
  }
  const drawables = isMapLike(drawablesById) ? [...drawablesById.values()] : Object.values(drawablesById);
  for (const d of drawables) {
    const staged = pending.get(d);
    if (staged) checkPositions(staged.positions, d.id);
    else if (includeHidden || d.enabled) checkPositions(d.positions, d.id);
  }
  for (const { positions, drawable } of pending.values()) drawable.positions.set(positions);
}
