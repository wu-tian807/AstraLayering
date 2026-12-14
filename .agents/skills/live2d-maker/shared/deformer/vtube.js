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
