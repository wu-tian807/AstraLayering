// Extend the local UV lattice before projecting it through the parent.
// Outside the artwork, continue the nearest boundary displacement.
export function prepareGroupMask(b, a, anchorUVs, texture = b) {
  const cols = (anchorUVs?.indexOf(1) ?? 2) / 2;
  const rows = anchorUVs ? anchorUVs.length / (2 * (cols + 1)) - 1 : 1;
  function axis(k, count) {
    const coords = [b[k], b[k + 2]];
    if (anchorUVs) for (let i = 0; i <= count; i++) {
      const v = a[k] + i / count * (a[k + 2] - a[k]);
      if (v > b[k] && v < b[k + 2]) coords.push(v);
    }
    return coords.sort((u, v) => u - v).map(x => {
      const t = anchorUVs ? Math.max(0, Math.min(1, (x - a[k]) / (a[k + 2] - a[k]))) : 0;
      return { uv: (x - texture[k]) / (texture[k + 2] - texture[k]), t, offset: anchorUVs ? x - (a[k] + t * (a[k + 2] - a[k])) : x };
    });
  }
  const X = axis(0, cols), Y = axis(1, rows);
  const { uvs, indices } = buildRegularMeshTopology(X.length - 1, Y.length - 1);
  let i = 0;
  for (const y of Y) for (const x of X) {
    uvs[i++] = x.uv;
    uvs[i++] = y.uv;
  }
  return points => {
    const positions = new Float32Array(uvs.length);
    const sample = points && warpGrid(points, cols, rows, false).sample;
    let k = 0;
    for (const y of Y) for (const x of X) {
      const [px, py] = sample ? sample(x.t, y.t) : [0, 0];
      positions[k++] = px + x.offset;
      positions[k++] = py + y.offset;
    }
    return { positions, uvs, indices };
  };
}

export function groupMaskGeometry(b, a, mesh) {
  return prepareGroupMask(b, a, mesh?.uvs)(mesh?.positions);
}

function dimension(n) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Grid dimensions must be positive integers');
  return n;
}

export const MAX_GRID_VERTICES = 65536;

export function assertGridCapacity(cols, rows) {
  dimension(cols);
  dimension(rows);
  if (cols + 1 > Math.floor(MAX_GRID_VERTICES / (rows + 1)) || cols > Math.floor(0xffffffff / 6 / rows)) {
    throw new RangeError('Grid exceeds vertex or index capacity');
  }
}

function checkBbox([left, top, right, bottom]) {
  if (!(right > left && bottom > top && Number.isFinite(right - left) && Number.isFinite(bottom - top))) {
    throw new RangeError('Expected finite, increasing bbox edges');
  }
}

function vertices(points, cols, rows) {
  assertGridCapacity(cols, rows);
  const count = (cols + 1) * (rows + 1);
  if (points.length === count * 2) {
    return index => {
      const x = points[2 * index], y = points[2 * index + 1];
      if (typeof x !== 'number' || typeof y !== 'number') throw new RangeError('Expected interleaved numeric coordinates');
      return [x, y];
    };
  }
  if (points.length !== count) throw new RangeError('Grid length does not match its dimensions');
  return index => {
    const pair = points[index];
    if (!Array.isArray(pair) || pair.length !== 2) throw new RangeError('Expected a coordinate pair at vertex ' + index);
    return pair;
  };
}

function lattice(cols, rows, sample) {
  assertGridCapacity(cols, rows);
  const out = new Float32Array(2 * (cols + 1) * (rows + 1));
  let k = 0;
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const [x, y] = sample(col / cols, row / rows);
      out[k++] = x;
      out[k++] = y;
    }
  }
  return out;
}

export function buildRestLattice(bbox, cols, rows) {
  checkBbox(bbox);
  const [left, top, right, bottom] = bbox;
  return lattice(cols, rows, (u, v) => [left + u * (right - left), top + v * (bottom - top)]);
}

function basisFromCorners(vertex, cols, rows) {
  const a = vertex(0), b = vertex(cols);
  const c = vertex(rows * (cols + 1)), d = vertex((rows + 1) * (cols + 1) - 1);
  const center = [], dpdu = [], dpdv = [];
  for (let k = 0; k < 2; k++) {
    const diagonal = d[k] - a[k], cross = b[k] - c[k];
    center.push((a[k] + b[k] + c[k] + d[k]) / 4 - diagonal / 2);
    dpdu.push((diagonal + cross) / 2);
    dpdv.push((diagonal - cross) / 2);
  }
  return { center, dpdu, dpdv };
}

export function warpExtrapBasis(points, cols, rows) {
  return basisFromCorners(vertices(points, cols, rows), cols, rows);
}

function affine({ center, dpdu, dpdv }, u, v) {
  return [center[0] + dpdu[0] * u + dpdv[0] * v, center[1] + dpdu[1] * u + dpdv[1] * v];
}

