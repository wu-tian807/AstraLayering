import { resolveGroup, setNodePose } from '../deformer/mutate.js';
import type { FormGroupDocument, NodePoseForm, ObjectSnapshot, Vec2 } from '../deformer/types.js';

export function own<T>(entries: Record<string, T> | undefined, key: string): T | undefined {
  return entries && Object.hasOwn(entries, key) ? entries[key] : undefined;
}

/** One private draft for edits that update the key table and its geometry together. */
export function formDraft({ parameters, forms, ...rest }: ObjectSnapshot): ObjectSnapshot {
  return { ...rest, ...structuredClone({ parameters, forms }) };
}

export function groupFor(snapshot: ObjectSnapshot, source: string) {
  return resolveGroup(snapshot.forms, source, { createLocal: true });
}

export function withGroup(snapshot: ObjectSnapshot, source: string, previous: FormGroupDocument, next: FormGroupDocument): ObjectSnapshot {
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

export function poseAt(snapshot: ObjectSnapshot, source: string, pose: string, target: string) {
  return own(own(groupFor(snapshot, source).poses, pose), target);
}

export function putPose(snapshot: ObjectSnapshot, source: string, pose: string, target: string, form: NodePoseForm) {
  if (typeof pose !== 'string' || !pose || pose === 'rest') throw Error('Choose a named pose other than rest');
  const group = groupFor(snapshot, source);
  return withGroup(snapshot, source, group, setNodePose(group, pose, target, form));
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
