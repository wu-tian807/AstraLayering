import type { ParameterSpec, PhysicsDocument } from '../../deformer/types.js';
import type { PhysicsSnapshot } from '../../deformer/physics.js';
import type { RenderFrame } from '../rig-preview.ts';

// Count one reversal for a flat peak. Measure prominence per channel so a
// large pose or another strand cannot hide the motion of a small one.
function reversals(samples: number[]) {
  const resolution = Math.max(1e-9, (Math.max(...samples) - Math.min(...samples)) * .01);
  const turns: number[] = [];
  let direction = 0, extreme = 0;
  for (let i = 1; i < samples.length; i++) {
    const delta = samples[i] - samples[extreme];
    if (direction * delta > 0) extreme = i;
    else if (Math.abs(delta) >= resolution) {
      if (direction) turns.push(extreme);
      direction = Math.sign(delta);
      extreme = i;
    }
  }
  return turns;
}

// A full cycle is peak to peak or trough to trough, not the half-cycle
// between adjacent turns. Use the median to limit the effect of long pauses.
function cycleTicks(turns: number[]) {
  if (turns.length < 3) return null;
  const spans = turns.slice(2).map((tick, i) => tick - turns[i]).sort((a, b) => a - b);
  const mid = Math.floor(spans.length / 2);
  return spans.length % 2 ? spans[mid] : (spans[mid - 1] + spans[mid]) / 2;
}

// Measure from the last input change against the final held pose. A first
// crossing can be followed by a much larger delayed swing.
function decayTicks(values: number[]) {
  const resting = values.at(-1)!;
  const residuals = values.map(value => Math.abs(value - resting));
  const peak = Math.max(...residuals);
  if (peak < 1e-9) return 0;
  return residuals.findLastIndex(value => value > peak * .1) + 1;
}

const precision = (n: number) => Number(n.toPrecision(4));

// Published angles match the interpolated render frame even when the simulation fps differs.
export function outputMeter(physics: PhysicsDocument, specs: ReadonlyMap<string, ParameterSpec>) {
  const sources = physics.groups.flatMap((group, g) => group.outputs.flatMap((output, outputIndex) => {
    const spec = specs.get(output.param);
    return spec ? [{ g, groupId: group.id, outputIndex, output, spec, clipped: 0, peak: 0 as number | null }] : [];
  }));
  let count = 0;
  return {
    sample(state: PhysicsSnapshot) {
      count++;
      for (const source of sources) {
        const { g, outputIndex, output, spec } = source;
        const raw = state.groups[g].outputs[outputIndex] * output.scale;
        if (raw < spec.min || raw > spec.max) source.clipped++;
        const limit = raw < 0 ? -spec.min : spec.max;
        if (raw !== 0 && source.peak !== null) {
          source.peak = limit > 0 ? Math.max(source.peak, Math.abs(raw) / limit) : null;
        }
      }
    },
    summary() {
      return sources.map(({ groupId, outputIndex, output, clipped, peak }) => ({
        groupId, outputIndex, param: output.param,
        rawPeakRatio: peak === null ? null : precision(peak),
        clippedRatio: precision(clipped / count),
      }));
    },
  };
}

export function summarizePhysics(frames: RenderFrame[], outputs: ReadonlyMap<string, ParameterSpec>, fps: number,
  [first, last]: [number, number], pause?: { start: number; end: number; settled: boolean }) {
  const seconds = (tick: number | null) => tick === null ? null : Number((tick / fps).toFixed(3));
  const channels = Object.fromEntries(Array.from(outputs, ([id, spec]) => {
    const values = frames.map(frame => frame.params[id]);
    const samples = values.slice(first, last + 1);
    const turns = reversals(samples);
    const peak = Math.max(Math.abs(Math.min(...samples)), Math.abs(Math.max(...samples)));
    let maxStep = 0, at: number | null = null;
    for (let i = 1; i < samples.length; i++) {
      const step = Math.abs(samples[i] - samples[i - 1]);
      if (step > maxStep) { maxStep = step; at = first + i; }
    }
    return [id, {
      maxStepRatio: spec.max > spec.min ? precision(maxStep / (spec.max - spec.min)) : null,
      maxStepTime: seconds(at),
      peak: precision(peak), turns: turns.length, period: seconds(cycleTicks(turns)),
      decay10: pause?.settled ? seconds(decayTicks(values.slice(pause.start, pause.end + 1))) : null,
    }] as const;
  }));
  return { span: [seconds(first), seconds(last)], stop: seconds(pause?.start ?? null), channels };
}
