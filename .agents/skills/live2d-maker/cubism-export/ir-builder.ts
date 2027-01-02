import { validateMotionGeometry } from '../shared/deformer/model-validation.js';
import { maskExtent } from '../shared/deformer/materials.ts';
import { createShadowVisibility } from '../shared/deformer/shadow-visibility.js';
import { paintHierarchy } from '../shared/deformer/paint.js';
import { partIdForLayer } from '../shared/deformer/motion.js';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { SectionKrita } from '../shared/krita/section-krita.ts';
import { meshIndices, type Point } from '../shared/nine-axis-model.js';
import { renderMeshSamples } from '../shared/nine-axis-render.js';
import { nativeMaterialExport, type MaterialRow } from '../shared/krita/material-export.ts';
import { savedLayerVisible } from '../shared/kra-catalog.ts';
import { loadWorkflowEnvironment } from '../shared/harness/environment.ts';
import { trimMesh, type Bounds, type Triangle } from './mesh-trim.ts';
import { bakePhysics, type Morph } from './physics-bake.ts';
import { preparePoses, type Axis, type Deformer, type Form, type Mode, type Motion } from './poses.ts';
import { inheritsAlpha, supportedPaint, uuidKey, type Diagnostic, type Sources } from './sources.ts';
import { prepareRigPoses, type BakeTarget } from './rig-poses.ts';

type Paint = {
  uuid: string; id: string; name: string; motion?: Motion; caster?: Motion;
  mask: boolean; groupMask: boolean; partId: string; assetId: string; groupScope: string; inheritAlpha: boolean;
  maskAnchor?: string;
};
type GroupCandidate = {
  uuid: string; id: string; name: string; layer: Record<string, string>; masks: Paint[]; enclosingGroupId: string;
};
type Part = { id: string; parent_id: string; runtime_id: string; name: string; enabled: boolean; draw_order: number };
type Offscreen = { id: string; runtime_id: string; name: string; part_id: string; enabled: boolean;
  blend_mode: number; flags: number; masks: string[]; part_keyform_indices: number[]; keyforms: { opacity: number }[] };
export type Mesh = { id: string; runtimeId: string; name: string; partId: string; assetId: string; parentId: string; vertices: Point[];
  uvs: Point[]; triangles: Triangle[]; drawOrder: number; opacity: number; blend: string; rawBlend?: number; clipBy: string[];
  invertMask: boolean; axes: Pick<Axis, 'parameter' | 'keys'>[]; forms: Form[]; morphs: Morph[];
  doubleSided?: boolean; multiplyColor?: [number, number, number]; screenColor?: [number, number, number] };
type Asset = { id: string; name: string; width: number; height: number; bytes: number };
// Cubism 5.3 packs alpha composition mode in bits 8..15 alongside color blend in bits 0..7.
const ALPHA_COMPOSITION_ATOP = 1 << 8;
const DRAWABLE_FLAG_DOUBLE_SIDED = 1 << 2;
const runtimeId = (prefix: string, id: string) => prefix + id.replaceAll('-', '');
const colorMode = (blend?: string) => blend === 'multiply' ? 2 : blend === 'add' || blend === 'linear_dodge' ? 1 : 0;
const layerOpacity = (layer: Record<string, string>) => Number(layer.opacity ?? 255) / 255;

// File each transform in the deepest Part shared by all its drawables.
// Never move the drawables themselves: their Parts also define compositing.
export function assignDeformerParts(parts: Part[], meshes: Mesh[], deformers: Deformer[]) {
  const parents = new Map(parts.map(part => [part.id, part.parent_id]));
  const nodes = new Map(deformers.map(node => [node.id, node]));
  const used = new Set<Deformer>();
  for (const mesh of meshes) {
    const ancestors = new Set<string>();
    for (let id = mesh.partId; id; id = parents.get(id) ?? '') ancestors.add(id);
    for (let node = nodes.get(mesh.parentId); node; node = nodes.get(node.parentId)) {
      if (!used.has(node)) node.partId = mesh.partId;
      while (node.partId && !ancestors.has(node.partId)) node.partId = parents.get(node.partId) ?? '';
      used.add(node);
    }
  }
  // A branch baked through a joint may have left its source Warp unused.
  deformers.splice(0, deformers.length, ...deformers.filter(node => used.has(node)));
}

