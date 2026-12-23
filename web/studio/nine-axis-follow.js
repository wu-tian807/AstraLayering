import { headPointerPosition, headRollInputBlocked } from '../head-motion.js';
import { clampParameter, POSE_AXES } from '../parameter-catalog.js';

export const DEFAULT_MOUSE_SMOOTHING = 15;

// Primary bindings with outOfRange: 'disable' hide their targets outside the
// authored key span. Keep interactive mouse follow within the active span so
// partially authored stages stay visible instead of vanishing into a blank frame.
export function activeParameterRange(entry) {
  const spec = entry?.spec;
  if (!spec) return null;
  let min = Infinity, max = -Infinity;
  for (const binding of entry.bindings ?? []) {
    if (!binding || binding.mode !== 'primary' || !Array.isArray(binding.axes)) continue;
    const axis = binding.axes.find(a => a.parameterId === spec.id);
    if (!axis || !axis.keys?.length) continue;
    const disable = (axis.outOfRange ?? 'disable') === 'disable';
    min = Math.min(min, disable ? axis.keys[0] : spec.min);
    max = Math.max(max, disable ? axis.keys.at(-1) : spec.max);
  }
  if (!Number.isFinite(min) || min > spec.default || max < spec.default) return spec;
  min = Math.max(spec.min, min);
  max = Math.min(spec.max, max);
  return min === spec.min && max === spec.max ? spec : { ...spec, min, max };
}

function hasActiveSpan(entry) {
  const range = activeParameterRange(entry);
  return !range || range.max > range.min;
}

export function blinkParameterValue(entry, fraction) {
  const range = activeParameterRange(entry);
  if (!range) return 0;
  return clampParameter(range, range.default + (range.min - range.default) * fraction);
}

export function controllable(catalog, id) {
  const entry = catalog?.byId.get(id);
  return !!entry && !entry.reason;
}

export function poseInput(catalog, { id }) {
  if (controllable(catalog, id)) return id;
  const driver = catalog?.byId.get(id)?.driver;
  return driver && controllable(catalog, driver) ? driver : null;
}

// The flow thumbnails and Studio's editable preset both use direct model inputs.
export function nineAxisPresetEntries(catalog) {
  const entries = new Map();
  for (const axis of ['X', 'Y']) {
    const inputs = [
      poseInput(catalog, POSE_AXES.head[axis]),
      poseInput(catalog, POSE_AXES.body[axis]),
    ];
    if (axis === 'X') {
      const posX = poseInput(catalog, POSE_AXES.position.PosX);
      const posEntry = posX && catalog?.byId.get(posX);
      if (posEntry && (posEntry.bindings.length || posEntry.physicsInput)) inputs.push(posX);
    }
    const gaze = 'ParamEyeBall' + axis;
    if (controllable(catalog, gaze)) inputs.push(gaze);
    for (const id of inputs) {
      if (id && hasActiveSpan(catalog.byId.get(id))) entries.set(id, { axis: axis.toLowerCase() });
    }
  }
  return entries;
}

// A cumulative model can already have head physics and unbound eye parameters.
// Only offer controls that drive this section's saved geometry or physics.
export function previewInputs(section, catalog) {
  if (section !== 'body-nine-axis' && section !== 'facial-rig') return nineAxisPresetEntries(catalog);
  const entries = new Map();
  const usable = id => {
    const entry = catalog?.byId.get(id);
    return entry && !entry.reason && (entry.bindings.length || entry.physicsInput) && hasActiveSpan(entry);
  };
  const add = (id, control, axis) => {
    if (usable(id)) entries.set(id, { control, axis });
  };
  if (section === 'body-nine-axis') {
    for (const [axis, pose] of Object.entries(POSE_AXES.body)) {
      const input = poseInput(catalog, pose);
      if (input) add(input, axis, axis === 'Y' ? 'y' : 'x');
    }
  } else {
    add('ParamEyeBallX', 'gaze', 'x');
    add('ParamEyeBallY', 'gaze', 'y');
    add('ParamEyeLOpen', 'blink', null);
    add('ParamEyeROpen', 'blink', null);
  }
  return entries;
}

export function directMouseTarget({ min, max, default: rest }, t) {
  return rest + t * (t >= 0 ? max - rest : rest - min);
}

