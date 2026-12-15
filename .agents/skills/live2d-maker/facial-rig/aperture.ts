import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { outerSpur, retractSpur, smileCorrection } from './eye-shape.ts';
import { hasFacialDraft, prepareBlinkKeys, prepareMouthKeys, type BlinkBinding } from './params.ts';
import { openingLayers } from './preparation.ts';
import { warpPointUV } from '../shared/deformer/uv-grid.js';
import { removeNodePose, resolveGroup, rigGeometry, setLayerOverride } from '../shared/deformer/mutate.js';
import type { Bbox, KraLayerSnapshot, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { facialMouthRest } from '../shared/facial-rig.ts';
import { authorFacialTonguePoses } from './tongue.ts';
import { editRig, readRig, rigTool, type RigToolContext } from '../shared/tools/rig-context.ts';
import { checkLattice, groupFor, poseAt, putPose, withGroup } from '../shared/tools/rig-form-state.ts';
import type { ToolResult } from '../shared/harness/function-tools.ts';
import type { Rig } from '../shared/tools/rig-preview.ts';

export type FacialAperture = BlinkBinding | 'mouth-shape' | 'smile' | 'gaze';
export class ApertureMaterialError extends Error {}
type Sample = { x: number; upper: number; lower: number };
type Edge = { samples: Sample[]; at(x: number): Sample };
type Layer = KraLayerSnapshot & { bbox: Bbox };
type Transform = (x: number, y: number) => Vec2;

const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
const leaf = (name: string) => name.split('/').at(-1)!.trim().toLowerCase();
export const isHighlight = (name: string) => /^(highlight|高光)(?:[ _-]?\d+)?$/.test(leaf(name));
const layerNames = {
  ...openingLayers,
  lid: /^(upper[ _-]?eyelid|upper[ _-]?lash|上眼睑|上睫毛)$/,
  lowerLash: /^(lower[ _-]?eyelashes|lower[ _-]?lash|下睫毛)$/,
  innerEye: /^(iris|pupil|highlight|虹膜|瞳孔|高光)(?:[ _-]?\d+)?$/,
  upperLip: /^(upper[ _-]?lip|上唇)$/,
  lowerLip: /^(lower[ _-]?lip|下唇)$/, tongue: /^(tongue|舌头|舌)$/, upperTeeth: /^(upper[ _-]?teeth|上牙)$/,
  lowerTeeth: /^(lower[ _-]?teeth|下牙)$/,
};

function layerWithBounds(layer: KraLayerSnapshot): layer is Layer {
  return Boolean(layer.bbox && layer.bbox[2] > layer.bbox[0] && layer.bbox[3] > layer.bbox[1]);
}

function materials(rig: Rig, ids: ReadonlySet<string>) {
  const layers = rig.snapshot.layers.filter((layer): layer is Layer =>
    layerWithBounds(layer) && layer.nodeType === 'paintlayer' && ids.has(layer.uuid) && rig.textures.has(layer.uuid));
  const all = (role: keyof typeof layerNames) => layers.filter(layer => layerNames[role].test(leaf(layer.name)));
  const one = (role: keyof typeof layerNames) => {
    const matches = all(role);
    if (matches.length > 1) throw new ApertureMaterialError(`有多个 ${role} 候选，请核对图层语义后手动制作。`);
    return matches[0];
  };
  return { all, one };
}

/** Inspect original pixels in native canvas coordinates. Gaps in sparse artwork use the nearest sampled column. */
export async function alphaEdge(rig: Rig, layer: Layer, limit = layer.bbox): Promise<Edge> {
  const [left, top, right, bottom] = layer.bbox;
  const [minX, minY, maxX, maxY] = limit;
  const { data, info } = await sharp(rig.textures.get(layer.uuid)!).ensureAlpha().extractChannel('alpha')
    .raw().toBuffer({ resolveWithObject: true });
  const samples: Sample[] = [];
  for (let x = Math.max(left, Math.floor(minX)); x < Math.min(right, maxX); x++) {
    let upper = Infinity, lower = -Infinity;
    for (let y = Math.max(top, Math.floor(minY)); y < Math.min(bottom, maxY); y++) {
      if (data[(y - top) * info.width + x - left] < 128) continue;
      upper = Math.min(upper, y + 0.5);
      lower = y + 0.5;
    }
    if (Number.isFinite(upper)) samples.push({ x: x + 0.5, upper, lower });
  }
  if (samples.length < 3) throw new ApertureMaterialError(`${layer.name} 没有可用的连续轮廓。请核对 KRA 图层与蒙版。`);
  return { samples, at(x) {
    let lo = 0, hi = samples.length - 1;
    while (hi - lo > 1) {
      const span = (lo + hi) >> 1;
      if (samples[span].x < x) lo = span;
      else hi = span;
    }
    const start = samples[lo], end = samples[hi];
    const t = Math.max(0, Math.min(1, (x - start.x) / (end.x - start.x)));
    return { x, upper: lerp(start.upper, end.upper, t), lower: lerp(start.lower, end.lower, t) };
  } };
}

export async function eyeAperture(rig: Rig, ids: ReadonlySet<string>) {
  const { one, all } = materials(rig, ids);
  const sclera = one('sclera'), lid = one('lid');
  if (!sclera || !lid) return undefined;
  return { sclera, lid, lowerLash: one('lowerLash'), inner: all('innerEye'), edge: await alphaEdge(rig, sclera) };
}

function setLattice(snapshot: StepSnapshot, source: string, pose: string, layer: Layer,
  cols: number, rows: number, transform: Transform, opacity?: number): StepSnapshot {
  const [left, top, right, bottom] = layer.bbox;
  const points: Vec2[] = [];
  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) points.push(transform(lerp(left, right, col / cols), lerp(top, bottom, row / rows)));
  }
  const form = { ...poseAt(snapshot, source, pose, layer.uuid), cols, rows, points,
    ...(opacity === undefined ? {} : { opacity, visible: true }) };
  const opening = openingLayers.sclera.test(layer.name) || openingLayers.interior.test(layer.name);
  checkLattice(snapshot, layer.uuid, form, opening ? 0.02 : undefined);
  return putPose(snapshot, source, pose, layer.uuid, form);
}

