import { openKra } from '../shared/kra/document.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { nineAxisArtifacts } from '../shared/nine-axis.ts';
import { readHeadCoupling } from '../nine-axis/head-coupling.ts';
import { kraLayers } from '../shadow/delivery.ts';
import { layerPartName } from '../shared/layer-names.ts';
import { fromTaskPath, toTaskPath } from '../shared/task-paths.ts';
import { validateBodyNineAxis, type BodyNineAxis } from '../shared/body-nine-axis-model.js';
import type { HeadNineAxis } from '../shared/nine-axis-model.js';
import {
  KRA_MATERIAL_CACHE_VERSION,
  nativeMaterialExport,
  paintGroupMaskAnchor,
  type MaterialExport,
  type MaterialRow,
  type PaintStack,
  type StudioPaintLayer,
} from '../nine-axis/kra-materials.ts';
import { bodyMaterialSelection } from './materials.ts';
import { savedLayerVisible } from '../nine-axis/materials.ts';

export type BodyBuilt = {
  doc: BodyNineAxis;
  textures: Map<string, string>;
  sourceDocument?: string;
  sourceRevision?: string;
  paintStack?: PaintStack;
  studioLayers?: BodyStudioPaintLayer[];
  headDoc?: HeadNineAxis;
  headTextures?: Map<string, string>;
};
export type BodyStudioPaintLayer = StudioPaintLayer & { headMounted?: boolean; visible?: boolean };

export type BodyMaterialLoader = (
  directory: string,
  built: BodyBuilt,
  signal?: AbortSignal,
) => Promise<BodyBuilt>;

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const uuid = (value: string) => value.replace(/[{}]/g, '').toLowerCase();
const optional = async (path: string) => {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
};

export function bodyModelDocument(root: string, doc: { source?: { document?: string } } | undefined) {
  return doc?.source?.document ? fromTaskPath(root, doc.source.document) : undefined;
}

export function withBodyDocument<T extends { source?: BodyNineAxis['source'] }>(doc: T, root: string, document: string): T {
  return { ...doc, source: { ...doc.source, document: toTaskPath(root, document) } };
}

async function readBodyKraSnapshot(root: string, input: BodyNineAxis, shadows?: any[]) {
  const document = bodyModelDocument(root, input);
  if (!document) throw Error('身体九轴模型缺少 source.document');
  const { revision, xml } = await openKra(document).nativeSnapshot();
  const layers = kraLayers(xml);
  const upstreamHeadModel = input.source?.upstreamHeadModel ? fromTaskPath(root, input.source.upstreamHeadModel) : undefined;
  const selection = await bodyMaterialSelection(document, root, { layers, includeHidden: true, upstreamHeadModel, shadows });
  return { document, layers, revision, selection };
}

/** Resolve native KRA layer identities for a body nine-axis model without reading pixels. */
export async function bindBodyKraDocument(
  root: string,
  input: BodyNineAxis,
  snapshot?: Awaited<ReturnType<typeof readBodyKraSnapshot>>,
): Promise<BodyNineAxis> {
  const { document, layers, selection } = snapshot ?? await readBodyKraSnapshot(root, input);
  const doc = structuredClone(withBodyDocument(input, root, document));
  for (const part of doc.parts) {
    if (part.material === 'transparent') {
      part.material = 'transparent';
      delete part.uuid;
      continue;
    }
    let id = part.uuid;
    if (!id) {
      const candidates = selection.selections.filter(row => row.id === part.id && row.role !== 'shadow' && savedLayerVisible(layers, row.uuid));
      if (candidates.length === 1) id = candidates[0].uuid;
      else {
        const named = [...layers].filter(([, layer]) => layerPartName(layer.name ?? '').name === part.id);
        if (named.length === 1) id = named[0][0];
      }
    }
    if (!id || !layers.has(uuid(id))) throw Error(`${part.id}：没有有效的 KRA 图层 UUID；请绑定保存后的图层`);
    part.uuid = uuid(id);
    const native = selection.selections.find(row => row.uuid === part.uuid);
    if (native) {
      part.partId = native.partId;
      part.level = native.scope;
    } else if (!part.partId) {
      throw Error(`${part.id}：新画层须指定原部件 partId`);
    }
    if (part.shadow) part.shadow = { casters: part.shadow.casters, receivers: part.shadow.receivers };
  }
  return validateBodyNineAxis(doc);
}

