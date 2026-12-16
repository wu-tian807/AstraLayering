import { buildParameterCatalog, clampParameter } from '../../deformer/parameter-catalog.js';
import { createMotionPlayer } from '../../deformer/motion.js';
import { createPhysicsRuntime } from '../../deformer/physics.js';
import { createVTubeMapper } from '../../deformer/vtube.js';
import { trackingMap, movementModes, type BodyDirections } from '../../deformer/tracking.ts';
import type { StepSnapshot, Vec2 } from '../../deformer/types.js';
import type { RenderFrame } from '../rig-preview.ts';
import { summarizePhysics } from './observations.ts';

type Values = Record<string, number>;
export type Key = { label?: string; time?: number; params?: Values; signals?: Values };
export type PreviewScope = { lockedIds?: readonly string[]; bodyMapping?: boolean; editablePhysics?: string };
export type PreviewOptions = { candidate?: BodyDirections; isolate?: boolean; window?: Vec2 };
export const fps = 60;

// Shape-preserving cubic Hermite interpolation on non-uniform time keys.
// Zero endpoint velocity, and zero velocity at a hold or change of direction.
// The weighted harmonic mean preserves motion through same-direction keys.
function trajectory(ticks: number[], values: number[]) {
  const spans = ticks.slice(1).map((tick, i) => tick - ticks[i]);
  const slopes = spans.map((span, i) => (values[i + 1] - values[i]) / span);
  const tangents = ticks.map((_, i) => {
    if (!i || i === ticks.length - 1) return 0;
    const left = slopes[i - 1], right = slopes[i];
    if (!left || !right || Math.sign(left) !== Math.sign(right)) return 0;
    const a = 2 * spans[i] + spans[i - 1], b = spans[i] + 2 * spans[i - 1];
    return (a + b) / (a / left + b / right);
  });
  return (i: number, tick: number) => {
    if (tick === ticks[i]) return values[i];
    const h = spans[i - 1], t = (tick - ticks[i - 1]) / h;
    const start = values[i - 1], end = values[i];
    return start + (end - start) * t * t * (3 - 2 * t)
      + h * t * (1 - t) * ((1 - t) * tangents[i - 1] - t * tangents[i]);
  };
}