function layerOverride(snapshot: StepSnapshot, layer: Layer, override: NonNullable<StepSnapshot['deformers']['layerOverrides']>[string]) {
  return { ...snapshot, deformers: setLayerOverride(snapshot.deformers, layer.uuid,
    { ...snapshot.deformers.layerOverrides?.[layer.uuid], ...override }, { layers: snapshot.layers }) };
}

async function fitSmiles(rig: Rig, sides: ReadonlyMap<string, ReadonlySet<string>>, strength: number) {
  let snapshot = rig.snapshot;
  const targets: string[] = [];
  for (const [side, ids] of sides) {
    const eye = await eyeAperture(rig, ids);
    if (!eye) throw Error(`缺少 ${side} 侧眼白或上眼睑，请手动制作笑眼。`);
    const { sclera, lid, lowerLash, edge } = eye;
    const lash = await alphaEdge(rig, lid);
    const spur = outerSpur(edge, lash, side === 'left');
    const [left, top, right, bottom] = sclera.bbox;
    const width = right - left;
    const height = bottom - top;
    // Let the slope settle in the lash tails, beyond the visible white of the eye.
    const radius = Math.max(width * 0.7, (lid.bbox[2] - lid.bbox[0]) / 2);
    const lift = Math.min(height * 0.16, width * 0.12);
    const source = 'facial-eye-' + side;
    const blink = poseAt(snapshot, source, side === 'left' ? 'eye-l-closed' : 'eye-r-closed', lid.uuid);
    const [x0, y0, x1, y1] = lid.bbox;
    const middle = (left + right) / 2;
    // Fit the final ink centre, including the blink already present in the same grid.
    const centre = (x: number) => {
      const { upper, lower } = lash.at(x);
      const y = (upper + lower) / 2;
      return blink?.points ? warpPointUV(blink.points, blink.cols!, blink.rows!,
        (x - x0) / (x1 - x0), (y - y0) / (y1 - y0), true)[1] : y;
    };
    const amplitude = Math.min(height * 0.31, width * 0.23) * (0.8 + 0.2 * strength);
    const peak = centre(middle) - amplitude;
    const displacement = (x: number) => {
      const t = (x - middle) * 2 / width;
      const outer = spur && t * spur.direction > 0;
      const limit = outer ? 0.56 : 0.82;
      const a = Math.min(limit, Math.abs(t));
      const sign = Math.sign(t);
      const offsetAt = (v: number) => peak + width * 0.17 * v * v - centre(middle + sign * v * width / 2);
      // Continue the tangent into the thin tips instead of forcing them to a
      // fixed height. Bound the extrapolation beyond the white.
      const slope = (offsetAt(limit) - offsetAt(limit - 0.16)) / 0.16;
      if (outer && Math.abs(t) > limit) {
        // Continue the ink arc itself. The blink mesh bends back at the spur,
        // so extrapolating its displacement alone leaves a hook in the line.
        const d = Math.min(0.64, Math.abs(t) - limit);
        const v = limit + d;
        const anchor = middle + sign * v * width / 2;
        const baseX = middle + sign * limit * width / 2;
        const rise = edge.at(anchor).upper - edge.at(baseX).upper;
        const mapped = blink?.points ? (px: number, py: number) => warpPointUV(blink.points!, blink.cols!, blink.rows!,
          (px - x0) / (x1 - x0), (py - y0) / (y1 - y0), true)[1] : (_px: number, py: number) => py;
        const y = (lash.at(baseX).lower + lash.at(baseX).upper) / 2;
        const drift = mapped(anchor, y + rise) - mapped(baseX, y);
        // Ease the tangent towards horizontal at the free end of the lash.
        const arc = width * 0.34 * limit * d * (1 - 0.42 * d / 0.64);
        return offsetAt(limit) + arc - drift;
      }
      const span = 1 - limit;
      const tail = Math.min(1, (Math.abs(t) - a) / span);
      return offsetAt(a) + slope * span * tail * (1 - tail / 2);
    };
    const pose = side === 'left' ? 'eye-l-smile' : 'eye-r-smile';
    const correction = smileCorrection(side === 'left');
    const bindings = snapshot.parameters.bindings.filter(b => b.id !== correction.id);
    snapshot = { ...snapshot, parameters: { ...snapshot.parameters, bindings: [...bindings, correction] } };
    const stages = correction.axes[0].keys.slice(0, -1).map((amount, i) => ({
      key: correction.keyforms[i + ',1'], amount,
      geometry: rigGeometry(rig.snapshot, { [correction.axes[0].parameterId]: amount, [correction.axes[1].parameterId]: 0 }),
    }));
    // Narrow the opening around the resting gaze. Translate each lash as a stroke
    // at the corresponding white edge, without scaling its thickness.
    for (const layer of [sclera, lid, lowerLash]) {
      if (!layer) continue;
      const closed = poseAt(snapshot, source, side === 'left' ? 'eye-l-closed' : 'eye-r-closed', layer.uuid);
      const [cols, rows] = snapshot.deformers.layerOverrides?.[layer.uuid]?.mesh ?? [2, 2];
      const openCols = closed?.cols ?? cols;
      const openRows = closed?.rows ?? rows;
      snapshot = setLattice(snapshot, source, pose, layer, openCols, openRows, (x, y) => {
        const t = Math.min(1, Math.abs(x - middle) / radius);
        const squeeze = strength * lift * (1 + Math.cos(Math.PI * t)) / 2;
        const anchor = layer === sclera ? y : layer === lid ? edge.at(x).upper : edge.at(x).lower;
        return [x, y + squeeze * (0.42 - (anchor - top) / height)];
      });
      // Cancel the interpolated open mesh exactly even between its control points.
      const open = poseAt(snapshot, source, pose, layer.uuid)!;
      const [lx, ly, rx, by] = layer.bbox;
      const density = layer === lid ? 36 : layer === sclera ? 32 : 2;
      const parent = snapshot.deformers.parents?.[layer.uuid];
      const localY = (geometry: ReturnType<typeof rigGeometry>, p: Vec2) => parent
        ? geometry.pointBefore(layer.uuid, parent, p)[1] : geometry.point(layer.uuid, p)[1];
      for (const { key, amount, geometry } of stages) {
        // Fit the combined smile trajectory in layer space. Subtract the
        // inherited blink and open smile once, leaving head motion upstream.
        snapshot = setLattice(snapshot, source, key, layer, Math.ceil(density / openCols) * openCols,
          openRows, (x, y) => {
            const shifted = warpPointUV(open.points!, openCols, openRows, (x - lx) / (rx - lx), (y - ly) / (by - ly), true);
            const shut = localY(stages[0].geometry, [x, y]) + displacement(x);
            const base = localY(geometry, [x, y]);
            const target = lerp(shut, shifted[1], amount ** 1.4);
            return [x, y + (target - base) + (y - shifted[1])];
          });
      }
      targets.push(layer.uuid);
    }
  }
  return { snapshot, result: { binding: 'smile', targets, strength } };
}

