import type { ParameterBinding, Vec2 } from '../shared/deformer/types.js';

export const blinkKeys = [0, 0.06, 0.25, 0.5, 0.75, 1] as const;

export function smileCorrection(left: boolean): ParameterBinding {
  const id = 'eye-' + (left ? 'l' : 'r') + '-smile-closed-correction';
  const eye = left ? 'ParamEyeL' : 'ParamEyeR';
  return {
    id, source: left ? 'facial-eye-left' : 'facial-eye-right', mode: 'blend',
    axes: [
      { parameterId: eye + 'Open', keys: [...blinkKeys], interpolation: 'linear', outOfRange: 'clamp' },
      { parameterId: eye + 'Smile', keys: [0, 1], interpolation: 'linear', outOfRange: 'clamp' },
    ],
    keyforms: { '0,0': 'rest', '0,1': id, '1,0': 'rest', '1,1': id + '-near',
      '2,0': 'rest', '2,1': id + '-quarter', '3,0': 'rest', '3,1': id + '-half',
      '4,0': 'rest', '4,1': id + '-wide', '5,0': 'rest', '5,1': 'rest' },
  };
}

type Sample = { x: number; upper: number; lower: number };
type Edge = { samples: Sample[]; at(x: number): Sample };

// Require a distinct downward spur beyond the lash band, not just an extended eyeliner.
export function outerSpur(white: Edge, lash: Edge, left: boolean) {
  const edge = left ? white.samples.at(-1)! : white.samples[0];
  const width = white.samples.at(-1)!.x - white.samples[0].x;
  const direction = left ? 1 : -1;
  const band = lash.at(edge.x - direction * width * 0.22);
  const root = Math.max(band.lower, edge.upper - width * 0.10);
  const tips = lash.samples.filter(p => Math.abs(p.x - edge.x) < width * 0.2 && p.lower > root + width * 0.16);
  if (tips.length < 3) return;
  const tip = tips.reduce((a, b) => a.lower > b.lower ? a : b);
  return { tip, root, width, direction };
}

export function retractSpur(spur: ReturnType<typeof outerSpur>, x: number, y: number, open: number): Vec2 {
  if (!spur || open >= 0.75) return [x, y];
  const { tip, root, width, direction } = spur;
  const falloff = Math.max(0, Math.min(1, (direction * (x - tip.x) / width + 0.36) / 0.25));
  const phase = 1 - open / 0.75;
  const weight = falloff * falloff * (3 - 2 * falloff);
  const depth = Math.max(0, y - root) * weight * phase * phase * (3 - 2 * phase);
  return [x + direction * depth * 0.12, y - depth * 0.68];
}
