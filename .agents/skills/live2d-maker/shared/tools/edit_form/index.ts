import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import * as mutate from '../../deformer/mutate.js';
import { warpLattices } from '../../deformer/snapshot.js';
import { formTables, poseNames } from '../../deformer/parameter-catalog.js';
import { cornerCoverage, editKeyform } from '../keyform-edit.ts';
import { buildRestLattice, resampleGrid, warpPointUV } from '../../deformer/uv-grid.js';
import type { Bbox, NodePoseForm, RotationPoseForm, StepSnapshot, Vec2 } from '../../deformer/types.js';
import { fromTaskPath } from '../../task-paths.ts';
import schema from './schema.json' with { type: 'json' };
import { checkFields, editRig, operations, parameterTool, rigTool, stepPath, type RigToolContext } from '../rig-context.ts';
import { checkLattice, formDraft, groupFor, latticeDensity, latticeTarget, own, pairs, poseAt, putPose, vector, withGroup } from '../rig-form-state.ts';

type Appearance = Pick<NodePoseForm, 'visible' | 'opacity' | 'drawOrder' | 'multiplyColor' | 'screenColor' | 'glueIntensity'>;
type Space = { space?: 'local' | 'world' };
type Density = { cols?: number; rows?: number };
type GridUpdate = { row: number; col: number; to: Vec2 };
type PinContour = { svg: string; bounds?: Bbox };
type BrushOp = Space & Density & {
  op: 'brush';
  targetId?: string;
  targetIds?: string[];
  center: Vec2;
  delta: Vec2;
  radius: number | Vec2;
  pinEdge?: number;
  pinInset?: number;
  pinContour?: PinContour;
};
type ApplyDeformationOp = { op: 'apply_deformation'; sourcePose: string; targetId?: string; factor?: number };
type Operation =
  | ApplyDeformationOp
  | ({ targetId: string } & (
    | (Space & Density & { op: 'set_points'; points?: Vec2[] | number[]; updates?: GridUpdate[] })
    | (Space & Density & { op: 'drag'; row: number; col: number; delta: Vec2; radius?: number })
    | (Space & Density & { op: 'transform'; translate?: Vec2; scale?: Vec2 | number; rotateDeg?: number; origin?: Vec2 })
    | (Space & { op: 'set_rotation'; rotation: RotationPoseForm })
    | { op: 'set_appearance'; appearance: Appearance }
    | { op: 'resample'; cols: number; rows: number; exact?: boolean; scope?: 'warp' }
    | {
      op: 'mirror';
      sourcePose: string;
      sourceGroup?: string;
      sourceTargetId?: string;
      sourceParams?: Record<string, number>;
      axis?: number | 'self';
      origin?: Vec2;
      flip?: 'x' | 'y';
    }
    | { op: 'remove_pose' }
  ))
  | BrushOp;
type Args = { revision: string; source: string; pose: string; params?: Record<string, number>; operations: Operation[] };
type Batch = { revision: string; source: string; poses: Omit<Args, 'revision' | 'source'>[] };
type ByKey = Omit<Args, 'pose'> & { params: Record<string, number> };
type Destination = (state: StepSnapshot, targetId: string) => Args;
type GridOperation = Extract<Operation, { op: 'set_points' | 'drag' | 'transform' }>;

function index(row: number, col: number, cols: number, rows: number) {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > rows || col < 0 || col > cols) {
    throw Error('Control point row or column is outside the lattice');
  }
  return row * (cols + 1) + col;
}