function barycentric(a, b, c, wa, wb, wc) {
  return [wa * a[0] + wb * b[0] + wc * c[0], wa * a[1] + wb * b[1] + wc * c[1]];
}

function bilinear(a, b, c, d, u, v) {
  const wa = (1 - u) * (1 - v), wb = u * (1 - v), wc = (1 - u) * v, wd = u * v;
  return [wa * a[0] + wb * b[0] + wc * c[0] + wd * d[0], wa * a[1] + wb * b[1] + wc * c[1] + wd * d[1]];
}

function interpolate(at, left, right, top, bottom, u, v, quad) {
  const b = at(right, top), c = at(left, bottom);
  if (quad) return bilinear(at(left, top), b, c, at(right, bottom), u, v);
  if (u + v <= 1) return barycentric(at(left, top), b, c, 1 - u - v, u, v);
  return barycentric(at(right, bottom), c, b, u + v - 1, 1 - u, 1 - v);
}

// The virtual lattice extends each end of each axis by one two-unit cell.
// Its inner corners are actual boundary vertices; its outer corners use the basis.
function extrapAxis(t, n) {
  if (t <= 0) return [-2 * n, 0, (t + 2) / 2];
  if (t >= 1) return [n, 3 * n, (t - 1) / 2];
  const i = Math.min(n - 1, Math.floor(t * n));
  return [i, i + 1, t * n - i];
}

function warpGrid(points, cols, rows, quad) {
  const vertex = vertices(points, cols, rows);
  let cachedBasis;
  const basis = () => cachedBasis ??= basisFromCorners(vertex, cols, rows);
  function at(col, row) {
    if (col < 0 || col > cols || row < 0 || row > rows) return affine(basis(), col / cols, row / rows);
    return vertex(row * (cols + 1) + col);
  }
  function sample(u, v) {
    if (u >= 0 && u < 1 && v >= 0 && v < 1) {
      const x = u * cols, y = v * rows;
      const col = Math.floor(x), row = Math.floor(y);
      return interpolate(at, col, col + 1, row, row + 1, x - col, y - row, quad);
    }
    if (u <= -2 || u >= 3 || v <= -2 || v >= 3) return affine(basis(), u, v);
    const [left, right, fu] = extrapAxis(u, cols);
    const [top, bottom, fv] = extrapAxis(v, rows);
    return interpolate(at, left, right, top, bottom, fu, fv, false);
  }
  return { sample, at, basis };
}

export function warpPointUV(points, cols, rows, u, v, quad = true) {
  return warpGrid(points, cols, rows, quad).sample(u, v);
}
export { warpPointUV as sampleGridUV };

// Transform the child's controls once, then interpolate the result. A shape
// with zero weight still has the same cage as its non-neutral keys.
export function worldWarpGrid({ bbox, divisions: [cols, rows] }, terms, project) {
  const fields = terms.map(([f, w]) => [vertices(f.points, cols, rows), w]);
  const [left, top, right, bottom] = bbox;
  const points = new Float64Array(2 * (cols + 1) * (rows + 1));
  let i = 0;
  for (let row = 0; row <= rows; row++) for (let col = 0; col <= cols; col++) {
    const u = col / cols, v = row / rows;
    const x = left + (right - left) * u, y = top + (bottom - top) * v;
    let px = x, py = y;
    for (const [sample, weight] of fields) {
      const [tx, ty] = sample(i / 2);
      px += weight * (tx - x);
      py += weight * (ty - y);
    }
    if (project) [px, py] = project(px, py);
    points[i++] = px;
    points[i++] = py;
  }
  return { cols, rows, points };
}

function isFlatNumericGrid(points, cols, rows) {
  return points.length === 2 * (cols + 1) * (rows + 1) && typeof points[0] === 'number';
}

function computeCornerBasis(points, cols, rows) {
  const stride = cols + 1;
  const iA = 0;
  const iB = cols * 2;
  const iC = rows * stride * 2;
  const iD = (rows * stride + cols) * 2;
  const ax = points[iA], ay = points[iA + 1];
  const bx = points[iB], by = points[iB + 1];
  const ccx = points[iC], ccy = points[iC + 1];
  const dx = points[iD], dy = points[iD + 1];
  const diagX = dx - ax, crossX = bx - ccx;
  const diagY = dy - ay, crossY = by - ccy;
  return [
    (ax + bx + ccx + dx) / 4 - diagX / 2,
    (ay + by + ccy + dy) / 4 - diagY / 2,
    (diagX + crossX) / 2,
    (diagY + crossY) / 2,
    (diagX - crossX) / 2,
    (diagY - crossY) / 2,
  ];
}

