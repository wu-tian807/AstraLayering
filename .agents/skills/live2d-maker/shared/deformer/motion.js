import { motionCounts, validateMotion3Document, validateMotionDocument } from './validate.js';

function compileCurve(curve) {
  const data = curve.Segments, ends = [];
  for (let i = 2; i < data.length;) {
    i += data[i] === 1 ? 7 : 3;
    ends.push(i - 2);
  }
  return { ...curve, ends };
}

export function parseMotion3(doc) {
  const checked = validateMotion3Document(doc);
  return { ...checked, Curves: checked.Curves.map(compileCurve) };
}

function cubic(a, b, c, d, u) {
  const v = 1 - u;
  return v * v * v * a + 3 * v * v * u * b + 3 * v * u * u * c + u * u * u * d;
}

export function evaluateMotion3Curve(curve, time, duration, loop = false, areBeziersRestricted = true) {
  const { Segments: data, ends } = curve.ends ? curve : compileCurve(curve);
  if (loop) time = duration > 0 ? ((time % duration) + duration) % duration : 0;
  if (time < data[0]) return data[1];
  // The right-hand segment owns a shared key, including an inverse step.
  let lo = 0, hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (data[ends[mid]] <= time) lo = mid + 1;
    else hi = mid;
  }
  if (lo === ends.length) return data.at(-1);
  const start = lo ? ends[lo - 1] : 0, end = ends[lo];
  const t0 = data[start], v0 = data[start + 1], t1 = data[end], v1 = data[end + 1];
  const type = data[start + 2];
  if (type === 2) return v0;
  if (type === 3) return v1;
  let u = (time - t0) / (t1 - t0);
  if (type === 0) return v0 + (v1 - v0) * u;
  if (!areBeziersRestricted && time > t0) {
    let left = 0, right = 1;
    for (let i = 0; i < 35; i++) {
      u = (left + right) / 2;
      if (cubic(t0, data[start + 3], data[start + 5], t1, u) < time) left = u;
      else right = u;
    }
  }
  return cubic(v0, data[start + 4], data[start + 6], v1, u);
}

// A negative Cubism fade inherits the motion setting. An explicit zero is a cut.
function fadeTime(...times) {
  return times.find(t => Number.isFinite(t) && t >= 0) ?? 1;
}
const ramp = (elapsed, duration) => duration ? Math.min(1, Math.max(0, elapsed / duration)) : 1;
export const ease = (elapsed, duration) => (1 - Math.cos(Math.PI * ramp(elapsed, duration))) / 2;

// A trigger's exported filename uses the manifest ID, even when several
// entries read the same source clip.
export const triggerFile = id => id + '.motion3.json';
export const hotkeyFile = file => file.trim().replaceAll('\\', '/').split('/').at(-1);

export function hotkeysByFile(vtube, action) {
  const triggers = new Map();
  if (Array.isArray(vtube?.Hotkeys)) for (const key of vtube.Hotkeys) {
    if (key?.Action !== action || key.IsActive === false || typeof key.File !== 'string') continue;
    const file = hotkeyFile(key.File).toLowerCase();
    if (!triggers.has(file)) triggers.set(file, key);
  }
  return triggers;
}

export function motionHotkeys(doc, vtube) {
  const triggers = hotkeysByFile(vtube, 'TriggerAnimation');
  return new Map(doc.motions.filter(ref => ref.role === 'trigger')
    .map(ref => [ref.id, triggers.get(triggerFile(ref.id).toLowerCase())]).filter(([, key]) => key));
}

export const partIdForLayer = uuid => 'Part_' + uuid.replace(/[{}-]/g, '').toLowerCase();