function gridEdit(snapshot: StepSnapshot, args: Args, op: GridOperation, previous: NodePoseForm) {
  const { bbox } = latticeTarget(snapshot, op.targetId);
  const structuralMesh = latticeDensity(snapshot, op.targetId);
  const cols = op.cols ?? previous.cols ?? structuralMesh?.[0] ?? 2;
  const rows = op.rows ?? previous.rows ?? structuralMesh?.[1] ?? 2;
  const old = previous.cols === cols && previous.rows === rows ? previous.points : undefined;
  if (previous.points && !old && !(op.op === 'set_points' && op.points)) throw Error('Use resample to change an existing lattice density');
  const space = op.space === 'world' ? mutate.rigGeometry(snapshot, args.params).parentSpace(op.targetId) : undefined;
  if (op.op === 'set_points' && (op.points === undefined) === (op.updates === undefined)) {
    throw Error('Supply either a full points lattice or partial updates');
  }
  if (op.op === 'set_points' && op.points) {
    const points = pairs(op.points).map(point => vector(point, 'points'));
    return { ...previous, cols, rows, points: space ? points.map(space.inverse) : points };
  }

  const local = pairs(old ?? buildRestLattice(bbox, cols, rows));
  let points = space ? local.map(space.point) : local;
  let changed: Set<number> | undefined;
  if (op.op === 'set_points') {
    if (!Array.isArray(op.updates) || !op.updates.length) throw Error('Expected non-empty lattice updates');
    changed = new Set();
    for (const { row, col, to } of op.updates) {
      const i = index(row, col, cols, rows);
      points[i] = vector(to, 'to');
      changed.add(i);
    }
  } else if (op.op === 'drag') {
    const centerIndex = index(op.row, op.col, cols, rows);
    const [dx, dy] = vector(op.delta, 'delta'), radius = op.radius ?? 0;
    if (!Number.isFinite(radius) || radius < 0) throw Error('radius must be finite and nonnegative');
    const center = points[centerIndex];
    points = points.map(([x, y], i) => {
      const weight = radius ? Math.exp(-0.5 * (Math.hypot(x - center[0], y - center[1]) / radius) ** 2) : +(i === centerIndex);
      return [x + weight * dx, y + weight * dy];
    });
  } else {
    const [dx, dy] = vector(op.translate ?? [0, 0], 'translate');
    const [sx, sy] = vector(typeof op.scale === 'number' ? [op.scale, op.scale] : op.scale ?? [1, 1], 'scale');
    if (sx <= 0 || sy <= 0) throw Error('Scale must be positive');
    const angle = (op.rotateDeg ?? 0) * Math.PI / 180;
    if (!Number.isFinite(angle)) throw Error('rotateDeg must be finite');
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const [ox, oy] = vector(op.origin ?? [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], 'origin');
    const sin = Math.sin(angle), cos = Math.cos(angle);
    points = points.map(([x, y]) => {
      const px = (x - ox) * sx, py = (y - oy) * sy;
      return [ox + px * cos - py * sin + dx, oy + px * sin + py * cos + dy];
    });
  }
  if (space) points = points.map((point, i) => !changed || changed.has(i) ? space.inverse(point) : local[i]);
  return { ...previous, cols, rows, points };
}

function smoothstep(edge: number, inset: number, dist: number) {
  const t = Math.max(0, Math.min(1, (dist - inset) / edge));
  return t * t * (3 - 2 * t);
}