/** Normalize Part, ArtMesh, and form draw orders into Cubism's [0, 1000] integer range. */
export function normalizeDrawOrders(
  parts: { draw_order: number }[],
  meshes: (Pick<Mesh, 'drawOrder' | 'forms'> & Partial<Pick<Mesh, 'morphs'>>)[],
  diagnostics: Diagnostic[],
) {
  const values: number[] = [];
  for (const part of parts) values.push(part.draw_order);
  for (const mesh of meshes) {
    values.push(mesh.drawOrder);
    let low = mesh.drawOrder, high = mesh.drawOrder;
    for (const form of mesh.forms) {
      if (form.drawOrder === undefined) continue;
      values.push(form.drawOrder);
      low = Math.min(low, form.drawOrder);
      high = Math.max(high, form.drawOrder);
    }
    for (const morph of mesh.morphs ?? []) {
      if (!morph.drawOrderDeltas) continue;
      let min = 0, max = 0;
      for (const delta of morph.drawOrderDeltas) {
        values.push(mesh.drawOrder + delta);
        min = Math.min(min, delta);
        max = Math.max(max, delta);
      }
      low += min;
      high += max;
    }
    // Independent limits can all be open at once. Include their combined
    // extremes so they share the same normalization as ordinary forms.
    if (low < 0 || high > 1000) values.push(low, high);
  }
  if (!values.length || values.every(value => Number.isInteger(value) && value >= 0 && value <= 1000)) return;
  const unique = [...new Set(values)].sort((a, b) => a - b);
  const mapping = new Map<number, number>();
  if (unique.length === 1) {
    mapping.set(unique[0], Math.min(1000, Math.max(0, Math.round(unique[0]))));
  } else if (unique.length <= 1001) {
    const min = unique[0], span = unique.at(-1)! - min;
    const affine = unique.map(value => Math.round(((value - min) * 1000) / span));
    const ordered = affine.every((value, index) => index === 0 || value > affine[index - 1]);
    unique.forEach((value, index) => {
      mapping.set(value, ordered ? affine[index] : Math.round((index * 1000) / (unique.length - 1)));
    });
  } else {
    unique.forEach((value, index) => {
      mapping.set(value, Math.min(1000, Math.floor((index * 1001) / unique.length)));
    });
    diagnostics.push({
      severity: 'loss',
      code: 'DRAW_ORDER_COMPRESSED',
      message: '绘制顺序超过 Cubism 0–1000 上限，相邻顺序已压缩',
    });
  }
  for (const part of parts) part.draw_order = mapping.get(part.draw_order)!;
  for (const mesh of meshes) {
    const base = mesh.drawOrder;
    mesh.drawOrder = mapping.get(base)!;
    for (const morph of mesh.morphs ?? []) {
      if (morph.drawOrderDeltas) morph.drawOrderDeltas = morph.drawOrderDeltas.map(delta => mapping.get(base + delta)! - mesh.drawOrder);
    }
    for (const form of mesh.forms) {
      if (form.drawOrder !== undefined) form.drawOrder = mapping.get(form.drawOrder)!;
    }
  }
}