// Derive travel from the authored iris, never from a previously attenuated highlight.
export function fitHighlightGaze(rig: Rig, sides: ReadonlyMap<string, ReadonlySet<string>>) {
  let snapshot = rig.snapshot;
  const targets: string[] = [];
  for (const ids of sides.values()) {
    const inner = materials(rig, ids).all('innerEye');
    const iris = inner.find(l => /^(iris|虹膜)$/.test(leaf(l.name)));
    if (!iris) continue;
    const [left, top, right, bottom] = iris.bbox;
    for (const light of inner.filter(l => isHighlight(l.name))) {
      for (const direction of ['left', 'right', 'up', 'down']) {
        const pose = 'eye-ball-' + direction;
        const form = poseAt(snapshot, 'facial-eye-ball', pose, iris.uuid);
        if (!form?.points) throw Error('请先制作虹膜四向视线，再拟合高光。');
        const [x, y] = warpPointUV(form.points, form.cols!, form.rows!, 0.5, 0.5, true);
        const dx = x - (left + right) / 2, dy = y - (top + bottom) / 2;
        snapshot = setLattice(snapshot, 'facial-eye-ball', pose, light, 2, 2,
          (u, v) => [u + 0.94 * dx, v + (dy < 0 ? 0.38 : 0.88) * dy]);
      }
      targets.push(light.uuid);
    }
  }
  if (!targets.length) throw Error('未找到可配对的独立虹膜与高光。');
  return { snapshot, result: { binding: 'gaze', targets } };
}

