import { STANDARD_PARAM_IDS } from '../../deformer/parameter-catalog.js';
import type { PhysicsDocument, PhysicsGroupDef, PhysicsVertexDef } from '../../deformer/types.js';
import { editRig, rigTool } from '../rig-context.ts';
import type { PhysicsContext } from './author.ts';

type Link = Omit<PhysicsVertexDef, 'position' | 'radius'> & { length: number };
type GroupEdit = Partial<Pick<PhysicsGroupDef, 'name' | 'inputs' | 'normalization'>> & {
  id: string;
  pendulum?: Link[];
  outputs?: Omit<PhysicsGroupDef['outputs'][number], 'type'>[];
};
type Args = {
  revision: string;
  groups?: GroupEdit[];
  order?: string[];
  remove?: string[];
  fps?: number;
};

function vertices(links: Link[]): PhysicsVertexDef[] {
  const result: PhysicsVertexDef[] = [{ position: [0, 0], radius: 0, mobility: 1, delay: 1, acceleration: 1 }];
  let y = 0;
  for (const { length, mobility, delay, acceleration } of links) {
    y += length;
    result.push({ position: [0, y], radius: length, mobility, delay, acceleration });
  }
  return result;
}

function update(group: GroupEdit, previous?: PhysicsGroupDef): PhysicsGroupDef {
  if ('primitives' in group) throw Error('Use inputs, pendulum and outputs');
  const { id, name = previous?.name, inputs = previous?.inputs, pendulum } = group;
  const nodes = pendulum ? vertices(pendulum) : previous?.vertices;
  const outputs = group.outputs?.map(out => ({ ...out, type: 'angle' as const })) ?? previous?.outputs;
  if (!inputs?.length || !nodes || nodes.length < 2 || !outputs?.length) {
    throw Error(id + ': supply inputs, pendulum and outputs for a new group');
  }
  const existingOutputs = new Set(previous?.outputs.map(out => out.param));
  for (const out of outputs) {
    if (STANDARD_PARAM_IDS.has(out.param) && !existingOutputs.has(out.param)) {
      throw Error(`${id}: 内置标准参数 ${out.param} 不能作为物理输出，请新建自定义物理参数`);
    }
  }
  const range = { minimum: -10, default: 0, maximum: 10 };
  const normalization = group.normalization ?? previous?.normalization ?? { position: range, angle: range };
  return { id, ...(name !== undefined ? { name } : {}), normalization, inputs, vertices: nodes, outputs };
}

function apply(physics: PhysicsDocument, { groups = [], order, remove = [], fps }: Args): PhysicsDocument {
  const current = new Map(physics.groups.map(g => [g.id, g]));
  const ids = [...remove, ...groups.map(g => g.id)];
  if (ids.length !== new Set(ids).size || (!ids.length && !order && fps === undefined)) throw Error('Expected distinct group edits');
  for (const id of remove) if (!current.delete(id)) throw Error('Unknown physics group: ' + id);
  for (const group of groups) current.set(group.id, update(group, current.get(group.id)));
  if (order && (order.length !== current.size || new Set(order).size !== current.size || order.some(id => !current.has(id)))) {
    throw Error('Order must list every remaining group exactly once');
  }
  if (fps !== undefined && !(Number.isFinite(fps) && fps > 0)) throw Error('Expected positive physics FPS');
  return { ...physics, ...(fps !== undefined ? { fps } : {}),
    groups: order ? order.map(id => current.get(id)!) : [...current.values()] };
}

export function createEditPhysicsTool(context: PhysicsContext) {
  return rigTool<Args>('edit_physics', (args, signal) =>
    editRig(context, args.revision, signal, ({ snapshot }) => {
      const physics = apply(snapshot.physics!, args);
      return { snapshot: { ...snapshot, physics }, result: { fps: physics.fps, groups: physics.groups.map(g => g.id) } };
    }));
}