function sampleExtrapPoint(points, cols, rows, stride, u, v, basis) {
  const cx = basis[0], cy = basis[1], dpduX = basis[2], dpduY = basis[3], dpdvX = basis[4], dpdvY = basis[5];
  if (u <= -2 || u >= 3 || v <= -2 || v >= 3) {
    return [cx + dpduX * u + dpdvX * v, cy + dpduY * u + dpdvY * v];
  }
  const atX = (c, r) => (c < 0 || c > cols || r < 0 || r > rows)
    ? (cx + dpduX * (c / cols) + dpdvX * (r / rows))
    : points[(r * stride + c) * 2];
  const atY = (c, r) => (c < 0 || c > cols || r < 0 || r > rows)
    ? (cy + dpduY * (c / cols) + dpdvY * (r / rows))
    : points[(r * stride + c) * 2 + 1];
  let left, right, fu;
  if (u <= 0) { left = -2 * cols; right = 0; fu = (u + 2) / 2; }
  else if (u >= 1) { left = cols; right = 3 * cols; fu = (u - 1) / 2; }
  else { left = Math.min(cols - 1, Math.floor(u * cols)); right = left + 1; fu = u * cols - left; }
  let top, bottom, fv;
  if (v <= 0) { top = -2 * rows; bottom = 0; fv = (v + 2) / 2; }
  else if (v >= 1) { top = rows; bottom = 3 * rows; fv = (v - 1) / 2; }
  else { top = Math.min(rows - 1, Math.floor(v * rows)); bottom = top + 1; fv = v * rows - top; }
  const bx = atX(right, top), by = atY(right, top);
  const ccx = atX(left, bottom), ccy = atY(left, bottom);
  if (fu + fv <= 1) {
    const wa = 1 - fu - fv;
    return [wa * atX(left, top) + fu * bx + fv * ccx, wa * atY(left, top) + fu * by + fv * ccy];
  }
  const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
  return [wa * atX(right, bottom) + wb * ccx + wc * bx, wa * atY(right, bottom) + wb * ccy + wc * by];
}

// Separate literal functions give V8 distinct SharedFunctionInfos so TypedArray
// element-kind feedback stays strictly monomorphic at every hot call site.
function warpLoopOut(points, cols, rows, uvs, quad, out, len) {
  const stride = cols + 1;
  const stride2 = stride * 2;
  let basis = null;
  for (let i = 0; i < len; i += 2) {
    const u = uvs[i], v = uvs[i + 1];
    let px, py;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const x = u * cols, y = v * rows;
      const col = x >= cols ? cols - 1 : (x | 0);
      const row = y >= rows ? rows - 1 : (y | 0);
      const fu = x - col, fv = y - row;
      const i00 = row * stride2 + (col << 1);
      const i10 = i00 + 2;
      const i01 = i00 + stride2;
      const i11 = i01 + 2;
      if (quad) {
        const ofu = 1 - fu, ofv = 1 - fv;
        const wa = ofu * ofv, wb = fu * ofv, wc = ofu * fv, wd = fu * fv;
        px = wa * points[i00] + wb * points[i10] + wc * points[i01] + wd * points[i11];
        py = wa * points[i00 + 1] + wb * points[i10 + 1] + wc * points[i01 + 1] + wd * points[i11 + 1];
      } else if (fu + fv <= 1) {
        const wa = 1 - fu - fv;
        px = wa * points[i00] + fu * points[i10] + fv * points[i01];
        py = wa * points[i00 + 1] + fu * points[i10 + 1] + fv * points[i01 + 1];
      } else {
        const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
        px = wa * points[i11] + wb * points[i01] + wc * points[i10];
        py = wa * points[i11 + 1] + wb * points[i01 + 1] + wc * points[i10 + 1];
      }
    } else {
      basis ??= computeCornerBasis(points, cols, rows);
      const p = sampleExtrapPoint(points, cols, rows, stride, u, v, basis);
      px = p[0]; py = p[1];
    }
    out[i] = px;
    out[i + 1] = py;
  }
}

export function warpPoints(points, cols, rows, uvs, quad = true) {
  if (uvs.length % 2) throw new RangeError('Expected interleaved UV pairs');
  const out = new Float32Array(uvs.length);
  if (isFlatNumericGrid(points, cols, rows)) {
    assertGridCapacity(cols, rows);
    if (!ArrayBuffer.isView(points)) {
      for (let k = 0; k < points.length; k++) {
        if (typeof points[k] !== 'number') throw new RangeError('Expected interleaved numeric coordinates');
      }
    }
    warpLoopOut(points, cols, rows, uvs, quad, out, uvs.length);
    return out;
  }
  const { sample } = warpGrid(points, cols, rows, quad);
  for (let i = 0; i < out.length; i += 2) out.set(sample(uvs[i], uvs[i + 1]), i);
  return out;
}

/**
 * Evaluates a pre-blended linear combination of same-density control grids
 * `sumP = sum(w_k * P_k)` and adds `Warp(sumP, uvs) - sumW * base` into `accum`.
 */