// Core multiplies the full chain of parent part opacities into each drawable.
// Preserve the KRA paint stack and clipping source, and fade the composite only once.
export function applyMotionAppearance(frame, layers, appearance) {
  if (!appearance) return frame;
  const { parts, opacity } = appearance;
  if (!parts.size) return opacity === 1 ? frame : { ...frame, modelOpacity: opacity };
  const byId = new Map(layers.map(l => [l.uuid, l]));
  const weights = new Map();
  function weight(id) {
    if (weights.has(id)) return weights.get(id);
    const layer = byId.get(id);
    if (!layer) return 1;
    const value = (parts.get(partIdForLayer(id)) ?? 1) * weight(layer.parentUuid);
    weights.set(id, value);
    return value;
  }
  return { ...frame, modelOpacity: opacity, drawables: frame.drawables.map(d => {
    const w = weight(byId.get(d.id)?.parentUuid);
    return w === 1 ? d : { ...d, visible: d.visible && w > 0, opacity: d.opacity * w, maskOpacity: d.maskOpacity ?? d.opacity };
  }) };
}

export function standardParameterGroups(ids) {
  const runtime = new Set(ids);
  const groups = [];
  if (runtime.has('ParamEyeLOpen') && runtime.has('ParamEyeROpen')) {
    groups.push({ Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] });
  }
  if (runtime.has('ParamMouthOpenY')) groups.push({ Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] });
  return groups;
}

// A Model effect modulates an explicit parameter curve, or supplies its value
// directly for members of the group which have no parameter curve.
function parameterTracks(curves, groups) {
  const params = new Map(curves.filter(c => c.Target === 'Parameter').map(c => [c.Id, { id: c.Id, curve: c }]));
  for (const group of groups) {
    const effect = curves.find(c => c.Target === 'Model' && c.Id === group.Name);
    if (!effect) continue;
    for (const id of group.Ids) {
      if (params.has(id)) params.get(id).effect = effect;
      else params.set(id, { id, curve: effect });
    }
  }
  return [...params.values()];
}
const sample = (e, curve) => evaluateMotion3Curve(curve, e.time, e.meta.Duration, e.loop, e.meta.AreBeziersRestricted);
function sampleTrack(e, track) {
  const value = sample(e, track.curve);
  if (!track.effect) return value;
  const effect = sample(e, track.effect);
  return track.effect.Id === 'EyeBlink' ? value * effect : value + effect;
}

