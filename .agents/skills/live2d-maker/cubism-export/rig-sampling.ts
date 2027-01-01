import { constants } from 'node:buffer';
import { gridSize } from '../shared/deformer/parameter-grid.ts';
import type { EvaluatedDrawable } from '../shared/deformer/types.js';
import type { Morph, Parameter } from './physics-bake.ts';

export type SampleAxis = { parameter: Parameter; keys: number[]; constraints?: Morph['constraints'] };
export type Frame = Map<string, EvaluatedDrawable>;

// A JSON position requires at least five characters, even for [0,0].
// Apply the same allocation check to native and synthesized Warp grids.
export function checkTableSize(name: string, axes: SampleAxis[], points: number) {
  const count = gridSize(axes);
  if (count * points * 5 > constants.MAX_STRING_LENGTH) {
    const shape = axes.map(a => a.parameter.runtime_id + '×' + a.keys.length).join(', ');
    throw Error(name + ' 的关键形超过 Node.js 单个 JSON 字符串容量（' + shape + '，每形 ' + points + ' 点）');
  }
}

export function* samples(axes: SampleAxis[], depth = axes.length - 1, keys: number[] = []): Generator<number[]> {
  if (depth < 0) {
    yield [...keys];
    return;
  }
  for (const value of axes[depth].keys) {
    keys[depth] = value;
    yield* samples(axes, depth - 1, keys);
  }
}
