import { buildParameterCatalog, clampParameter } from '../../deformer/parameter-catalog.js';
import { createMotionPlayer } from '../../deformer/motion.js';
import { createPhysicsRuntime } from '../../deformer/physics.js';
import { createVTubeMapper } from '../../deformer/vtube.js';
import { trackingMap, movementModes, type BodyDirections } from '../../deformer/tracking.ts';
import type { StepSnapshot } from '../../deformer/types.js';
import type { RenderFrame } from '../rig-preview.ts';

type Values = Record<string, number>;
export type Key = { label?: string; time?: number; params?: Values; signals?: Values };
export type PreviewScope = { lockedIds?: readonly string[]; bodyMapping?: boolean };
export const fps = 60;

export function planPreview(snapshot: StepSnapshot, keys: Key[], scope: PreviewScope = {}, candidate?: BodyDirections) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 16 || !keys[0]) throw Error('Expected 1–16 frames');
  const timed = keys[0].time !== undefined;
  const tracking = keys[0].signals !== undefined;
  if (candidate !== undefined && (!scope.bodyMapping || !tracking || !candidate ||
    typeof candidate.reverseX !== 'boolean' || typeof candidate.reverseZ !== 'boolean' || !movementModes.includes(candidate.movement))) {
    throw Error('Candidate mapping requires tracking signals and a body mapping preview');
  }
  const vtube = candidate ? trackingMap(snapshot.parameters, candidate) : snapshot.vtube;
  const catalog = buildParameterCatalog({ ...snapshot, vtube }, scope.lockedIds);
  const values = keys.map(key => {
    const row = tracking ? key?.signals : key?.params;
    if (!row || typeof row !== 'object' || Array.isArray(row) || (tracking ? key.params : key.signals) !== undefined ||
      (key.label !== undefined && typeof key.label !== 'string') || (key.time !== undefined) !== timed) {
      throw Error('Use either params or signals for the entire sequence, with time on every key or none');
    }
    for (const [id, v] of Object.entries(row)) {
      const entry = catalog.byId.get(id);
      const valid = tracking ? catalog.signals.has(id) : entry && !entry.reason && v >= entry.spec.min && v <= entry.spec.max;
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
    return { frames, timed, sheet: frames.map((_, i) => i), tailTruncated: false };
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
  let start: Values = Object.fromEntries(names.map(id => [id, tracking ? 0 : catalog.byId.get(id)!.spec.default]));
  // A sparse key changes only the listed channels. Holding keeps the whole solver running.
  for (const [i, row] of values.entries()) {
    const end = { ...start, ...row }, from = ticks[i - 1] ?? 0;
    for (let tick = i ? from + 1 : 0; tick <= ticks[i]; tick++) {
      const t = i ? (tick - from) / (ticks[i] - from) : 1;
      const input = Object.fromEntries(names.map(id => [id, start[id] + t * (end[id] - start[id])]));
      const raw = animated(input, tick ? 1 / fps : 0);
      const params = solver ? tick ? solver.step(raw, 1 / fps) : solver.stabilize(raw) : raw;
      const title = tick === ticks[i] && keys[i].label;
      frames.push({ label: (tick / fps).toFixed(2) + ' s' + (title ? ' · ' + title : ''), params: { ...params } });
    }
    start = end;
  }
  // End the recording only after mapped inputs and moving particles have settled.
  // This bounds the capture, never the validity of the pose or the edit.
  let tailTruncated = false;
  if (solver || mapper) {
    const hold = Math.max(12, Math.ceil(2 * fps / (snapshot.physics?.fps || fps)));
    const last = frames.length - 1;
    let quiet = 0;
    // A non-decaying pendulum must not leave the preview running indefinitely.
    // An idle can keep the solver moving forever. Show a short follow-through.
    const looping = player?.playing && snapshot.motions?.motions.some(ref => ref.role === 'idle' && ref.loop !== false);
    const maxTailFrames = (looping ? 2 : 30) * fps;
    for (let i = 1; i <= maxTailFrames; i++) {
      const raw = animated(start, 1 / fps);
      const params = solver?.step(raw, 1 / fps) ?? raw;
      const previous = frames.at(-1)!.params;
      const changing = Object.keys(params).some(id => Math.abs(params[id] - previous[id]) > 1e-5);
      const moving = solver?.snapshot().groups.some(group =>
        group.particles.some(p => Math.hypot(...p.velocity) > 1e-4));
      quiet = changing || moving ? 0 : quiet + 1;
      frames.push({ label: ((last + i) / fps).toFixed(2) + ' s', params: { ...params } });
      if (quiet >= hold) break;
    }
    tailTruncated = quiet < hold;
  }
  // Keep every authored stop, then fill the longest gaps for a readable contact sheet.
  const sheet = [...ticks];
  if (frames.length - 1 > ticks.at(-1)!) {
    sheet.push(frames.length - 1);
    sheet.splice(ticks.length, 0, ticks.at(-1)! + Math.min(5, frames.length - 2 - ticks.at(-1)!));
  }
  while (sheet.length < Math.min(16, frames.length)) {
    let gap = 1;
    for (let i = 2; i < sheet.length; i++) if (sheet[i] - sheet[i - 1] > sheet[gap] - sheet[gap - 1]) gap = i;
    sheet.splice(gap, 0, Math.floor((sheet[gap - 1] + sheet[gap]) / 2));
  }
  return { frames, timed, sheet, tailTruncated };
}