function paintTree(sources: Sources, diagnostics: Diagnostic[], rig?: ReturnType<typeof prepareRigPoses>) {
  const { layers, head, shadows } = sources;
  const headPaint: Motion[] = (head?.parts ?? []).map(node => ({ kind: 'head', node }));
  const byLayer = Map.groupBy(
    headPaint.filter(item => item.node.uuid && item.node.material !== 'transparent'),
    item => item.node.uuid!,
  );
  const byNode = new Map(headPaint.map(item => [item.node.id, item]));
  const shadowByLayer = new Map(shadows.map(shadow => [uuidKey(shadow.shadowLayerUuid), shadow]));
  const relations = new Map(sources.rig && createShadowVisibility(sources.rig.layers, { shadows }).relations.map(r => [r.id, r]));
  const hierarchy = sources.rig && paintHierarchy(sources.rig.layers);
  const siblings = hierarchy
    ? new Map([...hierarchy.siblings].map(([id, list]) => [id ?? '', list.map(l => l.uuid)]))
    : Map.groupBy([...layers.keys()].reverse(), id => layers.get(id)!.parent);
  const anchors = new Set(Array.from(hierarchy?.groups.values() ?? [], g => g.anchor?.uuid));
  const paints: Paint[] = [], parts: Part[] = [], offscreens: Offscreen[] = [], groupCandidates: GroupCandidate[] = [];
  const paintByLayer = new Map<string, Paint[]>(), paintByNode = new Map<string, Paint>();
  let order = 0;
  function walk(parent: string, parentPart: string, enclosingGroupId: string, inheritedAlpha = false) {
    const members: Paint[] = [];
    const parentLayer = parent ? layers.get(parent) : undefined;
    for (const uuid of siblings.get(parent) ?? []) {
      const layer = layers.get(uuid)!;
      const name = layer.name || uuid;
      if (layer.nodetype === 'grouplayer' && layer.visible !== '0') {
        const isPassthrough = layer.passthrough === '1';
        const id = randomUUID();
        const nativeOrder = rig?.layers.get(uuid)?.order;
        const drawOrder = nativeOrder === undefined ? order * 2 : nativeOrder * 100;
        const part: Part = { id, parent_id: parentPart, runtime_id: partIdForLayer(uuid), name, enabled: true, draw_order: drawOrder };
        const partIndex = parts.length, paintIndex = paints.length, groupIndex = groupCandidates.length, orderStart = order;
        parts.push(part);
        const children = walk(
          uuid,
          id,
          isPassthrough ? enclosingGroupId : id,
          isPassthrough ? (inheritedAlpha || inheritsAlpha(layer)) : false,
        );
        if (!children.some(child => !child.groupMask)) {
          parts.length = partIndex;
          const dropped = paints.splice(paintIndex);
          groupCandidates.length = groupIndex;
          order = orderStart;
          for (const row of dropped) {
            paintByLayer.delete(row.uuid);
            if (row.motion) paintByNode.delete(row.motion.node.id);
          }
          continue;
        }
        members.push(...children);
        paintByLayer.set(uuid, children.filter(child => !child.mask));
        if (!isPassthrough) {
          const masks = children.filter(child => child.groupMask && layers.get(child.uuid)?.parent === uuid);
          groupCandidates.push({ uuid, id, name, layer, masks, enclosingGroupId });
        }
        continue;
      }
      // Krita projects pass-through children directly and drops group masks.
      const groupMask = hierarchy
        ? Boolean(hierarchy.groups.get(parent)?.masks.some(m => m.uuid === uuid))
        : Boolean(parentPart && parentLayer?.passthrough !== '1' && layer.nodetype === 'transparencymask');
      const motions = byLayer.get(uuid) ?? [];
      const rigMask = layer.visible === '0' && (anchors.has(uuid) || Boolean(rig?.maskSources.has(uuid)));
      const mask = groupMask || rigMask || motions.length > 0 && motions.every(item => item.node.role === 'mask');
      if ((!groupMask && !supportedPaint.has(layer.nodetype))
        || layer.visible === '0' && (!mask || groupMask) && !rig?.animatedVisibility.has(uuid)) continue;
      const paintInheritAlpha = inheritedAlpha || inheritsAlpha(layer);
      const rows = (motions.length ? motions : [undefined]).map(motion => {
        const saved = shadowByLayer.get(uuid), authoredCaster = motion?.node.shadow?.casters[0];
        const caster = authoredCaster ? byNode.get(authoredCaster)
          : saved?.casterLayerUuids.map(id => byLayer.get(uuidKey(id))?.[0]).find(Boolean);
        return { uuid, id: randomUUID(), assetId: randomUUID(), name: motion?.node.name ?? name, motion,
          caster, mask: groupMask || rigMask && !rig?.animatedVisibility.has(uuid) || motion?.node.role === 'mask', groupMask, partId: parentPart,
          groupScope: enclosingGroupId, inheritAlpha: paintInheritAlpha };
      });
      for (const row of rows) {
        order++;
        if (row.motion) paintByNode.set(row.motion.node.id, row);
      }
      paintByLayer.set(uuid, rows);
      paints.push(...rows);
      members.push(...rows);
    }
    const masks = members.filter(item => item.groupMask && layers.get(item.uuid)?.parent === parent);
    if (masks.length) {
      if (rig) {
        const anchor = hierarchy?.groups.get(parent)?.anchor?.uuid;
        for (const mask of masks) mask.maskAnchor = anchor;
      } else {
        const anchor = members.find(item => item.motion && !item.mask)?.motion;
        if (anchor) for (const mask of masks) mask.caster = anchor;
      }
    }
    return members;
  }
  walk('', '', '');
  function clip(paint: Paint): { by: string[]; declared: boolean; hidden: boolean } {
    const override = sources.rig?.deformers.layerOverrides?.[paint.uuid]?.clip;
    if (override) {
      const by = override.by.flatMap(id => (paintByLayer.get(id) ?? []).map(item => item.id));
      return { by, declared: true, hidden: by.length === 0 && !override.invert };
    }
    const authored = paint.motion?.node.clip, shadow = shadowByLayer.get(paint.uuid);
    const casters = paint.motion?.node.shadow?.casters;
    if (casters?.length && paint.motion) {
      const casterVisible = casters.some(id => {
        const target = paintByNode.get(id);
        if (target && !target.mask) return true;
        const uuid = byNode.get(id)?.node.uuid;
        return (paintByLayer.get(uuid ?? '') ?? []).some(item => !item.mask);
      });
      if (!casterVisible) return { by: [], declared: true, hidden: true };
    }
    if (authored && paint.motion) {
      const by = authored.by.flatMap(id => {
        const target = paintByNode.get(id);
        if (target) return [target.id];
        const uuid = byNode.get(id)?.node.uuid;
        return (paintByLayer.get(uuid ?? '') ?? []).map(item => item.id);
      });
      const hidden = authored.by.length > 0 && by.length === 0 && !authored.invert;
      return { by: hidden ? [] : by, declared: authored.by.length > 0, hidden };
    }
    if (shadow) {
      const relation = relations.get(paint.uuid);
      const receivers = relation?.receiver ?? shadow.receiverLayerUuids;
      const casters = relation?.caster ?? shadow.casterLayerUuids;
      const by = receivers.flatMap(id =>
        (paintByLayer.get(uuidKey(id)) ?? []).filter(item => !item.mask).map(item => item.id));
      const casterVisible = !shadow.casterLayerUuids.length
        || casters.some(id => (paintByLayer.get(uuidKey(id)) ?? []).some(item => !item.mask));
      const hidden = !by.length || !casterVisible;
      return { by: hidden ? [] : by, declared: true, hidden };
    }
    return { by: [], declared: false, hidden: false };
  }
  const clippingByPaint = new Map(paints.map(paint => [paint.id, clip(paint)]));
  const isolatedGroups = new Set<string>();
  for (const paint of paints) {
    const clipping = clippingByPaint.get(paint.id)!;
    if (!paint.mask && paint.groupScope && paint.inheritAlpha && !clipping.hidden && (rig || !clipping.declared)) {
      isolatedGroups.add(paint.groupScope);
    }
  }
  for (let index = groupCandidates.length - 1; index >= 0; index--) {
    const candidate = groupCandidates[index];
    if (candidate.enclosingGroupId && inheritsAlpha(candidate.layer)) {
      isolatedGroups.add(candidate.enclosingGroupId);
    }
  }
  for (const { uuid, id, name, layer, masks } of groupCandidates) {
    const needsOffscreen = masks.length > 0
      || layerOpacity(layer) !== 1
      || colorMode(layer.compositeop) !== 0
      || inheritsAlpha(layer)
      || isolatedGroups.has(id);
    if (!needsOffscreen) continue;
    const offscreen = randomUUID();
    offscreens.push({
      id: offscreen, runtime_id: runtimeId('Offscreen_', offscreen), name, part_id: id, enabled: true,
      blend_mode: colorMode(layer.compositeop) | (inheritsAlpha(layer) ? ALPHA_COMPOSITION_ATOP : 0),
      flags: DRAWABLE_FLAG_DOUBLE_SIDED,
      masks: masks.slice(0, 1).map(mask => mask.id),
      part_keyform_indices: [0],
      keyforms: [{ opacity: layerOpacity(layer) }],
    });
    if (masks.length > 1) diagnostics.push({ severity: 'loss', code: 'KRA_MULTIPLE_GROUP_MASKS', objectId: uuid,
      message: `组 ${name} 只使用最底层原生蒙版` });
  }
  return { paints, parts, offscreens, clip: (paint: Paint) => clippingByPaint.get(paint.id) ?? clip(paint) };
}