export function accumulateBlendedWarp(sumP, cols, rows, uvs, quad, sumW, base, accum, len = uvs.length) {
  const stride = cols + 1;
  const stride2 = stride * 2;
  let basis = null;
  for (let i = 0; i < len; i += 2) {
    const u = uvs[i], v = uvs[i + 1];
    let px, py;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const x = u * cols, y = v * rows;
      const col = x >= cols ? cols - 1 : (x | 0);
      const row = y >= rows ? rows - 1 : (y | 0);
      const fu = x - col, fv = y - row;
      const i00 = row * stride2 + (col << 1);
      const i10 = i00 + 2;
      const i01 = i00 + stride2;
      const i11 = i01 + 2;
      if (quad) {
        const ofu = 1 - fu, ofv = 1 - fv;
        const wa = ofu * ofv, wb = fu * ofv, wc = ofu * fv, wd = fu * fv;
        px = wa * sumP[i00] + wb * sumP[i10] + wc * sumP[i01] + wd * sumP[i11];
        py = wa * sumP[i00 + 1] + wb * sumP[i10 + 1] + wc * sumP[i01 + 1] + wd * sumP[i11 + 1];
      } else if (fu + fv <= 1) {
        const wa = 1 - fu - fv;
        px = wa * sumP[i00] + fu * sumP[i10] + fv * sumP[i01];
        py = wa * sumP[i00 + 1] + fu * sumP[i10 + 1] + fv * sumP[i01 + 1];
      } else {
        const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
        px = wa * sumP[i11] + wb * sumP[i01] + wc * sumP[i10];
        py = wa * sumP[i11 + 1] + wb * sumP[i01 + 1] + wc * sumP[i10 + 1];
      }
    } else {
      basis ??= computeCornerBasis(sumP, cols, rows);
      const p = sampleExtrapPoint(sumP, cols, rows, stride, u, v, basis);
      px = p[0]; py = p[1];
    }
    accum[i] += px - sumW * base[i];
    accum[i + 1] += py - sumW * base[i + 1];
  }
}

/** Evaluates a single raw Float32Array control grid and adds `weight * (Warp(pts, uvs) - base)` into `accum`. */
export function accumulateTermWarp(pts, cols, rows, uvs, quad, weight, base, accum, len = uvs.length) {
  const stride = cols + 1;
  const stride2 = stride * 2;
  let basis = null;
  for (let i = 0; i < len; i += 2) {
    const u = uvs[i], v = uvs[i + 1];
    let px, py;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const x = u * cols, y = v * rows;
      const col = x >= cols ? cols - 1 : (x | 0);
      const row = y >= rows ? rows - 1 : (y | 0);
      const fu = x - col, fv = y - row;
      const i00 = row * stride2 + (col << 1);
      const i10 = i00 + 2;
      const i01 = i00 + stride2;
      const i11 = i01 + 2;
      if (quad) {
        const ofu = 1 - fu, ofv = 1 - fv;
        const wa = ofu * ofv, wb = fu * ofv, wc = ofu * fv, wd = fu * fv;
        px = wa * pts[i00] + wb * pts[i10] + wc * pts[i01] + wd * pts[i11];
        py = wa * pts[i00 + 1] + wb * pts[i10 + 1] + wc * pts[i01 + 1] + wd * pts[i11 + 1];
      } else if (fu + fv <= 1) {
        const wa = 1 - fu - fv;
        px = wa * pts[i00] + fu * pts[i10] + fv * pts[i01];
        py = wa * pts[i00 + 1] + fu * pts[i10 + 1] + fv * pts[i01 + 1];
      } else {
        const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
        px = wa * pts[i11] + wb * pts[i01] + wc * pts[i10];
        py = wa * pts[i11 + 1] + wb * pts[i01 + 1] + wc * pts[i10 + 1];
      }
    } else {
      basis ??= computeCornerBasis(pts, cols, rows);
      const p = sampleExtrapPoint(pts, cols, rows, stride, u, v, basis);
      px = p[0]; py = p[1];
    }
    accum[i] += weight * (px - base[i]);
    accum[i + 1] += weight * (py - base[i + 1]);
  }
}

