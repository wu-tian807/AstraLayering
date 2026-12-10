import * as mutate from '../../deformer/mutate.js';
import { buildRestLattice } from '../../deformer/uv-grid.js';
import type { NodePoseForm, RotationPoseForm, StepSnapshot, Vec2 } from '../../deformer/types.js';
import { editRig, operations, rigTool, type RigToolContext } from '../rig-context.ts';
import { checkLattice, groupFor, latticeTarget, own, pairs, poseAt, putPose, vector, withGroup } from '../rig-form-state.ts';

type Appearance = Pick<NodePoseForm, 'visible' | 'opacity' | 'drawOrder' | 'multiplyColor' | 'screenColor' | 'glueIntensity'>;
type Space = { space?: 'local' | 'world' };
type Density = { cols?: number; rows?: number };
type GridUpdate = { row: number; col: number; to: Vec2 };
type Operation = { targetId: string } & (
  | (Space & Density & { op: 'set_points'; points?: Vec2[] | number[]; updates?: GridUpdate[] })
  | (Space & Density & { op: 'drag'; row: number; col: number; delta: Vec2; radius?: number })
  | (Space & Density & { op: 'transform'; translate?: Vec2; scale?: Vec2 | number; rotateDeg?: number; origin?: Vec2 })
  | (Space & { op: 'set_rotation'; rotation: RotationPoseForm })
  | { op: 'set_appearance'; appearance: Appearance }
  | { op: 'resample'; cols: number; rows: number; exact?: boolean }
  | { op: 'mirror'; sourcePose: string; sourceParams?: Record<string, number> }
  | { op: 'remove_pose' }
);
type Args = { revision: string; source: string; pose: string; params?: Record<string, number>; operations: Operation[] };
type GridOperation = Extract<Operation, { op: 'set_points' | 'drag' | 'transform' }>;

function index(row: number, col: number, cols: number, rows: number) {
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row > rows || col < 0 || col > cols) {
    throw Error('Control point row or column is outside the lattice');
  }
  return row * (cols + 1) + col;
}

function gridEdit(snapshot: StepSnapshot, args: Args, op: GridOperation, previous: NodePoseForm) {
  const { bbox } = latticeTarget(snapshot, op.targetId);
  const cols = op.cols ?? previous.cols ?? 2, rows = op.rows ?? previous.rows ?? 2;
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

function mirrorPose(snapshot: StepSnapshot, args: Args, op: Extract<Operation, { op: 'mirror' }>) {
  const { source, params } = args, { targetId, sourcePose, sourceParams = params } = op, tree = snapshot.deformers;
  const axis = tree.axis;
  if (axis === undefined) throw Error('Set the rig mirror axis first');
  const target = tree.deformers.find(d => d.id === targetId);
  const pair = target?.mirror ?? own(tree.layerOverrides, targetId)?.mirror;
  if (!pair) throw Error('Missing mirror counterpart for ' + targetId);
  const form = poseAt(snapshot, source, sourcePose, pair);
  if (!form) throw Error('Missing mirror source form for ' + pair);
  const from = mutate.rigGeometry(snapshot, sourceParams).parentSpace(pair);
  const to = mutate.rigGeometry(snapshot, params).parentSpace(targetId);
  const reflect = ([x, y]: Vec2): Vec2 => [2 * axis - x, y];
  if (form.points) {
    const original = pairs(form.points), cols = form.cols!, rows = form.rows!;
    const points: Vec2[] = [];
    // Reverse each row when reflecting the world points, preserving winding and UV orientation.
    for (let row = 0; row <= rows; row++) for (let col = cols; col >= 0; col--) {
      points.push(to.inverse(reflect(from.point(original[index(row, col, cols, rows)]))));
    }
    return putPose(snapshot, source, args.pose, targetId, { ...form, points });
  }
  if (form.rotation) {
    const def = tree.deformers.find(d => d.id === pair);
    if (def?.kind !== 'rotation' || target?.kind !== 'rotation') throw Error('Expected paired rotation deformers');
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

function apply(snapshot: StepSnapshot, args: Args, op: Operation): StepSnapshot {
  const { source, pose, params } = args, { targetId } = op;
  const group = groupFor(snapshot, source);
  const previous = own(own(group.poses, pose), targetId) ?? {};
  switch (op.op) {
    case 'set_points':
    case 'drag':
    case 'transform': return putPose(snapshot, source, pose, targetId, gridEdit(snapshot, args, op, previous));
    case 'set_rotation': {
      const def = snapshot.deformers.deformers.find(d => d.id === targetId);
      if (def?.kind !== 'rotation') throw Error('Expected a rotation deformer: ' + targetId);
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
      const referenced = snapshot.parameters.bindings.some(b =>
        mutate.resolveGroup(snapshot.forms, b.source) === group && Object.values(b.keyforms).includes(pose));
      if (referenced && !own(removed.poses, pose)) removed.poses = { ...removed.poses, [pose]: {} };
      return withGroup(snapshot, source, group, removed);
    }
    default: throw Error('Unknown form operation');
  }
}

export function createEditFormTool(context: RigToolContext) {
  return rigTool<Args>('edit_form', (args, signal) => editRig(context, args.revision, signal, rig => {
    if (typeof args.pose !== 'string' || !args.pose || args.pose === 'rest') throw Error('Choose a named pose other than rest');
    const edits = operations(args.operations);
    const snapshot = edits.reduce((state, op) => apply(state, args, op), rig.snapshot);
    const nodes = [...new Set(edits.map(op => op.targetId))].map(targetId => {
      const form = poseAt(snapshot, args.source, args.pose, targetId);
      if (form) checkLattice(snapshot, targetId, form);
      return { targetId, form: form ?? null };
    });
    return { snapshot, result: { source: args.source, pose: args.pose, nodes } };
  }));
}