const isInheritAlpha = (layer: Record<string, string>) =>
  layer.alphainherit === '1' || (layer.colorspacename === 'RGBA' && layer.channelflags === '1110');

/** Resolve KRA group-scoped alpha-inheritance bases for non-shadow body paint layers. */
export function kraInheritedAttachments(
  layers: ReturnType<typeof kraLayers>,
  doc: BodyNineAxis,
): Record<string, string[]> {
  const boundByUuid = Map.groupBy(
    doc.parts.filter(p => p.uuid && p.material !== 'transparent' && !p.role),
    p => p.uuid!,
  );
  const children = Map.groupBy([...layers.keys()].reverse(), id => layers.get(id)!.parent ?? '');
  const collectParts = (id: string, out: Set<string>) => {
    const layer = layers.get(id);
    if (!layer || layer.visible === '0') return;
    for (const part of boundByUuid.get(id) ?? []) out.add(part.id);
    if (layer.nodetype === 'grouplayer') {
      for (const child of children.get(id) ?? []) collectParts(child, out);
    }
  };
  const attachments: Record<string, string[]> = {};
  for (const part of doc.parts) {
    if (!part.uuid || part.role || part.shadow) continue;
    const layer = layers.get(part.uuid);
    if (!layer || !isInheritAlpha(layer)) continue;
    const parent = layer.parent ?? '';
    if (!parent) continue;
    const siblings = children.get(parent) ?? [];
    const index = siblings.indexOf(part.uuid);
    if (index <= 0) continue;
    const bases = new Set<string>();
    for (let i = 0; i < index; i++) {
      const sibling = layers.get(siblings[i]);
      if (!sibling || sibling.visible === '0' || isInheritAlpha(sibling)) continue;
      collectParts(siblings[i], bases);
    }
    bases.delete(part.id);
    if (bases.size) attachments[part.id] = [...bases];
  }
  return attachments;
}

/** Saved document inventory for edit_body_nine_axis inspection. */
export async function bodyKraCatalog(root: string, doc: BodyNineAxis) {
  const { document, layers, revision, selection } = await readBodyKraSnapshot(root, doc);
  return {
    document: toTaskPath(root, document),
    revision,
    attachments: kraInheritedAttachments(layers, doc),
    layers: [...layers].map(([id, layer]) => ({
      uuid: id,
      name: layer.name,
      type: layer.nodetype,
      parent: layer.parent ?? null,
      order: Number(layer.order),
      visible: layer.visible !== '0',
      opacity: Number(layer.opacity ?? 255) / 255,
      blendMode: layer.compositeop ?? 'normal',
      inheritAlpha: isInheritAlpha(layer),
      partId: selection.selections.find(row => row.uuid === id)?.partId,
      scope: selection.selections.find(row => row.uuid === id)?.scope,
      binding: doc.parts.filter(p => p.uuid === id).map(p => p.id),
    })),
    relations: selection.selections.filter(row => row.role === 'shadow'),
  };
}