function materialRows(paints: Paint[], sources: Sources): MaterialRow[] {
  const parents = Map.groupBy(paints, paint => paint.uuid);
  const materials: MaterialRow[] = [...parents].map(([uuid, [paint]], index) => ({
    id: uuid, uuid, texture: `layer-${index}.png`, groupMask: paint.groupMask,
    ...(paint.mask && !paint.groupMask && { raw: true }),
  }));
  // Hidden paint may still be bound. Its native bounds also participate in
  // model validation even if it is not packed in the delivery atlas.
  if (sources.rig?.parameters.version === 2) {
    for (const { uuid, nodeType } of sources.rig.layers) {
      if (nodeType === 'paintlayer' && !parents.has(uuid)) {
        materials.push({ id: uuid, uuid, texture: `layer-${materials.length}.png`, raw: true });
      }
    }
  }
  return materials;
}

async function exportMaterials(sources: Sources, paints: Paint[], temporary: string, executable: string) {
  const krita = new SectionKrita({ section: temporary, krita: executable, env: loadWorkflowEnvironment().env });
  try {
    const rows = await nativeMaterialExport(async () => krita)(sources.document, temporary, materialRows(paints, sources));
    const data = new Map<string, { path: string; bounds: Bounds }>();
    for (const row of rows) data.set(row.id, { path: join(temporary, row.texture), bounds: row.bounds });
    return data;
  } finally {
    await krita.release();
  }
}

