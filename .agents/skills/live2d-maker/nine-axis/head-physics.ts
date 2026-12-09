import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { nineAxisArtifacts } from '../shared/nine-axis.ts';
import type { HeadNineAxis } from '../shared/nine-axis-model.js';
import { validatePhysics, checkPhysicsGeometry, type PhysicsDocument } from '../shared/physics.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { toTaskPathReal } from '../shared/task-paths.ts';
import { readUpstream } from './continuation.ts';
import { wholeHeadScope } from './head-controls.ts';
import { ownsNode } from './ownership.ts';
import { headMaterialSelection } from './materials.ts';
import { kraContents, kraLayers } from '../shadow/delivery.ts';
import { modelDocument } from './source.ts';
import { normalizeUuid } from './internal.ts';

export const headPhysicsFile = (directory: string) => join(directory, 'physics.json');
export const emptyHeadPhysics = (): PhysicsDocument => ({ version: 1, kind: 'physics', fps: 60, gravity: [0, 1], wind: [0, 0], groups: [] });

export async function readHeadPhysics(directory: string, draft = false): Promise<unknown> {
  try { return JSON.parse(await readFile(headPhysicsFile(directory), 'utf8')); }
  catch (error) {
    if (draft && (error as NodeJS.ErrnoException).code === 'ENOENT') return emptyHeadPhysics();
    throw Error('无法读取头部物理配置 physics.json', { cause: error });
  }
}

export function headPhysicsParts(doc: HeadNineAxis) {
  const rolled = new Set(doc.headRoll?.parts);
  return doc.parts.filter(part => rolled.has(part.id) && !part.context && !part.role && !part.shadow &&
    part.material !== 'transparent' && ownsNode(doc, part, wholeHeadScope));
}

export async function headPhysicsBindings(root: string, doc: HeadNineAxis) {
  const document = modelDocument(root, doc);
  if (!document) throw Error('头部物理需要九轴模型引用的原生 KRA');
  const layers = kraLayers(kraContents(await readFile(document)).xml);
  const { projectionBindings } = await headMaterialSelection(document, root, { layers, includeHidden: true });
  const bound = Map.groupBy(doc.parts.filter(part => part.uuid && !part.role), part => normalizeUuid(part.uuid!));
  return headPhysicsParts(doc).map(part => {
    const followShadows = doc.parts.filter(shadow => shadow.shadow?.casters.includes(part.id)).map(shadow => ({
      id: shadow.id, name: shadow.name ?? shadow.id, uuid: shadow.uuid,
    }));
    // Match the renderer's single native caster rule for unbound projections.
    const uuid = part.uuid == null ? undefined : normalizeUuid(part.uuid);
    if (uuid && bound.get(uuid)?.length === 1) {
      for (const [id, projection] of projectionBindings) {
        const layer = layers.get(id);
        if (layer?.nodetype !== 'paintlayer' || projection.casters.length !== 1 || projection.casters[0] !== uuid || bound.has(id)) continue;
        followShadows.push({ id: '__studio__/' + id, name: layer.name ?? id, uuid: id });
      }
    }
    return { partId: part.id, name: part.name ?? part.id, level: part.level, bbox: part.bbox, followShadows };
  });
}

export function validateHeadPhysics(value: unknown, doc: HeadNineAxis) {
  const validated = validatePhysics(value, doc);
  const parts = new Set(headPhysicsParts(doc).map(part => part.id));
  const params = new Set(['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']);
  for (const group of validated.groups) {
    for (const input of group.inputs) if (!params.has(input.param)) throw Error(`头部物理：${group.id} 不能使用参数 ${input.param}`);
    for (const primitive of group.primitives) if (!parts.has(primitive.partId)) {
      throw Error(`头部物理：${group.id} 不能绑定 ${primitive.partId}`);
    }
  }
  checkPhysicsGeometry(doc, validated);
  return validated;
}

async function headPhysicsSource(root: string, doc: HeadNineAxis) {
  const document = modelDocument(root, doc);
  if (!doc.headRoll || !document) throw Error('头部物理需要已完成的头部 Z 轴模型及其 KRA 来源');
  if (!(await stat(document)).isFile()) throw Error('头部物理的上游 KRA 来源须为文件');
  return { version: 1, upstreamModel: nineAxisArtifacts.headRollDeformers, sourceDocument: await toTaskPathReal(root, document) };
}

export async function seedHeadPhysics(directory: string, upstream: string, root: string) {
  const { doc } = await readUpstream(upstream);
  const source = await headPhysicsSource(root, doc);
  await writeAtomic(join(directory, 'source.json'), JSON.stringify(source, null, 2) + '\n');
  return doc;
}

export async function finishHeadPhysics(directory: string, upstream: string, root: string) {
  const { doc } = await readUpstream(upstream);
  const expected = await headPhysicsSource(root, doc);
  const source = JSON.parse(await readFile(join(directory, 'source.json'), 'utf8'));
  if (!source || source.version !== expected.version || source.upstreamModel !== expected.upstreamModel ||
    source.sourceDocument !== expected.sourceDocument) throw Error('头部物理的 source.json 缺少有效的上游模型或 KRA 来源');
  validateHeadPhysics(await readHeadPhysics(directory), doc);
  if (!(await readFile(join(directory, 'notes.md'), 'utf8')).trim()) throw Error('头部物理需要非空制作说明 notes.md');
}
