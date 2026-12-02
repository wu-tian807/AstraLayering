import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { kraContents, kraLayers } from '../shadow/delivery.ts';
import { layerPartName, matchLayerPart } from '../shared/layer-names.ts';
import { nineAxisArtifacts } from '../shared/nine-axis.ts';
import { fromTaskPath } from '../shared/task-paths.ts';
import { readHeadShadowRelations, savedLayerVisible, type ProjectionBinding } from '../nine-axis/materials.ts';
import { partPath } from '../nine-axis/ownership.ts';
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

const headOnlyScope = (id: string): boolean => {
  const path = partPath(id);
  return path === 'face' || path.startsWith('face/')
    || path === 'hair' || path.startsWith('hair/')
    || path === 'head_accessories' || path.startsWith('head_accessories/') || path.startsWith('head_accessories::');
};

const bodyScopeOf = (partId: string): BodyScope | undefined => {
  if (partId.startsWith('clothing:')) return 'clothing';
  const path = partPath(partId);
  if (!path || headOnlyScope(partId)) return undefined;
  return 'body';
};

const headModelCandidates = [
  nineAxisArtifacts.headRollDeformers,
  nineAxisArtifacts.headCornersDeformers,
  nineAxisArtifacts.headPitchDeformers,
  nineAxisArtifacts.accessoriesDeformers,
  nineAxisArtifacts.hairDeformers,
  nineAxisArtifacts.jawLineDeformers,
];

/** Resolve the latest saved KRA and completed head model for a task. */
export async function resolveBodyInput(taskRoot: string): Promise<BodyInput> {
  const root = resolve(taskRoot);
  let upstreamHeadModel: string | undefined;
  let document: string | undefined;
  let headAxis: number | undefined;
  let headPivot: [number, number] | undefined;
  let headBounds: [number, number, number, number] | undefined;

  for (const relative of headModelCandidates) {
    const path = fromTaskPath(root, relative);
    if (!await exists(path)) continue;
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
      ['shadow/step01_mask/character-shadowed.kra', 'shadow/step01_mask/character-shadowed.png'],
      ['character-assembly/step01/character-assembled.kra', 'character-assembly/step01/character-assembled.png'],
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
      'nine-axis/step09_head-accessories/character-nine-axis.png',
      'shadow/step01_mask/character-shadowed.png',
      'character-assembly/step01/character-assembled.png',
    ]) {
      const color = fromTaskPath(root, png);
      if (await exists(color)) { sourceColor = color; break; }
    }
  }

  if (!document) throw Error('身体九轴准备缺少上游 KRA（需要头部九轴、阴影或穿戴组装的已保存工程）');
  const physicsPath = fromTaskPath(root, nineAxisArtifacts.headPhysics);
  const upstreamHeadPhysics = await exists(physicsPath) ? physicsPath : undefined;
  return { document, sourceColor, upstreamHeadModel, upstreamHeadPhysics, headAxis, headPivot, headBounds };
}