function pointInPolygon([px, py]: Vec2, polygon: Vec2[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i], [xj, yj] = polygon[j];
    if (((yi > py) !== (yj > py)) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function signedContourDistance(point: Vec2, polygon: Vec2[]) {
  const [px, py] = point;
  let bestSq = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [ax, ay] = polygon[j], [bx, by] = polygon[i];
    const dx = bx - ax, dy = by - ay, lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
    const dSq = (px - (ax + dx * t)) ** 2 + (py - (ay + dy * t)) ** 2;
    if (dSq < bestSq) bestSq = dSq;
  }
  const dist = Math.sqrt(bestSq);
  return pointInPolygon(point, polygon) ? dist : -dist;
}

async function loadContourPolygon(context: RigToolContext, pin: PinContour): Promise<Vec2[]> {
  if (typeof pin.svg !== 'string' || !pin.svg.trim()) throw Error('pinContour.svg must be an SVG file path');
  const text = await readFile(fromTaskPath(context.taskRoot, pin.svg), 'utf8').catch(error => {
    if (error.code !== 'ENOENT' || isAbsolute(pin.svg)) throw error;
    return readFile(fromTaskPath(stepPath(context), pin.svg), 'utf8');
  });
  const dMatch = text.match(/\sd="([^"]+)"/);
  if (!dMatch) throw Error('pinContour.svg does not contain a path');
  const coords = [...dMatch[1].matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/gi)]
    .map(([, x, y]): Vec2 => [Number(x), Number(y)]);
  if (coords.length < 3) throw Error('pinContour.svg path requires at least 3 polygon vertices');
  if (!pin.bounds) return coords;
  const [b0, b1, b2, b3] = pin.bounds;
  if (![b0, b1, b2, b3].every(Number.isFinite) || b2 <= b0 || b3 <= b1) throw Error('pinContour.bounds must be a valid bbox');
  const vb = text.match(/viewBox="([^"]+)"/i)?.[1]?.trim().split(/[\s,]+/).map(Number);
  const w = vb && vb.length === 4 && vb[2] > 0 ? vb[2] : b2 - b0;
  const h = vb && vb.length === 4 && vb[3] > 0 ? vb[3] : b3 - b1;
  const sx = (b2 - b0) / w, sy = (b3 - b1) / h;
  return coords.map(([x, y]) => [b0 + x * sx, b1 + y * sy]);
}

function brushTargets(op: BrushOp): string[] {
  const list = [
    ...(op.targetId ? [op.targetId] : []),
    ...(Array.isArray(op.targetIds) ? op.targetIds : []),
  ];
  if (!list.length) throw Error('brush requires targetId or targetIds');
  return [...new Set(list)];
}

function applyBrush(snapshot: StepSnapshot, destination: Destination, op: BrushOp, contours: Map<BrushOp, Vec2[]>): StepSnapshot {
  const [cx, cy] = vector(op.center, 'center');
  const [dx, dy] = vector(op.delta, 'delta');
  const [rx, ry] = vector(typeof op.radius === 'number' ? [op.radius, op.radius] : op.radius, 'radius');
  if (rx <= 0 || ry <= 0) throw Error('brush radius must be positive');
  const pinEdge = op.pinEdge ?? 0, pinInset = op.pinInset ?? 0;
  if (!Number.isFinite(pinEdge) || pinEdge < 0) throw Error('pinEdge must be finite and nonnegative');
  if (!Number.isFinite(pinInset) || pinInset < 0) throw Error('pinInset must be finite and nonnegative');
  const contour = contours.get(op);
  let next = snapshot;
  for (const targetId of brushTargets(op)) {
    const args = destination(next, targetId);
    const previous = poseAt(next, args.source, args.pose, targetId) ?? {};
    const { bbox } = latticeTarget(next, targetId);
    const structuralMesh = latticeDensity(next, targetId);
    const cols = op.cols ?? previous.cols ?? structuralMesh?.[0] ?? 2;
    const rows = op.rows ?? previous.rows ?? structuralMesh?.[1] ?? 2;
    const old = previous.cols === cols && previous.rows === rows ? previous.points : undefined;
    if (previous.points && !old) throw Error('Use resample to change an existing lattice density');
    const space = op.space === 'world' ? mutate.rigGeometry(next, args.params).parentSpace(targetId) : undefined;
    const rest = pairs(buildRestLattice(bbox, cols, rows));
    const local = pairs(old ?? buildRestLattice(bbox, cols, rows));
    const working = space ? local.map(space.point) : local;
    const [x0, y0, x1, y1] = bbox;
    const moved: Vec2[] = working.map(([x, y], i) => {
      let weight = Math.exp(-0.5 * (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2));
      if (pinEdge > 0) {
        const [rxp, ryp] = rest[i];
        const dist = contour
          ? signedContourDistance([rxp, ryp], contour)
          : Math.min(rxp - x0, x1 - rxp, ryp - y0, y1 - ryp);
        weight *= smoothstep(pinEdge, pinInset, dist);
      }
      return [x + weight * dx, y + weight * dy];
    });
    const points = space ? moved.map(space.inverse) : moved;
    next = putPose(next, args.source, args.pose, targetId, { ...previous, cols, rows, points });
  }
  return next;
}

