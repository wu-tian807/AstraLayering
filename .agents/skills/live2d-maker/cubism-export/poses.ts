import { randomUUID } from 'node:crypto';
import {
  createPointDeformer, headRollLimit, lattice, nineAxisCapabilities, type HeadDeformer, type Point, type WarpGrid,
} from '../shared/nine-axis-model.js';
import {
  bodyCapabilities, createBodyPointDeformer, evaluateHeadMountPose, type BodyDeformer, type BodyWarpGrid,
} from '../shared/body-nine-axis-model.js';
import type { Sources } from './sources.ts';
import type { Parameter } from './physics-bake.ts';

export type Mode = 'hybrid' | 'bake' | 'fit';
export type Motion = { kind: 'head'; node: HeadDeformer } | { kind: 'body'; node: BodyDeformer };
export type Axis = { parameter: string; keys: number[]; native: number[]; index: number };
export type Form = { keys: number[]; positions: Point[]; opacity?: number; drawOrder?: number;
  multiplyColor?: [number, number, number]; screenColor?: [number, number, number] };
type RotationForm = { keys: number[]; origin: Point; angle: number; scale: number };
type Parent = { id: string; pivot: Point };
type DeformerBase = { id: string; runtimeId: string; name: string; partId: string; parentId: string; axes: Axis[] };
export type Deformer = DeformerBase & ({ kind: 'rotation'; forms: RotationForm[] }
  | { kind: 'warp'; columns: number; rows: number; forms: Form[] });

const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const active = (forms?: Record<string, unknown>) => Object.keys(forms ?? {}).some(key => Number(key) !== 0);

function* grid(axes: Axis[], base: number[] = [], depth = axes.length - 1): Generator<{ values: number[]; keys: number[] }> {
  if (depth < 0) {
    const values = Array<number>(5).fill(0);
    const keys = axes.map((axis, i) => { values[axis.index] = axis.native[base[i]]; return axis.keys[base[i]]; });
    yield { values, keys };
    return;
  }
  for (let index = 0; index < axes[depth].keys.length; index++) {
    base[depth] = index;
    yield* grid(axes, base, depth - 1);
  }
}

function chain<T extends { id: string; parent?: string }>(node: T, parents: Map<string, T>) {
  const result = [node];
  for (let current = parents.get(node.parent ?? ''); current; current = parents.get(current.parent ?? '')) {
    if (result.includes(current)) throw Error('变形器父子循环：' + node.id);
    result.push(current);
  }
  return result;
}

