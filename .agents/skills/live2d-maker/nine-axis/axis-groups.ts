import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createStepDispatcher, type StepInstance } from '../shared/step-dispatch.ts';
import { beginStep, completeStep, readStep } from '../shared/step-chain.ts';
import { readUpstream, startContinuation } from './continuation.ts';
import { angleScale, type AngleScale } from './angles.ts';
import { nineAxisGroups } from '../shared/nine-axis.ts';
import { initializeKeyforms } from '../shared/nine-axis-edit.js';
import { wrapSplitParts, type FaceLeft, type Built } from './head.ts';

export const axisGroups = nineAxisGroups;
export type AxisGroup = typeof axisGroups[number];

async function alreadySeeded(directory: string, name: string) {
  return stat(join(directory, name)).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
}

// Each group owns its author, session, workspace and markers. It starts from
// the same neutral document, never from another group's fitted result.
export async function seedAxis(directory: string, neutral: string, group: AxisGroup, scale: AngleScale = angleScale()) {
  const name = `face-${group}.json`;
  if (await alreadySeeded(directory, name)) return;
  const upstream = await readUpstream(neutral);
  await mkdir(directory, { recursive: true });
  if (upstream.doc.parts.some(p => p.texture && !p.uuid)) await mkdir(join(directory, 'layers'), { recursive: true });
  for (const p of upstream.doc.parts) if (p.texture && !p.uuid) await copyFile(join(neutral, p.texture), join(directory, p.texture));
  const doc = wrapSplitParts(upstream.doc);
  const value = group === 'left'
    ? { version: 2, axis: doc.axis, deformers: doc.deformers, parts: doc.parts.toReversed() } as FaceLeft
    : startContinuation(doc, group, scale);
  const pose = group === 'left' ? [scale.x[0], 0] as const : [0, scale.y[group === 'up' ? 1 : 0]] as const;
  for (const warp of value.deformers) initializeKeyforms(warp, [pose]);
  await writeFile(join(directory, 'source.json'), await readFile(join(neutral, 'source.json')));
  await writeFile(join(directory, name), JSON.stringify(value) + '\n', { flag: 'wx' });
}

export async function runAxisGroups(directory: string, hooks: {
  prepare?(): Promise<void>;
  run(group: AxisGroup, directory: string): Promise<void>;
  seed?(group: AxisGroup, directory: string): Promise<void>;
  merge?(): Promise<void>;
}, options: { group?: AxisGroup; groups?: readonly AxisGroup[]; signal?: AbortSignal } = {}) {
  const groups = options.groups ?? axisGroups;
  const selected = options.group ? [options.group] : groups;
  if (selected.some(group => !groups.includes(group))) throw Error('未定义的单轴分支');
  await hooks.prepare?.();
  const outcome = await createStepDispatcher().runAndJoin(async () => {
    options.signal?.throwIfAborted();
    const ready: StepInstance[] = [];
    for (const group of selected) {
      const output = join(directory, group);
      if ((await readStep(output)).status === 'completed') continue;
      ready.push({
        id: group,
        async run() {
          const { status } = await readStep(output);
          await beginStep(output, status);
          await hooks.seed?.(group, output);
          await hooks.run(group, output);
          options.signal?.throwIfAborted();
          await completeStep(output);
        },
      });
    }
    return ready;
  }, {
    members: groups,
    completed: async group => (await readStep(join(directory, group))).status === 'completed',
    run: async () => { await hooks.merge?.(); },
  });
  return outcome === 'completed';
}

// Source layer geometry and pixels are shared; fitting may freely choose
// Warp groups and local keyforms, but cannot quietly replace the neutral art.
export async function checkAxisSource(neutral: string, built: Built) {
  const upstream = await readUpstream(neutral);
  if (built.doc.axis !== upstream.doc.axis) throw Error('单轴不能替换共享中轴');
  if (built.doc.parts.length !== upstream.doc.parts.length) throw Error('单轴需保留共享原图层；局部控制可使用独立 Warp');
  for (const p of upstream.doc.parts) {
    const target = built.doc.parts.find(n => n.id === p.id);
    if (!target) throw Error(`单轴缺少共享原图层 ${p.id}`);
    for (const field of ['bbox', 'cols', 'rows', 'textureBounds', 'uuid', 'material', 'level', 'role', 'clip'] as const) if (JSON.stringify(target[field]) !== JSON.stringify(p[field])) throw Error(`${p.id}：不能替换共享原图层的 ${field}；保留 neutral 的静态图层配置，使用独立 Warp 和局部关键形拟合本方向`);
    if (JSON.stringify(target.keyforms['0']) !== JSON.stringify(p.keyforms['0'])) throw Error(`${p.id}：不能替换共享静止形`);
    if (p.uuid) continue;
    const source = built.textures.get(target.texture!);
    if (!source || !(await readFile(source)).equals(await readFile(join(neutral, p.texture!)))) throw Error(`${p.id}：原贴图已变化`);
  }
}
