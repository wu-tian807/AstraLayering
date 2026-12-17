import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nineAxisAngleRounds } from '../../shared/nine-axis.ts';
import { initialAngleSnapshot as seed } from '../angles-step.ts';
import { createFormGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import type { ParameterBinding } from '../../shared/deformer/types.js';

export const headPoseNames = {
  '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down',
  '0,1': 'left', '1,1': 'rest', '2,1': 'right',
  '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
};

export const xyBinding = (id = 'headXY', source = 'head-xy'): ParameterBinding => ({
  id, source, mode: 'primary',
  axes: ['ParamAngleX','ParamAngleY'].map((parameterId, i) => ({
    parameterId, keys: i ? [-25, 0, 25] : [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp',
  })),
  keyforms: { ...headPoseNames },
});

export function initialAngleSnapshot(...args: Parameters<typeof seed>) {
  const snap = seed(...args), b = xyBinding();
  snap.forms.set(b.source, createFormGroup(b.source, Object.fromEntries(
    Object.values(b.keyforms).filter(k => k !== 'rest').map(k => [k, {}]))));
  snap.parameters.bindings.push(b);
  return validateSnapshot(snap);
}

export const frameSelection = JSON.stringify({
  version: 1, frames: Object.fromEntries(nineAxisAngleRounds.map(name => [name, {
    path: name + '.png', video: '../videos/' + name + '.mp4', frameIndex: 0, reason: 'fixture',
  }])),
});

export async function writeFrameSelection(nine: string, png: Buffer) {
  const dir = join(nine, '..', 'frames');
  await mkdir(join(dir, 'frames'), { recursive: true });
  for (const name of nineAxisAngleRounds) {
    await writeFile(join(dir, name + '.png'), png);
    await writeFile(join(dir, 'frames', name + '.png'), png);
  }
  await writeFile(join(dir, 'selected-frames.json'), frameSelection);
  await writeFile(join(dir, 'views.json'), frameSelection);
}

export async function rounds(task: Awaited<ReturnType<typeof import('../../shared/tests/managed-task.ts').managedTask>>, key: string, order: readonly string[]) {
  const entry = await task.execution('nine-axis/' + key);
  const completed = entry.units.filter(unit => unit.state === 'completed').map(unit => unit.id);
  return { completed, next: order[completed.length] ?? 'done' };
}
