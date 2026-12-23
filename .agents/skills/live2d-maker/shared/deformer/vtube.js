import { validateVTube } from './validate.js';

function clampRange(value, a, b) {
  return Math.max(Math.min(a, b), Math.min(Math.max(a, b), value));
}

function mapSettings(settings, inputs, { baseParams, dt, blink, breath }, previous) {
  if (dt !== undefined && (!Number.isFinite(dt) || dt < 0)) {
    throw new RangeError('Expected a finite nonnegative dt');
  }
  if (blink !== undefined && !Number.isFinite(blink)) throw new RangeError('Expected a finite blink value');
  if (breath !== undefined && !Number.isFinite(breath)) throw new RangeError('Expected a finite breath value');
  const result = new Map(Object.entries(baseParams ?? {}));
  const updates = new Map();
  for (const [i, setting] of settings.entries()) {
    const key = setting.Input;
    if (!Object.hasOwn(inputs, key) || inputs[key] === undefined) continue;
    let value = inputs[key];
    if (!Number.isFinite(value)) throw new RangeError('Expected a finite tracking input ' + key);
    const { InputRangeLower: lo, InputRangeUpper: hi, OutputRangeLower: start, OutputRangeUpper: end } = setting;
    if (setting.ClampInput) value = clampRange(value, lo, hi);
    const t = (value - lo) / (hi - lo);
    let out = start === end ? start : start + t * (end - start);
    if (setting.UseBlinking && blink !== undefined) out *= blink;
    if (setting.UseBreathing && breath !== undefined) out += breath;
    if (setting.ClampOutput) out = clampRange(out, start, end);
    if (!Number.isFinite(out)) throw new RangeError('Tracking output exceeds numeric range for ' + key);
    if (previous?.has(i) && dt > 0 && setting.Smoothing > 0) {
      const tau = setting.Smoothing / 240;
      const alpha = -Math.expm1(-dt / tau);
      out = previous.get(i) * (1 - alpha) + out * alpha;
    }
    if (previous) updates.set(i, out);
    result.set(setting.OutputLive2D, out);
  }
  // A bad input later in the frame must not advance earlier filters.
  for (const [i, out] of updates) previous.set(i, out);
  return Object.fromEntries(result);
}

export function evaluateVTubeMapping(vtubeDoc, inputs, options = {}) {
  const { ParameterSettings } = validateVTube(vtubeDoc, options.parameterDoc);
  return mapSettings(ParameterSettings, inputs, options);
}

export function createVTubeMapper(vtubeDoc, options = {}) {
  const { ParameterSettings } = validateVTube(vtubeDoc, options.parameterDoc);
  const previous = new Map();
  return {
    map(inputs, options = {}) { return mapSettings(ParameterSettings, inputs, options, previous); },
    reset() { previous.clear(); },
  };
}

const DEFAULT_POSITION_MOVEMENT = Object.freeze({
  Use: false, X: 0, Y: 0, Z: 0, SmoothingX: 0, SmoothingY: 0, SmoothingZ: 0,
});
const IDENTITY_TRANSFORM = Object.freeze({ x: 0, y: 0, scale: 1 });
const POSITION_XY_SCALE = 0.006;
const POSITION_Z_SCALE = 0.004;

export function normalizePositionMovement(vtubeDoc) {
  const raw = vtubeDoc?.ModelPositionMovement;
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_POSITION_MOVEMENT };
  const num = (v, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const smooth = v => Math.max(0, num(v, 0));
  return {
    Use: raw.Use === true,
    X: num(raw.X),
    Y: num(raw.Y),
    Z: num(raw.Z),
    SmoothingX: smooth(raw.SmoothingX),
    SmoothingY: smooth(raw.SmoothingY),
    SmoothingZ: smooth(raw.SmoothingZ),
  };
}

function smoothAxis(previous, target, smoothing, dt) {
  if (previous === undefined || !(dt > 0) || !(smoothing > 0)) return target;
  const tau = smoothing / 240;
  const alpha = -Math.expm1(-dt / tau);
  return previous * (1 - alpha) + target * alpha;
}

export function createPositionMovementMapper(vtubeDoc) {
  const config = normalizePositionMovement(vtubeDoc);
  const active = Boolean(config.Use && (config.X !== 0 || config.Y !== 0 || config.Z !== 0));
  let prevX, prevY, prevZ;
  return {
    active,
    config,
    map(inputs = {}, options = {}) {
      if (!active) return { ...IDENTITY_TRANSFORM };
      const dt = options.dt;
      if (dt !== undefined && (!Number.isFinite(dt) || dt < 0)) {
        throw new RangeError('Expected a finite nonnegative dt');
      }
      const read = key => {
        if (!Object.hasOwn(inputs, key) || inputs[key] === undefined) return 0;
        const v = inputs[key];
        if (!Number.isFinite(v)) throw new RangeError('Expected a finite tracking input ' + key);
        return v;
      };
      const nextX = smoothAxis(prevX, read('FacePositionX') * config.X * POSITION_XY_SCALE, config.SmoothingX, dt);
      const nextY = smoothAxis(prevY, read('FacePositionY') * config.Y * POSITION_XY_SCALE, config.SmoothingY, dt);
      const nextZ = smoothAxis(prevZ, read('FacePositionZ') * config.Z * POSITION_Z_SCALE, config.SmoothingZ, dt);
      prevX = nextX;
      prevY = nextY;
      prevZ = nextZ;
      return {
        x: nextX,
        y: nextY,
        scale: Math.max(0.25, Math.min(4, 1 + nextZ)),
      };
    },
    reset() {
      prevX = prevY = prevZ = undefined;
    },
  };
}

export function applyPositionMovementRect(rect, offset, canvasSize) {
  if (!rect || !offset) return rect;
  const x = offset.x || 0;
  const y = offset.y || 0;
  const scale = offset.scale || 1;
  if (x === 0 && y === 0 && scale === 1) return rect;
  const clampedScale = Math.max(0.25, Math.min(4, scale));
  const [cw, ch] = canvasSize;
  // +x moves model screen-right (camera frustum shifts left); +y moves model screen-up (canvas Y points down).
  const tx = x * cw;
  const ty = -y * ch;
  const cx = rect.x0 + rect.width / 2;
  const cy = rect.y0 + rect.height / 2;
  const width = rect.width / clampedScale;
  const height = rect.height / clampedScale;
  return {
    x0: cx - width / 2 - tx,
    y0: cy - height / 2 - ty,
    width,
    height,
  };
}
