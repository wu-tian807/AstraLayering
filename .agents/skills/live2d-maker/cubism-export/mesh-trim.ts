import type { Point } from '../shared/nine-axis-model.js';

export type Bounds = [number, number, number, number];
export type Triangle = [number, number, number];
export type MeshGeometry = { samples: Float32Array; uvs: Point[]; triangles: Triangle[] };

// Intersect an alpha pixel square (expanded by the sampling margin) with the
// triangle. The bounding-box scan supplies the two axis-aligned SAT tests.
function triangleHasPaint(points: Float32Array, indices: Triangle, pixels: Uint8Array, bounds: Bounds, padding: number) {
  const [x, y, width, height] = bounds;
  const vertices = indices.map(index => [points[index * 2] - x, points[index * 2 + 1] - y] as Point);
  const edgeTests = vertices.map(([ax, ay], index) => {
    const [bx, by] = vertices[(index + 1) % 3], [cx, cy] = vertices[(index + 2) % 3];
    let nx = -(by - ay), ny = bx - ax;
    if ((cx - ax) * nx + (cy - ay) * ny < 0) { nx = -nx; ny = -ny; }
    return { nx, ny, threshold: ax * nx + ay * ny - (Math.abs(nx) + Math.abs(ny)) * (padding + 0.5) };
  });
  const x0 = Math.max(0, Math.floor(Math.min(...vertices.map(p => p[0])) - padding));
  const x1 = Math.min(width, Math.ceil(Math.max(...vertices.map(p => p[0])) + padding));
  const y0 = Math.max(0, Math.floor(Math.min(...vertices.map(p => p[1])) - padding));
  const y1 = Math.min(height, Math.ceil(Math.max(...vertices.map(p => p[1])) + padding));
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      if (!pixels[(py * width + px) * 4 + 3]) continue;
      if (edgeTests.every(({ nx, ny, threshold }) => (px + 0.5) * nx + (py + 0.5) * ny >= threshold)) return true;
    }
  }
  return false;
}

export function clipPolygonToRect<T>(
  poly: T[],
  rect: Bounds,
  getPoint: (item: T) => Point,
  lerp: (a: T, b: T, t: number, axis: 0 | 1, bound: number) => T,
  dedupEps: number,
): T[] {
  const [x, y, width, height] = rect;
  const planes: { axis: 0 | 1; sign: 1 | -1; bound: number }[] = [
    { axis: 0, sign: 1, bound: x },
    { axis: 0, sign: -1, bound: x + width },
    { axis: 1, sign: 1, bound: y },
    { axis: 1, sign: -1, bound: y + height },
  ];
  let current = poly;
  for (const plane of planes) {
    if (current.length < 3) return [];
    const next: T[] = [];
    const inside = (item: T) => {
      const value = getPoint(item)[plane.axis];
      return plane.sign > 0 ? value >= plane.bound : value <= plane.bound;
    };
    for (let i = 0; i < current.length; i++) {
      const curr = current[i];
      const prev = current[(i + current.length - 1) % current.length];
      const currIn = inside(curr);
      const prevIn = inside(prev);
      if (currIn !== prevIn) {
        const pa = getPoint(prev), pb = getPoint(curr);
        const [a, b, va, vb] = pa[0] < pb[0] || (pa[0] === pb[0] && pa[1] <= pb[1])
          ? [prev, curr, pa[plane.axis], pb[plane.axis]]
          : [curr, prev, pb[plane.axis], pa[plane.axis]];
        const denom = vb - va;
        const t = Math.abs(denom) < 1e-12 ? 0 : (plane.bound - va) / denom;
        next.push(lerp(a, b, t, plane.axis, plane.bound));
      }
      if (currIn) next.push(curr);
    }
    current = next;
  }
  const deduped: T[] = [];
  for (const item of current) {
    const last = deduped.at(-1);
    if (!last || Math.hypot(getPoint(item)[0] - getPoint(last)[0], getPoint(item)[1] - getPoint(last)[1]) > dedupEps) {
      deduped.push(item);
    }
  }
  if (deduped.length > 1) {
    const first = getPoint(deduped[0]), last = getPoint(deduped.at(-1)!);
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= dedupEps) deduped.pop();
  }
  return deduped.length >= 3 ? deduped : [];
}

export function trimMesh(points: Float32Array, indices: Uint32Array, bounds: Bounds, rgba?: Uint8Array): MeshGeometry {
  const [x, y, width, height] = bounds, xMax = x + width, yMax = y + height;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const remap = new Map<string, number>(), coordinates: number[] = [], uvs: Point[] = [], triangles: Triangle[] = [];
  const addVertex = (px: number, py: number) => {
    const key = `${Math.round(px * 1e4)},${Math.round(py * 1e4)}`;
    const existing = remap.get(key);
    if (existing !== undefined) return existing;
    const next = uvs.length;
    coordinates.push(px, py);
    uvs.push([clamp((px - x) / width), clamp(1 - (py - y) / height)]);
    remap.set(key, next);
    return next;
  };
  const lerpPoint = (a: Point, b: Point, t: number, axis: 0 | 1, bound: number): Point => {
    const other = axis === 0 ? 1 : 0;
    const out: Point = [0, 0];
    out[axis] = bound;
    out[other] = a[other] + t * (b[other] - a[other]);
    return out;
  };
  for (let i = 0; i < indices.length; i += 3) {
    const face: Triangle = [indices[i], indices[i + 1], indices[i + 2]];
    if (rgba && !triangleHasPaint(points, face, rgba, bounds, 3)) continue;
    const tri = face.map(idx => [points[idx * 2], points[idx * 2 + 1]] as Point);
    const poly = tri.every(([px, py]) => px >= x && px <= xMax && py >= y && py <= yMax)
      ? tri
      : clipPolygonToRect(tri, bounds, p => p, lerpPoint, 1e-5);
    for (let k = 1; k + 1 < poly.length; k++) {
      const [a, b, c] = [poly[0], poly[k], poly[k + 1]];
      if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) <= 1e-6) continue;
      triangles.push([addVertex(a[0], a[1]), addVertex(b[0], b[1]), addVertex(c[0], c[1])]);
    }
  }
  return { samples: Float32Array.from(coordinates), uvs, triangles };
}