export function planPreview(snapshot: StepSnapshot, keys: Key[], scope: PreviewScope = {}, options: PreviewOptions = {}) {
  const { candidate, isolate, window } = options;
  if (!Array.isArray(keys) || !keys.length || keys.length > 16 || !keys[0]) throw Error('Expected 1–16 frames');
  const timed = keys[0].time !== undefined;
  const tracking = keys[0].signals !== undefined;
  if (window !== undefined && (!timed || !Array.isArray(window) || window.length !== 2 ||
    !window.every(Number.isFinite) || window[0] < 0 || window[0] >= window[1])) {
    throw Error('Use window [start, end] in increasing nonnegative seconds with timed frames');
  }
  if (isolate && (!scope.editablePhysics || timed || tracking)) {
    throw Error('Isolate requires static params and an editable physics source');
  }
  if (candidate !== undefined && (!scope.bodyMapping || !tracking || !candidate ||
    typeof candidate.reverseX !== 'boolean' || typeof candidate.reverseZ !== 'boolean' || !movementModes.includes(candidate.movement))) {
    throw Error('Candidate mapping requires tracking signals and a body mapping preview');
  }
  const vtube = candidate ? trackingMap(snapshot.parameters, candidate) : snapshot.vtube;
  const catalog = buildParameterCatalog({ ...snapshot, vtube }, scope.lockedIds);
  const isolated = new Set(isolate ? snapshot.parameters.bindings
    .filter(b => b.source === scope.editablePhysics).flatMap(b => b.axes.map(a => a.parameterId)) : []);
  const values = keys.map(key => {
    const row = tracking ? key?.signals : key?.params;
    if (!row || typeof row !== 'object' || Array.isArray(row) || (tracking ? key.params : key.signals) !== undefined ||
      (key.label !== undefined && typeof key.label !== 'string') || (key.time !== undefined) !== timed) {
      throw Error('Use either params or signals for the entire sequence, with time on every key or none');
    }
    for (const [id, v] of Object.entries(row)) {
      const entry = catalog.byId.get(id);
      const editable = entry && (!entry.reason || (isolated.has(id) && !scope.lockedIds?.includes(id)));
      const valid = tracking ? catalog.signals.has(id) : editable && v >= entry.spec.min && v <= entry.spec.max;
      if (!valid || !Number.isFinite(v)) throw Error('Invalid input: ' + id + ' (inspect_paramaters)');
    }
    return row;
  });
  const names = [...new Set(values.flatMap(row => Object.keys(row)))];
  if (tracking && !names.length) throw Error('Expected a mapped tracking signal');
  const mapper = tracking ? createVTubeMapper({ ParameterSettings: catalog.settings }) : undefined;
  function drivers(input: Values, dt?: number) {
    if (!mapper) return input;
    const mapped = mapper.map(input, { dt });
    for (const id of Object.keys(mapped)) mapped[id] = clampParameter(catalog.byId.get(id)!.spec, mapped[id]);
    return mapped;
  }
  // Independent poses share no interpolation or filter history.
  if (!timed) {
    const frames = keys.map(({ label }, i) => {
      mapper?.reset();
      return { label, params: drivers(values[i]) };
    });
    return { frames, timed, sheet: frames.map((_, i) => i), tailTruncated: false, physics: undefined };
  }
  const ticks = keys.map(k => Math.round(k.time! * fps));
  if (ticks.length < 2 || keys[0].time !== 0 || keys.some((k, i) => !Number.isFinite(k.time) || k.time! > 12 ||
    (i > 0 && ticks[i] <= ticks[i - 1]))) throw Error('Use increasing times from 0 to at most 12 seconds, at least one frame apart');
  const solver = snapshot.physics && createPhysicsRuntime(snapshot.physics, snapshot.parameters);
  const player = snapshot.motions?.motions.some(ref => ref.role === 'idle')
    ? createMotionPlayer(snapshot.motions, snapshot.animations!) : undefined;
  const defaults = Object.fromEntries(snapshot.parameters.parameters.map(p => [p.id, p.default]));
  function animated(input: Values, dt: number) {
    const raw = drivers(input, 1 / fps);
    if (!player) return raw;
    player.step(dt);
    return player.apply({ ...raw }, defaults);
  }
  const frames: RenderFrame[] = [];
  // Missing channels hold the previous key, independently for each axis.
  const changes = ticks.map(() => false);
  const curves = names.map(id => {
    let value = tracking ? 0 : catalog.byId.get(id)!.spec.default;
    const samples = values.map(row => (value = row[id] ?? value));
    // A trailing hold can repeat the destination or omit it entirely.
    for (let i = 1; i < samples.length; i++) {
      if (samples[i] !== samples[i - 1]) changes[i] = true;
    }
    return { id, sample: trajectory(ticks, samples) };
  });
  // A window can focus on a pause before a later return. Only the interval
  // up to the start of that return can be used to estimate its resting pose.
  const through = window ? window[1] * fps + 1e-9 : Infinity;
  const arrival = changes.findLastIndex((changed, i) => changed && !changes[i + 1] && ticks[i] <= through);
  const resume = arrival < 0 ? -1 : changes.indexOf(true, arrival + 1);
  const pauseEnd = resume < 0 ? undefined : ticks[resume - 1];
  const hold = Math.max(12, Math.ceil(2 * fps / (snapshot.physics?.fps || fps)));
  function isQuiet(params: Values) {
    const previous = frames.at(-1)!.params;
    return !Object.keys(params).some(id => Math.abs(params[id] - previous[id]) > 1e-5)
      && !solver?.snapshot().groups.some(group => group.particles.some(p => Math.hypot(...p.velocity) > 1e-4));
  }
  let pauseQuiet = 0;
  const input: Values = {};
  for (const [i, end] of ticks.entries()) {
    for (let tick = i ? ticks[i - 1] + 1 : 0; tick <= end; tick++) {
      for (const curve of curves) input[curve.id] = curve.sample(i, tick);
      const raw = animated(input, tick ? 1 / fps : 0);
      const params = solver ? tick ? solver.step(raw, 1 / fps) : solver.stabilize(raw) : raw;
      if (pauseEnd !== undefined && tick > ticks[arrival] && tick > pauseEnd - hold && tick <= pauseEnd) {
        pauseQuiet = isQuiet(params) ? pauseQuiet + 1 : 0;
      }
      const title = tick === ticks[i] && keys[i].label;
      frames.push({ label: (tick / fps).toFixed(2) + ' s' + (title ? ' · ' + title : ''), params: { ...params } });
    }
  }
  // End the recording only after mapped inputs and moving particles have settled.
  // This bounds the capture, never the validity of the pose or the edit.
  let tailTruncated = false;
  if (solver || mapper) {
    const last = frames.length - 1;
    let quiet = 0;
    // A non-decaying pendulum must not leave the preview running indefinitely.
    // An idle can keep the solver moving forever. Show a short follow-through.
    const looping = player?.playing && snapshot.motions?.motions.some(ref => ref.role === 'idle' && ref.loop !== false);
    const maxTailFrames = (looping ? 2 : 30) * fps;
    for (let i = 1; i <= maxTailFrames; i++) {
      const raw = animated(input, 1 / fps);
      const params = solver?.step(raw, 1 / fps) ?? raw;
      quiet = isQuiet(params) ? quiet + 1 : 0;
      frames.push({ label: ((last + i) / fps).toFixed(2) + ' s', params: { ...params } });
      if (quiet >= hold) break;
    }
    tailTruncated = quiet < hold;
  }
  const sheet = window ? windowSheet(window, frames.length) : previewSheet(frames, ticks, snapshot);
  const pause = arrival < 0 || (pauseEnd !== undefined && pauseEnd < sheet[0]) ? undefined : {
    start: ticks[arrival], end: pauseEnd ?? frames.length - 1,
    settled: pauseEnd === undefined ? !tailTruncated : pauseQuiet >= hold,
  };
  const physics = catalog.outputs.size ? summarizePhysics(frames, catalog.outputs, fps, sheet, pause) : undefined;
  return { frames, timed, sheet, tailTruncated, physics };
}

