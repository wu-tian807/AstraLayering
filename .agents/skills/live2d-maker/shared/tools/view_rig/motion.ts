import { buildParameterCatalog, clampParameter } from '../../deformer/parameter-catalog.js';
import { createExpressionPlayer } from '../../deformer/expression.js';
import { createMotionPlayer } from '../../deformer/motion.js';
import { createPhysicsRuntime } from '../../deformer/physics.js';
import { createPositionMovementMapper, createVTubeMapper } from '../../deformer/vtube.js';
import type { HostTransform, StepSnapshot, Vec2 } from '../../deformer/types.js';
import type { RenderFrame } from '../rig-preview.ts';
import { outputMeter, summarizePhysics } from './observations.ts';
import { isPoseDriveGroup } from '../rig-scope.ts';

type Values = Record<string, number>;
export type Key = { label?: string; time?: number; params?: Values; signals?: Values; expressions?: string[] };
export type PreviewScope = { lockedIds?: readonly string[] };
export type PreviewOptions = {
  physics?: boolean;
  physicsStats?: { params: string[]; window?: Vec2 };
};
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
  const { physicsStats } = options;
  const pausePhysics = options.physics === false;
  if (!Array.isArray(keys) || !keys.length || keys.length > 16 || !keys[0]) throw Error('Expected 1–16 frames');
  const timed = keys[0].time !== undefined;
  const tracking = keys[0].signals !== undefined;
  if (physicsStats !== undefined && (!timed || !Array.isArray(physicsStats?.params) || !physicsStats.params.length)) {
    throw Error('physicsStats requires timed frames and a nonempty params list of physics output IDs');
  }
  const window = physicsStats?.window;
  if (window !== undefined && (!Array.isArray(window) || window.length !== 2 ||
    !window.every(Number.isFinite) || window[0] < 0 || window[0] >= window[1])) {
    throw Error('Use physicsStats.window [start, end] in increasing nonnegative seconds');
  }
  if (pausePhysics && (timed || tracking)) {
    throw Error('physics: false requires static params');
  }
  const catalog = buildParameterCatalog(snapshot, scope.lockedIds);
  const specs = new Map((physicsStats?.params ?? []).map(id => {
    if (!catalog.outputs.has(id)) throw Error('Expected a physics output ID: ' + id + ' (inspect_paramaters)');
    return [id, catalog.byId.get(id)!.spec] as const;
  }));
  const directPhysics = new Set(pausePhysics
    ? (snapshot.physics?.groups ?? []).filter(g => !isPoseDriveGroup(g)).flatMap(g => g.outputs.map(o => o.param))
    : []);
  const expressionRefs = snapshot.expressions?.expressions ?? [];
  const expressionIds = new Set(expressionRefs.map(ref => ref.id));
  const defaultActiveExpressions = expressionRefs.filter(ref => ref.defaultActive).map(ref => ref.id);
  const values = keys.map(key => {
    const row = tracking ? key?.signals : key?.params;
    if (!row || typeof row !== 'object' || Array.isArray(row) || (tracking ? key.params : key.signals) !== undefined ||
      (key.label !== undefined && typeof key.label !== 'string') || (key.time !== undefined) !== timed) {
      throw Error('Use either params or signals for the entire sequence, with time on every key or none');
    }
    if (key.expressions !== undefined) {
      if (pausePhysics) throw Error('physics: false cannot be combined with expressions');
      if (!Array.isArray(key.expressions) || key.expressions.some(id => typeof id !== 'string' || !expressionIds.has(id))) {
        throw Error('Unknown expression in frames[].expressions');
      }
    }
    for (const [id, v] of Object.entries(row)) {
      const entry = catalog.byId.get(id);
      const editable = entry && (!entry.reason || (directPhysics.has(id) && !scope.lockedIds?.includes(id)));
      const valid = tracking ? catalog.signals.has(id)
        : editable && (entry.spec.repeat || (v >= entry.spec.min && v <= entry.spec.max));
      if (!valid || !Number.isFinite(v)) throw Error('Invalid input: ' + id + ' (inspect_paramaters)');
    }
    return row;
  });
  const names = [...new Set(values.flatMap(row => Object.keys(row)))];
  if (tracking && !names.length) throw Error('Expected a mapped tracking signal');
  const mapper = tracking ? createVTubeMapper({ ParameterSettings: catalog.settings }) : undefined;
  const posMapper = tracking ? createPositionMovementMapper(snapshot.vtube) : undefined;
  const summarizePosition = (list: RenderFrame[]) => {
    if (!posMapper?.active) return undefined;
    return {
      config: posMapper.config,
      maxAbsX: Number(Math.max(0, ...list.map(f => Math.abs(f.hostTransform?.x ?? 0))).toFixed(4)),
      maxAbsY: Number(Math.max(0, ...list.map(f => Math.abs(f.hostTransform?.y ?? 0))).toFixed(4)),
      scaleRange: [
        Number(Math.min(...list.map(f => f.hostTransform?.scale ?? 1)).toFixed(4)),
        Number(Math.max(...list.map(f => f.hostTransform?.scale ?? 1)).toFixed(4)),
      ] as Vec2,
    };
  };
  const defaults = Object.fromEntries(snapshot.parameters.parameters.map(p => [p.id, p.default]));
  const exprPlayer = !pausePhysics && expressionRefs.length
    ? createExpressionPlayer(snapshot.expressions!, snapshot.expressionDocs!, snapshot.vtube)
    : undefined;
  function clampAll(valuesMap: Values) {
    for (const id of Object.keys(valuesMap)) {
      const entry = catalog.byId.get(id);
      if (entry) valuesMap[id] = clampParameter(entry.spec, valuesMap[id]);
    }
    return valuesMap;
  }
  function drivers(input: Values, dt?: number) {
    if (!mapper) return { ...input };
    const mapped = mapper.map(input, { dt });
    return clampAll(mapped);
  }
  // Independent poses share no interpolation or filter history.
  if (!timed) {
    const frames = keys.map(({ label, expressions }, i) => {
      mapper?.reset();
      posMapper?.reset();
      const base = clampAll(drivers(values[i]));
      const hostTransform = posMapper?.active ? posMapper.map(values[i]) : undefined;
      if (!exprPlayer) return { label, params: base, ...(hostTransform && { hostTransform }) };
      exprPlayer.setActive(expressions ?? defaultActiveExpressions, true);
      return { label, params: clampAll(exprPlayer.apply({ ...base }, defaults)), ...(hostTransform && { hostTransform }) };
    });
    return { frames, timed, tailTruncated: false, physics: undefined, positionMovement: summarizePosition(frames) };
  }
  const ticks = keys.map(k => Math.round(k.time! * fps));
  if (ticks.length < 2 || keys[0].time !== 0 || keys.some((k, i) => !Number.isFinite(k.time) || k.time! > 12 ||
    (i > 0 && ticks[i] <= ticks[i - 1]))) throw Error('Use increasing times from 0 to at most 12 seconds, at least one frame apart');
  const solver = snapshot.physics && createPhysicsRuntime(snapshot.physics, snapshot.parameters);
  const player = snapshot.motions?.motions.some(ref => ref.role === 'idle')
    ? createMotionPlayer(snapshot.motions, snapshot.animations!, snapshot.vtube, snapshot.parameters) : undefined;
  function animated(input: Values, dt: number) {
    let raw = drivers(input, 1 / fps);
    if (player) {
      player.step(dt);
      raw = player.apply(tracking ? {} : { ...raw }, defaults, tracking ? raw : undefined);
    }
    raw = clampAll(raw);
    if (exprPlayer) {
      exprPlayer.step(dt);
      raw = clampAll(exprPlayer.apply({ ...raw }, defaults));
    }
    return raw;
  }
  const frames: RenderFrame[] = [];
  function recordFrame(params: Values, hostTransform?: HostTransform) {
    const state = player?.appearance();
    const appearance = state && (state.parts.size || state.opacity !== 1)
      ? { opacity: state.opacity, parts: [...state.parts] } : undefined;
    frames.push({ params: { ...params }, ...(appearance && { appearance }), ...(hostTransform && { hostTransform }) });
  }
  const meter = physicsStats && snapshot.physics ? outputMeter(snapshot.physics, specs) : undefined;
  const [first, last] = window ? summarySpan(window) : [0, Infinity];
  function observe() {
    const state = solver?.snapshot();
    if (state && frames.length >= first && frames.length <= last) meter?.sample(state);
    return state;
  }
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
  let previousExpressions = keys[0].expressions ?? defaultActiveExpressions;
  const keyExpressions = keys.map((key, i) => {
    const next = key.expressions ?? previousExpressions;
    if (i > 0 && (next.length !== previousExpressions.length || next.some((id, idx) => id !== previousExpressions[idx]))) {
      changes[i] = true;
    }
    previousExpressions = next;
    return next;
  });
  // A window can focus on a pause before a later return. Only the interval
  // up to the start of that return can be used to estimate its resting pose.
  const through = window ? window[1] * fps + 1e-9 : Infinity;
  const arrival = changes.findLastIndex((changed, i) => changed && !changes[i + 1] && ticks[i] <= through);
  const resume = arrival < 0 ? -1 : changes.indexOf(true, arrival + 1);
  const pauseEnd = resume < 0 ? undefined : ticks[resume - 1];
  const hold = Math.max(12, Math.ceil(2 * fps / (snapshot.physics?.fps || fps)));
  function isQuiet(params: Values, state: ReturnType<typeof observe>, hostTransform?: HostTransform) {
    const previousFrame = frames.at(-1)!;
    const previous = previousFrame.params;
    const prevHost = previousFrame.hostTransform;
    const hostQuiet = !hostTransform || !prevHost || (
      Math.abs(hostTransform.x - prevHost.x) <= 1e-4
      && Math.abs(hostTransform.y - prevHost.y) <= 1e-4
      && Math.abs(hostTransform.scale - prevHost.scale) <= 1e-4
    );
    return !exprPlayer?.fading
      && hostQuiet
      && !Object.keys(params).some(id => Math.abs(params[id] - previous[id]) > 2e-4)
      && !state?.groups.some(group => group.particles.some(p => Math.hypot(...p.velocity) > 1e-3));
  }
  let pauseQuiet = 0;
  const input: Values = {};
  for (const [i, end] of ticks.entries()) {
    for (let tick = i ? ticks[i - 1] + 1 : 0; tick <= end; tick++) {
      if (exprPlayer && tick === ticks[i]) exprPlayer.setActive(keyExpressions[i], tick === 0);
      for (const curve of curves) input[curve.id] = curve.sample(i, tick);
      const raw = animated(input, tick ? 1 / fps : 0);
      const hostTransform = posMapper?.active ? posMapper.map(input, { dt: tick ? 1 / fps : 0 }) : undefined;
      const params = solver ? tick ? solver.step(raw, 1 / fps) : solver.stabilize(raw) : raw;
      const checkPause = meter && pauseEnd !== undefined && tick > ticks[arrival] && tick > pauseEnd - hold && tick <= pauseEnd;
      const state = meter || checkPause ? observe() : undefined;
      if (checkPause) {
        pauseQuiet = isQuiet(params, state, hostTransform) ? pauseQuiet + 1 : 0;
      }
      recordFrame(params, hostTransform);
    }
  }
  // End the recording only after mapped inputs, expression fades and moving particles have settled.
  // This bounds the capture, never the validity of the pose or the edit.
  let tailTruncated = false;
  if (solver || mapper || posMapper?.active || exprPlayer?.fading) {
    let quiet = 0;
    // A non-decaying pendulum must not leave the preview running indefinitely.
    // An idle can keep the solver moving forever. Show a short follow-through.
    const looping = player?.playing && snapshot.motions?.motions.some(ref => ref.role === 'idle' && ref.loop !== false);
    const maxTailFrames = (looping ? 2 : 8) * fps;
    for (let i = 1; i <= maxTailFrames; i++) {
      const raw = animated(input, 1 / fps);
      const hostTransform = posMapper?.active ? posMapper.map(input, { dt: 1 / fps }) : undefined;
      const params = solver?.step(raw, 1 / fps) ?? raw;
      quiet = isQuiet(params, observe(), hostTransform) ? quiet + 1 : 0;
      recordFrame(params, hostTransform);
      if (quiet >= hold) break;
    }
    tailTruncated = quiet < hold;
  }
  const span: Vec2 = [first, Math.min(last, frames.length - 1)];
  if (span[0] > span[1]) throw Error('No frames in window. Preview ends at ' + (frames.length - 1) / fps + ' s');
  const pause = arrival < 0 || (pauseEnd !== undefined && pauseEnd < span[0]) ? undefined : {
    start: ticks[arrival], end: pauseEnd ?? frames.length - 1,
    settled: pauseEnd === undefined ? !tailTruncated : pauseQuiet >= hold,
  };
  const physics = meter ? { ...summarizePhysics(frames, specs, fps, span, pause), sources: meter.summary() } : undefined;
  return { frames, timed, tailTruncated, physics, positionMovement: summarizePosition(frames) };
}

// Select existing samples only. Starting a fresh solver at the crop would lose
// the incoming velocity, and shortening the timeline would change its tangents.
function summarySpan([start, end]: Vec2): Vec2 {
  return [Math.ceil(start * fps - 1e-9), Math.floor(end * fps + 1e-9)];
}
