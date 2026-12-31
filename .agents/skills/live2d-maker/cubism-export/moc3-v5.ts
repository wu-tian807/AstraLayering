// Output-only adapter for hosts whose Cubism Core accepts moc3 v5.
// Project versions (v1/v2) are independent of the host's binary version.
import sharp from 'sharp';
import { paintHierarchy } from '../shared/deformer/paint.js';
import { createShadowVisibility } from '../shared/deformer/shadow-visibility.js';
import type { buildCubismIR } from './ir-builder.ts';
import type { Diagnostic, Sources } from './sources.ts';
import { canAppear, lowerShadowMasks } from './shadow-masks.ts';

type RuntimeIR = Awaited<ReturnType<typeof buildCubismIR>>;
const runtime = (uuid: string) => 'ArtMesh_' + uuid.replaceAll('-', '');

// A positive clip by the very same moving anchor is redundant only when
// every nonzero mask texel lands on fully opaque anchor paint.
async function coveredByAnchor(materials: NonNullable<RuntimeIR['materials']>, mask: string, anchor: string) {
  const a = materials.get(anchor), b = materials.get(mask);
  if (!a || !b) return false;
  const [ax, ay, aw, ah] = a.bounds, [bx, by, bw] = b.bounds;
  const alpha = (file: string) => sharp(file).ensureAlpha().extractChannel(3).raw().toBuffer();
  const [base, coverage] = await Promise.all([alpha(a.path), alpha(b.path)]);
  for (let i = 0; i < coverage.length; i++) {
    if (!coverage[i]) continue;
    const x = bx + i % bw - ax, y = by + Math.floor(i / bw) - ay;
    if (x < 0 || y < 0 || x >= aw || y >= ah || base[y * aw + x] !== 255) return false;
  }
  return true;
}

export async function adaptMoc3V5(ir: RuntimeIR, sources: Sources) {
  const { model, diagnostics, materials } = ir;
  const { rig, shadows } = sources;
  if (!rig) return lowerModelForMoc3V5(model, diagnostics);
  const byRuntime = new Map(model.meshes.map(m => [m.runtimeId, m]));
  const mesh = (id: string) => byRuntime.get(runtime(id));
  const inherited = new Map<string, string[]>();
  for (const layer of rig.layers) {
    const target = mesh(layer.uuid);
    if (!target || !layer.alphaInherit) continue;
    const ids = layer.alphaInheritedFrom.flatMap(uuid => {
      const source = mesh(uuid);
      return source && canAppear(source) ? [source.id] : [];
    });
    if (ids.length) inherited.set(target.id, ids);
  }
  const projections = new Set<string>();
  for (const { id, receiver } of createShadowVisibility(rig.layers, { shadows }).relations) {
    const target = mesh(id);
    if (receiver && target && !rig.deformers.layerOverrides?.[id]?.clip) projections.add(target.id);
  }
  const covered = new Map<string, string>();
  for (const { masks, anchor } of paintHierarchy(rig.layers).groups.values()) {
    if (!anchor) continue;
    const base = mesh(anchor.uuid);
    if (!base || base.opacity !== 1 || base.forms.some(f => (f.opacity ?? 1) !== 1) ||
        base.morphs.some(m => m.opacityDeltas?.some(Boolean)) || !model.meshes.some(m => m.clipBy.length === 1 && m.clipBy[0] === base.id)) continue;
    for (const mask of masks) {
      const opening = mesh(mask.uuid);
      if (!opening) continue;
      // Preflight has no pixels. The material pass checks coverage before encoding.
      if (!materials || await coveredByAnchor(materials, mask.uuid, anchor.uuid)) covered.set(opening.id, base.id);
    }
  }
  lowerModelForMoc3V5(model, diagnostics, { covered, inherited, projections });
  lowerShadowMasks(model, rig.layers, shadows, diagnostics, inherited);
}

const ALPHA_COMPOSITION_ATOP = 0x100;

/** Lower Cubism 5.3 Offscreen / rawBlend features into VTube Studio-compatible MOC3 v5. */
export function lowerModelForMoc3V5(model: RuntimeIR['model'], diagnostics: Diagnostic[] = [],
  { covered = new Map<string, string>(), inherited = new Map<string, string[]>(), projections = new Set<string>() } = {}) {
  const partParents = new Map(model.parts.map(p => [p.id, p.parent_id]));
  const masksByPart = new Map<string, string[]>();
  for (const off of model.offscreens) {
    if (off.masks?.length) masksByPart.set(off.part_id, [...(masksByPart.get(off.part_id) ?? []), ...off.masks]);
  }
  const groupMaskIds = new Set<string>();
  for (const masks of masksByPart.values()) for (const id of masks) groupMaskIds.add(id);
  // A visible base can supply both an explicit clipBy and the inherited alpha
  // of other shadows in its own group or any enclosing group.
  const basesByPart = new Map<string, typeof model.meshes>();
  for (const mesh of model.meshes) {
    const raw = mesh.rawBlend ?? 0;
    if (groupMaskIds.has(mesh.id) || !canAppear(mesh) || (raw & ALPHA_COMPOSITION_ATOP) !== 0) continue;
    let cur = mesh.partId;
    while (cur) {
      let list = basesByPart.get(cur);
      if (!list) { list = []; basesByPart.set(cur, list); }
      list.push(mesh);
      cur = partParents.get(cur) ?? '';
    }
  }
  for (const list of basesByPart.values()) list.sort((a, b) => a.drawOrder - b.drawOrder);

  for (const mesh of model.meshes) {
    const raw = mesh.rawBlend ?? 0;
    const inherits = (raw & ALPHA_COMPOSITION_ATOP) !== 0;
    if (!groupMaskIds.has(mesh.id)) {
      const apertures = new Set<string>();
      for (let cur = mesh.partId; cur; cur = partParents.get(cur) ?? '') {
        for (const mask of masksByPart.get(cur) ?? []) apertures.add(mask);
      }
      const [opening] = apertures;
      const bases = inherited.get(mesh.id) ?? (basesByPart.get(mesh.partId) ?? [])
        .filter(s => s.id !== mesh.id && s.drawOrder <= mesh.drawOrder).map(s => s.id);
      if (!opening) {
        if (inherits && !mesh.clipBy.length) mesh.clipBy = bases;
      } else {
        // One v5 mask list is a union. It cannot encode two independent
        // clipping stages. Preserve the group aperture, never append to it.
        const single = mesh.clipBy.length === 1 && !mesh.invertMask;
        const contained = single && covered.get(opening) === mesh.clipBy[0];
        const receiving = inherits && !mesh.invertMask && bases.length &&
          bases.every(id => mesh.clipBy.includes(id)) && projections.has(mesh.id);
        if (apertures.size > 1 || mesh.invertMask || (mesh.clipBy.length && !contained && !receiving)) {
          diagnostics.push({ severity: 'loss', code: 'MOC3_MASK_INTERSECTION', objectId: mesh.runtimeId,
            message: mesh.name + ' 的多层裁切无法在兼容版 MOC3 中表示，请保留 CMO3 的分组裁切。' });
        } else if (inherits && !contained) {
          diagnostics.push({ severity: 'warning', code: 'MOC3_APERTURE_APPROXIMATION', objectId: mesh.runtimeId,
            message: mesh.name + ' 在兼容版 MOC3 中保留组开口和接收区域的显隐，独立运动的接收层边缘为近似。' });
        }
        mesh.clipBy = [opening];
      }
    }
    delete mesh.rawBlend;
  }
  model.offscreens = [];
}
