import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { kraContents, kraLayers } from '../shadow/delivery.ts';
import { layerPartName, matchLayerPart } from '../shared/layer-names.ts';
import { kraFileNames } from '../shared/kra-paths.ts';
import { readStep } from '../shared/step-chain.ts';
import { partPath } from './ownership.ts';
import { normalizeUuid, readOptionalJson } from './internal.ts';

type Scope = 'face' | 'hair' | 'accessory';
export type ProjectionBinding = { casters: string[]; receivers: string[] };
export type MaterialSelection = {
  uuid: string; id: string; partId: string; scope: Scope; role?: 'shadow';
  casterPartId?: string; receiverPartIds?: string[]; receiverLayerUuids?: string[]; follow?: string;
};
export function savedLayerVisible(layers: Map<string, Record<string, string>>, layerId: string): boolean {
  for (let at = layerId; at; at = layers.get(at)?.parent ?? '') if (layers.get(at)?.visible === '0') return false;
  return true;
}
const scopeOf = (id: string): Scope | undefined => {
  const path = partPath(id);
  if (path === 'face' || path.startsWith('face/') || path === 'neck' || path.startsWith('neck/')) return 'face';
  if (path === 'hair' || path.startsWith('hair/')) return 'hair';
  if (path === 'head_accessories' || path.startsWith('head_accessories/') || path.startsWith('head_accessories::')) return 'accessory';
};

// Shadow production already identifies the real source and receiver layers.
// Prefer those UUIDs to a receiver container's name. Name matching remains a
// fallback for artwork that has not gone through shadow production.
export function selectHeadMaterials(layers: Map<string, Record<string, string>>, partIds: string[], shadows: any[], includeHidden = false): MaterialSelection[] {
  const selected = new Map<string, MaterialSelection>(), shadowIds = new Set(shadows.map(s => normalizeUuid(s.shadowLayerUuid ?? '')));
  for (const shadow of shadows) {
    for (const [ids, parts] of [[shadow.casterLayerUuids, [shadow.casterPartId]], [shadow.receiverLayerUuids, shadow.receiverPartIds]] as const) {
      for (const [i, layerId] of (ids ?? []).entries()) {
        const partId = parts?.length === 1 ? parts[0] : parts?.[i], scope = typeof partId === 'string' ? scopeOf(partId) : undefined;
        if (scope && layers.has(normalizeUuid(layerId)))
          selected.set(normalizeUuid(layerId), { uuid: normalizeUuid(layerId), id: partPath(partId), partId, scope });
      }
    }
  }
  for (const [layerId, layer] of layers) {
    if (selected.has(layerId) || shadowIds.has(layerId) || layer.nodetype.endsWith('mask') || !includeHidden && !savedLayerVisible(layers, layerId)) continue;
    const name = layerPartName(layer.name ?? '').name, partId = matchLayerPart(layer.name ?? '', partIds);
    const scope = partId ? scopeOf(partId) : undefined;
    if (partId && scope) selected.set(layerId, { uuid: layerId, id: name, partId, scope });
  }
  const descendant = (child: string, parent: string) => {
    for (let at = layers.get(child)?.parent; at; at = layers.get(at)?.parent) if (at === parent) return true;
    return false;
  };
  // Never export the same part twice through its receiver group and paint layer.
  for (const layerId of selected.keys()) {
    if (layers.get(layerId)?.nodetype !== 'grouplayer') continue;
    if ([...selected.values()].some(other => other.uuid !== layerId && descendant(other.uuid, layerId))) selected.delete(layerId);
  }
  // A shadow belongs to its caster even when physically stored under a receiver.
  for (const shadow of shadows) {
    const layerId = normalizeUuid(shadow.shadowLayerUuid ?? '');
    const caster = shadow.casterLayerUuids?.map((id: string) => selected.get(normalizeUuid(id))).find(Boolean);
    const partId = shadow.casterPartId ?? caster?.partId;
    const scope = scopeOf(partId ?? '');
    if (!scope || !layers.has(layerId)) continue;
    selected.set(layerId, { uuid: layerId, id: shadow.id ?? layerId, partId, scope, role: 'shadow',
      casterPartId: partId, receiverPartIds: shadow.receiverPartIds ?? [],
      receiverLayerUuids: (shadow.receiverLayerUuids ?? []).map(normalizeUuid), follow: shadow.follow ?? 'caster' });
  }
  const values = [...selected.values()];
  for (const [id, paints] of Map.groupBy(values.filter(row => !row.role), row => row.id)) {
    if (paints.length > 1) for (const paint of paints) paint.id = `${id}::${paint.uuid}`;
  }
  return values;
}

export async function readHeadShadowRelations(document: string, taskRoot: string): Promise<any[]> {
  const directory = resolve(taskRoot), path = join(directory, 'shadows.json');
  const text = await readFile(path, 'utf8').catch(async error => {
    if (error.code !== 'ENOENT') throw error;
    if (resolve(document) === join(directory, kraFileNames.characterShadowed) && (await readStep(join(directory, 'shadow/step01_mask'))).status === 'completed') {
      throw new Error(`头部九轴缺少上游投影关系：${path}`, { cause: error });
    }
  });
  if (text === undefined) return [];
  const value = JSON.parse(text);
  if (!Array.isArray(value?.shadows)) throw Error(`无效的投影关系：${path}`);
  return value.shadows;
}

export async function headMaterialSelection(document: string, taskRoot: string,
  options: { layers?: ReturnType<typeof kraLayers>; includeHidden?: boolean; shadows?: any[] } = {}) {
  const layers = options.layers ?? kraLayers(kraContents(await readFile(document)).xml), partIds: string[] = [];
  const walk = (groups: any[]) => { for (const group of groups) { partIds.push('character:' + group.id); walk(group.groups ?? []); } };
  walk((await readOptionalJson(join(taskRoot, 'groups.json')))?.groups ?? []);
  // Old materials still have semantic layer names, even without a groups file.
  if (!partIds.length) for (const layer of layers.values()) {
    const name = layerPartName(layer.name ?? '').name;
    if (scopeOf(name)) partIds.push('character:' + name);
  }
  const shadows = options.shadows ?? await readHeadShadowRelations(document, taskRoot);
  const selections = selectHeadMaterials(layers, [...new Set(partIds)], shadows, options.includeHidden);
  const projectionBindings = new Map<string, ProjectionBinding>();
  for (const shadow of shadows) {
    if (!shadow.shadowLayerUuid) continue;
    projectionBindings.set(normalizeUuid(shadow.shadowLayerUuid), {
      casters: (shadow.casterLayerUuids ?? []).map(normalizeUuid),
      receivers: (shadow.receiverLayerUuids ?? []).map(normalizeUuid),
    });
  }
  return { selections, shadowLayerUuids: [...projectionBindings.keys()], projectionBindings };
}