function mirrorPose(snapshot: StepSnapshot, args: Args, op: Extract<Operation, { op: 'mirror' }>) {
  const { source, params } = args, { targetId, sourcePose, sourceParams = params } = op, tree = snapshot.deformers;
  const flip = op.flip ?? 'x';
  if (flip !== 'x' && flip !== 'y') throw Error('mirror flip must be x or y');
  const target = tree.deformers.find(d => d.id === targetId);
  const pair = op.sourceTargetId ?? target?.mirror ?? own(tree.layerOverrides, targetId)?.mirror ?? targetId;
  const fromGroup = op.sourceGroup ?? source;
  const form = poseAt(snapshot, fromGroup, sourcePose, pair);
  if (!form) throw Error('Missing mirror source form for ' + pair);
  const from = mutate.rigGeometry(snapshot, sourceParams).parentSpace(pair);
  const to = mutate.rigGeometry(snapshot, params).parentSpace(targetId);

  const resolveLine = (selfCenter: number): number => {
    if (op.origin !== undefined) {
      const [ox, oy] = vector(op.origin, 'origin');
      return flip === 'x' ? ox : oy;
    }
    if (op.axis === 'self') return selfCenter;
    if (op.axis !== undefined) {
      if (!Number.isFinite(op.axis)) throw Error('mirror axis must be a finite number or "self"');
      return op.axis;
    }
    if (flip === 'x' && tree.axis !== undefined) return tree.axis;
    return selfCenter;
  };
  const makeReflect = (line: number) =>
    flip === 'x'
      ? ([x, y]: Vec2): Vec2 => [2 * line - x, y]
      : ([x, y]: Vec2): Vec2 => [x, 2 * line - y];

  if (form.points) {
    const original = pairs(form.points), cols = form.cols!, rows = form.rows!;
    const { bbox: srcBbox, quad: srcQuad } = latticeTarget(snapshot, pair);
    const { bbox: dstBbox } = latticeTarget(snapshot, targetId);
    const dstRest = pairs(buildRestLattice(dstBbox, cols, rows));
    if (op.sourceGroup && groupFor(snapshot, fromGroup) !== groupFor(snapshot, source)) {
      if (op.axis !== undefined || op.origin !== undefined) throw Error('Cross-group lattice mirroring matches the two rest lattices; omit axis and origin');
      const srcRest = pairs(buildRestLattice(srcBbox, cols, rows));
      const points = dstRest.map((point, index): Vec2 => {
        const row = Math.floor(index / (cols + 1)), col = index % (cols + 1);
        const reflected = (flip === 'y' ? rows - row : row) * (cols + 1) + (flip === 'x' ? cols - col : col);
        const [sx, sy] = from.point(srcRest[reflected]), [px, py] = from.point(original[reflected]);
        const [dx, dy] = to.point(point);
        return to.inverse([dx + (flip === 'x' ? sx - px : px - sx), dy + (flip === 'y' ? sy - py : py - sy)]);
      });
      return putPose(snapshot, source, args.pose, targetId, { ...form, points });
    }
    const selfCenter = flip === 'x' ? (dstBbox[0] + dstBbox[2]) / 2 : (dstBbox[1] + dstBbox[3]) / 2;
    const reflect = makeReflect(resolveLine(selfCenter));
    const srcWorld = new Float64Array(original.length * 2);
    for (let i = 0; i < original.length; i++) {
      const [wx, wy] = from.point(original[i]);
      srcWorld[2 * i] = wx;
      srcWorld[2 * i + 1] = wy;
    }
    const [sx0, sy0, sx1, sy1] = srcBbox;
    const sw = sx1 - sx0, sh = sy1 - sy0;
    // Transfer the reflected world deformation field onto the target's own rest lattice
    // so symmetric pairs match exactly while asymmetric left/right artwork keeps its own shape.
    const points: Vec2[] = dstRest.map(([qx, qy]) => {
      const [rx, ry] = reflect([qx, qy]);
      const u = (rx - sx0) / sw, v = (ry - sy0) / sh;
      const sampled = warpPointUV(srcWorld, cols, rows, u, v, srcQuad) as Vec2;
      return to.inverse(reflect(sampled));
    });
    return putPose(snapshot, source, args.pose, targetId, { ...form, points });
  }
  if (form.rotation) {
    const def = tree.deformers.find(d => d.id === pair);
    if (def?.kind !== 'rotation' || target?.kind !== 'rotation') throw Error('Expected rotation deformers for rotation mirror');
    const selfCenter = flip === 'x' ? target.pivot[0] : target.pivot[1];
    const reflect = makeReflect(resolveLine(selfCenter));
    const { origin, translate, angle = 0, scale = 1, reflectX, reflectY } = form.rotation;
    const pivot: Vec2 = origin ?? [def.pivot[0] + (translate?.[0] ?? 0), def.pivot[1] + (translate?.[1] ?? 0)];
    return mutate.setNodePoseWorld(snapshot, source, args.pose, targetId, {
      ...form,
      rotation: { origin: reflect(from.point(pivot)), angle: -(angle + from.angle(pivot)), scale: scale * from.scale,
        ...(reflectX !== undefined && { reflectX }), ...(reflectY !== undefined && { reflectY }) },
    }, { params });
  }
  return putPose(snapshot, source, args.pose, targetId, form);
}

