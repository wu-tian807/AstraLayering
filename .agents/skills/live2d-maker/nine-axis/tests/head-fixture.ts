import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nineAxisAngleRounds } from '../../shared/nine-axis.ts';
import { initialAngleSnapshot as seed } from '../angles-step.ts';
import { createFormGroup, validateSnapshot } from '../../shared/deformer/mutate.js';
import type { KeyformGrid, ParameterBinding } from '../../shared/deformer/types.js';

export const headPoseNames = {
  '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down',
  '0,1': 'left', '1,1': 'rest', '2,1': 'right',
  '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
};

export const xyGrid = (source = 'head-xy'): KeyformGrid => ({
  source,
  axes: ['ParamAngleX','ParamAngleY'].map((parameterId, i) => ({
    parameterId, keys: i ? [-25, 0, 25] : [-30, 0, 30], interpolation: 'linear', outOfRange: 'clamp',
  })),
  keyforms: { ...headPoseNames },
});
export const xyBinding = (id = 'headXY', source?: string): ParameterBinding => ({ id, ...xyGrid(source), mode: 'primary' });

export function initialAngleSnapshot(...args: Parameters<typeof seed>) {
  const snap = seed(...args), b = xyGrid();
  snap.forms.set(b.source, createFormGroup(b.source, Object.fromEntries(
    Object.values(b.keyforms).filter(k => k !== 'rest').map(k => [k, {}]))));
  const target = snap.layers.find(layer => layer.nodeType === 'paintlayer')!;
  snap.parameters.objects[target.uuid] = { grid: b };
  return validateSnapshot(snap);
}

export async function writeVideoFixtures(taskRoot: string, png: Buffer) {
  const dir = join(taskRoot, 'videos');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'upper-body.png'), png);
  await writeFile(join(dir, 'crop.json'), JSON.stringify({ box: { x: 0, y: 0, size: 32 }, axis: 16 }));
  await writeFile(join(dir, 'videos.json'), '{}');
  for (const name of nineAxisAngleRounds) await writeFile(join(dir, name + '.mp4'), 'video');
}

export async function rounds(task: Awaited<ReturnType<typeof import('../../shared/tests/managed-task.ts').managedTask>>, key: string, order: readonly string[]) {
  const entry = await task.execution('nine-axis/' + key);
  const completed = entry.units.filter(unit => unit.state === 'completed').map(unit => unit.id);
  return { completed, next: order[completed.length] ?? 'done' };
}