/** Fused bbox UV + pre-blended warp accumulation directly from `base` into `accum`. */
export function accumulateBlendedWarpBbox(sumP, cols, rows, left, top, invW, invH, quad, sumW, base, accum, len) {
  const stride = cols + 1;
  const stride2 = stride * 2;
  let basis = null;
  for (let i = 0; i < len; i += 2) {
    const bx = base[i], by = base[i + 1];
    const u = (bx - left) * invW, v = (by - top) * invH;
    let px, py;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const x = u * cols, y = v * rows;
      const col = x >= cols ? cols - 1 : (x | 0);
      const row = y >= rows ? rows - 1 : (y | 0);
      const fu = x - col, fv = y - row;
      const i00 = row * stride2 + (col << 1);
      const i10 = i00 + 2;
      const i01 = i00 + stride2;
      const i11 = i01 + 2;
      if (quad) {
        const ofu = 1 - fu, ofv = 1 - fv;
        const wa = ofu * ofv, wb = fu * ofv, wc = ofu * fv, wd = fu * fv;
        px = wa * sumP[i00] + wb * sumP[i10] + wc * sumP[i01] + wd * sumP[i11];
        py = wa * sumP[i00 + 1] + wb * sumP[i10 + 1] + wc * sumP[i01 + 1] + wd * sumP[i11 + 1];
      } else if (fu + fv <= 1) {
        const wa = 1 - fu - fv;
        px = wa * sumP[i00] + fu * sumP[i10] + fv * sumP[i01];
        py = wa * sumP[i00 + 1] + fu * sumP[i10 + 1] + fv * sumP[i01 + 1];
      } else {
        const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
        px = wa * sumP[i11] + wb * sumP[i01] + wc * sumP[i10];
        py = wa * sumP[i11 + 1] + wb * sumP[i01 + 1] + wc * sumP[i10 + 1];
      }
    } else {
      basis ??= computeCornerBasis(sumP, cols, rows);
      const p = sampleExtrapPoint(sumP, cols, rows, stride, u, v, basis);
      px = p[0]; py = p[1];
    }
    accum[i] += px - sumW * bx;
    accum[i + 1] += py - sumW * by;
  }
}

/** Fused bbox UV + single-term warp accumulation directly from `base` into `accum`. */
export function accumulateTermWarpBbox(pts, cols, rows, left, top, invW, invH, quad, weight, base, accum, len) {
  const stride = cols + 1;
  const stride2 = stride * 2;
  let basis = null;
  for (let i = 0; i < len; i += 2) {
    const bx = base[i], by = base[i + 1];
    const u = (bx - left) * invW, v = (by - top) * invH;
    let px, py;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
      const x = u * cols, y = v * rows;
      const col = x >= cols ? cols - 1 : (x | 0);
      const row = y >= rows ? rows - 1 : (y | 0);
      const fu = x - col, fv = y - row;
      const i00 = row * stride2 + (col << 1);
      const i10 = i00 + 2;
      const i01 = i00 + stride2;
      const i11 = i01 + 2;
      if (quad) {
        const ofu = 1 - fu, ofv = 1 - fv;
        const wa = ofu * ofv, wb = fu * ofv, wc = ofu * fv, wd = fu * fv;
        px = wa * pts[i00] + wb * pts[i10] + wc * pts[i01] + wd * pts[i11];
        py = wa * pts[i00 + 1] + wb * pts[i10 + 1] + wc * pts[i01 + 1] + wd * pts[i11 + 1];
      } else if (fu + fv <= 1) {
        const wa = 1 - fu - fv;
        px = wa * pts[i00] + fu * pts[i10] + fv * pts[i01];
        py = wa * pts[i00 + 1] + fu * pts[i10 + 1] + fv * pts[i01 + 1];
      } else {
        const wa = fu + fv - 1, wb = 1 - fu, wc = 1 - fv;
        px = wa * pts[i11] + wb * pts[i01] + wc * pts[i10];
        py = wa * pts[i11 + 1] + wb * pts[i01 + 1] + wc * pts[i10 + 1];
      }
    } else {
      basis ??= computeCornerBasis(pts, cols, rows);
      const p = sampleExtrapPoint(pts, cols, rows, stride, u, v, basis);
      px = p[0]; py = p[1];
    }
    accum[i] += weight * (px - bx);
    accum[i + 1] += weight * (py - by);
  }
}

export function evaluateWarpPoint(bbox, points, cols, rows, px, py, quad = true) {
  checkBbox(bbox);
  const [left, top, right, bottom] = bbox;
  return warpPointUV(points, cols, rows, (px - left) / (right - left), (py - top) / (bottom - top), quad);
}

function isAffineGrid(from, cols, rows) {
  const b = from.basis();
  const [x0, y0] = from.at(0, 0), [x1, y1] = from.at(cols, rows);
  const scale = Math.max(1, Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1));
  const eps = 1e-10 * scale;
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const [px, py] = from.at(col, row);
      const [ax, ay] = affine(b, col / cols, row / rows);
      if (!(Math.abs(px - ax) <= eps && Math.abs(py - ay) <= eps)) return false;
    }
  }
  return true;
}

function isBilinearGrid(from, cols, rows) {
  const a = from.at(0, 0), b = from.at(cols, 0), c = from.at(0, rows), d = from.at(cols, rows);
  const scale = Math.max(1, ...a.map(Math.abs), ...b.map(Math.abs), ...c.map(Math.abs), ...d.map(Math.abs));
  const eps = 1e-10 * scale;
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const [px, py] = from.at(col, row);
      const [bx, by] = bilinear(a, b, c, d, col / cols, row / rows);
      if (!(Math.abs(px - bx) <= eps && Math.abs(py - by) <= eps)) return false;
    }
  }
  return true;
}