export function preparePoses(sources: Sources, mode: Mode, keepRanges: boolean) {
  const { head, body, width, height } = sources;
  const params: Parameter[] = [], deformers: Deformer[] = [];
  const center: Point = [width / 2, height / 2];
  function axis(runtime_id: string, name: string, input: number[], index: number, standard?: number): Axis[] {
    const native = unique(input.filter(Number.isFinite)), min = native[0], max = native.at(-1)!;
    if (min === max || !native.includes(0)) return [];
    const keys = !keepRanges && standard ? native.map(v => v < 0 ? v * standard / -min : v > 0 ? v * standard / max : 0) : native;
    const parameter = randomUUID();
    params.push({ id: parameter, runtime_id, name, minimum: keys[0], maximum: keys.at(-1)!, default_value: 0 });
    return [{ parameter, keys, native, index }];
  }
  const headCap = head && nineAxisCapabilities(head);
  const ellipse = head?.deformers.some(node => node.parameterInterpolation?.x === 'ellipse')
    || head?.parts.some(node => node.parameterInterpolation?.x === 'ellipse');
  const headX = headCap?.x.keys ?? [0];
  const denseX = ellipse ? headX.flatMap((value, i) => i === 0 ? [value]
    : [0.25, 0.5, 0.75, 1].map(fraction => headX[i - 1] + fraction * (value - headX[i - 1]))) : headX;
  const headXY = [
    ...axis('ParamAngleX', '头部 X', denseX, 0, 30),
    ...axis('ParamAngleY', '头部 Y', headCap?.y.keys ?? [0], 1, 30),
  ];
  const rollLimit = head?.headRoll ? headRollLimit(head) : 0;
  const headZ = axis('ParamAngleZ', '头部 Z', [-rollLimit, 0, rollLimit], 2, 30);
  const bodyCap = body && bodyCapabilities(body);
  const bodyAxes = [
    ...axis('ParamBodyAngleX', '身体 X', bodyCap?.x.keys ?? [0], 0, 10),
    ...axis('ParamBodyAngleY', '身体 Y', bodyCap?.y.keys ?? [0], 1, 10),
    ...axis('ParamBodyAngleZ', '身体 Z', bodyCap?.z.keys ?? [0], 2, 10),
    ...axis('ParamBodyDistance', '身体前倾', bodyCap?.lean.keys ?? [0], 3),
    ...axis('ParamBodyKneeInward', '膝盖内收', bodyCap?.kneeInward.keys ?? [0], 4),
  ];
  const headNodes = new Map(head?.deformers.map(node => [node.id, node]));
  const bodyNodes = new Map(body?.deformers.map(node => [node.id, node]));
  const headPoses = new Map<string, ReturnType<typeof createPointDeformer>>();
  const bodyPoses = new Map<string, ReturnType<typeof createBodyPointDeformer>>();
  function evaluate(motion: Motion, samples: Float32Array, values: number[]) {
    const [x, y, z, lean, knee] = values;
    if (motion.kind === 'head') {
      const key = x + '/' + y;
      if (!headPoses.has(key)) headPoses.set(key, createPointDeformer(head!, x, y));
      return headPoses.get(key)!(motion.node, samples);
    }
    const key = values.join('/');
    if (!bodyPoses.has(key)) bodyPoses.set(key, createBodyPointDeformer(body!, x, y, z, lean, knee));
    return bodyPoses.get(key)!(motion.node, samples);
  }
  const origin = (point: Point, pivot: Point): Point => [point[0] - pivot[0], pivot[1] - point[1]];
  function rotation(name: string, runtimeId: string, pivot: Point, parent: Parent | undefined, axes: Axis[],
    evaluatePose: (values: number[]) => { point: Point; angle: number; scale: number }): Parent {
    const id = randomUUID();
    const forms = Array.from(grid(axes), ({ values, keys }) => {
      const pose = evaluatePose(values);
      return { keys, origin: origin(pose.point, parent?.pivot ?? center), angle: -pose.angle, scale: pose.scale };
    });
    deformers.push({ id, runtimeId, name, kind: 'rotation', partId: '', parentId: parent?.id ?? '', axes, forms });
    return { id, pivot };
  }
  const mount = body?.headMount && head ? rotation('头部挂载', 'DeformerHeadMount', body.headMount.pivot, undefined, bodyAxes,
    ([x, y, z, lean, knee]) => {
      const pose = evaluateHeadMountPose(body, x, y, z, lean, knee)!;
      return { point: pose.target, angle: pose.rotationDeg, scale: pose.scale };
    }) : undefined;
  const roll = head?.headRoll && rotation('头部旋转 Z', 'DeformerHeadRoll', head.headRoll.pivot, mount, headZ,
    ([, , z]) => ({ point: head.headRoll!.pivot, angle: z, scale: 1 }));
  function axesFor(motion: Motion): Axis[] {
    if (motion.kind === 'head') {
      if (head?.axisSources?.length) return headXY;
      const parents = chain<WarpGrid>(motion.node, headNodes);
      return headXY.filter(axis => parents.some(node => active(axis.index === 0 ? node.keyforms : node.keyformsY) || node.keyformsXY));
    }
    const parents = chain<BodyWarpGrid>(motion.node, bodyNodes);
    return bodyAxes.filter(axis => parents.some(node => [
      active(node.keyforms) || node.keyformsXY || node.keyformsXZ,
      active(node.keyformsY) || node.keyformsXY || node.keyformsYZ,
      active(node.keyformsZ) || node.keyformsXZ || node.keyformsYZ,
      active(node.keyformsLean), active(node.keyformsKneeInward),
    ][axis.index]));
  }
  function project(samples: Float32Array, pivot: Point) {
    return Array.from({ length: samples.length / 2 }, (_, index) =>
      origin([samples[index * 2], samples[index * 2 + 1]], pivot));
  }

  function wantsWarp(motion: Motion, hasMorphs: boolean) {
    if (mode === 'bake' || hasMorphs || !axesFor(motion).length) return false;
    if (mode === 'fit') return true;
    const parent = motion.kind === 'head' ? headNodes.get(motion.node.parent ?? '') : bodyNodes.get(motion.node.parent ?? '');
    return Boolean(parent && parent.cols <= 4 && parent.rows <= 4 && parent.interpolation !== 'smooth'
      && !(motion.kind === 'head' && (head?.axisSources?.length || ellipse)) && motion.node.cols <= 4 && motion.node.rows <= 4);
  }

  function geometry(motion: Motion | undefined, samples: Float32Array, partId: string, hasMorphs: boolean, name: string,
    options: { fit?: boolean; opacity?: (values: number[]) => number } = {}) {
    const parent = motion?.kind === 'head'
      ? head?.headRoll?.parts.includes(motion.node.id) ? roll : mount
      : undefined;
    const pivot = parent?.pivot ?? center;
    if (!motion) return { vertices: project(samples, pivot), parentId: '', axes: [], forms: [] };
    let axes = axesFor(motion);
    if (options.opacity) axes = bodyAxes.filter(axis => axes.includes(axis) || axis.index === 1);
    const neutral = evaluate(motion, samples, [0, 0, 0, 0, 0]);
    const fitted = options.fit !== false && wantsWarp(motion, hasMorphs);
    if (fitted) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let index = 0; index < samples.length; index += 2) {
        const x = samples[index], y = samples[index + 1];
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      const bbox = [minX - 1, minY - 1, maxX + 1, maxY + 1];
      const columns = Math.min(16, motion.node.cols * 2), rows = Math.min(16, motion.node.rows * 2);
      const latticePoints = lattice({ ...motion.node, bbox, cols: columns, rows } as WarpGrid);
      const id = randomUUID();
      deformers.push({ id, runtimeId: 'Warp_' + id.replaceAll('-', ''), name, kind: 'warp', partId, parentId: parent?.id ?? '',
        columns, rows, axes, forms: Array.from(grid(axes), ({ keys, values }) =>
          ({ keys, positions: project(evaluate(motion, latticePoints, values), pivot) })),
      });
      const vertices = Array.from({ length: samples.length / 2 }, (_, index) => [
        (samples[index * 2] - bbox[0]) / (bbox[2] - bbox[0]),
        (samples[index * 2 + 1] - bbox[1]) / (bbox[3] - bbox[1]),
      ] as Point);
      return { vertices, parentId: id, axes: [], forms: [] };
    }
    const forms = axes.length ? Array.from(grid(axes), ({ keys, values }) => ({
      keys, positions: project(evaluate(motion, samples, values), pivot), opacity: options.opacity?.(values),
    })) : [];
    return { vertices: project(neutral, pivot), parentId: parent?.id ?? '', axes, forms };
  }
  return { params, deformers, geometry, evaluate, wantsWarp };
}
