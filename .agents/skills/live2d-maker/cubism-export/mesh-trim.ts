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

type ClipPlane = { axis: 0 | 1; sign: 1 | -1; bound: number };

function intersectEdge(p1: Point, p2: Point, plane: ClipPlane): Point {
  const [a, b] = p1[0] < p2[0] || (p1[0] === p2[0] && p1[1] <= p2[1]) ? [p1, p2] : [p2, p1];
  const axis = plane.axis, other = axis === 0 ? 1 : 0;
  const denom = b[axis] - a[axis];
  const t = Math.abs(denom) < 1e-12 ? 0 : (plane.bound - a[axis]) / denom;
  const out: Point = [0, 0];
  out[axis] = plane.bound;
  out[other] = a[other] + t * (b[other] - a[other]);
  return out;
}

function clipTriangleToBounds(tri: Point[], bounds: Bounds): Point[] {
  const [x, y, width, height] = bounds, xMax = x + width, yMax = y + height;
  if (tri.every(([px, py]) => px >= x && px <= xMax && py >= y && py <= yMax)) return tri;
  const planes: ClipPlane[] = [
    { axis: 0, sign: 1, bound: x },
    { axis: 0, sign: -1, bound: xMax },
    { axis: 1, sign: 1, bound: y },
    { axis: 1, sign: -1, bound: yMax },
  ];
  let poly = tri;
  for (const plane of planes) {
    if (poly.length < 3) return [];
    const next: Point[] = [];
    const inside = (p: Point) => (plane.sign > 0 ? p[plane.axis] >= plane.bound : p[plane.axis] <= plane.bound);
    for (let i = 0; i < poly.length; i++) {
      const curr = poly[i], prev = poly[(i + poly.length - 1) % poly.length];
      const currIn = inside(curr), prevIn = inside(prev);
      if (currIn !== prevIn) next.push(intersectEdge(prev, curr, plane));
      if (currIn) next.push(curr);
    }
    poly = next;
  }
  const deduped: Point[] = [];
  for (const p of poly) {
    const prev = deduped.at(-1);
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-5) deduped.push(p);
  }
  if (deduped.length > 1 && Math.hypot(deduped[0][0] - deduped.at(-1)![0], deduped[0][1] - deduped.at(-1)![1]) <= 1e-5) {
    deduped.pop();
  }
  return deduped.length >= 3 ? deduped : [];
}

export function trimMesh(points: Float32Array, indices: Uint32Array, bounds: Bounds, rgba?: Uint8Array): MeshGeometry {
  const [x, y, width, height] = bounds;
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
  for (let i = 0; i < indices.length; i += 3) {
    const face: Triangle = [indices[i], indices[i + 1], indices[i + 2]];
    if (rgba && !triangleHasPaint(points, face, rgba, bounds, 3)) continue;
    const poly = clipTriangleToBounds(
      face.map(idx => [points[idx * 2], points[idx * 2 + 1]] as Point),
      bounds,
    );
    for (let k = 1; k + 1 < poly.length; k++) {
      const [a, b, c] = [poly[0], poly[k], poly[k + 1]];
      if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) <= 1e-6) continue;
      triangles.push([addVertex(a[0], a[1]), addVertex(b[0], b[1]), addVertex(c[0], c[1])]);
    }
  }
  return { samples: Float32Array.from(coordinates), uvs, triangles };
}
