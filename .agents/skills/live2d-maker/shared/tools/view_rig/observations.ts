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

export function summarizePhysics(frames: RenderFrame[], outputs: ReadonlySet<string>, fps: number,
  sheet: number[], pause?: { start: number; end: number; settled: boolean }) {
  const first = sheet[0], last = sheet.at(-1)!;
  const seconds = (tick: number | null) => tick === null ? null : Number((tick / fps).toFixed(3));
  const channels = Object.fromEntries(Array.from(outputs, id => {
    const values = frames.map(frame => frame.params[id]);
    const samples = values.slice(first, last + 1);
    const turns = reversals(samples);
    const peak = Math.max(Math.abs(Math.min(...samples)), Math.abs(Math.max(...samples)));
    return [id, {
      peak: Number(peak.toPrecision(4)), turns: turns.length, period: seconds(cycleTicks(turns)),
      decay10: pause?.settled ? seconds(decayTicks(values.slice(pause.start, pause.end + 1))) : null,
    }] as const;
  }));
  return { span: [seconds(first), seconds(last)], stop: seconds(pause?.start ?? null), channels };
}