async function fitEye(rig: Rig, id: BlinkBinding, ids: ReadonlySet<string>, meeting: number) {
  const eye = await eyeAperture(rig, ids);
  if (!eye) throw Error('需要独立的眼白和上睫毛图层。请先确认当前侧眼的拆层。');
  const { sclera, lid, lowerLash, inner, edge } = eye;
  const spur = outerSpur(edge, await alphaEdge(rig, lid), id === 'eye-l-open');
  const creases = rig.snapshot.layers.filter((l): l is Layer => ids.has(l.uuid) && layerWithBounds(l)
    && l.nodeType === 'paintlayer' && /^(eyelid[ _-]crease|双眼皮|眼皮褶线)$/.test(leaf(l.name)));
  let { snapshot, binding } = prepareBlinkKeys(rig.snapshot, id);
  for (const layer of inner) snapshot = layerOverride(snapshot, layer, { clip: { by: [sclera.uuid] } });
  for (const [index, open] of binding.axes[0].keys.entries()) {
    const pose = binding.keyforms[String(index)];
    if (pose === 'rest') continue;
    const amount = Math.max(0.027, open);
    const contour = (x: number) => {
      const width = sclera.bbox[2] - sclera.bbox[0];
      const step = Math.max(1, width / 50) / 2;
      const edges = [-2, -1, 0, 1, 2].map(offset => edge.at(x + offset * step));
      const upper = edges.reduce((sum, point) => sum + point.upper, 0) / edges.length;
      const lower = edges.reduce((sum, point) => sum + point.lower, 0) / edges.length;
      // Delay the downward bow of the upper lid until the last quarter of a blink.
      // Move both aperture edges together so the lash stays on the clipping edge.
      const middle = (sclera.bbox[0] + sclera.bbox[2]) / 2;
      const arch = Math.max(0, 1 - ((x - middle) / (width / 2)) ** 2);
      const lift = arch * (lower - upper) * 0.27 * Math.sin(Math.PI * open);
      let seam = lerp(upper, lower, meeting) - lift;
      if (spur && (x - middle) * spur.direction > 0) {
        // Carry the root down with the lid instead of pinning it to a narrow white corner.
        const t = Math.abs(x - middle) * 2 / width;
        const weight = Math.max(0, 1 - open / 0.65) * Math.min(1, t * 2);
        const height = sclera.bbox[3] - sclera.bbox[1];
        const shift = height * meeting * (1 - 0.47 * Math.min(1, t) ** 2);
        seam = lerp(seam, upper + shift, weight);
      }
      return { upper, lower, seam };
    };
    // A column-by-column seam inherits every notch in the painted white.
    // Fit the central arc once, easing back to the drawn corners near the tips.
    const mid = (sclera.bbox[0] + sclera.bbox[2]) / 2;
    const half = (sclera.bbox[2] - sclera.bbox[0]) / 2;
    const center = contour(mid), a = contour(mid - half * 0.72), b = contour(mid + half * 0.72);
    const slope = (b.seam - a.seam) / 1.44;
    const bow = Math.min(0, ((a.seam + b.seam) / 2 - center.seam) / 0.72 ** 2)
      * (1 - 0.72 * Math.sin(Math.PI * open));
    const sample = (x: number) => {
      const p = contour(x);
      const t = (x - mid) / half;
      const u = Math.max(0, Math.min(1, (Math.abs(t) - 0.58) / 0.42));
      const arc = center.seam + t * (slope + t * bow);
      const tip = lerp(center.seam + Math.sign(t) * slope + bow, p.seam, Math.min(1, (open * 2) ** 2));
      return { ...p, seam: lerp(arc, tip, u * u * (3 - 2 * u)) };
    };
    snapshot = setLattice(snapshot, binding.source, pose, sclera, 32, 4, (x, y) => {
      const { seam } = sample(x);
      return [x, lerp(seam, y, amount)];
    }, open === 0 ? 0 : 1);
    snapshot = setLattice(snapshot, binding.source, pose, lid, 36, 4, (x, y) => {
      const [tx, ty] = retractSpur(spur, x, y, open);
      const { seam, upper } = sample(x);
      // Thin the band toward the contact edge without pulling the spike down.
      const taper = 0.115 * (1 - open);
      const stroke = ty + taper * Math.max(0, Math.min(upper, spur?.root ?? upper) - y);
      return [tx, stroke + (1 - amount) * (seam - upper)];
    });
    for (const crease of creases) {
      // Keep the drawn crease intact, with less travel than the lash.
      const drop = (sclera.bbox[3] - sclera.bbox[1]) * 0.16 * (1 - open);
      snapshot = setLattice(snapshot, binding.source, pose, crease, 8, 2, (x, y) => {
        const t = Math.max(-1, Math.min(1, (x - mid) / half));
        return [x, y + drop * (1 - 0.4 * t * t)];
      });
    }
    if (lowerLash) snapshot = setLattice(snapshot, binding.source, pose, lowerLash, 2, 2, (x, y) => {
      const { seam, lower } = sample(x);
      return [x, y + (1 - amount) * (seam - lower)];
    });
    for (const layer of inner) {
      if (isHighlight(layer.name)) {
        const [l, t, r, b] = layer.bbox;
        const cx = (l + r) / 2, cy = (t + b) / 2;
        const { upper, lower, seam } = sample(cx);
        // Follow the upper lid only for glints above the centre. Let the mask
        // occlude them during closure instead of pinning them to the lash.
        const bias = Math.max(0, Math.min(1, (lower + upper - 2 * cy) / Math.max(1, (lower - upper) * 0.55)));
        const drop = 0.84 * bias * (1 - amount) * (seam - upper);
        const scale = 1 - 0.42 * (1 - open) + 0.075 * Math.sin(2 * Math.PI * (1 - open));
        snapshot = setLattice(snapshot, binding.source, pose, layer, 2, 2, (x, y) =>
          [cx + (x - cx) * scale, cy + (y - cy) * scale + drop], Math.max(0, Math.min(1, (open - 0.22) / 0.28)));
        continue;
      }
      const group = groupFor(snapshot, binding.source);
      if (group.poses[pose]?.[layer.uuid]) {
        snapshot = withGroup(snapshot, binding.source, group, removeNodePose(group, pose, layer.uuid));
      }
    }
  }
  return { snapshot, result: { binding: id, opening: sclera.uuid, samples: edge.samples.length } };
}

