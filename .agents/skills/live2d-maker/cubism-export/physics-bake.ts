import { randomUUID } from 'node:crypto';
import { physicsExportChannels, type PhysicsDocument, type PhysicsGroup } from '../shared/physics.js';
import { createPointDeformer, type HeadNineAxis, type Point } from '../shared/nine-axis-model.js';
import type { PhysicsDocument as RigPhysics } from '../shared/deformer/types.js';

export type Parameter = { id: string; runtime_id: string; name: string; minimum: number; maximum: number;
  default_value: number; kind?: 'blend_shape'; repeat?: boolean };
export type MorphChannels = {
  parameter: string; keys: number[]; baseIndex: number;
  opacityDeltas?: number[];
  multiplyDeltas?: [number, number, number][];
  screenDeltas?: [number, number, number][];
  constraints?: { parameter: string; keys: number[]; weights: number[] }[];
};
export type Morph = MorphChannels & { positions: Point[][]; drawOrderDeltas?: number[] };
const target = (parameter_id: string) => ({ kind: 'resolved', parameter_id });
const ref = (Id: string) => ({ Target: 'Parameter', Id });
const vector = ([X, Y]: Point) => ({ X, Y });
const range = (Minimum: number, Default: number, Maximum: number) => ({ Minimum, Default, Maximum });
const weights = (weight: number) => Math.min(100, Math.max(0, weight * 100));
const runtimeKey = (name: string) => name.replace(/[^A-Za-z0-9_]/g, '_');
const neg = (value: number) => (value === 0 ? 0 : -value);

function defaultAngleScale(group: PhysicsGroup) {
  const preferred = group.primitives.filter(
    p => p.maxAngle > 0 && (!p.outputX || !p.outputX.includes('/') || p.outputX.startsWith(group.id + '/')),
  );
  const candidates = preferred.length ? preferred : group.primitives.filter(p => p.maxAngle > 0);
  const maxAngleDeg = candidates.length ? Math.max(...candidates.map(p => p.maxAngle)) : 180;
  return 1 / (maxAngleDeg * Math.PI / 180);
}

function vertices(group: PhysicsGroup) {
  let height = 0;
  return [{ radius: 0, mobility: 0, delay: 0, acceleration: 0, position: vector([0, 0]) },
    ...group.pendulum.map(({ length, ...link }) => ({ ...link, radius: length, position: vector([0, height += length]) }))]
    .map(node => ({ ...node, id: randomUUID(), extensions: {} }));
}

type PhysicsSetting = {
  id: string;
  name: string;
  external: string;
  chain: ReturnType<typeof vertices>;
  accepted: { parameter: Parameter; axis: string; weight: number; reflect: boolean }[];
  outputs: { parameter: Parameter; axis: string; vertex: number; scale: number; weight: number; reflect: boolean }[];
  normalization: { Position: ReturnType<typeof range>; Angle: ReturnType<typeof range> };
};

export function rigPhysics(document: RigPhysics | undefined, parameters: Parameter[]) {
  if (!document) return;
  const byRuntime = new Map(parameters.map(parameter => [parameter.runtime_id, parameter]));
  const axis = { x: 'X', y: 'Y', angle: 'Angle' };
  const physicsRange = ({ minimum, default: center, maximum }: RigPhysics['groups'][number]['normalization']['position']) =>
    range(minimum, center, maximum);
  const settings = document.groups.map(group => ({
    id: randomUUID(),
    name: group.name ?? group.id,
    external: group.id,
    chain: group.vertices.map(({ position, ...vertex }) => ({
      ...vertex, position: vector(position), id: randomUUID(), extensions: {},
    })),
    accepted: group.inputs.map(input => ({
      parameter: byRuntime.get(input.param)!, axis: axis[input.type], weight: input.weight, reflect: input.reflect ?? false,
    })),
    outputs: group.outputs.map(output => ({
      parameter: byRuntime.get(output.param)!, axis: 'Angle', vertex: output.vertexIndex,
      scale: output.scale, weight: output.weight, reflect: output.reflect ?? false,
    })),
    normalization: { Position: physicsRange(group.normalization.position), Angle: physicsRange(group.normalization.angle) },
  }));
  return serializePhysics(settings, document);
}

