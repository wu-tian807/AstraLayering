import paper from 'paper';
import type { Element } from '@xmldom/xmldom';
import { completionPaths, selectionPaths, simplifyPolygon } from './alpha-trace.ts';
import type { Canvas } from './svg-render.ts';

// Keep temporary items detached from the project across tool calls.
const scope = new paper.PaperScope();
scope.setup(new scope.Size(1, 1));
scope.settings.insertItems = false;
type Shape = paper.PathItem;
const empty = () => new scope.CompoundPath('');
const union = (a: Shape, b: Shape) => a.isEmpty() ? b : b.isEmpty() ? a : a.unite(b);
const minus = (a: Shape, b: Shape) => a.isEmpty() || b.isEmpty() ? a : a.subtract(b);

// Preserve cubic paths when a group or a path has been moved in an SVG editor.
// SVG lists compose from the outer coordinate system toward the local one.
export function canvasPath(path: Element) {
  const chain: Element[] = [];
  for (let el: Element | null = path; el; el = el.parentElement) chain.push(el);
  const matrix = new scope.Matrix();
  let fillRule = 'nonzero';
  for (const element of chain.reverse()) {
    const inline = element.getAttribute('style')?.match(/(?:^|;)\s*fill-rule\s*:\s*(evenodd|nonzero)\b/i);
    const rule = (inline?.[1] ?? element.getAttribute('fill-rule'))?.trim().toLowerCase();
    if (rule === 'nonzero' || rule === 'evenodd') fillRule = rule;
    let text = element.getAttribute('transform')?.trim();
    while (text) {
      const match = /^([a-zA-Z]+)\s*\(([^()]*)\)[,\s]*/.exec(text);
      if (!match) throw Error('SVG transform 无效：' + text);
      const [, op, raw] = match;
      const args = raw.trim().split(/[\s,]+/).map(Number);
      const [a, b, c, d, x, y] = args;
      if (!raw.trim() || !args.every(Number.isFinite)) throw Error('SVG transform 无效：' + match[0]);
      if (op === 'matrix' && args.length === 6) matrix.append(new scope.Matrix(a, b, c, d, x, y));
      else if (op === 'translate' && args.length <= 2) matrix.translate([a, b ?? 0]);
      else if (op === 'scale' && args.length <= 2) matrix.scale(a, b ?? a);
      else if (op === 'rotate' && [1, 3].includes(args.length)) matrix.rotate(a, b ?? 0, c ?? 0);
      else if (op === 'skewX' && args.length === 1) matrix.skew(a, 0);
      else if (op === 'skewY' && args.length === 1) matrix.skew(0, a);
      else throw Error('SVG transform 无效：' + match[0]);
      text = text.slice(match[0].length);
    }
  }
  let d = path.getAttribute('d') ?? '';
  if (!matrix.isIdentity()) {
    const shape = new scope.CompoundPath(d);
    shape.transform(matrix);
    d = shape.pathData;
  }
  return { d, fillRule };
}

function simplifyPolygons(shape: paper.CompoundPath, tolerance: number) {
  if (!tolerance) return;
  for (const ring of shape.children as paper.Path[]) {
    if (ring.hasHandles()) continue;
    const points = simplifyPolygon(ring.segments.map(({ point }) => [point.x, point.y]), tolerance);
    ring.removeSegments();
    ring.addSegments(points.map(point => new scope.Segment(point)));
  }
}

function filled(value: unknown, tolerance = 0): Shape {
  return completionPaths(value).reduce<Shape>((result, { d, fillRule }) => {
    const shape = new scope.CompoundPath(d);
    if (!shape.closed) throw Error('每段选区路径须以 Z 闭合。');
    simplifyPolygons(shape, tolerance);
    shape.fillRule = fillRule ?? 'nonzero';
    if (fillRule === 'evenodd') return union(result, shape);
    // Both SVG writers use evenodd. Resolve crossings under nonzero first:
    // even a single contour can wind more than once around a filled area.
    if (shape.children.length === 1) {
      return union(result, shape.getCrossings(shape).length ? shape.unite(empty()) : shape);
    }
    const rings = shape.children as paper.Path[];
    if (rings.every(ring => ring.clockwise === rings[0].clockwise)) {
      return (shape.removeChildren() as paper.Path[]).reduce<Shape>(union, result);
    }
    return union(result, shape.unite(empty()));
  }, empty());
}

type Edge = { curve: paper.Curve; reverse: Edge; angle: number; cut: boolean; seen?: boolean };