export async function mouthAperture(rig: Rig, ids: ReadonlySet<string>) {
  const { one } = materials(rig, ids);
  const interior = one('interior'), upperLip = one('upperLip'), lowerLip = one('lowerLip');
  if (!interior || !upperLip || !lowerLip) return undefined;
  const masks = rig.snapshot.layers.filter((layer): layer is Layer => layerWithBounds(layer)
    && layer.nodeType === 'transparencymask' && layer.parentUuid === interior.parentUuid && layer.visible && rig.textures.has(layer.uuid));
  if (masks.length !== 1) return undefined;
  const mask = masks[0];
  return { interior, upperLip, lowerLip, mask, edge: await alphaEdge(rig, mask, interior.bbox),
    upperTeeth: one('upperTeeth'), lowerTeeth: one('lowerTeeth'), tongue: one('tongue') };
}

// A narrowing aperture can expose the tongue before the jaw has opened.
// Preserve quieter authored poses and the original artwork at neutral opening.
export function mouthReveal(open: number, rest: number) {
  if (open >= rest) return 1;
  if (open <= 0.06) return 0;
  const t = Math.max(0, (open - 0.06) / (rest - 0.06));
  return t * t * (3 - 2 * t);
}

export async function refineClosedLips(rig: Rig, ids: ReadonlySet<string>) {
  const mouth = await mouthAperture(rig, ids);
  if (!mouth) throw Error('需要口腔蒙版和独立唇线。');
  const { upperLip, lowerLip, interior, tongue, upperTeeth, lowerTeeth, edge } = mouth;
  let { snapshot, binding } = prepareMouthKeys(rig.snapshot, Boolean(tongue || lowerTeeth));
  const rest = facialMouthRest(snapshot);
  const { source, axes, keyforms } = binding;
  const line = await alphaEdge(rig, upperLip);
  const [left, lipY, right] = upperLip.bbox;
  const { data, info } = await sharp(rig.textures.get(upperLip.uuid)!).toColourspace('srgb').ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  let fringeColumns = 0;
  const ink = Array.from({ length: info.width }, (_, x) => {
    let sum = 0, mass = 0;
    let bright = false;
    for (let y = 0; y < info.height; y++) {
      const offset = 4 * (y * info.width + x);
      const darkness = 1 - (data[offset] + data[offset + 1] + data[offset + 2]) / 765;
      const weight = darkness ** 2 * data[offset + 3];
      if (darkness < 0.13 && data[offset + 3] > 64) bright = true;
      sum += (lipY + y + 0.5) * weight;
      mass += weight;
    }
    const band = line.at(left + x + 0.5);
    if (bright && mass > 32) fringeColumns++;
    return mass > 1 ? sum / mass : (band.upper + band.lower) / 2;
  });
  const middle = (left + right) / 2;
  const { upper, lower } = edge.at(middle);
  const height = lower - upper;
  for (const [key, pose] of Object.entries(keyforms)) {
    const [i, j] = key.split(',').map(Number);
    const open = axes[0].keys[i];
    if (pose === 'rest' || open >= rest) continue;
    if (open > 0.06) {
      for (const layer of [tongue, lowerTeeth]) {
        if (!layer) continue;
        const old = poseAt(snapshot, source, pose, layer.uuid);
        const opacity = mouthReveal(open, rest);
        if ((old?.opacity ?? 1) > opacity) snapshot = putPose(snapshot, source, pose, layer.uuid, { ...old, opacity });
      }
      continue;
    }
    const form = axes[1].keys[j];
    const width = form < 0 ? 0.91 : form > 0 ? 1.14 : 1;
    for (const layer of [lowerLip, interior, tongue, upperTeeth, lowerTeeth]) {
      if (!layer) continue;
      const old = poseAt(snapshot, source, pose, layer.uuid);
      snapshot = putPose(snapshot, source, pose, layer.uuid, { ...old, opacity: 0 });
    }
    // Follow the subpixel ink centroid without scaling a thin stroke differently at each column.
    snapshot = setLattice(snapshot, source, pose, upperLip, 24, 3, (x, y) => {
      const i = Math.min(ink.length - 2, Math.max(0, Math.floor(x - left - 0.5)));
      const baseline = ink.length === 1 ? ink[0] : lerp(ink[i], ink[i + 1], x - left - 0.5 - i);
      const t = (x - middle) * 2 / (right - left);
      const contact = upper + height * (0.21 + form * (0.055 - 0.325 * t * t));
      return [middle + (x - middle) * width, contact + (y - baseline) * 0.94];
    });
    if (fringeColumns > info.width * 0.12) {
      const stroke = poseAt(snapshot, source, pose, upperLip.uuid)!;
      snapshot = putPose(snapshot, source, pose, upperLip.uuid, { ...stroke, multiplyColor: [0.48, 0.28, 0.30] });
    }
  }
  return snapshot;
}