function allCellsAffine(from, cols, rows) {
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const a = from.at(col, row), b = from.at(col + 1, row);
      const c = from.at(col, row + 1), d = from.at(col + 1, row + 1);
      const scale = Math.max(1, ...a.map(Math.abs), ...b.map(Math.abs), ...c.map(Math.abs), ...d.map(Math.abs));
      const eps = 1e-10 * scale;
      if (!(Math.abs((a[0] + d[0]) - (b[0] + c[0])) <= eps && Math.abs((a[1] + d[1]) - (b[1] + c[1])) <= eps)) {
        return false;
      }
    }
  }
  return true;
}

export function resampleGrid(points, fromCols, fromRows, toCols, toRows, optionsOrQuad = true) {
  const { quad = true, exact = false } = typeof optionsOrQuad === 'boolean' ? { quad: optionsOrQuad } : optionsOrQuad;
  const from = warpGrid(points, fromCols, fromRows, quad);
  if (exact && !(toCols === fromCols && toRows === fromRows)) {
    const divisible = toCols % fromCols === 0 && toRows % fromRows === 0;
    const exactInterior = quad
      ? divisible || isBilinearGrid(from, fromCols, fromRows)
      : (divisible && ((toCols / fromCols) === (toRows / fromRows) || allCellsAffine(from, fromCols, fromRows)))
        || isAffineGrid(from, fromCols, fromRows);
    if (!exactInterior) {
      throw new RangeError(`Exact resampling from ${fromCols}x${fromRows} to ${toCols}x${toRows} (${quad ? 'quad' : 'triangle'}) is not lossless on [0,1]^2`);
    }
  }
  return lattice(toCols, toRows, from.sample);
}

function minus(a, b) {
  return [a[0] - b[0], a[1] - b[1]];
}
function cross(a, b) {
  return a[0] * b[1] - a[1] * b[0];
}
function solve2x2(du, dv, offset) {
  const det = cross(du, dv);
  if (det !== 0 && Number.isFinite(det)) return [cross(offset, dv) / det, cross(du, offset) / det];
}

const edgeEpsilon = 32 * Number.EPSILON;
function solveTriangle(a, b, c, world, accept) {
  const uv = solve2x2(minus(b, a), minus(c, a), minus(world, a));
  if (uv && uv[0] >= -edgeEpsilon && uv[1] >= -edgeEpsilon && uv[0] + uv[1] <= 1 + edgeEpsilon) accept(...uv);
}

function solveQuad(a, b, c, d, world, tolerance, maxIterations, accept) {
  for (let k = 0; k < 2; k++) {
    if (world[k] < Math.min(a[k], b[k], c[k], d[k]) - tolerance ||
        world[k] > Math.max(a[k], b[k], c[k], d[k]) + tolerance) return;
  }
  // P(u,v) = a + B*u + C*v + D*u*v = world  =>  E + B*u + C*v + D*u*v = 0.
  const B = minus(b, a), C = minus(c, a), D = minus(minus(d, c), B), E = minus(a, world);
  const det00 = cross(B, C), slopeU = cross(B, D), slopeV = cross(D, C);
  const bLen = Math.hypot(...B), cLen = Math.hypot(...C), dLen = Math.hypot(...D);
  const detScale = Math.max(bLen * cLen + dLen * (bLen + cLen), Math.abs(det00), Math.abs(slopeU), Math.abs(slopeV));
  if (!(detScale > 0)) return;
  const worldScale = Math.max(1, Math.abs(world[0]), Math.abs(world[1]));
  const worldTol = Math.max(tolerance, 64 * Number.EPSILON * worldScale);

  function verifyAndAccept(u, v) {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    // One optional polish step for floating-point accuracy on strongly sheared cells.
    if (maxIterations > 1) {
      const du = [B[0] + D[0] * v, B[1] + D[1] * v];
      const dv = [C[0] + D[0] * u, C[1] + D[1] * u];
      const step = solve2x2(du, dv, minus(bilinear(a, b, c, d, u, v), world));
      if (step && Number.isFinite(step[0]) && Number.isFinite(step[1])) {
        const nu = u - step[0], nv = v - step[1];
        const prevErr = Math.hypot(...minus(bilinear(a, b, c, d, u, v), world));
        const nextErr = Math.hypot(...minus(bilinear(a, b, c, d, nu, nv), world));
        if (nextErr <= prevErr) { u = nu; v = nv; }
      }
    }
    const det = det00 + u * slopeU + v * slopeV;
    if (!(Math.abs(det) > 1e-10 * detScale)) return;
    if (Math.hypot(...minus(bilinear(a, b, c, d, u, v), world)) <= worldTol) accept(u, v);
  }

  function solveScalarQuadratic(qa, qb, qc) {
    if (Math.abs(qa) <= 1e-14 * detScale) {
      return Math.abs(qb) > 0 ? [-qc / qb] : [];
    }
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) return [];
    const s = Math.sqrt(disc);
    const q = -0.5 * (qb + (qb >= 0 ? s : -s));
    return q === 0 ? [0] : [q / qa, qc / q];
  }

  // Eliminate u: cross(B + D*v, E + C*v) = 0  =>  cross(D,C)*v^2 + (cross(B,C)+cross(D,E))*v + cross(B,E) = 0.
  const av = cross(D, C), bv = det00 + cross(D, E), cv = cross(B, E);
  const vs = solveScalarQuadratic(av, bv, cv);
  if (vs.length) {
    for (const v of vs) {
      const du = [B[0] + D[0] * v, B[1] + D[1] * v];
      const rhs = [-(E[0] + C[0] * v), -(E[1] + C[1] * v)];
      const u = Math.abs(du[0]) >= Math.abs(du[1]) ? rhs[0] / du[0] : rhs[1] / du[1];
      verifyAndAccept(u, v);
    }
    return;
  }
  // Symmetric elimination of v when the v-quadratic is identically degenerate.
  const au = cross(D, B), bu = cross(C, B) + cross(D, E), cu = cross(C, E);
  for (const u of solveScalarQuadratic(au, bu, cu)) {
    const dv = [C[0] + D[0] * u, C[1] + D[1] * u];
    const rhs = [-(E[0] + B[0] * u), -(E[1] + B[1] * u)];
    const v = Math.abs(dv[0]) >= Math.abs(dv[1]) ? rhs[0] / dv[0] : rhs[1] / dv[1];
    verifyAndAccept(u, v);
  }
}

