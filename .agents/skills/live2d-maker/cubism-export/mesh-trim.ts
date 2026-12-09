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

export function trimMesh(points: Float32Array, indices: Uint32Array, bounds: Bounds, rgba?: Uint8Array): MeshGeometry {
  const [x, y, width, height] = bounds;
  const remap = new Map<number, number>(), coordinates: number[] = [], uvs: Point[] = [], triangles: Triangle[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const face: Triangle = [indices[i], indices[i + 1], indices[i + 2]];
    if (rgba && !triangleHasPaint(points, face, rgba, bounds, 3)) continue;
    const mapped = face.map(index => {
      const existing = remap.get(index);
      if (existing !== undefined) return existing;
      const px = points[index * 2], py = points[index * 2 + 1], next = remap.size;
      coordinates.push(px, py);
      uvs.push([(px - x) / width, 1 - (py - y) / height]);
      remap.set(index, next);
      return next;
    }) as Triangle;
    triangles.push(mapped);
  }
  return { samples: Float32Array.from(coordinates), uvs, triangles };
}
