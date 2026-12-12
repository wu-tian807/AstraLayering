import { access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { kraContents, kraLayers } from '../shadow/delivery.ts';
import { layerPartName, matchLayerPart } from '../shared/layer-names.ts';
import { companionPngPath, kraTaskPaths } from '../shared/kra-paths.ts';
import { headModelCandidates, nineAxisArtifacts, previousHeadPath } from '../shared/nine-axis.ts';
import { hasPreparedHead, preparedHeadModels, preparedHeadPhysics } from '../shared/head-archive.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { readHeadShadowRelations, savedLayerVisible, type ProjectionBinding } from '../nine-axis/materials.ts';
import { partPath, withinPart } from '../nine-axis/ownership.ts';
import { readStep } from '../shared/step-chain.ts';
import type { BodyLevel } from '../shared/body-nine-axis-model.js';

export type BodyScope = BodyLevel;
export type BodyMaterialSelection = {
  uuid: string;
  id: string;
  partId: string;
  scope: BodyScope;
  role?: 'shadow';
  casterPartId?: string;
  receiverPartIds?: string[];
  receiverLayerUuids?: string[];
  follow?: string;
};

export type BodyInput = {
  document: string;
  sourceColor?: string;
  upstreamHeadModel?: string;
  upstreamHeadPhysics?: string;
  headAxis?: number;
  headPivot?: [number, number];
  headBounds?: [number, number, number, number];
};

const uuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();
const exists = (path: string) => access(path).then(() => true, () => false);

const headScopes = ['face', 'hair', 'head_accessories'];
const headOnlyScope = (id: string) => headScopes.some(scope => withinPart(id, scope));

function headOwnership(layers: ReturnType<typeof kraLayers>, id: string, bound: ReadonlySet<string>,
  labels: (id: string) => readonly string[]) {
  let head = bound.has(id), neck = false;
  for (let at: string | undefined = id; at && layers.has(at); at = layers.get(at)?.parent) {
    const names = labels(at);
    neck ||= names.some(name => withinPart(name, 'neck'));
    head ||= names.some(headOnlyScope);
  }
  return head && !neck;
}

async function* completedHeadModels(root: string, prepared: boolean) {
  for (const relative of prepared ? preparedHeadModels : headModelCandidates) {
    const path = fromTaskPath(root, relative);
    if ((await readStep(dirname(path))).status === 'completed' && await exists(path)) yield path;
  }
}

/** Resolve the latest saved KRA and completed head model for a task. */
export async function resolveBodyInput(taskRoot: string): Promise<BodyInput> {
  const root = resolve(taskRoot);
  let upstreamHeadModel: string | undefined;
  let document: string | undefined;
  let headAxis: number | undefined;
  let headPivot: [number, number] | undefined;
  let headBounds: [number, number, number, number] | undefined;

  const prepared = await hasPreparedHead(root);
  for await (const path of completedHeadModels(root, prepared)) {
    const doc = JSON.parse(await readFile(path, 'utf8'));
    if (typeof doc?.source?.document === 'string') {
      const candidateDoc = fromTaskPath(root, doc.source.document);
      if (await exists(candidateDoc)) {
        upstreamHeadModel = path;
        document = candidateDoc;
        if (typeof doc.axis === 'number' && Number.isFinite(doc.axis)) headAxis = doc.axis;
        if (Array.isArray(doc.headRoll?.pivot) && doc.headRoll.pivot.length === 2 && doc.headRoll.pivot.every(Number.isFinite)) {
          headPivot = [doc.headRoll.pivot[0], doc.headRoll.pivot[1]];
        }
        if (doc.view && [doc.view.x, doc.view.y, doc.view.width, doc.view.height].every(Number.isFinite)) {
          headBounds = [doc.view.x, doc.view.y, doc.view.x + doc.view.width, doc.view.y + doc.view.height];
        }
        break;
      }
    }
  }

  let sourceColor: string | undefined;
  if (!document) {
    for (const [kra, png] of [
      [kraTaskPaths.characterShadowed, companionPngPath(kraTaskPaths.characterShadowed)],
      [kraTaskPaths.characterAssembled, companionPngPath(kraTaskPaths.characterAssembled)],
    ]) {
      const candidate = fromTaskPath(root, kra);
      if (await exists(candidate)) {
        document = candidate;
        const color = fromTaskPath(root, png);
        if (await exists(color)) sourceColor = color;
        break;
      }
    }
  } else {
    for (const png of [
      companionPngPath(document),
      companionPngPath(kraTaskPaths.nineAxisAccessories),
      previousHeadPath(companionPngPath(kraTaskPaths.nineAxisAccessories)),
      companionPngPath(kraTaskPaths.characterShadowed),
      companionPngPath(kraTaskPaths.characterAssembled),
    ]) {
      const color = fromTaskPath(root, png);
      if (await exists(color)) { sourceColor = color; break; }
    }
  }

  if (!document) throw Error('身体九轴准备缺少上游 KRA（需要头部九轴、阴影或穿戴组装的已保存工程）');
  const physicsPath = fromTaskPath(root, prepared ? preparedHeadPhysics : nineAxisArtifacts.headPhysics);
  const legacyPhysics = fromTaskPath(root, previousHeadPath(nineAxisArtifacts.headPhysics));
  const upstreamHeadPhysics = await exists(physicsPath) ? physicsPath : !prepared && await exists(legacyPhysics) ? legacyPhysics : undefined;
  return { document, sourceColor, upstreamHeadModel, upstreamHeadPhysics, headAxis, headPivot, headBounds };
}

export function selectBodyMaterials(
  layers: Map<string, Record<string, string>>,
  partIds: string[],
  shadows: any[],
  headLayerUuids: ReadonlySet<string> = new Set(),
  includeHidden = false,
): BodyMaterialSelection[] {
  const selected: BodyMaterialSelection[] = [];
  const shadowIds = new Set(shadows.map(s => uuid(s.shadowLayerUuid ?? '')));
  const references = new Map<string, string>();
  for (const shadow of shadows) {
    for (const [ids, parts] of [
      [shadow.casterLayerUuids, [shadow.casterPartId]],
      [shadow.receiverLayerUuids, shadow.receiverPartIds],
    ] as const) {
      for (const [i, rawId] of (ids ?? []).entries()) {
        const partId = parts?.length === 1 ? parts[0] : parts?.[i];
        if (typeof partId === 'string' && partId) references.set(uuid(rawId ?? ''), partId);
      }
    }
  }

  const names = new Map([...layers].map(([id, layer]) => {
    const { name, namespace } = layerPartName(layer.name ?? '');
    const explicit = /^(?:character|clothing):/.test(name) ? name : namespace && namespace + name;
    const partId = references.get(id) ?? matchLayerPart(layer.name ?? '', partIds) ?? explicit;
    return [id, { name, partId }];
  }));
  const ownership = (id: string) => {
    const excluded = headOwnership(layers, id, headLayerUuids, at => {
      const label = names.get(at)!;
      return [label.name, label.partId ?? ''];
    });
    let inherited: string | undefined;
    for (let at = layers.get(id)?.parent; at && names.has(at) && !inherited; at = layers.get(at)?.parent) {
      inherited = names.get(at)?.partId;
    }
    return { excluded, inherited };
  };

  // Body owns every visible paint layer left after removing the head. Semantic
  // bindings only label the remaining layers and identify projection endpoints.
  for (const [layerId, layer] of layers) {
    if (layer.nodetype !== 'paintlayer' || shadowIds.has(layerId) || (!includeHidden && !savedLayerVisible(layers, layerId))) continue;
    const { excluded, inherited } = ownership(layerId);
    if (excluded) continue;
    const { name, partId: ownPart } = names.get(layerId)!;
    const partId = ownPart ?? inherited ?? `character:${name || layerId}`;
    const id = ownPart ? partPath(ownPart) : name || `body/${layerId.slice(0, 8)}`;
    selected.push({ uuid: layerId, id, partId, scope: partId.startsWith('clothing:') ? 'clothing' : 'body' });
  }

  for (const shadow of shadows) {
    const partId = shadow.casterPartId;
    const layerId = uuid(shadow.shadowLayerUuid ?? '');
    if (typeof partId !== 'string' || !partId || headOnlyScope(partId) || !layers.has(layerId) || ownership(layerId).excluded) continue;
    if (!includeHidden && !savedLayerVisible(layers, layerId)) continue;
    selected.push({
      uuid: layerId,
      id: shadow.id ?? layerId,
      partId,
      scope: partId.startsWith('clothing:') ? 'clothing' : 'body',
      role: 'shadow',
      casterPartId: partId,
      receiverPartIds: shadow.receiverPartIds ?? [],
      receiverLayerUuids: (shadow.receiverLayerUuids ?? []).map(uuid),
      follow: shadow.follow,
    });
  }

  // Disambiguate multiple native layers belonging to the same part.
  for (const [id, paints] of Map.groupBy(selected.filter(row => !row.role), row => row.id)) {
    if (paints.length > 1) for (const paint of paints) paint.id = `${id}::${paint.uuid}`;
  }
  return selected;
}

export async function bodyMaterialSelection(
  document: string,
  taskRoot: string,
  options: { layers?: ReturnType<typeof kraLayers>; includeHidden?: boolean; upstreamHeadModel?: string; shadows?: any[] } = {},
) {
  const root = resolve(taskRoot);
  const layers = options.layers ?? kraLayers(kraContents(await readFile(document)).xml);
  const partIds: string[] = [];
  const walk = (prefix: string, groups: any[]) => {
    for (const group of groups) {
      partIds.push(prefix + group.id);
      walk(prefix, group.groups ?? []);
    }
  };
  const optional = async (path: string) => {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  };

  walk('character:', (await optional(join(root, 'part-layering/groups.json')))?.groups ?? []);
  walk('clothing:', (await optional(join(root, 'clothing-part-layering/groups.json')))?.groups ?? []);

  // Collect head-bound UUIDs from the latest head model (if any) so head parts are excluded,
  // while keeping `neck` available for body nine-axis.
  const headLayerUuids = new Set<string>();
  let headModelPath = options.upstreamHeadModel;
  if (!headModelPath) for await (const candidate of completedHeadModels(root, await hasPreparedHead(root))) {
    headModelPath = candidate;
    break;
  }
  if (headModelPath) {
    const headDoc = await optional(headModelPath);
    for (const part of headDoc?.parts ?? []) {
      if (!part?.uuid) continue;
      if (withinPart(part.id ?? '', 'neck') || withinPart(part.partId ?? '', 'neck')) continue;
      headLayerUuids.add(uuid(part.uuid));
    }
  }
  const headManifest = await optional(join(root, 'nine-axis/step01_preparation/head_parts_manifest.json'));
  for (const row of [...headManifest?.parts ?? [], ...headManifest?.referenceLayers ?? [], ...headManifest?.shadowLayers ?? []]) {
    if (!row?.uuid) continue;
    if (withinPart(row.partId ?? row.id ?? '', 'neck')) continue;
    if (row.scope === 'face' || row.scope === 'hair' || row.scope === 'accessory') headLayerUuids.add(uuid(row.uuid));
  }

  const shadows = options.shadows ?? await readHeadShadowRelations(document, root);
  const selected = new Map(
    selectBodyMaterials(layers, [...new Set(partIds)], shadows, headLayerUuids, options.includeHidden)
      .map(row => [row.uuid, row]),
  );

  // Preserve preparation manifest UUID bindings when display names change later.
  const bodyManifest = await optional(join(root, 'body-nine-axis/step01_preparation/body_parts_manifest.json'));
  for (const row of [...bodyManifest?.parts ?? [], ...bodyManifest?.shadowLayers ?? []]) {
    const key = uuid(row.uuid ?? '');
    const previous = selected.get(key);
    if (!previous || !row.partId || !row.scope) continue;
    selected.set(key, {
      ...previous,
      uuid: key,
      id: row.id,
      partId: row.partId,
      scope: row.scope,
      ...(row.materialRole === 'shadow'
        ? {
            role: 'shadow',
            casterPartId: row.casterPartId,
            receiverPartIds: row.receiverPartIds ?? [],
            receiverLayerUuids: row.receiverLayerUuids ?? [],
            follow: row.follow,
          }
        : {}),
    });
  }

  const selections = [...selected.values()];
  const projectionBindings = new Map<string, ProjectionBinding>();
  for (const shadow of shadows) {
    if (!shadow.shadowLayerUuid) continue;
    projectionBindings.set(uuid(shadow.shadowLayerUuid), {
      casters: (shadow.casterLayerUuids ?? []).map(uuid),
      receivers: (shadow.receiverLayerUuids ?? []).map(uuid),
    });
  }
  for (const row of selections) {
    if (row.role === 'shadow' && !projectionBindings.has(row.uuid)) {
      projectionBindings.set(row.uuid, {
        casters: selections.filter(part => !part.role && part.partId === row.casterPartId).map(part => part.uuid),
        receivers: (row.receiverLayerUuids ?? []).map(uuid),
      });
    }
  }
  const headPaintUuids = new Set([...layers].filter(([id]) => headOwnership(layers, id, headLayerUuids, at => {
    const { name, namespace } = layerPartName(layers.get(at)?.name ?? '');
    return [name, matchLayerPart(layers.get(at)?.name ?? '', partIds) ?? (namespace ? namespace + name : '')];
  })).map(([id]) => id));
  return { selections, shadowLayerUuids: [...projectionBindings.keys()], projectionBindings, headLayerUuids, headPaintUuids };
}