function applyDeformation(snapshot: StepSnapshot, source: string, destination: Destination, op: ApplyDeformationOp) {
  const { factor = 1 } = op;
  if (!Number.isFinite(factor)) throw Error('Expected a finite deformation factor');
  const forms = own(groupFor(snapshot, source).poses, op.sourcePose);
  if (!forms) throw Error('Unknown deformation source pose: ' + op.sourcePose);
  const entries = Object.entries(forms).filter(([id, form]) =>
    (op.targetId === undefined || op.targetId === id) && (form.points || form.rotation));
  if (!entries.length) throw Error('No geometry in deformation source pose: ' + op.sourcePose + (op.targetId ? '/' + op.targetId : ''));
  if (factor === 0) return snapshot;

  let next = snapshot;
  for (const [id, from] of entries) {
    const { pose } = destination(next, id);
    const current = poseAt(next, source, pose, id) ?? {};
    const form = from.points
      ? addLatticeDeformation(snapshot, id, current, from, factor)
      : { ...current, rotation: addRotationDeformation(snapshot, id, current.rotation, from.rotation!, factor) };
    next = putPose(next, source, pose, id, form);
  }
  return next;
}

function addLatticeDeformation(snapshot: StepSnapshot, id: string, current: NodePoseForm, from: NodePoseForm,
  factor: number): NodePoseForm {
  if (!current.points && factor === 1) return { ...current, cols: from.cols, rows: from.rows, points: from.points };
  const { bbox, quad } = latticeTarget(snapshot, id);
  const cols = current.cols ?? from.cols!, rows = current.rows ?? from.rows!;
  const sourcePoints = from.cols === cols && from.rows === rows ? pairs(from.points!)
    : pairs(resampleGrid(from.points!, from.cols!, from.rows!, cols, rows, quad));
  const rest = buildRestLattice(bbox, cols, rows);
  const points = pairs(current.points ?? rest).map(([x, y], i): Vec2 =>
    [x + factor * (sourcePoints[i][0] - rest[2 * i]), y + factor * (sourcePoints[i][1] - rest[2 * i + 1])]);
  return { ...current, cols, rows, points };
}