function serializePhysics(settings: PhysicsSetting[], document: Pick<RigPhysics, 'gravity' | 'wind' | 'fps'>) {
  if (!settings.length) return;
  const gravity = document.gravity ?? [0, 1];
  const wind = document.wind ?? [0, 0];
  const forces = {
    Gravity: vector([gravity[0], neg(gravity[1])]),
    Wind: vector([wind[0], neg(wind[1])]),
  };
  const meta = {
    PhysicsSettingCount: settings.length, TotalInputCount: settings.reduce((sum, group) => sum + group.accepted.length, 0),
    TotalOutputCount: settings.reduce((sum, group) => sum + group.outputs.length, 0),
    VertexCount: settings.reduce((sum, group) => sum + group.chain.length, 0), Fps: document.fps ?? 60, EffectiveForces: forces,
  };
  const persistent = { id: randomUUID(), opaque_source_ids: null, data: {
    version: 3, extensions: {}, meta: { ...meta, PhysicsDictionary: settings.map(group => ({ Id: group.id, Name: group.name })) },
    settings: settings.map(group => ({ id: group.id, external_id: group.external, extensions: {}, vertices: group.chain,
      normalization: group.normalization,
      inputs: group.accepted.map(input => ({ id: randomUUID(), source: target(input.parameter.id), weight: input.weight,
        kind: input.axis, reflect: input.reflect, reference_extensions: {}, extensions: {} })),
      outputs: group.outputs.map(output => ({ id: randomUUID(), destination: target(output.parameter.id),
        node_id: group.chain[output.vertex].id, scale: output.scale, weight: output.weight, kind: output.axis,
        reflect: output.reflect, reference_extensions: {}, extensions: {} })),
    })),
  } };
  const wire = { Version: 3, Meta: {
    ...meta, PhysicsDictionary: settings.map(group => ({ Id: group.external, Name: group.name })),
  }, PhysicsSettings: settings.map(group => ({ Id: group.external, Normalization: group.normalization,
    Input: group.accepted.map(input => ({ Source: ref(input.parameter.runtime_id), Weight: input.weight, Type: input.axis, Reflect: input.reflect })),
    Output: group.outputs.map(output => ({ Destination: ref(output.parameter.runtime_id), VertexIndex: output.vertex,
      Scale: output.scale, Weight: output.weight, Type: output.axis, Reflect: output.reflect })),
    Vertices: group.chain.map(node => ({ Position: node.position, Mobility: node.mobility,
      Delay: node.delay, Acceleration: node.acceleration, Radius: node.radius })),
  })) };
  return { persistent, wire };
}

export function bakePhysics(head: HeadNineAxis | undefined, document: PhysicsDocument | undefined, parameters: Parameter[]) {
  if (!head || !document) return;
  const deform = createPointDeformer(head, 0, 0), groups = new Map(document.groups.map(group => [group.id, group]));
  const channels = physicsExportChannels(head, document).map((descriptor, index) => {
    const group = groups.get(descriptor.group)!;
    const parameter: Parameter = { id: randomUUID(), runtime_id: `ParamPhysics_${runtimeKey(group.id)}_${index + 1}`,
      name: `${group.name} ${descriptor.channel}`, minimum: -1, maximum: 1, default_value: 0, kind: 'blend_shape' };
    parameters.push(parameter);
    return { ...descriptor, parameter, group };
  });
  const byRuntime = new Map(parameters.map(parameter => [parameter.runtime_id, parameter]));
  const settings = [...groups.values()].filter(group => group.enabled !== false).flatMap(group => {
    const bound = channels.filter(channel => channel.group === group);
    const build = (selected: typeof bound, auxiliary: boolean) => {
      if (!selected.length) return [];
      const chain = vertices(group);
      const inputs = group.inputs.filter(input => auxiliary ? input.type === 'y' : input.type !== 'y');
      const sources = inputs.length ? inputs : auxiliary ? [{ param: 'ParamAngleY', type: 'x' as const, weight: 1 }] : [];
      const accepted = sources.flatMap(input => {
        const parameter = byRuntime.get(input.param);
        if (!parameter) return [];
        return [{ parameter, axis: auxiliary || input.type === 'x' ? 'X' : 'Angle',
          weight: weights(input.weight * (input.scale ?? 1)), reflect: Boolean(input.reflect) }];
      });
      if (!accepted.length) return [];
      const angleScale = defaultAngleScale(group);
      const outputs = selected.map(channel => {
        const authored = group.outputs.find(output => output.id === channel.channel);
        const vertex = authored?.vertex ?? (typeof channel.channel === 'number' ? channel.channel : chain.length - 1);
        const axis = auxiliary || authored?.type === 'x' ? 'X' : 'Angle';
        const fallbackScale = auxiliary || axis === 'X'
          ? (chain[vertex].radius > 0 ? 1 / chain[vertex].radius : 1)
          : angleScale;
        return { parameter: channel.parameter, vertex, axis,
          scale: authored?.scale ?? fallbackScale,
          weight: weights(authored?.weight ?? 1), reflect: Boolean(authored?.reflect) };
      });
      return [{ id: randomUUID(), name: group.name + (auxiliary ? ' · 垂直与挤压' : ''),
        external: `Physics_${runtimeKey(group.id)}_${auxiliary ? 'aux' : 'main'}`, chain, accepted, outputs,
        normalization: { Position: range(-10, 0, 10), Angle: range(-30, 0, 30) } }];
    };
    const needsAux = (channel: typeof bound[number]) =>
      channel.kind === 'lift' || channel.kind === 'squash' || group.outputs.some(item => item.id === channel.channel && item.type === 'y');
    return [...build(bound.filter(channel => !needsAux(channel)), false), ...build(bound.filter(needsAux), true)];
  });
  return { ...serializePhysics(settings, document), affects(partId: string, casterId?: string) {
    return channels.some(channel => channel.negative.affects(partId, casterId));
  }, morphs(partId: string, neutral: Float32Array, casterId?: string): Morph[] {
    return channels.flatMap(channel => {
      if (!channel.negative.affects(partId, casterId)) return [];
      const sample = (frame: typeof channel.negative) => {
        const points = frame.apply(partId, neutral, deform, casterId);
        return Array.from({ length: points.length / 2 }, (_, i) =>
          [points[i * 2] - neutral[i * 2], neutral[i * 2 + 1] - points[i * 2 + 1]] as Point);
      };
      const negative = sample(channel.negative), positive = sample(channel.positive);
      return negative.some(p => p[0] || p[1]) || positive.some(p => p[0] || p[1])
        ? [{ parameter: channel.parameter.id, keys: [-1, 0, 1], baseIndex: 1,
          positions: [negative, negative.map(() => [0, 0]), positive] }] : [];
    });
  } };
}