export function createMotionPlayer(motionsDoc, animationsMap, vtube, parameters) {
  const manifest = validateMotionDocument(motionsDoc);
  const triggers = motionHotkeys(manifest, vtube);
  const groups = standardParameterGroups(parameters?.parameters.map(p => p.id) ??
    ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthOpenY']);
  const entries = manifest.motions.map(ref => {
    const doc = animationsMap.get(ref.source);
    if (!doc) throw Error('Missing animation: ' + ref.source);
    const { Meta, Curves, UserData = [] } = parseMotion3(doc);
    const loop = ref.loop ?? ref.role === 'idle';
    const hotkey = triggers.get(ref.id);
    const hold = !loop && hotkey?.StopsOnLastFrame === true;
    const fade = hotkey?.FadeSecondsAmount;
    // A hotkey supplies a motion-wide transition. Preserve authored per-curve
    // fades, and keep the natural tail of a one-shot independent of cancellation.
    const tracks = parameterTracks(Curves, groups).map(({ id, curve, effect }) => ({
      id, curve, effect,
      fadeIn: fadeTime(curve.FadeInTime, fade, ref.fadeIn, Meta.FadeInTime),
      fadeOut: fadeTime(curve.FadeOutTime, ref.fadeOut, Meta.FadeOutTime),
      release: fadeTime(curve.FadeOutTime, fade, ref.fadeOut, Meta.FadeOutTime),
    }));
    const settle = hold ? Math.max(Meta.Duration, ...tracks.map(t => t.fadeIn)) : 0;
    const descriptor = Object.freeze({
      ...(hold ? { hold: true } : {}),
      id: ref.id,
      name: ref.name || ref.id,
      role: ref.role,
      source: ref.source,
      blend: ref.blend ?? 'override',
      loop,
      duration: Meta.Duration,
      fadeIn: Math.max(0, ...tracks.map(t => t.fadeIn)),
      fadeOut: Math.max(0, ...tracks.map(t => hold || loop ? t.release : t.fadeOut)),
      parts: Object.freeze(Curves.filter(c => c.Target === 'PartOpacity').map(c => c.Id)),
      params: Object.freeze(tracks.map(track => track.id)),
    });
    const events = UserData.filter(ev => ev.Time >= 0 && ev.Time <= Meta.Duration).sort((a, b) => a.Time - b.Time);
    const opacity = Curves.filter(c => c.Target === 'PartOpacity' || (c.Target === 'Model' && c.Id === 'Opacity'));
    return { ref, descriptor, tracks, events, opacity, meta: Meta, loop, hold, settle, exclusive: !!hotkey, time: 0, enabled: ref.role === 'idle', playing: false };
  });
  // Apply triggers on top of all idle tracks, retaining manifest order within each role.
  entries.sort((a, b) => Number(a.ref.role === 'trigger') - Number(b.ref.role === 'trigger'));
  const descriptors = Object.freeze(entries.map(e => e.descriptor));
  const start = entry => Object.assign(entry, { time: 0, started: false, stoppedAt: undefined, playing: true });
  const active = e => e.playing && (e.ref.role !== 'idle' || (player.idleEnabled && e.enabled));
  const held = e => e.hold && e.time >= e.settle && e.stoppedAt === undefined;
  const sampleTime = e => e.hold ? Math.min(e.time, e.meta.Duration) : e.time;
  const enterTime = (e, track) => Math.min(track.fadeIn, e.loop || e.hold ? Infinity : e.meta.Duration);
  // Only the trigger's contribution is frozen on interruption. Keep the live
  // base and additive neutral separate so tracking and idle continue underneath.
  let outgoing = new Map(), elapsed = 0;
  const current = () => entries.find(e => e.exclusive && e.playing);
  function slot() {
    const result = new Map();
    for (const [id, from] of outgoing) {
      const w = 1 - ease(elapsed, from.duration);
      if (w > 0) result.set(id, { value: from.value * w, override: from.override * w,
        add: from.add * w, duration: from.duration - elapsed });
    }
    const e = current();
    if (!e) return result;
    for (const track of e.tracks) {
      const { id, fadeOut } = track;
      const from = outgoing.get(id);
      const target = sampleTrack(e, track);
      const w = ease(e.time, enterTime(e, track));
      const tail = e.hold || e.loop ? 1 : ease(e.meta.Duration - e.time, fadeOut);
      const add = e.ref.blend === 'add';
      // Shared parameters interpolate once, without dipping through the
      // neutral pose or depending on which clip occurs first in the manifest.
      result.set(id, {
        value: ((from?.value ?? 0) * (1 - w) + target * w) * tail,
        override: ((from?.override ?? 0) * (1 - w) + (add ? 0 : w)) * tail,
        add: ((from?.add ?? 0) * (1 - w) + (add ? w : 0)) * tail,
        duration: track.release,
      });
    }
    return result;
  }
  function replace(next) {
    const previous = current();
    outgoing = slot();
    if (previous) previous.playing = false;
    elapsed = 0;
    // Retain a shared starting value for as long as the incoming fade needs it.
    for (const track of next?.tracks ?? []) {
      const from = outgoing.get(track.id);
      if (from) from.duration = enterTime(next, track);
    }
    for (const [id, from] of outgoing) if (!from.duration) outgoing.delete(id);
    if (next) start(next);
  }
  function expired(e) {
    return (!e.loop && !e.hold && e.time >= e.meta.Duration) ||
      (e.stoppedAt !== undefined && e.tracks.every(track => e.time - e.stoppedAt >= track.fadeOut));
  }
  const player = {
    idleEnabled: true,
    onEvent: undefined,
    get playing() { return outgoing.size > 0 || entries.some(e => active(e) && !held(e)); },
    reset() {
      outgoing.clear();
      for (const e of entries) {
        e.enabled = e.ref.role === 'idle';
        if (e.enabled) start(e);
        else Object.assign(e, { time: 0, stoppedAt: undefined, playing: false });
      }
    },
    restartIdle() {
      for (const e of entries) {
        if (e.ref.role !== 'idle') continue;
        if (e.enabled) start(e);
        else Object.assign(e, { time: 0, stoppedAt: undefined, playing: false });
      }
    },
    setIdleTrackEnabled(id, enabled) {
      const e = entries.find(item => item.ref.id === id && item.ref.role === 'idle');
      if (!e) return;
      e.enabled = Boolean(enabled);
      if (e.enabled) start(e);
      else Object.assign(e, { playing: false, stoppedAt: undefined, time: 0 });
    },
    isIdleTrackEnabled(id) {
      return !!entries.find(item => item.ref.id === id && item.ref.role === 'idle')?.enabled;
    },
    descriptors() { return descriptors; },
    state() {
      return entries.map(e => ({
        id: e.ref.id,
        role: e.ref.role,
        enabled: e.enabled,
        playing: active(e),
        ...(active(e) && held(e) ? { held: true } : {}),
        time: sampleTime(e),
      }));
    },
    tracks() {
      return entries.map(e => ({
        ...e.descriptor,
        params: [...e.descriptor.params],
        enabled: e.enabled,
        playing: active(e),
        ...(active(e) && held(e) ? { held: true } : {}),
        time: sampleTime(e),
      }));
    },
    trigger(id) {
      const e = entries.find(e => e.ref.id === id && e.ref.role === 'trigger');
      if (!e) throw Error('Unknown trigger: ' + id);
      if (e.exclusive) return replace(e.hold && active(e) ? null : e);
      start(e);
    },
    stop(id) {
      const e = entries.find(e => e.ref.id === id);
      if (!e?.playing || e.stoppedAt !== undefined) return;
      if (e.exclusive) return replace(null);
      e.stoppedAt = e.time;
      if (expired(e)) e.playing = false;
    },
    step(dt) {
      if (!Number.isFinite(dt) || dt < 0) throw Error('Expected a non-negative time step');
      if (outgoing.size) {
        elapsed += dt;
        for (const [id, from] of outgoing) if (elapsed >= from.duration) outgoing.delete(id);
      }
      const pending = [];
      for (const e of entries) if (active(e)) {
        if (held(e)) continue;
        const before = e.time;
        e.time = Math.min(before + dt, e.hold ? e.settle : Infinity);
        if (this.onEvent && e.events.length && e.stoppedAt === undefined) {
          const duration = e.meta.Duration;
          const last = e.loop ? Math.floor(e.time / duration) : 0;
          for (let i = e.loop ? Math.floor(before / duration) : 0; i <= last; i++) {
            for (const ev of e.events) {
              const t = i * duration + ev.Time;
              if ((t > before || (!e.started && t === 0)) && t <= e.time) {
                pending.push({ offset: t - before, event: { id: e.ref.id, time: ev.Time, value: ev.Value, iteration: i } });
              }
            }
          }
        }
        e.started = true;
        if (expired(e)) e.playing = false;
      }
      for (const { event } of pending.sort((a, b) => a.offset - b.offset)) this.onEvent?.(event);
    },
    appearance(state = { opacity: 1, parts: new Map() }) {
      const read = e => {
        for (const curve of e.opacity) {
          const value = Math.max(0, Math.min(1, sample(e, curve)));
          if (curve.Target === 'Model') state.opacity = value;
          else state.parts.set(curve.Id, value);
        }
      };
      for (const e of entries) if (!e.exclusive && active(e)) read(e);
      const trigger = current();
      if (trigger) read(trigger);
      return state;
    },
    apply(values, defaults = {}, tracking, trace) {
      // Only actively driven channels supersede idle. A configured but idle
      // mapping must not silence an animation. Restore tracking before triggers.
      function applyTrack(e) {
        const { ref, time, loop, meta, stoppedAt } = e;
        for (const track of e.tracks) {
          const { id, fadeIn, fadeOut } = track;
          const neutral = Object.hasOwn(defaults, id) ? defaults[id] : 0;
          const base = Object.hasOwn(values, id) ? values[id] : neutral;
          let weight = ease(stoppedAt ?? time, fadeIn);
          if (!loop) weight *= ease(meta.Duration - time, fadeOut);
          if (stoppedAt !== undefined) weight *= 1 - ease(time - stoppedAt, fadeOut);
          const target = sampleTrack(e, track);
          values[id] = base + weight * (target - (ref.blend === 'add' ? neutral : base));
          if (weight) trace?.(id, ref.role, values[id], ref.name || ref.id);
        }
      }
      for (const e of entries) if (e.ref.role === 'idle' && active(e)) applyTrack(e);
      if (tracking) for (const [id, value] of Object.entries(tracking)) {
        values[id] = value;
        trace?.(id, 'tracking', value);
      }
      for (const e of entries) if (e.ref.role === 'trigger' && !e.exclusive && active(e)) applyTrack(e);
      const trigger = current();
      for (const [id, mix] of slot()) {
        const neutral = defaults[id] ?? 0, base = values[id] ?? neutral;
        values[id] = base * (1 - mix.override) + mix.value - neutral * mix.add;
        if (trace && (mix.override || mix.add)) {
          const owner = trigger?.descriptor.params.includes(id) ? trigger : undefined;
          trace(id, 'trigger', values[id], owner?.descriptor.name);
        }
      }
      return values;
    },
  };
  player.reset();
  return player;
}

// Cubism times are seconds. Resolve the common period on a microsecond grid
// and refuse impractically large expansions before allocating the output.
function commonDurationTicks(entries) {
  function gcd(a, b) {
    while (b) [a, b] = [b, a % b];
    return a;
  }
  let period = 1;
  for (const { doc } of entries) {
    const ticks = Math.round(doc.Meta.Duration * 1e6);
    if (!ticks || !Number.isSafeInteger(ticks)) throw Error('Invalid idle period');
    period = period / gcd(period, ticks) * ticks;
    if (!Number.isSafeInteger(period)) throw Error('Idle periods have no practical common duration');
  }
  return period;
}

function tileCurve(curve, meta, durationTicks, repeats, restricted) {
  const data = curve.Segments;
  const output = [0, data[1]];
  for (let k = 0; k < repeats; k++) {
    const offset = (k * durationTicks) / 1e6;
    const end = ((k + 1) * durationTicks) / 1e6;
    const shiftEnd = time => (time === meta.Duration ? end : Math.min(end, offset + time));
    if (k && output.at(-1) !== data[1]) output.push(2, offset, data[1]);
    if (data[0] > 0) output.push(2, shiftEnd(data[0]), data[1]);
    for (let i = 2; i < data.length;) {
      const type = data[i++];
      output.push(type);
      if (type === 1) {
        // Restricted curves ignore handle times. Reconstruct them when mixed
        // with unrestricted curves so their timing survives the flag change.
        const t = data[i - 3], span = data[i + 4] - t;
        const convert = meta.AreBeziersRestricted && !restricted;
        output.push(offset + (convert ? t + span / 3 : data[i]), data[i + 1],
          offset + (convert ? t + 2 * span / 3 : data[i + 2]), data[i + 3]);
        i += 4;
      }
      output.push(shiftEnd(data[i]), data[i + 1]);
      i += 2;
    }
    if (data.at(-2) < meta.Duration) output.push(2, end, data.at(-1));
  }
  return { ...curve, Segments: output };
}

function evaluateLeftLimit(curve, time, duration, areBeziersRestricted) {
  const { Segments: data, ends } = curve.ends ? curve : compileCurve(curve);
  if (time <= data[0]) return data[1];
  let chosen = -1;
  for (let idx = 0; idx < ends.length; idx++) {
    const start = idx ? ends[idx - 1] : 0;
    if (data[start] < time) chosen = idx;
    else break;
  }
  if (chosen < 0) return data[1];
  const start = chosen ? ends[chosen - 1] : 0, end = ends[chosen];
  const t0 = data[start], v0 = data[start + 1], t1 = data[end], v1 = data[end + 1];
  if (time > t1) return v1;
  const type = data[start + 2];
  if (type === 2) return v0;
  if (type === 3) return v1;
  if (time === t1) return v1;
  let u = (time - t0) / (t1 - t0);
  if (type === 0) return v0 + (v1 - v0) * u;
  if (!areBeziersRestricted) {
    let left = 0, right = 1;
    for (let i = 0; i < 35; i++) {
      u = (left + right) / 2;
      if (cubic(t0, data[start + 3], data[start + 5], t1, u) < time) left = u;
      else right = u;
    }
  }
  return cubic(v0, data[start + 4], data[start + 6], v1, u);
}

function collectDiscontinuities(curves, duration) {
  const points = new Set();
  for (const curve of curves) {
    const { Segments: data, ends } = curve;
    for (let idx = 0; idx < ends.length; idx++) {
      const start = idx ? ends[idx - 1] : 0, end = ends[idx];
      const t0 = data[start], t1 = data[end], type = data[start + 2];
      if (type === 2 || type === 3 || t0 === t1) {
        if (t0 > 0 && t0 <= duration) points.add(t0);
        if (t1 > 0 && t1 <= duration) points.add(t1);
      }
    }
  }
  return points;
}

export function mergeIdleMotions(entries, defaults = {}) {
  if (!entries.length) throw Error('Expected at least one idle animation');
  if (entries.length === 1) return entries[0].doc;
  const periodTicks = commonDurationTicks(entries);
  const Duration = periodTicks / 1e6;
  const Fps = Math.max(...entries.map(e => e.doc.Meta.Fps));
  const AreBeziersRestricted = entries.every(e => e.doc.Meta.AreBeziersRestricted);
  const tracks = new Map(), UserData = [];
  let budget = 2_000_000;
  for (const { ref, doc } of entries) {
    const durationTicks = Math.round(doc.Meta.Duration * 1e6);
    const repeats = ref.loop === false ? 1 : Math.round(periodTicks / durationTicks);
    const counts = motionCounts(doc.Curves, doc.UserData);
    budget -= repeats * (1 + counts.TotalPointCount + counts.UserDataCount);
    if (budget < 0) throw Error('Idle periods produce too many points');
    for (const curve of doc.Curves) {
      const key = JSON.stringify([curve.Target, curve.Id]);
      if (curve.Segments.at(-2) > doc.Meta.Duration && repeats > 1) throw Error('Curve exceeds idle period: ' + curve.Id);
      const track = tileCurve(curve, doc.Meta, durationTicks, repeats, AreBeziersRestricted);
      if (!tracks.has(key) || ref.blend !== 'add') tracks.set(key, [track]);
      else tracks.get(key).push(track);
    }
    for (let k = 0; k < repeats; k++) {
      const offset = (k * durationTicks) / 1e6;
      for (const event of doc.UserData ?? []) UserData.push({ ...event, Time: offset + event.Time });
    }
  }
  // A standard motion has one curve per target. Only overlapping additive
  // tracks need sampling. Disjoint tracks keep their exact original segments.
  const Curves = [...tracks.values()].map(group => {
    if (group.length === 1) return group[0];
    const curves = group.map(compileCurve), first = curves[0];
    const neutral = defaults[first.Id] ?? 0, Segments = [];
    const frames = Math.ceil(Duration * Fps);
    const jumps = collectDiscontinuities(curves, Duration);
    budget -= frames + 1 + jumps.size;
    if (budget < 0) throw Error('Too many additive idle samples');
    const sampleSet = new Set(jumps);
    for (let i = 0; i <= frames; i++) sampleSet.add(Math.min(i / Fps, Duration));
    const sampleTimes = [...sampleSet].sort((a, b) => a - b);
    for (const t of sampleTimes) {
      let rightValue = neutral;
      for (const c of curves) rightValue += evaluateMotion3Curve(c, t, Duration, false, AreBeziersRestricted) - neutral;
      if (t > 0 && jumps.has(t)) {
        let leftValue = neutral;
        for (const c of curves) leftValue += evaluateLeftLimit(c, t, Duration, AreBeziersRestricted) - neutral;
        if (Math.abs(leftValue - rightValue) > 1e-9) {
          if (Segments.length) Segments.push(0);
          Segments.push(t, leftValue, 2, t, rightValue);
          continue;
        }
      }
      if (Segments.length) Segments.push(0);
      Segments.push(t, rightValue);
    }
    return { ...group[0], Segments };
  });
  // The Cubism SDK consumes the three target groups sequentially.
  const order = { Model: 0, Parameter: 1, PartOpacity: 2 };
  Curves.sort((a, b) => order[a.Target] - order[b.Target]);
  UserData.sort((a, b) => a.Time - b.Time);
  return validateMotion3Document({ Version: 3, Meta: { Duration, Fps, Loop: true, AreBeziersRestricted },
    Curves, ...(UserData.length && { UserData }) });
}
