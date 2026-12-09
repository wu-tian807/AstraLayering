// Normalized display motion. Each half of Y bows the side limit inward;
// cardinal and corner endpoints remain reachable. This never edits keyforms.
const clamp = value => Math.max(-1, Math.min(1, value));
export function headRollInputBlocked(target) {
  return document.hidden || target?.isContentEditable ||
    target?.closest?.('textarea, select, input:not([type="checkbox"]):not([type="radio"])') ||
    document.querySelector('dialog[open]');
}
export function headPointerPosition(x, y, width, height) {
  // The edge poses can be reached within the page, without placing the
  // pointer on the browser's outermost pixel or leaving the document.
  const inset = Math.min(32, width / 4, height / 4);
  return { x: clamp((x - width / 2) / (width / 2 - inset)), y: clamp((height / 2 - y) / (height / 2 - inset)) };
}
export const headSideLimit = y => 1 - 2 * Math.abs(y) * (1 - Math.abs(y));
export function constrainHeadPoint(point) {
  const y = clamp(point.y), limit = headSideLimit(y);
  return { x: Math.max(-limit, Math.min(limit, point.x)), y };
}
export function followHeadPointer(pointer, current, previous) {
  const desired = { x: clamp(pointer.x), y: clamp(pointer.y) };
  if (Math.abs(desired.x) <= headSideLimit(desired.y)) return desired;
  const side = Math.sign(desired.x);
  if (!previous || Math.sign(current.x) !== side || desired.y * current.y < 0 || Math.abs(Math.abs(current.x) - headSideLimit(current.y)) > 1e-5)
    return constrainHeadPoint(desired);
  // Project pointer travel onto the boundary tangent. Pushing further into
  // the excluded region still slides along the curve in the travel direction.
  const slope = side * Math.sign(current.y) * (4 * Math.abs(current.y) - 2);
  const travel = ((pointer.x - previous.x) * slope + pointer.y - previous.y) / (1 + slope * slope);
  const y = desired.y < 0 ? Math.max(-1, Math.min(0, current.y + travel)) : Math.max(0, Math.min(1, current.y + travel));
  return { x: side * headSideLimit(y), y };
}
export function headPreviewAngles(point, axes) {
  const scale = (value, axis) => value * (value < 0 ? -axis.min : axis.max);
  let x = scale(point.x, axes.x), y = scale(point.y, axes.y);
  if (!axes.plane && x && y) {
    if (Math.abs(point.x) >= Math.abs(point.y)) y = 0;
    else x = 0;
  }
  return { x: x || 0, y: y || 0 };
}

export const normalizedAngles = (axes, x, y) => ({
  x: x ? x / (x < 0 ? -axes.x.min : axes.x.max) : 0,
  y: y ? y / (y < 0 ? -axes.y.min : axes.y.max) : 0,
});
export function projectNineAxisAngles(axes, x, y, preferredAxis) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const clamp = (v, a) => Math.max(a.min, Math.min(a.max, v)) || 0;
  x = clamp(x, axes.x); y = clamp(y, axes.y);
  if (axes.plane) return headPreviewAngles(constrainHeadPoint(normalizedAngles(axes, x, y)), axes);
  if (!axes.plane && x && y) {
    const normalized = (v, a) => Math.abs(v / (v < 0 ? a.min : a.max));
    const keep = preferredAxis ?? (normalized(x, axes.x) >= normalized(y, axes.y) ? 'x' : 'y');
    if (keep === 'x') y = 0; else x = 0;
  }
  return { x, y };
}

export function followElapsedMs(now, previous) {
  return previous === undefined ? 1000 / 60 : Math.min(50, Math.max(0, now - previous));
}

export function followLagMs(lagMs) {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : lagMs;
}

export function pointerAngles(pointer, axes) {
  return headPreviewAngles(axes.plane ? constrainHeadPoint(pointer) : pointer, axes);
}

// The document session owns this state across renderer and workspace changes.
export class HeadPoseState {
  constructor() { this.reset(); }
  reset() {
    this.basePose = { x: 0, y: 0, z: 0 };
    this.pointerXY = { x: 0, y: 0 };
    this.pose = { ...this.basePose };
  }
  combined(axes, pointer = this.pointerXY) {
    this.pointerXY = pointer;
    return projectNineAxisAngles(axes, this.basePose.x + pointer.x, this.basePose.y + pointer.y);
  }
  constrain(axes, roll) {
    Object.assign(this.basePose, projectNineAxisAngles(axes, this.basePose.x, this.basePose.y));
    this.basePose.z = Math.max(-roll, Math.min(roll, this.basePose.z)) || 0;
    this.pointerXY = projectNineAxisAngles(axes, this.pointerXY.x, this.pointerXY.y);
    Object.assign(this.pose, this.combined(axes));
    this.pose.z = Math.max(-roll, Math.min(roll, this.pose.z)) || 0;
  }
}
