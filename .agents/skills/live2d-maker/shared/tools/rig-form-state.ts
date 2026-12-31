import { resolveGroup, setNodePose } from '../deformer/mutate.js';
import { warpLattices } from '../deformer/snapshot.js';
import { validatePoseTarget } from '../deformer/validate.js';
import { buildRestLattice, gridJacobianMinimum } from '../deformer/uv-grid.js';
import type { Bbox, FormGroupDocument, NodePoseForm, StepSnapshot, Vec2 } from '../deformer/types.js';

export function own<T>(entries: Record<string, T> | undefined, key: string): T | undefined {
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** One private draft for edits that update the key table and its geometry together. */
export function formDraft({ parameters, forms, ...rest }: StepSnapshot): StepSnapshot {
  return { ...rest, ...structuredClone({ parameters, forms }) };
}

export function groupFor(snapshot: StepSnapshot, source: string) {
  return resolveGroup(snapshot.forms, source, { createLocal: true });
}

export function withGroup(snapshot: StepSnapshot, source: string, previous: FormGroupDocument, next: FormGroupDocument): StepSnapshot {
  const forms = new Map(snapshot.forms);
  let replaced = false;
  for (const [key, current] of forms) {
    if (current === previous) {
      forms.set(key, next);
      replaced = true;
    }
  }
  if (!replaced) forms.set(source, next);
  return { ...snapshot, forms };
}

export function poseAt(snapshot: StepSnapshot, source: string, pose: string, target: string) {
  return own(own(groupFor(snapshot, source).poses, pose), target);
}

export function putPose(snapshot: StepSnapshot, source: string, pose: string, target: string, form: NodePoseForm) {
  if (typeof pose !== 'string' || !pose || pose === 'rest') throw Error('Choose a named pose other than rest');
  validatePoseTarget(snapshot, target, form);
  const group = groupFor(snapshot, source);
  return withGroup(snapshot, source, group, setNodePose(group, pose, target, form));
}

export function latticeDensity(snapshot: StepSnapshot, id: string): Vec2 | undefined {
  const first = warpLattices(snapshot, id).next().value;
  if (first) return [first.form.cols!, first.form.rows!];
  return own(snapshot.deformers.layerOverrides, id)?.mesh;
}

export function latticeTarget(snapshot: StepSnapshot, id: string): { bbox: Bbox; quad: boolean } {
  const deformer = snapshot.deformers.deformers.find(item => item.id === id);
  if (deformer?.kind === 'warp') return { bbox: deformer.bbox, quad: deformer.quad ?? true };
  const layer = snapshot.layers.find(item => item.uuid === id && item.nodeType === 'paintlayer');
  const bbox = layer?.bbox;
  if (!bbox || bbox[0] >= bbox[2] || bbox[1] >= bbox[3]) throw Error('Expected a Warp or paint layer with non-empty bounds: ' + id);
  return { bbox, quad: true };
}

export function pairs(points: NonNullable<NodePoseForm['points']> | Float32Array): Vec2[] {
  const flat = Array.isArray(points) ? points.flat() : points;
  if (flat.length % 2) throw Error('Expected coordinate pairs');
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);
}

export function vector(point: Vec2, label: string): Vec2 {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) throw Error(label + ' requires two finite coordinates');
  return point;
}

export function latticeIssue(snapshot: StepSnapshot, id: string, form: NodePoseForm, floor = 0.28) {
  if (!form.points) return;
  const { cols, rows, points } = form;
  const { bbox, quad } = latticeTarget(snapshot, id);
  const { value, row, col } = gridJacobianMinimum(buildRestLattice(bbox, cols!, rows!), points, cols!, rows!, quad);
  const cell = `${id} (row ${row}, col ${col})`;
  if (!Number.isFinite(value) || value <= 0) return 'Inverted, folded or degenerate lattice for ' + cell;
  if (value < floor) return `Lattice compression is too strong for ${cell}: minimum Jacobian ${value.toFixed(4)}, required ${floor}`;
}

export function checkLattice(snapshot: StepSnapshot, id: string, form: NodePoseForm, floor?: number) {
  const issue = latticeIssue(snapshot, id, form, floor);
  if (issue) throw Error(issue);
}