function addRotationDeformation(snapshot: StepSnapshot, id: string, current: RotationPoseForm | undefined,
  from: RotationPoseForm, factor: number): RotationPoseForm {
  if (!current && factor === 1) return from;
  current ??= {};
  const deformer = snapshot.deformers.deformers.find(item => item.id === id);
  if (deformer?.kind !== 'rotation') throw Error('Expected a rotation deformer: ' + id);
  const [x, y] = deformer.pivot;
  const offset = ({ origin, translate }: RotationPoseForm): Vec2 =>
    origin ? [origin[0] - x, origin[1] - y] : translate ?? [0, 0];
  const [ax, ay] = offset(current), [bx, by] = offset(from);
  return {
    ...(current.origin || from.origin
      ? { origin: [x + ax + factor * bx, y + ay + factor * by] }
      : { translate: [ax + factor * bx, ay + factor * by] }),
    angle: (current.angle ?? 0) + factor * (from.angle ?? 0),
    scale: (current.scale ?? 1) * (from.scale ?? 1) ** factor,
    reflectX: Boolean(current.reflectX) !== Boolean(from.reflectX),
    reflectY: Boolean(current.reflectY) !== Boolean(from.reflectY),
  };
}

function resampleWarp(snapshot: StepSnapshot, op: Extract<Operation, { op: 'resample' }>, floor?: number) {
  const { targetId, cols, rows } = op;
  if ('exact' in op) throw Error('Whole-Warp resampling does not accept exact. Omit it to resize the Warp.');
  const draft = formDraft(snapshot);
  const { quad } = latticeTarget(draft, targetId);
  const sources = new Map<string, number>();
  let maxControlPointErrorPx = 0;
  let worst: { source: string; pose: string; col: number; row: number } | undefined;
  for (const { group, pose, form } of warpLattices(draft, targetId)) {
    if (form.cols === cols && form.rows === rows) continue;
    try {
      const oldCols = form.cols!, oldRows = form.rows!;
      const resized = resampleGrid(form.points!, oldCols, oldRows, cols, rows, quad);
      // Sample back at the original controls. New knots alone always match by construction.
      const original = pairs(form.points!);
      for (const [i, [x, y]] of original.entries()) {
        const col = i % (oldCols + 1), row = Math.floor(i / (oldCols + 1));
        const [u, v] = warpPointUV(resized, cols, rows, col / oldCols, row / oldRows, quad);
        const error = Math.hypot(u - x, v - y);
        if (error > maxControlPointErrorPx) {
          maxControlPointErrorPx = error;
          worst = { source: group.id, pose, col, row };
        }
      }
      form.points = Array.from(resized);
      form.cols = cols;
      form.rows = rows;
      checkLattice(draft, targetId, form, floor);
    } catch (error) {
      throw Error(`${targetId} at ${group.id}/${pose}: ${(error as Error).message}`);
    }
    sources.set(group.id, (sources.get(group.id) ?? 0) + 1);
  }
  return { draft, summary: { targetId, cols, rows, maxControlPointErrorPx, worst, changedPosesBySource: Object.fromEntries(sources) } };
}