export function selectBodyMaterials(
  layers: Map<string, Record<string, string>>,
  partIds: string[],
  shadows: any[],
  headLayerUuids: ReadonlySet<string> = new Set(),
  includeHidden = false,
): BodyMaterialSelection[] {
  const selected = new Map<string, BodyMaterialSelection>();
  const shadowIds = new Set(shadows.map(s => uuid(s.shadowLayerUuid ?? '')).filter(Boolean));
  const neckUuids = new Set<string>();
  for (const [layerId, layer] of layers) {
    const partId = matchLayerPart(layer.name ?? '', partIds);
    const p = partId ? partPath(partId) : layerPartName(layer.name ?? '').name;
    if (p === 'neck' || p.startsWith('neck/')) neckUuids.add(layerId);
  }
  const isExcludedHead = (layerId: string) => headLayerUuids.has(layerId) && !neckUuids.has(layerId);

  // 1. Resolve explicit shadow casters/receivers that belong to body or clothing.
  for (const shadow of shadows) {
    for (const [ids, parts] of [
      [shadow.casterLayerUuids, [shadow.casterPartId]],
      [shadow.receiverLayerUuids, shadow.receiverPartIds],
    ] as const) {
      for (const [i, rawId] of (ids ?? []).entries()) {
        const layerId = uuid(rawId ?? '');
        const partId = parts?.length === 1 ? parts[0] : parts?.[i];
        const scope = typeof partId === 'string' ? bodyScopeOf(partId) : undefined;
        if (scope && layers.has(layerId) && !isExcludedHead(layerId) && (includeHidden || savedLayerVisible(layers, layerId))) {
          selected.set(layerId, { uuid: layerId, id: partPath(partId), partId, scope });
        }
      }
    }
  }

  // 2. Match visible paint/group layers against known character body and clothing part IDs.
  for (const [layerId, layer] of layers) {
    if (selected.has(layerId) || shadowIds.has(layerId) || isExcludedHead(layerId)) continue;
    if (layer.nodetype.endsWith('mask') || (!includeHidden && !savedLayerVisible(layers, layerId))) continue;
    const partId = matchLayerPart(layer.name ?? '', partIds);
    const scope = partId ? bodyScopeOf(partId) : undefined;
    if (partId && scope) {
      selected.set(layerId, { uuid: layerId, id: partPath(partId), partId, scope });
    }
  }

  // 3. Drop parent groups when a descendant layer is already selected.
  const descendant = (child: string, parent: string) => {
    for (let at = layers.get(child)?.parent; at; at = layers.get(at)?.parent) if (at === parent) return true;
    return false;
  };
  for (const layerId of [...selected.keys()]) {
    if (layers.get(layerId)?.nodetype !== 'grouplayer') continue;
    if ([...selected.values()].some(other => other.uuid !== layerId && descendant(other.uuid, layerId))) {
      selected.delete(layerId);
    }
  }

  // 4. Register body/clothing cast shadows.
  for (const shadow of shadows) {
    const scope = bodyScopeOf(shadow.casterPartId ?? '');
    const layerId = uuid(shadow.shadowLayerUuid ?? '');
    if (!scope || !layers.has(layerId)) continue;
    if (!includeHidden && !savedLayerVisible(layers, layerId)) continue;
    selected.set(layerId, {
      uuid: layerId,
      id: shadow.id ?? layerId,
      partId: shadow.casterPartId,
      scope,
      role: 'shadow',
      casterPartId: shadow.casterPartId,
      receiverPartIds: shadow.receiverPartIds ?? [],
      receiverLayerUuids: (shadow.receiverLayerUuids ?? []).map(uuid),
      follow: shadow.follow,
    });
  }

  // 5. Retain any remaining visible non-head paint layers (e.g. auxiliary contact shadows
  // or color-correction overlays inside a body/clothing group) so nothing visible disappears.
  const ancestorScope = (layerId: string): { scope: BodyScope; partId: string } | undefined => {
    for (let at = layers.get(layerId)?.parent; at; at = layers.get(at)?.parent) {
      const parent = layers.get(at);
      const partId = parent ? matchLayerPart(parent.name ?? '', partIds) : undefined;
      if (partId) {
        if (headOnlyScope(partId)) return undefined;
        const scope = bodyScopeOf(partId);
        if (scope) return { scope, partId };
      }
    }
    return undefined;
  };
  for (const [layerId, layer] of layers) {
    if (layer.nodetype !== 'paintlayer' || selected.has(layerId) || shadowIds.has(layerId) || isExcludedHead(layerId)) continue;
    if (!includeHidden && !savedLayerVisible(layers, layerId)) continue;
    const rawName = layerPartName(layer.name ?? '').name;
    if (headOnlyScope(rawName)) continue;
    const inherited = ancestorScope(layerId);
    const scope: BodyScope = inherited?.scope ?? 'body';
    const partId = inherited?.partId ?? `character:${rawName || layerId}`;
    selected.set(layerId, { uuid: layerId, id: rawName || `body/${layerId.slice(0, 8)}`, partId, scope });
  }

  // 6. Disambiguate layers that share a semantic id (e.g. multi-depth front/back cloth slices).
  const values = [...selected.values()];
  for (const [id, paints] of Map.groupBy(values.filter(row => !row.role), row => row.id)) {
    if (paints.length > 1) for (const paint of paints) paint.id = `${id}::${paint.uuid}`;
  }
  return values;
}

export async function bodyMaterialSelection(
  document: string,
  taskRoot: string,
  options: { layers?: ReturnType<typeof kraLayers>; includeHidden?: boolean; upstreamHeadModel?: string } = {},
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
  const headModelPath = options.upstreamHeadModel
    ?? (await (async () => {
      for (const relative of headModelCandidates) {
        const candidate = fromTaskPath(root, relative);
        if (await exists(candidate)) return candidate;
      }
    })());
  if (headModelPath) {
    const headDoc = await optional(headModelPath);
    for (const part of headDoc?.parts ?? []) {
      if (!part?.uuid) continue;
      if (/^neck(?:\/|$)/.test(part.id ?? '') || partPath(part.partId ?? '') === 'neck') continue;
      headLayerUuids.add(uuid(part.uuid));
    }
  }
  const headManifest = await optional(join(root, 'nine-axis/step01_preparation/head_parts_manifest.json'));
  for (const row of [...headManifest?.parts ?? [], ...headManifest?.referenceLayers ?? [], ...headManifest?.shadowLayers ?? []]) {
    if (!row?.uuid) continue;
    if (partPath(row.partId ?? row.id ?? '') === 'neck') continue;
    if (row.scope === 'face' || row.scope === 'hair' || row.scope === 'accessory') headLayerUuids.add(uuid(row.uuid));
  }

  // Fallback for KRA documents without groups.json.
  if (!partIds.length) {
    for (const layer of layers.values()) {
      const name = layerPartName(layer.name ?? '').name;
      if (name && !headOnlyScope(name)) partIds.push('character:' + name);
    }
  }

  const shadows = await readHeadShadowRelations(document, root);
  const selected = new Map(
    selectBodyMaterials(layers, [...new Set(partIds)], shadows, headLayerUuids, options.includeHidden)
      .map(row => [row.uuid, row]),
  );

  // Preserve preparation manifest UUID bindings when display names change later.
  const bodyManifest = await optional(join(root, 'body-nine-axis/step01_preparation/body_parts_manifest.json'));
  for (const row of [...bodyManifest?.parts ?? [], ...bodyManifest?.shadowLayers ?? []]) {
    const key = uuid(row.uuid ?? '');
    if (!layers.has(key) || !row.partId || !row.scope) continue;
    const previous = selected.get(key);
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
  return { selections, shadowLayerUuids: [...projectionBindings.keys()], projectionBindings, headLayerUuids };
}