async function fitMouth(rig: Rig, ids: ReadonlySet<string>) {
  const mouth = await mouthAperture(rig, ids);
  if (!mouth) throw Error('需要独立的上下唇、口腔和一个启用的原生口腔组蒙版。请核对 KRA 后手动制作。');
  const { interior, upperLip, lowerLip, mask, edge, upperTeeth, lowerTeeth, tongue } = mouth;
  const rest = facialMouthRest(rig.snapshot);
  if (!(rest > 0 && rest < 1)) throw Error('开口素材需要在准备步骤指定与原画对应的中性开合。');
  const [lipTop, lipBottom] = await Promise.all([alphaEdge(rig, upperLip), alphaEdge(rig, lowerLip)]);
  const [left, , right] = upperLip.bbox;
  const center = (left + right) / 2, halfWidth = (right - left) / 2;
  const [top, bottom] = [edge.at(center).upper, edge.at(center).lower];
  const height = bottom - top;
  if (height < 3) throw Error('原生口腔蒙版没有足够的中性开口可供拟合。');
  let snapshot = rig.snapshot;
  const grids = { interior: [24, 6], upperLip: [24, 3], lowerLip: [24, 4],
    upperTeeth: [8, 3], lowerTeeth: [8, 3], tongue: [12, 4] } as const;
  const layerByRole = { interior, upperLip, lowerLip, upperTeeth, lowerTeeth, tongue };
  for (const role of Object.keys(grids) as (keyof typeof grids)[]) {
    const layer = layerByRole[role];
    if (layer) snapshot = layerOverride(snapshot, layer, { mesh: [...grids[role]] });
  }
  const binding = snapshot.parameters.bindings.find(entry => entry.id === 'mouth-shape')!;
  for (const [key, pose] of Object.entries(binding.keyforms)) {
    if (pose === 'rest') continue;
    const [i, j] = key.split(',').map(Number);
    const open = binding.axes[0].keys[i], form = binding.axes[1].keys[j];
    if (open !== 0 && open !== rest && open !== 1) continue;
    const width = form < 0 ? 0.91 : form > 0 ? 1.14 : open === 1 ? 0.98 : 1;
    const openness = open === 0 ? 0.033 : open === 1 ? (form > 0 ? 1.34 : 1.42) : 1;
    const atCorner = (x: number) => Math.min(1, Math.abs(x - center) / halfWidth);
    const xFor = (x: number) => center + (x - center) * width;
    const yFor = (x: number, y: number) => {
      const a = edge.at(x), position = atCorner(x);
      const corner = form * height * (-0.27 * position ** 1.8 + 0.055 * (1 - position));
      const origin = open === 0 ? lerp(top, bottom, 0.21) : a.upper - (open === 1 ? height * 0.05 : 0);
      return origin + corner + openness * (y - a.upper);
    };
    const topMove = yFor(center, top) - top, bottomMove = yFor(center, bottom) - bottom;
    const transforms: Record<keyof typeof grids, Transform> = {
      interior: (x, y) => [xFor(x), yFor(x, y)],
      upperLip: lipTransform(lipTop, 'upper', -0.002),
      lowerLip: lipTransform(lipBottom, 'lower', 0.005),
      upperTeeth: (x, y) => {
        const { upper } = edge.at(x);
        const shift = lerp(topMove, yFor(x, upper) - upper, 0.93) - height * (open === 0 ? 0.33 : form > 0 ? 0.045 : 0);
        return [lerp(x, xFor(x), 0.87), y + shift];
      },
      lowerTeeth: (x, y) => [lerp(x, xFor(x), 0.4), y + bottomMove + (open === 0 ? height * 0.15 : 0)],
      tongue: (x, y) => [lerp(x, xFor(x), 0.65), y + bottomMove + (open === 0 ? height * 0.48 : 0)],
    };
    function lipTransform(line: Edge, side: 'upper' | 'lower', relief: number): Transform {
      return (x, y) => {
        const a = edge.at(x);
        if (open !== 0) return [xFor(x), y + yFor(x, a[side]) - a[side]];
        const band = line.at(x);
        const contact = yFor(x, a.upper);
        const thickness = Math.max(1, band.lower - band.upper + 1);
        const scale = Math.max(0.32, Math.min(0.74, Math.max(1.2, height * 0.075) / thickness));
        return [xFor(x), contact + relief * height + (y - (band.upper + band.lower) / 2) * scale];
      };
    }
    for (const role of Object.keys(grids) as (keyof typeof grids)[]) {
      const layer = layerByRole[role];
      const [cols, rows] = grids[role];
      if (!layer) continue;
      // Keep one ink stroke at closure and restore the lower lip as the jaw opens.
      const opacity = open === 0 && role === 'lowerLip' ? 0 : undefined;
      snapshot = setLattice(snapshot, binding.source, pose, layer, cols, rows, transforms[role], opacity);
    }
  }
  snapshot = await refineClosedLips({ ...rig, snapshot }, ids);
  snapshot = authorFacialTonguePoses(snapshot);
  return { snapshot, result: { binding: binding.id, opening: mask.uuid, samples: edge.samples.length } };
}

