import { readFile, unlink } from 'node:fs/promises';
import {
  bodyCapabilities, bodyNodes, createBodyPointDeformer, lattice, refine, resolveBodyYDynamics,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import { BODY_KNEE_INWARD_KEYS, BODY_LEAN_KEYS, BODY_X_KEYS, BODY_Y_KEYS, BODY_Z_KEYS, MIN_BODY_JACOBIAN, type BodyYDiagnostic } from './solver/index.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { kraReferences } from '../shared/nine-axis-model.js';

export const axisEndpoints = ['neg', 'pos'] as const;
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export async function optionalText(path: string) {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function validAxisDiagnostic(d: BodyYDiagnostic | undefined): d is BodyYDiagnostic {
  return !!d && Number.isFinite(d.factor) && d.factor >= 0 && d.factor <= 1 &&
    Number.isFinite(d.minJacobian) && d.minJacobian >= MIN_BODY_JACOBIAN &&
    Number.isFinite(d.anchorErrorPx) && d.anchorErrorPx >= 0 && d.anchorErrorPx < .5 &&
    (d.legClearancePx === null || Number.isFinite(d.legClearancePx));
}

const axes = {
  x: [BODY_X_KEYS, 'keyforms', 'ParamBodyAngleX', '身体 X 轴'],
  y: [BODY_Y_KEYS, 'keyformsY', 'ParamBodyAngleY', '身体 Y 轴'],
  kneeInward: [BODY_KNEE_INWARD_KEYS, 'keyformsKneeInward', 'ParamBodyKneeInward', '腿部内扣'],
  z: [BODY_Z_KEYS, 'keyformsZ', 'ParamBodyAngleZ', '身体 Z 轴'],
  lean: [BODY_LEAN_KEYS, 'keyformsLean', 'ParamBodyDistance', '身体前倾'],
} as const;
type BodyAxis = keyof typeof axes;

export function requireBodyAxes(doc: BodyNineAxis, requested: readonly BodyAxis[]) {
  const nodes = bodyNodes(doc);
  for (const axis of requested) {
    const [keys, field, paramId, label] = axes[axis];
    const parameter = doc.parameters?.find(p => p.id === paramId && !p.status);
    const authored = axis === 'y'
      ? bodyCapabilities(doc).y.keys
      : axis === 'kneeInward'
        ? bodyCapabilities(doc).kneeInward.keys
        : keys.filter(key => key === 0 || nodes.some(node => Object.hasOwn(node[field] ?? {}, String(key))));
    if (!keys.every(key => parameter?.keys?.includes(key) && authored.includes(key))) {
      throw Error(label + '须完整交付 ' + keys.join(' / '));
    }
  }
}

export function checkPreservedBodyAxes(upstream: BodyNineAxis, doc: BodyNineAxis, requested: readonly ('x' | 'y' | 'z')[]) {
  const delivered = new Map(doc.parts.map(part => [part.id, part]));
  const preserveKneeInward = requested.includes('y') && bodyCapabilities(upstream).kneeInward.max > 0;
  if (requested.includes('y') && upstream.yDynamics &&
      JSON.stringify(resolveBodyYDynamics(doc)) !== JSON.stringify(resolveBodyYDynamics(upstream))) {
    throw Error('累计模型须保留上游 yDynamics');
  }
  const presets: [number, number, number, number][] = [[0, 0, 0, 0], ...requested.flatMap(axis =>
    axes[axis][0].filter(key => key !== 0).map((key): [number, number, number, number] =>
      axis === 'x' ? [key, 0, 0, 0] : axis === 'y' ? [0, key, 0, 0] : [0, 0, key, 0])),
    ...(preserveKneeInward ? BODY_KNEE_INWARD_KEYS.filter(key => key !== 0).map((key): [number, number, number, number] => [0, 0, 0, key]) : []),
  ];
  const poses = presets.map(([x, y, z, kneeInward]) => [
    createBodyPointDeformer(upstream, x, y, z, 0, kneeInward),
    createBodyPointDeformer(doc, x, y, z, 0, kneeInward),
  ] as const);
  for (const part of upstream.parts) {
    const current = delivered.get(part.id);
    if (!current) throw Error('累计模型缺少上游部件：' + part.id);
    const points = refine(lattice(part), part.cols, part.rows, 2);
    for (const [before, after] of poses) {
      const a = before(part, points), b = after(current, points);
      if (a.some((value, i) => Math.abs(value - b[i]) > .02)) {
        throw Error('累计模型须保留上游中性姿态与 ' + requested.map(axis => axis.toUpperCase()).join('、') + ' 轴形变：' + part.id);
      }
    }
  }
}

// Each file is replaced atomically. A crash between replacements keeps the
// pair unverified until the next solve can publish it together.
export async function saveBodyAxisFiles(marker: string, modelFile: string, stateFile: string, doc: BodyNineAxis, state: unknown) {
  const model = JSON.stringify(kraReferences(doc)) + '\n', record = JSON.stringify(state, null, 2) + '\n';
  await writeAtomic(marker, 'pending\n');
  await writeAtomic(modelFile, model);
  await writeAtomic(stateFile, record);
  await unlink(marker);
  return [model, record];
}