export function buildBodyPaintStack(
  layers: ReturnType<typeof kraLayers>,
  doc: BodyNineAxis,
  headDoc: HeadNineAxis | undefined,
  staticLayers: StudioPaintLayer[],
): PaintStack {
  const bodyBound = Map.groupBy(doc.parts.filter(p => p.uuid && p.material !== 'transparent'), p => p.uuid!);
  const headBound = Map.groupBy((headDoc?.parts ?? []).filter(p => p.uuid && p.material !== 'transparent'), p => p.uuid!);
  const maskAnchors = new Map((headDoc?.parts ?? []).map(p => ['__head__/' + p.id, p]));
  const staticById = new Map(staticLayers.map(layer => [layer.uuid, layer]));
  const siblings = Map.groupBy([...layers.keys()].reverse(), id => layers.get(id)!.parent);

  function walk(parent: string): PaintStack {
    const stack: PaintStack = [];
    for (const id of siblings.get(parent) ?? []) {
      const layer = layers.get(id)!;
      const bodyParts = bodyBound.get(id);
      const headParts = headBound.get(id);
      const style = {
        id,
        name: layer.name ?? id,
        parent,
        visible: layer.visible !== '0' || !!bodyParts?.every(part => part.role === 'mask') || !!headParts?.every(part => part.role === 'mask'),
        opacity: Number(layer.opacity ?? 255) / 255,
        blend: layer.compositeop ?? 'normal',
        inheritAlpha: layer.alphainherit === '1' || (layer.colorspacename === 'RGBA' && layer.channelflags === '1110'),
      };
      if (bodyParts?.length) {
        stack.push({ ...style, parts: bodyParts.map(p => p.id).sort() });
      } else if (headParts?.length) {
        stack.push({ ...style, parts: headParts.map(p => '__head__/' + p.id).sort() });
      } else if (staticById.has(id) && !staticById.get(id)!.groupMask) {
        stack.push({ ...style, parts: ['__studio__/' + id] });
      } else if (layer.nodetype === 'grouplayer') {
        const children = walk(id);
        if (children.length) {
          const masks = (siblings.get(id) ?? [])
            .filter(mask => staticById.get(mask)?.groupMask)
            .map(mask => '__studio__/' + mask);
          const maskAnchor = masks.length && paintGroupMaskAnchor(children, maskAnchors);
          stack.push({ ...style, children, passThrough: layer.passthrough === '1', masks, ...(maskAnchor ? { maskAnchor } : {}) });
        }
      }
    }
    return stack;
  }
  return walk('');
}

export class BodyKraMaterials {
  root: string;
  cacheDirectory: string;
  exporter: MaterialExport;

  constructor(root: string, exporter: MaterialExport) {
    this.root = root;
    this.cacheDirectory = join(root, '.cache', 'body-nine-axis-materials');
    this.exporter = exporter;
  }

