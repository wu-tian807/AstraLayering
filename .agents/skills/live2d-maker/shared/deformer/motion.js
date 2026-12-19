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

function fadeTime(ref, curve, meta, direction) {
  const field = direction === 'fadeIn' ? 'FadeInTime' : 'FadeOutTime';
  return ref[direction] ?? (curve[field] >= 0 ? curve[field] : meta[field] >= 0 ? meta[field] : 0.25);
}
const ramp = (elapsed, duration) => duration ? Math.min(1, Math.max(0, elapsed / duration)) : 1;

// A trigger's exported filename uses the manifest ID, even when several
// entries read the same source clip. VTS animations share a playback slot.
export const triggerFile = id => id + '.motion3.json';
export const hotkeyFile = file => file.replaceAll('\\', '/').split('/').at(-1);

export function createMotionPlayer(motionsDoc, animationsMap, vtube) {
  const triggers = new Map();
  if (Array.isArray(vtube?.Hotkeys)) for (const key of vtube.Hotkeys) {
    if (key?.Action !== 'TriggerAnimation' || key.IsActive === false || typeof key.File !== 'string') continue;
    const file = hotkeyFile(key.File);
    if (!triggers.has(file)) triggers.set(file, key);
  }
  const entries = validateMotionDocument(motionsDoc).motions.map(ref => {
    const doc = animationsMap.get(ref.source);
    if (!doc) throw Error('Missing animation: ' + ref.source);
    const { Meta, Curves } = parseMotion3(doc);
    const tracks = Curves.filter(c => c.Target === 'Parameter').map(curve => ({
      curve, fadeIn: fadeTime(ref, curve, Meta, 'fadeIn'), fadeOut: fadeTime(ref, curve, Meta, 'fadeOut'),
    }));
    const loop = ref.loop ?? ref.role === 'idle';
    const hotkey = ref.role === 'trigger' && triggers.get(triggerFile(ref.id));
    const hold = !loop && hotkey?.StopsOnLastFrame === true;
    const descriptor = Object.freeze({
      ...(hold ? { hold: true } : {}),
      id: ref.id,
      name: ref.name || ref.id,
      role: ref.role,
      source: ref.source,
      blend: ref.blend ?? 'override',
      loop,
      duration: Meta.Duration,
      params: Object.freeze([...new Set(tracks.map(track => track.curve.Id))]),
    });
    return { ref, descriptor, tracks, meta: Meta, loop, hold, exclusive: !!hotkey, time: 0, enabled: ref.role === 'idle', playing: false };
  });
  // Apply triggers on top of all idle tracks, retaining manifest order within each role.
  entries.sort((a, b) => Number(a.ref.role === 'trigger') - Number(b.ref.role === 'trigger'));
  const descriptors = Object.freeze(entries.map(e => e.descriptor));
  const start = entry => Object.assign(entry, { time: 0, stoppedAt: undefined, playing: true });
  const active = e => e.playing && (e.ref.role !== 'idle' || (player.idleEnabled && e.enabled));
  const held = e => e.hold && e.time >= e.meta.Duration && e.stoppedAt === undefined;
  function expired(e) {
    return (!e.loop && !e.hold && e.time >= e.meta.Duration) ||
      (e.stoppedAt !== undefined && e.tracks.every(track => e.time - e.stoppedAt >= track.fadeOut));
  }
  const player = {
    idleEnabled: true,
    get playing() { return entries.some(e => active(e) && !held(e)); },
    reset() {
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
        time: e.time,
      }));
    },
    tracks() {
      return entries.map(e => ({
        ...e.descriptor,
        params: [...e.descriptor.params],
        enabled: e.enabled,
        playing: active(e),
        ...(active(e) && held(e) ? { held: true } : {}),
        time: e.time,
      }));
    },
    trigger(id) {
      const e = entries.find(e => e.ref.id === id && e.ref.role === 'trigger');
      if (!e) throw Error('Unknown trigger: ' + id);
      if (e.exclusive) {
        const cancel = e.hold && active(e) && e.stoppedAt === undefined;
        for (const other of entries) if (other.exclusive) other.playing = false;
        if (cancel) return;
      }
      start(e);
    },
    stop(id) {
      const e = entries.find(e => e.ref.id === id);
      if (!e?.playing || e.stoppedAt !== undefined) return;
      e.stoppedAt = e.time;
      if (expired(e)) e.playing = false;
    },
    step(dt) {
      if (!Number.isFinite(dt) || dt < 0) throw Error('Expected a non-negative time step');
      for (const e of entries) if (active(e)) {
        if (held(e)) continue;
        e.time += dt;
        if (e.hold && e.stoppedAt === undefined) e.time = Math.min(e.time, e.meta.Duration);
        if (expired(e)) e.playing = false;
      }
    },
    apply(values, defaults = {}) {
      for (const e of entries) if (active(e)) {
        const { ref, time, loop, meta, stoppedAt } = e;
        for (const { curve, fadeIn, fadeOut } of e.tracks) {
          const id = curve.Id, neutral = Object.hasOwn(defaults, id) ? defaults[id] : 0;
          const base = Object.hasOwn(values, id) ? values[id] : neutral;
          let weight = ramp(stoppedAt ?? time, e.hold ? Math.min(fadeIn, meta.Duration) : fadeIn);
          if (!loop && !e.hold) weight *= ramp(meta.Duration - time, fadeOut);
          if (stoppedAt !== undefined) weight *= 1 - ramp(time - stoppedAt, fadeOut);
          const target = evaluateMotion3Curve(curve, time, meta.Duration, loop, meta.AreBeziersRestricted);
          values[id] = base + weight * (target - (ref.blend === 'add' ? neutral : base));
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