async function readMaterial(native: { path: string; bounds: Bounds }, groupMask: boolean) {
  let [x, y, width, height] = native.bounds;
  const bytes = await readFile(native.path);
  let image = sharp(bytes).ensureAlpha();
  if (groupMask) {
    const coverage = await maskExtent(bytes);
    if (!coverage) return;
    const [left, top, right, bottom] = coverage;
    width = right - left; height = bottom - top;
    x += left; y += top;
    image = image.extract({ left, top, width, height });
  }
  const border = 4;
  const png = await image.extend({
    top: border, bottom: border, left: border, right: border, background: '#00000000',
  }).png().toBuffer();
  const rgba = await sharp(png).raw().toBuffer();
  const bounds: Bounds = [x - border, y - border, width + 2 * border, height + 2 * border];
  return { png, rgba, bounds, paintBounds: [x, y, width, height] as Bounds };
}

export async function buildCubismIR(
  sources: Sources, mode: Mode, keepRanges: boolean, material?: { directory: string; krita: string },
) {
  const diagnostics = [...sources.diagnostics];
  const rig = sources.rig && prepareRigPoses(sources.rig, diagnostics, mode);
  const { paints, parts, offscreens, clip } = paintTree(sources, diagnostics, rig);
  const partIds = new Set(parts.map(part => part.runtime_id));
  for (const [source, clip] of sources.rig?.animations ?? []) {
    for (const curve of clip.Curves) if (curve.Target === 'PartOpacity' && !partIds.has(curve.Id)) {
      diagnostics.push({ severity: 'loss', code: 'MOTION_PART_UNMATCHED', objectId: curve.Id,
        message: `动画 ${source} 的部件 ${curve.Id} 未匹配，保留原曲线。请核对图层组 UUID。` });
    }
  }
  const paintOrder = new Map(paints.map((paint, index) => [paint.id, index * 2]));
  const poses = preparePoses(sources, mode, keepRanges), physics = bakePhysics(sources.head, sources.physics, poses.params);
  const rigTargets = new Map<string, BakeTarget>();
  const pngs = new Map<string, Uint8Array>(), assets: Asset[] = [], meshes: Mesh[] = [];
  const exports = material && await exportMaterials(sources, paints, material.directory, material.krita);
  if (sources.rig?.parameters.version === 2 && exports) {
    validateMotionGeometry({ ...sources.rig, layers: sources.rig.layers.map(layer => {
      const bounds = exports.get(layer.uuid)?.bounds;
      if (!bounds) return layer;
      const [x, y, w, h] = bounds;
      return { ...layer, bbox: [x, y, x + w, y + h] };
    }) });
  }
  // Sequential decode keeps temporary RGBA memory bounded to a layer.
  for (const [uuid, rows] of Map.groupBy(paints, p => p.uuid)) {
    const native = exports?.get(uuid);
    const first = rows[0], layer = sources.layers.get(uuid)!;
    const content = native && await readMaterial(native, first.groupMask);
    if (material && !content) continue;
    const { png, rgba, bounds = [0, 0, 64, 64] as Bounds } = content ?? {};
    const [x, y, w, h] = bounds;
    let asset: Asset | undefined;
    for (const paint of rows) {
      const own = paint.motion, guide = own ?? paint.caster;
      const base = own?.node ?? { bbox: [x, y, x + w, y + h], cols: guide?.node.cols ?? 1, rows: guide?.node.rows ?? 1 };
      const grid = material && guide ? renderMeshSamples(base)
        : { cols: 1, rows: 1, points: Float32Array.of(x, y, x + w, y, x, y + h, x + w, y + h) };
      const mesh = trimMesh(grid.points, meshIndices(grid.cols, grid.rows), bounds, rgba);
      if (!mesh.triangles.length) continue;
      asset ??= { id: first.assetId, name: first.name, width: w, height: h, bytes: png?.length ?? 0 };
      const motion = material ? guide : undefined;
      const neutral = motion ? poses.evaluate(motion, mesh.samples, [0, 0, 0, 0, 0]) : undefined;
      const morphs = neutral && motion ? physics?.morphs(own?.node.id ?? paint.id, neutral, paint.caster?.node.id) ?? [] : [];
      const clipping = clip(paint), hidden = clipping.hidden;
      const opacity = paint.mask || hidden ? 0 : layerOpacity(layer);
      const geometry = poses.geometry(motion, mesh.samples, paint.partId, morphs.length > 0, paint.name);
      if (hidden) {
        for (const form of geometry.forms) form.opacity = 0;
        diagnostics.push({ severity: 'info', code: 'EMPTY_CLIPPING_SOURCE', objectId: paint.id,
          message: `${paint.name} 的裁切来源或投影源不可见，已按预览规则隐藏` });
      }
      const override = sources.rig?.deformers.layerOverrides?.[uuid];
      const blend = colorMode(override?.blendMode ?? layer.compositeop);
      const clipBy = [...new Set(clipping.by)];
      const nativeOrder = rig?.layers.get(uuid)?.order;
      const drawOrder = nativeOrder === undefined ? paintOrder.get(paint.id)! : nativeOrder * 100;
      const drawable: Mesh = { ...geometry, id: paint.id, runtimeId: runtimeId('ArtMesh_', rig ? uuid : paint.id), name: paint.name,
        partId: paint.partId, assetId: asset.id, drawOrder, opacity,
        blend: ['normal', 'additive', 'multiplicative'][blend],
        rawBlend: !hidden && paint.inheritAlpha && (rig || !clipping.declared) ? blend | ALPHA_COMPOSITION_ATOP : undefined,
        clipBy, invertMask: Boolean(override?.clip?.invert ?? own?.node.clip?.invert),
        uvs: mesh.uvs, triangles: mesh.triangles, morphs, doubleSided: override?.doubleSided,
      };
      meshes.push(drawable);
      if (rig && (layer.nodetype === 'paintlayer' || paint.groupMask)) {
        rigTargets.set(uuid, {
          mesh: drawable, bounds, paintBounds: content?.paintBounds ?? bounds, hidden: paint.mask || hidden,
          groupMask: paint.groupMask, anchor: paint.maskAnchor,
        });
      }
    }
    if (!asset) continue;
    assets.push(asset);
    if (png) pngs.set(asset.id, png);
  }
  rig?.bake(rigTargets, Boolean(material));
  normalizeDrawOrders(parts, meshes, diagnostics);
  // A mask whose sampled coverage is empty suppresses normal clipping and
  // leaves inverted clipping fully visible. Keep that coverage when no mask
  // drawable survived transparent-triangle trimming.
  const ids = new Set(meshes.map(mesh => mesh.id));
  function discardEmptyMasks(id: string, name: string, maskIds: string[], empty: () => void) {
    const missing = maskIds.filter(maskId => !ids.has(maskId));
    if (!missing.length) return;
    if (missing.length === maskIds.length) {
      empty();
      diagnostics.push({ severity: 'info', code: 'EMPTY_CLIPPING_SOURCE',
        objectId: id, message: `${name} 的裁切来源没有可见像素` });
    }
    for (const maskId of missing) maskIds.splice(maskIds.indexOf(maskId), 1);
  }
  for (const mesh of meshes) discardEmptyMasks(mesh.id, mesh.name, mesh.clipBy, () => {
    if (mesh.invertMask) return;
    mesh.opacity = 0;
    for (const form of mesh.forms) form.opacity = 0;
  });
  for (const item of offscreens) discardEmptyMasks(item.id, item.name, item.masks, () => {
    for (const form of item.keyforms) form.opacity = 0;
  });
  if (!meshes.length) diagnostics.push({ severity: 'blocker', code: 'NO_PAINT', message: 'KRA 没有可导出的有效绘制图层' });
  if (rig) assignDeformerParts(parts, meshes, rig.deformers);
  return { model: { id: randomUUID(), width: sources.width, height: sources.height, parameters: rig?.parameters ?? poses.params,
    ...(rig && { parameterGroups: rig.parameterGroups }), parts, offscreens,
    assets, meshes, deformers: rig?.deformers ?? poses.deformers, physics: (rig?.physics ?? physics)?.persistent },
  pngs, ...(exports && { materials: exports }), physics: (rig?.physics ?? physics)?.wire, vtube: sources.rig?.vtube, diagnostics,
  ...(sources.rig?.motions?.motions.length && { motions: sources.rig.motions.motions.map(ref => ({
    ref, doc: sources.rig!.animations!.get(ref.source)!,
  })) }),
  ...(sources.rig?.expressions?.expressions.length && { expressions: sources.rig.expressions.expressions.map(ref => ({
    ref, doc: sources.rig!.expressionDocs!.get(ref.source)!,
  })) }) };
}