export function createFitFacialApertureTool(context: RigToolContext, id: FacialAperture, ids: ReadonlySet<string>,
  review: (signal: AbortSignal) => Promise<ToolResult>, sides?: ReadonlyMap<string, ReadonlySet<string>>) {
  type FitArgs = { revision?: string; meeting?: number; strength?: number; blinkSource?: 'artwork' | 'poses' };
  const fit = rigTool<FitArgs>('fit_facial_aperture', async (args, signal) => {
    const blink = id === 'eye-l-open' || id === 'eye-r-open';
    if (!blink && (args.blinkSource !== undefined || args.meeting !== undefined)) throw Error('只有眼部开合轮次可选择开合来源或闭合线。');
    if (id !== 'smile' && args.strength !== undefined) throw Error('只有笑眼轮次可设定笑眼强度。');
    if (args.blinkSource !== undefined && !['artwork', 'poses'].includes(args.blinkSource)) throw Error('未知的开合来源。');
    if (args.blinkSource === 'poses' && (!args.revision || args.meeting !== undefined)) {
      throw Error('从已有姿势插值需要当前 revision，不能重新指定闭合线。');
    }
    const meeting = args.meeting ?? 0.82;
    if (!Number.isFinite(meeting) || meeting < 0.5 || meeting > 0.95) throw Error('闭合线位置需在 0.5 至 0.95 之间。');
    const revision = args.revision ?? (await readRig(context)).revision;
    return editRig<Record<string, unknown>>(context, revision, signal, rig => {
      if (id === 'gaze') {
        if (!sides || !args.revision) throw Error('请核对视线草稿并传入当前 revision，仅重新拟合高光。');
        return fitHighlightGaze(rig, sides);
      }
      if (id === 'smile') {
        if (!sides?.has('left') || !sides.has('right')) throw Error('需要左右眼候选。');
        const strength = args.strength ?? 1;
        if (!Number.isFinite(strength) || strength < 0.5 || strength > 1.5) throw Error('笑眼强度范围为 0.5 至 1.5。');
        if (!args.revision && ['eye-l-smile', 'eye-r-smile'].some(key => hasFacialDraft(rig.snapshot, key))) {
          throw Error('已有笑眼，请核对 revision 后再拟合。');
        }
        return fitSmiles(rig, sides, strength);
      }
      const binding = rig.snapshot.parameters.bindings.find(entry => entry.id === id);
      if (!binding) throw Error(`缺少绑定 ${id}`);
      if (blink && args.blinkSource === 'poses') {
        const group = resolveGroup(rig.snapshot.forms, binding.source);
        const closed = group.poses[binding.keyforms['0']];
        if (!Object.values(closed ?? {}).some(form => form.points || form.rotation)) throw Error('需要本侧已制作的闭眼形。');
        const prepared = prepareBlinkKeys(rig.snapshot, id);
        const poses = Object.fromEntries(prepared.binding.axes[0].keys.map((open, i) => [open, prepared.binding.keyforms[i]]));
        return { snapshot: prepared.snapshot, result: { binding: id, poses } };
      }
      if (!args.revision && (hasFacialDraft(rig.snapshot, id)
        || (id === 'mouth-shape' && hasFacialDraft(rig.snapshot, 'mouth-tongue')))) {
        throw Error('已有关键形（含 mouth-tongue）。需要重新拟合时，请先检查 revision 并明确传入。');
      }
      return id === 'mouth-shape' ? fitMouth(rig, ids) : fitEye(rig, id, ids, meeting);
    });
  }, fileURLToPath(new URL('./tools/', import.meta.url)));
  return { ...fit, async execute(args: unknown, signal: AbortSignal) {
    const result = await fit.execute(args, signal);
    const preview = await review(signal);
    return { ...result, contentItems: [...result.contentItems, ...preview.contentItems] };
  } };
}