function apply(snapshot: StepSnapshot, source: string, destination: Destination, op: Operation, contours: Map<BrushOp, Vec2[]>): StepSnapshot {
  if (op.op === 'apply_deformation') return applyDeformation(snapshot, source, destination, op);
  if (op.op === 'brush') return applyBrush(snapshot, destination, op, contours);
  const { targetId } = op;
  const args = destination(snapshot, targetId);
  const { pose, params } = args;
  const group = groupFor(snapshot, source);
  const previous = own(own(group.poses, pose), targetId) ?? {};
  switch (op.op) {
    case 'set_points':
    case 'drag':
    case 'transform': return putPose(snapshot, source, pose, targetId, gridEdit(snapshot, args, op, previous));
    case 'set_rotation': {
      const def = snapshot.deformers.deformers.find(d => d.id === targetId);
      if (def?.kind !== 'rotation') throw Error('Expected a rotation deformer: ' + targetId);
      if (!op.rotation) throw Error('set_rotation requires rotation: { origin or translate, angle, scale }');
      if (op.rotation.origin && op.rotation.translate) throw Error('Supply either origin or translate for a rotation');
      if (op.space !== 'world') {
        const rotation = { ...previous.rotation, ...op.rotation };
        if (op.rotation.origin) delete rotation.translate;
        if (op.rotation.translate) delete rotation.origin;
        return putPose(snapshot, source, pose, targetId, { ...previous, rotation });
      }
      const parent = mutate.rigGeometry(snapshot, params).parentSpace(targetId);
      const prior = previous.rotation;
      const localPivot: Vec2 = prior?.origin ?? [def.pivot[0] + (prior?.translate?.[0] ?? 0), def.pivot[1] + (prior?.translate?.[1] ?? 0)];
      const restWorld = parent.point(def.pivot);
      const origin: Vec2 = op.rotation.origin ?? (op.rotation.translate
        ? [restWorld[0] + op.rotation.translate[0], restWorld[1] + op.rotation.translate[1]] : parent.point(localPivot));
      const { translate, ...worldPatch } = op.rotation;
      const form: NodePoseForm = { ...previous, rotation: {
        ...prior, angle: (prior?.angle ?? 0) + parent.angle(localPivot), scale: (prior?.scale ?? 1) * parent.scale,
        ...worldPatch, origin,
      } };
      delete form.rotation!.translate;
      return mutate.setNodePoseWorld(withGroup(snapshot, source, group, group), source, pose, targetId, form, { params });
    }
    case 'set_appearance': {
      const { visible, opacity, drawOrder, multiplyColor, screenColor, glueIntensity } = op.appearance;
      return putPose(snapshot, source, pose, targetId, { ...previous,
        ...(visible !== undefined && { visible }), ...(opacity !== undefined && { opacity }),
        ...(drawOrder !== undefined && { drawOrder }), ...(multiplyColor !== undefined && { multiplyColor }),
        ...(screenColor !== undefined && { screenColor }), ...(glueIntensity !== undefined && { glueIntensity }),
      });
    }
    case 'resample': {
      const { quad } = latticeTarget(snapshot, targetId);
      return withGroup(snapshot, source, group, mutate.resampleNodePose(group, pose, targetId, op.cols, op.rows, { quad, exact: op.exact }));
    }
    case 'mirror': return mirrorPose(snapshot, args, op);
    case 'remove_pose': {
      if (!own(own(group.poses, pose), targetId)) throw Error('No node form to remove: ' + targetId);
      const removed = mutate.removeNodePose(group, pose, targetId);
      const referenced = Array.from(formTables(snapshot.parameters)).some(table =>
        mutate.resolveGroup(snapshot.forms, table.source) === group && poseNames(table).includes(pose));
      if (referenced && !own(removed.poses, pose)) removed.poses = { ...removed.poses, [pose]: {} };
      return withGroup(snapshot, source, group, removed);
    }
    default: throw Error('Unknown form operation');
  }
}