// Paper's filled booleans close an open stroke with a straight line. Instead split
// the actual curves at crossings and walk the bounded faces on their right.
function cutFaces(boundary: Shape, strokes: string[], seed: paper.Point) {
  const lines = new scope.CompoundPath(boundary.pathData);
  const outlines = new Set(lines.children);
  for (const stroke of strokes) {
    const path = new scope.CompoundPath(stroke);
    const nearest = path.getNearestPoint(seed);
    if (nearest && nearest.getDistance(seed) <= 0.5) throw Error('seed 须位于选区内部，避开新画的边线。');
    lines.addChildren(path.removeChildren());
  }
  const splits = new Map<paper.Curve, number[]>();
  for (const hit of lines.getIntersections(lines)) {
    for (const { curve, time } of [hit, hit.intersection]) {
      if (!splits.has(curve)) splits.set(curve, []);
      splits.get(curve)!.push(time);
    }
  }
  const vertices = new Map<string, Edge[]>();
  function vertex(point: paper.Point) {
    const key = point.x.toFixed(5) + ',' + point.y.toFixed(5);
    if (!vertices.has(key)) vertices.set(key, []);
    return vertices.get(key)!;
  }
  for (const curve of lines.curves) {
    const times = [0, ...(splits.get(curve) ?? []), 1].sort((a, b) => a - b);
    const cut = !outlines.has(curve.path);
    for (let i = 1; i < times.length; i++) {
      if (times[i] - times[i - 1] < 1e-9) continue;
      const part = times.length === 2 ? curve : curve.getPart(times[i - 1], times[i]);
      const forward = { curve: part, cut, angle: part.getTangentAtTime(0).angle } as Edge;
      const back = part.reversed();
      forward.reverse = { curve: back, cut, angle: back.getTangentAtTime(0).angle, reverse: forward };
      vertex(part.point1).push(forward);
      vertex(part.point2).push(forward.reverse);
    }
  }
  for (const edges of vertices.values()) edges.sort((a, b) => a.angle - b.angle);
  const faces: paper.Path[] = [];
  for (const edges of vertices.values()) for (const start of edges) {
    if (!start.cut || start.seen) continue;
    const loop = new Set<Edge>();
    let edge = start;
    do {
      edge.seen = true;
      loop.add(edge);
      const exits = vertex(edge.curve.point2);
      edge = exits[(exits.indexOf(edge.reverse) + exits.length - 1) % exits.length];
    } while (edge !== start);
    // A dangling stroke is traversed in both directions and encloses no area.
    const rim = [...loop].filter(edge => !loop.has(edge.reverse));
    if (!rim.some(edge => edge.cut)) continue;
    const path = new scope.Path();
    path.moveTo(rim[0].curve.point1);
    for (const { curve } of rim) {
      const { point1, handle1, point2, handle2 } = curve;
      path.cubicCurveTo(point1.add(handle1), point2.add(handle2), point2);
    }
    path.closePath();
    if (path.area > 0) faces.push(path);
  }
  return faces.sort((a, b) => a.area - b.area);
}

function selected(boundaries: Shape[], strokes: string[], seeds: number[], { width }: Canvas) {
  if (!seeds.length) return empty();
  return seeds.reduce<Shape>((result, index) => {
    const seed = new scope.Point(index % width + 0.5, Math.floor(index / width) + 0.5);
    // Resolve shared seams before walking faces. For an exterior seed the
    // excluded shapes themselves bound the cut, without adding canvas edges.
    let inside: Shape | undefined, outside: Shape = empty();
    for (const shape of boundaries) {
      if (shape.contains(seed)) inside = inside ? inside.intersect(shape) : shape;
      else outside = union(outside, shape);
    }
    const cell = inside ? minus(inside, outside) : outside;
    const face = cutFaces(cell, strokes, seed).find(path => path.contains(seed));
    if (!face) throw Error('开放选区未与轮廓闭合至 seed，请让曲线跨过交点，或把 seed 放到封闭侧。');
    // Exclude disjoint holes and islands that are absent from the face walk.
    return union(result, inside ? face.intersect(cell) : minus(face, cell));
  }, empty());
}

export function editRegions(base: { preserve: unknown[]; regenerate: unknown[] },
  edit: { keep?: unknown; preserve?: unknown; regenerate?: unknown; erase?: unknown }, canvas: Canvas) {
  const p = filled(base.preserve), r = filled(base.regenerate);
  if ('keep' in edit) {
    const clip = filled(edit.keep);
    return { preserve: p.intersect(clip).pathData, regenerate: r.intersect(clip).pathData };
  }
  const selections = [edit.preserve, edit.regenerate, edit.erase].map(value => selectionPaths(value === undefined ? [] : value, canvas));
  const closed = selections.map(selection => filled(selection.closed));
  const strokes = selections.flatMap(selection => selection.open.map(path => path.d));
  const [preserve, regenerate, erase] = selections.map(({ open }, i) => {
    if (!open.length) return closed[i];
    // Erasure crosses the internal preserve/regenerate seam.
    const boundaries = i === 2 ? [union(p, r), ...closed] : [p, r, ...closed];
    return union(closed[i], selected(boundaries, strokes, open.map(path => path.seed), canvas));
  });
  return {
    preserve: minus(minus(union(p, preserve), regenerate), erase).pathData,
    regenerate: minus(union(minus(r, preserve), regenerate), erase).pathData,
  };
}

export function simplifyTolerance(value: number | undefined) {
  const tolerance = value ?? 0.75;
  if (!Number.isFinite(tolerance) || tolerance < 0) throw Error('simplifyPx must be nonnegative');
  return tolerance;
}

export function contourMetadata(d: string) {
  if (!d) throw Error('The contour has no filled pixels');
  const path = new scope.CompoundPath(d);
  const { left, top, right, bottom } = path.bounds;
  return { d, bounds: [left, top, right, bottom], subpaths: path.children.length, vertices: path.curves.length };
}

export function editContour(base: unknown[], edits: { add?: unknown; erase?: unknown; simplifyPx?: number }, canvas: Canvas) {
  const tolerance = simplifyTolerance(edits.simplifyPx);
  let shape = filled(base);
  // A cut in the same call can follow edges introduced by add.
  for (const op of ['add', 'erase'] as const) {
    if (edits[op] === undefined) continue;
    const { closed, open } = selectionPaths(edits[op], canvas);
    const area = filled(closed, edits.simplifyPx === undefined ? tolerance : 0);
    const selection = union(area, selected([shape, area], open.map(path => path.d), open.map(path => path.seed), canvas));
    shape = op === 'add' ? union(shape, selection) : minus(shape, selection);
  }
  const bounds = new scope.Rectangle(0, 0, canvas.width, canvas.height);
  if (!bounds.contains(shape.bounds)) shape = shape.intersect(new scope.Path.Rectangle(bounds));
  if (!edits.simplifyPx) return shape.pathData;
  const result = new scope.CompoundPath(shape.pathData);
  simplifyPolygons(result, edits.simplifyPx);
  return result.pathData;
}