export function inverseWarpPoint(bbox, points, cols, rows, worldX, worldY, options = {}) {
  checkBbox(bbox);
  const { quad = true, tolerance = 1e-8, maxIterations = 50, initialUV, domain = 'preferInterior' } = options;
  if (!Number.isFinite(tolerance) || tolerance <= 0 || !Number.isSafeInteger(maxIterations) || maxIterations < 1) {
    throw new RangeError('Expected positive inverse tolerance and iteration limit');
  }
  if (!['interior', 'preferInterior', 'any'].includes(domain) ||
      (initialUV !== undefined && !(initialUV?.length === 2 && Number.isFinite(initialUV[0]) && Number.isFinite(initialUV[1])))) {
    throw new RangeError('Invalid inverse search domain or initial UV');
  }
  const [left, top, right, bottom] = bbox, world = [worldX, worldY];
  const grid = warpGrid(points, cols, rows, quad);
  const worldScale = Math.max(1, Math.abs(worldX), Math.abs(worldY));
  const worldTolerance = Math.max(tolerance, 64 * Number.EPSILON * worldScale);
  const seamTolerance = 1e-11;
  const tieTolerance = 128 * Number.EPSILON;
  const roots = [];
  function consider(u, v) {
    const [x, y] = grid.sample(u, v);
    if (!(Math.hypot(x - worldX, y - worldY) <= worldTolerance)) return;
    if (roots.some(([ru, rv]) => Math.hypot(u - ru, v - rv) <= seamTolerance * Math.max(1, Math.abs(u), Math.abs(v)))) return;
    roots.push([u, v]);
  }
  function selectRoot() {
    if (!roots.length) return;
    if (!initialUV) {
      if (roots.length > 1) throw new RangeError('Ambiguous inverse warp; supply initialUV to select a root');
      return roots[0];
    }
    const ranked = roots
      .map(candidate => ({ candidate, distance: Math.hypot(candidate[0] - initialUV[0], candidate[1] - initialUV[1]) }))
      .sort((a, b) => a.distance - b.distance);
    if (ranked.length > 1 && ranked[1].distance - ranked[0].distance <= tieTolerance * Math.max(1, ranked[1].distance)) {
      throw new RangeError('Ambiguous inverse warp; multiple roots are equidistant from initialUV');
    }
    return ranked[0].candidate;
  }
  function searchCell(x0, x1, y0, y1, bilinearCell) {
    const a = grid.at(x0, y0), b = grid.at(x1, y0), c = grid.at(x0, y1), d = grid.at(x1, y1);
    function accept(s, t) {
      if (!(s >= -edgeEpsilon && s <= 1 + edgeEpsilon && t >= -edgeEpsilon && t <= 1 + edgeEpsilon)) return;
      const u = (x0 + Math.max(0, Math.min(1, s)) * (x1 - x0)) / cols;
      const v = (y0 + Math.max(0, Math.min(1, t)) * (y1 - y0)) / rows;
      consider(u, v);
    }
    if (bilinearCell) {
      solveQuad(a, b, c, d, world, tolerance, maxIterations, accept);
    } else {
      solveTriangle(a, b, c, world, accept);
      solveTriangle(d, c, b, world, (s, t) => accept(1 - s, 1 - t));
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) searchCell(col, col + 1, row, row + 1, quad);
  }
  if (domain === 'any' || (domain === 'preferInterior' && !roots.length)) {
    // Search the two-unit perimeter cells, including the four corner cells.
    for (let col = -1; col <= cols; col++) {
      const x0 = col < 0 ? -2 * cols : col, x1 = col === cols ? 3 * cols : col + 1;
      searchCell(x0, x1, -2 * rows, 0, false);
      searchCell(x0, x1, rows, 3 * rows, false);
    }
    for (let row = 0; row < rows; row++) {
      searchCell(-2 * cols, 0, row, row + 1, false);
      searchCell(cols, 3 * cols, row, row + 1, false);
    }
    const { center, dpdu, dpdv } = grid.basis();
    const far = solve2x2(dpdu, dpdv, minus(world, center));
    if (far && (far[0] <= -2 || far[0] >= 3 || far[1] <= -2 || far[1] >= 3)) consider(...far);
  }
  const root = selectRoot();
  if (!root) throw new RangeError('No nonsingular inverse warp root in the search domain');
  return [left + root[0] * (right - left), top + root[1] * (bottom - top)];
}