export function createEditFormTool(context: RigToolContext) {
  const tool = rigTool<Args | Batch | ByKey>('edit_form', async (args, signal) => {
    checkFields(args, schema.properties, 'edit_form');
    const byKey = !('poses' in args) && !('pose' in args);
    if (byKey && !args.params) throw Error('Choose named poses or exact params');
    if ('poses' in args && ('pose' in args || 'operations' in args || 'params' in args)) {
      throw Error('Use either one pose or the poses batch');
    }
    const requested = 'poses' in args ? operations(args.poses).map(pose => ({ ...pose, source: args.source, revision: args.revision })) : [args];
    if (requested.length > 16 || new Set(requested.map(item => 'pose' in item ? item.pose : null)).size !== requested.length) {
      throw Error('A batch accepts up to 16 distinct poses');
    }
    const contours = new Map<BrushOp, Vec2[]>();
    for (const item of requested) {
      if (!byKey && (!('pose' in item) || typeof item.pose !== 'string' || !item.pose || item.pose === 'rest')) throw Error('Choose a named pose other than rest');
      for (const op of operations(item.operations)) {
        if (op.op === 'brush' && op.pinContour) contours.set(op, await loadContourPolygon(context, op.pinContour));
      }
    }
    return editRig(context, args.revision, signal, rig => {
      let snapshot = byKey ? formDraft(rig.snapshot) : rig.snapshot;
      const keys = new Map<string, ReturnType<typeof editKeyform>>();
      const resampled: ReturnType<typeof resampleWarp>['summary'][] = [];
      const results = requested.map(request => {
        const touched = new Map<string, string>();
        const destination: Destination = (state, target) => {
          if (!('pose' in request) && !keys.has(target)) keys.set(target, editKeyform(state, target, args.source, request.params));
          const pose = 'pose' in request ? request.pose : keys.get(target)!.pose;
          touched.set(target, pose);
          return { ...request, pose };
        };
        for (const op of request.operations) {
          if (op.op !== 'resample' || op.scope === undefined) {
            snapshot = apply(snapshot, args.source, destination, op, contours);
            continue;
          }
          const id = op.targetId;
          if (op.scope !== 'warp' || snapshot.parameters.version !== 2 ||
              !snapshot.deformers.deformers.some(d => d.id === id && d.kind === 'warp')) {
            throw Error('scope "warp" requires a v2 Warp deformer');
          }
          if (!('pose' in request) || !poseAt(snapshot, args.source, request.pose, id)?.points) {
            throw Error('Choose an existing named lattice on ' + id + ' for whole-Warp resampling');
          }
          const { draft, summary } = resampleWarp(snapshot, op, context.latticeJacobianFloors?.get(id));
          snapshot = draft;
          touched.set(id, request.pose);
          resampled.push(summary);
        }
        const nodes = Array.from(touched, ([targetId, pose]) => {
          const form = poseAt(snapshot, args.source, pose, targetId);
          if (form) checkLattice(snapshot, targetId, form, context.latticeJacobianFloors?.get(targetId));
          const node = { targetId, ...(byKey && keys.get(targetId)) };
          if (form?.points) {
            const { points, ...properties } = form;
            return { ...node, form: properties, pointCount: (form.cols! + 1) * (form.rows! + 1) };
          }
          return { ...node, form: form ?? null };
        });
        return { ...('pose' in request && { pose: request.pose }), nodes };
      });
      return { snapshot, result: { source: args.source, ...(resampled.length && { resampled }), ...cornerCoverage(snapshot, keys.keys()),
        ...('poses' in args ? { poses: results } : results[0]) } };
    });
  });
  return parameterTool(context, tool, { schema: schema => {
    const properties = structuredClone(schema.properties) as Record<string, unknown>;
    properties.params = { type: 'object', additionalProperties: { type: 'number' } };
    const defs = structuredClone(schema.$defs) as { resample: { properties: Record<string, unknown>; not?: object } };
    delete defs.resample.properties.scope;
    delete defs.resample.not;
    return { ...schema, $defs: defs, properties, oneOf: [
      { required: ['pose', 'operations'], not: { required: ['poses'] } },
      { required: ['poses'], not: { anyOf: ['pose', 'operations', 'params'].map(key => ({ required: [key] })) } },
    ] };
  } });
}