export function mouseDeltaSeconds(now, previous) {
  return previous === undefined ? 1 / 60 : Math.min(0.1, Math.max(0.001, (now - previous) / 1000));
}

export function smoothMouseValue(spec, current, target, dt, smoothing = DEFAULT_MOUSE_SMOOTHING) {
  if (!smoothing || Math.abs(target - current) <= (spec.max - spec.min) * 1e-4) return target;
  return current + (target - current) * -Math.expm1(-dt / (smoothing / 240));
}

// Hovering a key before selecting it should leave other axes in place.
export function isTrackingPointer(event) {
  return event.pointerType !== 'touch' && !event.target?.closest?.('#rig-params-list [data-key]');
}

// Only explicit Studio signal bindings use tracking units.
const signalScale = new Map([
  ['MousePositionX', 1], ['MousePositionY', 1],
  ['FaceAngleX', 30], ['FaceAngleY', 30], ['FaceAngleZ', 30],
  ['FacePositionX', 10], ['FacePositionY', 10], ['FacePositionZ', 10],
  ['EyeLeftX', 1], ['EyeRightX', 1], ['EyeLeftY', 1], ['EyeRightY', 1],
  ['Horizontal', 1], ['Vertical', 1],
]);

export function pointerSignal(settings, axis, point, reverse = false, signalName = undefined) {
  const sign = reverse ? -1 : 1;
  const scale = signalScale.get(settings[0]?.Input ?? signalName);
  if (scale) return point[axis] * scale * sign;
  const endpoints = settings.flatMap(s => [s.InputRangeLower, s.InputRangeUpper]);
  const min = Math.min(...endpoints), max = Math.max(...endpoints);
  return min + (point[axis] * sign + 1) * 0.5 * (max - min);
}

// Holds the displayed pose on interruption. A new snapshot starts at rest.
export class NineAxisFollow {
  constructor({ wake, apply, blocked }) {
    Object.assign(this, { wake, apply, blocked });
    this.configure(null);
    this.blurred = false;
    this.abortController = new AbortController();
    const { signal } = this.abortController;

    document.addEventListener('pointermove', event => this.pointerMove(event), { passive: true, signal });
    for (const event of ['pointerdown', 'pointercancel']) {
      document.addEventListener(event, () => this.stop(), { capture: true, passive: true, signal });
    }
    document.documentElement?.addEventListener('mouseleave', () => this.stop(), { passive: true, signal });
    document.addEventListener('focusin', event => {
      if (headRollInputBlocked(event.target)) this.stop();
    }, { signal });
    window.addEventListener('blur', () => { this.blurred = true; this.stop(); }, { signal });
    window.addEventListener('focus', () => { this.blurred = false; }, { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); }, { signal });
  }

  dispose() {
    this.configure(null);
    this.abortController.abort();
  }

  configure(catalog, entries = nineAxisPresetEntries(catalog), params = {}) {
    this.stop();
    this.params = params;
    this.entries = entries;
    this.catalog = catalog;
  }

  stop() {
    this.pointer = null;
    this.lastTime = undefined;
  }

  get pending() {
    return !!this.pointer;
  }

  inputBlocked(target) {
    return this.blurred || this.blocked() || headRollInputBlocked(target);
  }

  pointerMove(event) {
    if (!this.entries.size || !isTrackingPointer(event)) return;
    if (event.buttons || this.inputBlocked(event.target)) {
      this.stop();
      return;
    }
    const width = window.innerWidth, height = window.innerHeight;
    if (!width || !height) { this.stop(); return; }
    this.pointer = headPointerPosition(event.clientX, event.clientY, width, height);
    this.wake();
  }

  tick(now) {
    if (!this.pending) return false;
    if (this.inputBlocked(document.activeElement)) {
      this.stop();
      return false;
    }
    const dt = mouseDeltaSeconds(now, this.lastTime);
    this.lastTime = now;
    const next = {};
    let settled = true;
    for (const [id, { axis }] of this.entries) {
      const entry = this.catalog.byId.get(id);
      const range = activeParameterRange(entry);
      const target = directMouseTarget(range, this.pointer[axis]);
      const value = smoothMouseValue(range, this.params[id] ?? entry.spec.default, target, dt);
      next[id] = clampParameter(range, value);
      if (next[id] !== target) settled = false;
    }
    if (settled) this.stop();
    this.params = next;
    this.apply(next);
    return true;
  }
}