function coordinateBuffer(points, cols, rows) {
  if (points.length === (cols + 1) * (rows + 1) * 2) return points;
  const at = vertices(points, cols, rows);
  return Float64Array.from({ length: points.length * 2 }, (_, i) => at(i >> 1)[i % 2]);
}

function orientedArea(p, i, j, k) {
  return (p[j] - p[i]) * (p[k + 1] - p[i + 1]) - (p[j + 1] - p[i + 1]) * (p[k] - p[i]);
}

export function gridMinJacobian(restPoints, posedPoints, cols, rows, quad = true) {
  return gridJacobianMinimum(restPoints, posedPoints, cols, rows, quad).value;
}

export function gridJacobianMinimum(restPoints, posedPoints, cols, rows, quad = true, mirrored = false) {
  assertGridCapacity(cols, rows);
  // Omit rest coordinates for a unit lattice when only the orientation matters.
  const rest = restPoints && coordinateBuffer(restPoints, cols, rows);
  const pose = coordinateBuffer(posedPoints, cols, rows);
  const stride = 2 * (cols + 1), sign = mirrored ? -1 : 1;
  let min = Infinity, minRow = 0, minCol = 0;
  // For a bilinear cell the Jacobian is affine in UV. Inspect its four
  // corners (two triangles for a triangular grid), accounting for reflection.
  const ratio = (value, a, b, c) => {
    const area = orientedArea(rest, a, b, c);
    const relative = value / area;
    return area > 0 && Number.isFinite(relative) ? relative : -Infinity;
  };
  for (let row = 0; row < rows; row++) {
    for (let col = 0, a = row * stride; col < cols; col++, a += 2) {
      const b = a + 2, c = a + stride, d = c + 2;
      // Share the U and V edges between the four corner determinants.
      const ux = pose[b] - pose[a], uy = pose[b + 1] - pose[a + 1];
      const vx = pose[c] - pose[a], vy = pose[c + 1] - pose[a + 1];
      const sx = pose[d] - pose[c], sy = pose[d + 1] - pose[c + 1];
      const tx = pose[d] - pose[b], ty = pose[d + 1] - pose[b + 1];
      const tl = sign * (ux * vy - uy * vx), br = sign * (sx * ty - sy * tx);
      let value = rest ? Math.min(ratio(tl, a, b, c), ratio(br, d, c, b)) : Math.min(tl, br);
      if (quad) {
        const tr = sign * (ux * ty - uy * tx), bl = sign * (sx * vy - sy * vx);
        value = rest ? Math.min(value, ratio(tr, b, d, a), ratio(bl, c, a, d)) : Math.min(value, tr, bl);
      }
      if (!Number.isFinite(value)) return { value: -Infinity, row, col };
      if (value < min) { min = value; minRow = row; minCol = col; }
    }
  }
  return { value: min, row: minRow, col: minCol };
}

export function checkGridSafety(restPoints, posedPoints, cols, rows, minJacobian, quad = true) {
  if (minJacobian !== undefined && (!Number.isFinite(minJacobian) || minJacobian <= 0)) throw new RangeError('Expected a positive, finite Jacobian threshold');
  const min = gridMinJacobian(restPoints, posedPoints, cols, rows, quad);
  return min > 0 && Number.isFinite(min) && (minJacobian === undefined || min >= minJacobian);
}

export function resolveRenderDensity(formsList, defaultCols = 2, defaultRows = 2) {
  let cols = 0, rows = 0;
  for (const form of formsList) {
    if (form.cols !== undefined) cols = Math.max(cols, dimension(form.cols));
    if (form.rows !== undefined) rows = Math.max(rows, dimension(form.rows));
  }
  cols ||= defaultCols;
  rows ||= defaultRows;
  assertGridCapacity(cols, rows);
  return { cols, rows };
}

export function buildRegularMeshTopology(cols, rows) {
  const uvs = buildRestLattice([0, 0, 1, 1], cols, rows);
  const indices = new Uint32Array(6 * cols * rows);
  let i = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const a = row * (cols + 1) + col, b = a + 1, c = a + cols + 1, d = c + 1;
      indices.set([a, c, b, b, c, d], i);
      i += 6;
    }
  }
  return { uvs, indices };
}