  async materialize(built: BodyBuilt, signal?: AbortSignal, { includeHidden = false, loadHeadCoupling = true, shadows }: { includeHidden?: boolean; loadHeadCoupling?: boolean; shadows?: any[] } = {}): Promise<BodyBuilt> {
    signal?.throwIfAborted();
    const snapshot = await readBodyKraSnapshot(this.root, built.doc, shadows);
    const doc = await bindBodyKraDocument(this.root, built.doc, snapshot);
    const { document, layers, revision, selection } = snapshot;

    let headDoc: HeadNineAxis | undefined = built.headDoc && structuredClone(built.headDoc);
    if (!headDoc && doc.source?.upstreamHeadModel) {
      const headPath = fromTaskPath(this.root, doc.source.upstreamHeadModel);
      headDoc = await optional(headPath);
    }
    if (loadHeadCoupling && headDoc?.headRoll) {
      const coupling = await readHeadCoupling(dirname(fromTaskPath(this.root, nineAxisArtifacts.headCoupling)));
      if (coupling) headDoc = { ...headDoc, secondaryCoupling: coupling.secondaryCoupling };
    }

    const bodyUuids = new Set(doc.parts.map(p => p.uuid).filter((u): u is string => !!u));
    const headParts = (headDoc?.parts ?? []).filter(p => p.uuid && layers.has(p.uuid) && !bodyUuids.has(p.uuid) &&
      p.material !== 'transparent' && (!p.role || p.role === 'mask') && !/^neck(?:\/|$)/.test(p.id));
    const headUuids = new Set(headParts.map(p => p.uuid!));
    const rows: MaterialRow[] = [];
    const cachedNames = new Map<string, string>();
    const partNames = new Map<string, string>();
    const addRow = (row: MaterialRow) => {
      const key = `${row.uuid ?? row.id}:${JSON.stringify(row.bounds ?? null)}:${row.raw ? 1 : 0}`;
      const texture = cachedNames.get(key);
      partNames.set(row.id, texture ?? row.texture);
      if (!texture) { cachedNames.set(key, row.texture); rows.push(row); }
    };

    for (const part of doc.parts) {
      if (part.material === 'transparent' || !part.uuid) continue;
      addRow({
        id: part.id,
        uuid: part.uuid,
        partId: part.partId,
        bounds: part.textureBounds as [number, number, number, number],
        raw: !!part.shadow,
        texture: `layers/${part.uuid}-${hash(JSON.stringify(part.textureBounds)).slice(0, 8)}${part.shadow ? '-raw' : ''}.png`,
      });
    }
    for (const part of headParts) {
      addRow({
        id: '__head__/' + part.id,
        uuid: part.uuid,
        partId: part.partId,
        bounds: part.textureBounds as [number, number, number, number],
        raw: !!part.shadow,
        texture: `layers/head-${part.uuid}-${hash(JSON.stringify(part.textureBounds)).slice(0, 8)}${part.shadow ? '-raw' : ''}.png`,
      });
    }
    const studioLayers: BodyStudioPaintLayer[] = [];
    for (const [id, layer] of layers) {
      if (bodyUuids.has(id) || headUuids.has(id) || (!includeHidden && !savedLayerVisible(layers, id))) continue;
      if (layer.nodetype !== 'paintlayer' && layer.nodetype !== 'transparencymask') continue;
      const groupMask = layer.nodetype === 'transparencymask';
      const texture = `layers/studio-${id}.png`;
      addRow({
        id: '__studio__/' + id,
        uuid: id,
        raw: selection.projectionBindings.has(id),
        studio: true,
        groupMask,
        texture,
      });
      const projection = selection.projectionBindings.get(id);
      const headMounted = selection.headPaintUuids.has(id) || !!projection?.casters.length &&
        projection.casters.every(caster => selection.headPaintUuids.has(caster));
      studioLayers.push({
        uuid: id,
        texture,
        bounds: [0, 0, 1, 1],
        projection,
        ...(headMounted ? { headMounted } : {}),
        ...(groupMask ? { groupMask, visible: layer.visible !== '0' } : {}),
      });
    }

    const cacheKey = hash(JSON.stringify({
      version: KRA_MATERIAL_CACHE_VERSION,
      revision,
      rows: rows.map(r => ({ uuid: r.uuid, bounds: r.bounds, raw: !!r.raw, texture: r.texture })),
    }));
    const cacheDir = join(this.cacheDirectory, cacheKey);
    const manifestPath = join(cacheDir, 'manifest.json');
    let exported: { id: string; uuid?: string; bounds: [number, number, number, number]; texture: string }[] | undefined;
    const cached = await optional(manifestPath);
    if (cached?.revision === revision && Array.isArray(cached.exported)) {
      exported = cached.exported;
    } else {
      await mkdir(join(cacheDir, 'layers'), { recursive: true });
      exported = await this.exporter(document, cacheDir, rows, selection.shadowLayerUuids, signal);
      const tmp = `${manifestPath}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify({ version: KRA_MATERIAL_CACHE_VERSION, revision, exported }, null, 2) + '\n');
      await rename(tmp, manifestPath);
    }

    const textures = new Map<string, string>();
    const byTexture = new Map(exported!.map(row => [row.texture, row]));
    const rowFor = (id: string) => byTexture.get(partNames.get(id) ?? '');
    for (const part of doc.parts) {
      if (part.material === 'transparent' || !part.uuid) continue;
      const row = rowFor(part.id);
      if (!row) throw Error(`${part.id}：导出素材缺失`);
      part.texture = row.texture;
      part.textureBounds = row.bounds;
      textures.set(row.texture, join(cacheDir, row.texture));
    }
    const headTextures = new Map<string, string>();
    for (const part of headParts) {
      const row = rowFor('__head__/' + part.id);
      if (!row) continue;
      // The attached head retains the same UV grid as its protected axis
      // sources. In particular its neck reference only identifies the body
      // receiver and never takes the body layer's texture bounds.
      part.texture = row.texture;
      headTextures.set(row.texture, join(cacheDir, row.texture));
    }
    const resolvedStudio: BodyStudioPaintLayer[] = [];
    for (const layer of studioLayers) {
      const row = rowFor('__studio__/' + layer.uuid);
      if (!row || row.bounds[2] <= 0 || row.bounds[3] <= 0) continue;
      textures.set(row.texture, join(cacheDir, row.texture));
      resolvedStudio.push({ ...layer, texture: row.texture, bounds: row.bounds });
    }

    const headPaint = headDoc && { ...headDoc, parts: headParts.filter(part => headTextures.has(part.texture!)) };
    const paintStack = buildBodyPaintStack(layers, doc, headPaint, resolvedStudio);
    return {
      doc,
      textures,
      sourceDocument: toTaskPath(this.root, document),
      sourceRevision: revision,
      paintStack,
      studioLayers: resolvedStudio,
      headDoc,
      headTextures,
    };
  }
}

export { nativeMaterialExport };