// Select existing samples only. Starting a fresh solver at the crop would lose
// the incoming velocity, and shortening the timeline would change its tangents.
function windowSheet([start, end]: Vec2, count: number) {
  const first = Math.ceil(start * fps - 1e-9);
  const last = Math.min(count - 1, Math.floor(end * fps + 1e-9));
  if (first > last) throw Error('No frames in window. Preview ends at ' + (count - 1) / fps + ' s');
  const intervals = Math.min(15, last - first);
  if (!intervals) return [first];
  return Array.from({ length: intervals + 1 }, (_, i) => first + Math.round(i * (last - first) / intervals));
}

// Preserve authored keys and the settled frame. Subdivide where the motion
// between two thumbnails would be least apparent from their endpoints. This
// affects the contact sheet only, never the simulation or the exported movie.
function previewSheet(frames: RenderFrame[], ticks: number[], snapshot: StepSnapshot) {
  const sheet = [...ticks];
  const end = frames.length - 1;
  if (end > ticks.at(-1)!) sheet.push(end);
  const channels = snapshot.parameters.parameters.filter(p => p.max > p.min && p.id in frames[0].params);
  function split(first: number) {
    let best = -1, chosen = 0, insert = 0, spacing = 0;
    for (let j = first; j < sheet.length; j++) {
      const a = sheet[j - 1], b = sheet[j];
      const left = frames[a].params, right = frames[b].params;
      for (let i = a + 1; i < b; i++) {
        const t = (i - a) / (b - a), gap = Math.min(i - a, b - i);
        let error = 0;
        for (const { id, min, max } of channels) {
          const line = left[id] + (right[id] - left[id]) * t;
          error = Math.max(error, Math.abs(frames[i].params[id] - line) / (max - min));
        }
        if (error > best || (error === best && gap > spacing)) {
          best = error;
          chosen = i;
          insert = j;
          spacing = gap;
        }
      }
    }
    sheet.splice(insert, 0, chosen);
  }
  if (end > ticks.at(-1)! + 1) split(sheet.length - 1);
  while (sheet.length < Math.min(16, frames.length)) split(1);
  return sheet;
}
