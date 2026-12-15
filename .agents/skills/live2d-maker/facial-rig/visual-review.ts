import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { blinkKeys, outerSpur } from './eye-shape.ts';
import { evaluateRig } from '../shared/deformer/evaluate.js';
import { buildRestLattice, gridMinJacobian } from '../shared/deformer/uv-grid.js';
import { pairs } from '../shared/tools/rig-form-state.ts';
import { equalJson, resolveGroup, rigGeometry } from '../shared/deformer/mutate.js';
import type { Bbox, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import type { FacialDiagnostic } from './verify.ts';
import { openingLayers, type FacialPartsManifest } from './preparation.ts';
import type { FacialBindingPlan } from '../shared/facial-rig.ts';
import { readRig, rigTool, type RigToolContext } from '../shared/tools/rig-context.ts';
import { readShadowBindings } from '../shared/deformer/materials.ts';
import { labeledSheet, previewSize, renderRigFrames, savePreview, selectedLayers, type RenderFrame, type Rig } from '../shared/tools/rig-preview.ts';
import { alphaEdge, ApertureMaterialError, eyeAperture, isHighlight, mouthAperture } from './aperture.ts';
import { hasFacialDraft } from './params.ts';
import { writeAtomic } from '../shared/write-atomic.ts';

const blinkSamples = blinkKeys.toReversed();

function expressionFrames(): RenderFrame[] {
  function face(label: string, open: number, smile: number, mouth: number, form: number, brow: number, angle: number,
    turn = 0, gaze = 0): RenderFrame {
    return { label, params: {
      ParamEyeLOpen: open, ParamEyeROpen: open, ParamEyeLSmile: smile, ParamEyeRSmile: smile,
      ParamMouthOpenY: mouth, ParamMouthForm: form, ParamBrowLY: brow, ParamBrowRY: brow,
      ParamBrowLAngle: angle, ParamBrowRAngle: angle, ParamAngleX: turn, ParamEyeBallX: gaze,
    } };
  }
  return [
    { label: 'Default', params: {} },
    face('Happy', 0.8, 1, 0.8, 1, 0.35, 0),
    face('Sad', 0.7, 0, 0, -1, 0.15, 0.9),
    face('Angry', 0.8, 0, 0.35, -1, -0.5, -1),
    face('Surprise', 1, 0, 1, 0, 1, 0),
    face('Sleepy', 0.35, 0, 0.15, 0, -0.3, 0),
    face('Closed', 0, 0, 0, 0, 0, 0),
    face('Closed smile', 0, 1, 0, 0, 0, 0),
    face('Joy', 0, 1, 0.65, 1, 0.45, 0.2),
    face('Half blink', 0.5, 0, 0.5, 0, 0, 0),
    face('Half smile', 0.5, 1, 0.5, 1, 0, 0),
    face('Quarter smile', 0.25, 1, 0, 0, 0, 0),
    face('Near closed smile', 0.06, 1, 0, 0, 0, 0),
    face('Turn closed', 0, 0, 0, 0, 0, 0, -20),
    face('Turn closed smile', 0, 1, 0, 0, 0, 0, 20),
    face('Turn left', 0.75, 1, 0.7, 1, 0, 0, -20, 1),
    face('Turn right', 0.75, 1, 0.7, 1, 0, 0, 20, -1),
    face('Open smile', 1, 1, 0, 0, 0, 0),
    face('Turn gaze', 1, 0, 0, 0, 0, 0, -30, 0.75),
    face('Turn gaze smile', 1, 1, 0, 0, 0, 0, -30, 0.75),
    ...[-1, 1].flatMap(side => [-1, 1].map(pitch => ({
      label: `Diagonal ${side * 30} / ${pitch * 25}`,
      params: { ParamAngleX: side * 30, ParamAngleY: pitch * 25, ParamAngleZ: side * 10,
        ParamEyeBallX: -side * 0.8, ParamEyeBallY: pitch * 0.7,
        ParamEyeLOpen: 0.55, ParamEyeROpen: 0.55, ParamMouthOpenY: 0.25, ParamMouthForm: -side },
    }))),
  ];
}

export async function expressionReview(context: RigToolContext, rig: Rig, manifest: FacialPartsManifest, signal: AbortSignal) {
  const ids = new Set(Object.values(manifest.groups).flat().map(layer => layer.uuid));
  const frames = expressionFrames();
  const crop = cropFor(rig, ids, frames);
  if (!crop) throw Error('整脸对照缺少可见的五官素材。');
  const size = previewSize(crop, 350);
  const rendered = await renderRigFrames(rig, frames, selectedLayers(rig.snapshot), crop, size, signal, await readShadowBindings(context.taskRoot));
  const sheet = await labeledSheet(rendered.map(frame => frame.png), frames.map(frame => frame.label!), size);
  const path = posix.join(context.stepDir, 'observations', 'initial-facial-review-' + rig.revision.slice(0, 12) + '.png');
  await savePreview(context, sheet, path, 'rig', signal);
  return path;
}

// Measure after masking and lash occlusion. Compare each eye to its own artwork.
export async function checkHighlights(rig: Rig, ids: ReadonlySet<string>, signal: AbortSignal): Promise<FacialDiagnostic[]> {
  const lights = rig.snapshot.layers.filter(l => ids.has(l.uuid) && l.bbox && rig.textures.has(l.uuid) && isHighlight(l.name));
  if (!lights.length) return [];
  const frames = [[1, 0, 0], [0.8, 1, 0], [1, 1, 1], [0.5, 0, 0], [0, 1, 0]].map(([open, smile, gaze]) =>
    ({ params: { ParamEyeLOpen: open, ParamEyeROpen: open, ParamEyeLSmile: smile, ParamEyeRSmile: smile, ParamEyeBallY: gaze } }));
  const crop = cropFor(rig, ids, frames);
  if (!crop) return [];
  const size = previewSize(crop, 720);
  const split = Math.round(size[0] / 2);
  const render = (hidden: string[]) => renderRigFrames(rig, frames, selectedLayers(rig.snapshot, undefined, hidden), crop, size, signal);
  const [on, off] = await Promise.all([render([]), render(lights.map(l => l.uuid))]);
  const counts = await Promise.all(on.map(async ({ png }, i) => {
    const [a, b] = await Promise.all([png, off[i].png].map(p => sharp(p).ensureAlpha().raw().toBuffer()));
    const pixels = [0, 0];
    for (let j = 0; j < a.length; j += 4) {
      if (Math.max(a[j] - b[j], a[j + 1] - b[j + 1], a[j + 2] - b[j + 2]) > 24) {
        pixels[Number(j / 4 % size[0] >= split)]++;
      }
    }
    return pixels;
  }));
  return highlightDiagnostics(counts);
}

export function highlightDiagnostics(counts: number[][]): FacialDiagnostic[] {
  const issues: FacialDiagnostic[] = [];
  const sides = [0, 1].filter(side => counts[0][side] >= 8);
  if (counts[4].some(n => n > 2)) issues.push({ severity: 'error', code: 'HIGHLIGHT_LEAK', message: '闭眼笑仍有高光露出，请检查裁切与闭合形。' });
  for (const [i, label] of ['八成睁眼笑', '抬眼笑', '半闭眼'].entries()) {
    const ratios = sides.map(side => counts[i + 1][side] / counts[0][side]);
    const lost = ratios.some(v => v < 0.2);
    if (lost || (ratios.length === 2 && Math.abs(ratios[0] - ratios[1]) > 0.45)) issues.push({
      severity: i === 2 ? 'warning' : 'error', code: lost ? 'HIGHLIGHT_EARLY_LOSS' : 'HIGHLIGHT_ASYMMETRY',
      message: label + '高光可见比例为 ' + ratios.map(v => Math.round(100 * v) + '%').join(' / ') + '，请核对高光跟随与睫毛遮挡。',
    });
  }
  return issues;
}

function framesFor(plans: readonly FacialBindingPlan[]): RenderFrame[] {
  if (plans.length === 1 && plans[0].id.startsWith('eye-') && plans[0].id.endsWith('-open')) {
    const parameter = plans[0].axes[0].parameterId;
    return blinkSamples.map(value => ({ label: `${parameter} ${value}`, params: { [parameter]: value } }));
  }
  const rest = { label: 'Default', params: {} };
  const frames = plans.flatMap(plan => Object.entries(plan.keyforms).filter(([, pose]) => pose !== 'rest').map(([slot, pose]) => ({
    label: pose,
    params: Object.fromEntries(slot.split(',').map((index, axis) => [plan.axes[axis].parameterId, plan.axes[axis].keys[Number(index)]])),
  })));
  if (plans[0].stage === 'mouth') {
    frames.push(...[0.06, 0.14, 0.25, 0.7].map(value => ({ label: `Open ${value}`, params: { ParamMouthOpenY: value } })));
    frames.push({ label: 'Turn + open smile', params: { ParamAngleX: 20, ParamMouthOpenY: 0.75, ParamMouthForm: 1 } });
  }
  if (plans[0].stage === 'mouthExtra') {
    frames.push({ label: 'Closed smile + MouthX +1', params: { ParamMouthOpenY: 0, ParamMouthForm: 1, ParamMouthX: 1 } });
    frames.push({ label: 'Open + MouthX -1', params: { ParamMouthOpenY: 0.75, ParamMouthForm: 0, ParamMouthX: -1 } });
    frames.push({ label: 'Closed + CheekPuff +1', params: { ParamMouthOpenY: 0, ParamMouthForm: 0, ParamCheekPuff: 1 } });
    frames.push({ label: 'Turn + CheekPuff +1', params: { ParamAngleX: 18, ParamMouthOpenY: 0, ParamCheekPuff: 1 } });
  }
  if (plans[0].id === 'eye-ball-x') {
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      frames.push({ label: `Gaze ${x}, ${y}`, params: { ParamEyeBallX: x, ParamEyeBallY: y } });
    }
    frames.push({ label: 'Turn + gaze + blink', params: { ParamAngleX: 20, ParamEyeBallX: -1, ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 } });
  }
  if (plans[0].stage === 'smile') return expressionFrames();
  if (plans[0].stage === 'brows') {
    for (const [label, height, angle, form] of [
      ['Surprised', 1, 0, 0.65], ['Angry', -0.45, -1, -0.65], ['Sad', 0.2, 1, -0.4],
    ] as const) {
      frames.push({ label, params: {
        ParamBrowLY: height, ParamBrowRY: height, ParamBrowLAngle: angle, ParamBrowRAngle: angle,
        ParamBrowLForm: form, ParamBrowRForm: form,
      } });
    }
  }
  return [rest, ...frames];
}

function cropFor(rig: Rig, ids: ReadonlySet<string>, frames: readonly RenderFrame[]): Bbox | undefined {
  const layers = rig.snapshot.layers.filter(layer => layer.nodeType === 'paintlayer' && ids.has(layer.uuid) && layer.bbox && rig.textures.has(layer.uuid));
  if (!layers.length) return undefined;
  const poses = [{ params: {} }, ...frames.filter(frame => frame.params.ParamAngleX)];
  const points = poses.flatMap(({ params }) => {
    const geometry = rigGeometry(rig.snapshot, params);
    return layers.flatMap(layer => {
      const [left, top, right, bottom] = layer.bbox!;
      return ([[left, top], [right, top], [left, bottom], [right, bottom]] as Vec2[])
        .map(point => geometry.point(layer.uuid, point));
    });
  });
  const left = Math.min(...points.map(point => point[0])), right = Math.max(...points.map(point => point[0]));
  const top = Math.min(...points.map(point => point[1])), bottom = Math.max(...points.map(point => point[1]));
  const padding = Math.max(6, (right - left) * 0.12, (bottom - top) * 0.13);
  return [Math.max(0, Math.floor(left - padding)), Math.max(0, Math.floor(top - padding)),
    Math.min(rig.snapshot.canvas[0], Math.ceil(right + padding)), Math.min(rig.snapshot.canvas[1], Math.ceil(bottom + padding))];
}

export async function checkEyeContact(rig: Rig, plan: FacialBindingPlan, ids: ReadonlySet<string>): Promise<FacialDiagnostic[]> {
  const eye = await eyeAperture(rig, ids);
  if (!eye) return [{ severity: 'warning', code: 'EYE_CONTACT_UNMEASURED',
    message: '缺少可识别的独立睫毛和眼白，需在同裁切预览核对贴合。' }];
  const { edge, lid, sclera, inner } = eye;
  const lash = await alphaEdge(rig, lid);
  const width = edge.samples.at(-1)!.x - edge.samples[0].x;
  const samples = edge.samples.filter(({ x, upper, lower }, index) => index % Math.max(1, Math.floor(width / 48)) === 0
    && x > edge.samples[0].x + width * 0.1 && x < edge.samples.at(-1)!.x - width * 0.1
    && lower - upper > width * 0.07 && x >= lash.samples[0].x && x <= lash.samples.at(-1)!.x);
  if (samples.length < 4) return [{ severity: 'warning', code: 'EYE_CONTACT_UNMEASURED',
    message: '睫毛与开口的重叠取样不足，需用同裁切预览核对。' }];
  const parameterId = plan.axes[0].parameterId;
  const opening = (amount: number) => ({ [parameterId]: amount });
  const original = rigGeometry(rig.snapshot, opening(1));
  const normal = (geometry: typeof original, x: number, y: number) => {
    const a = geometry.point(sclera.uuid, [x, y]), b = geometry.point(sclera.uuid, [x + 1, y]);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { a, nx: (a[1] - b[1]) / length, ny: (b[0] - a[0]) / length };
  };
  const offset = (geometry: typeof original, x: number, y: number, edge: 'upper' | 'lower') => {
    const { a, nx, ny } = normal(geometry, x, y);
    const lashY = lash.at(x)[edge];
    const b = geometry.point(lid.uuid, [x, lashY]);
    return (a[0] - b[0]) * nx + (a[1] - b[1]) * ny;
  };
  const tolerance = Math.max(2, width * 0.036);
  const exposedTolerance = Math.max(1.25, width * 0.012);
  const issues: FacialDiagnostic[] = [];
  for (const open of blinkSamples.filter(value => value > 0 && value < 1)) {
    const geometry = rigGeometry(rig.snapshot, opening(open));
    const gaps = samples.map(({ x, upper }) => offset(geometry, x, upper, 'lower')
      - Math.max(0, offset(original, x, upper, 'lower'))).sort((a, b) => a - b);
    const excess = gaps[Math.floor(0.85 * (gaps.length - 1))];
    if (excess > tolerance) issues.push({ severity: 'error', code: 'BLINK_LASH_GAP', objectId: sclera.uuid,
      message: `${plan.label}开度 ${open} 在睫毛与开口间留出约 ${excess.toFixed(1)} 像素。请修开口上缘与睫毛的共同接触线。` });
    const exposed = samples.map(({ x, upper }) => -offset(geometry, x, upper, 'upper')
      - Math.max(0, -offset(original, x, upper, 'upper'))).sort((a, b) => a - b);
    const spill = exposed[Math.floor(0.85 * (exposed.length - 1))];
    if (spill > exposedTolerance) issues.push({ severity: 'error', code: 'BLINK_APERTURE_ABOVE_LASH', objectId: sclera.uuid,
      message: `${plan.label}开度 ${open} 的开口向睫毛上方漏出约 ${spill.toFixed(1)} 像素。请让开口上缘留在睫毛带内。` });
  }
  const closed = evaluateRig(rig.snapshot, opening(0), { includeHiddenGeometry: true, applyPhysics: false }).drawables;
  const visible = (id: string) => closed.find(layer => layer.id === id && layer.enabled && layer.visible && layer.opacity > 0.05);
  const geometry = rigGeometry(rig.snapshot, opening(0));
  const spur = outerSpur(edge, lash, plan.id === 'eye-l-open');
  if (spur) {
    const { tip, root } = spur;
    const length = (g: typeof geometry) => {
      const a = g.point(lid.uuid, [tip.x, root]), b = g.point(lid.uuid, [tip.x, tip.lower]);
      return Math.hypot(a[0] - b[0], a[1] - b[1]);
    };
    if (length(geometry) > length(original) * 0.8) issues.push({ severity: 'warning',
      code: 'BLINK_TAIL_EXTENDED', objectId: lid.uuid,
      message: `${plan.label}闭眼后外眼角仍保留至少八成长度。先核对角色设计，若需收短请局部收回尖片并检查红色残留。` });
  }
  const leftover = samples.map(({ x, upper, lower }) => {
    const a = geometry.point(sclera.uuid, [x, upper]), b = geometry.point(sclera.uuid, [x, lower]);
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  });
  const openingLeft = visible(sclera.uuid) && leftover.filter(height => height > tolerance).length >= samples.length * 0.25;
  const unclipped = inner.some(layer => {
    const output = visible(layer.uuid);
    return output && (!output.clip || output.clip.invert || !output.clip.by.includes(sclera.uuid));
  });
  if (openingLeft || unclipped) issues.push({ severity: 'error', code: 'BLINK_CLOSED_RESIDUAL', objectId: sclera.uuid,
    message: `${plan.label}全闭仍有可见的眼白开口或眼内图层未受开口裁切。请核对遮挡。` });
  return issues;
}

async function checkMouthContact(rig: Rig, ids: ReadonlySet<string>): Promise<FacialDiagnostic[]> {
  const mouth = await mouthAperture(rig, ids);
  if (!mouth) return [{ severity: 'warning', code: 'MOUTH_CONTACT_UNMEASURED',
    message: '没有可识别的原生开口蒙版，需在同裁切预览核对闭口及牙舌遮挡。' }];
  const { edge, interior, upperLip, lowerLip } = mouth;
  const [start, end] = [edge.samples[0].x, edge.samples.at(-1)!.x];
  const width = end - start;
  const tolerance = Math.max(2, width * 0.04);
  const lipEdges = await Promise.all([alphaEdge(rig, upperLip), alphaEdge(rig, lowerLip)]);
  const samples = edge.samples.filter(({ x }) => x > start + width * 0.2 && x < end - width * 0.2);
  const issues: FacialDiagnostic[] = [];
  for (const form of [-1, -0.35, 0, 1]) {
    const params = { ParamMouthOpenY: 0, ParamMouthForm: form };
    const geometry = rigGeometry(rig.snapshot, params);
    const geometryDistance = (a: string, b: string, x: number, upper: number, lower: number) => {
      const first = geometry.point(a, [x, upper]), second = geometry.point(b, [x, lower]);
      return Math.hypot(second[0] - first[0], second[1] - first[1]);
    };
    const opening = samples.filter(({ x, upper, lower }) => geometryDistance(interior.uuid, interior.uuid, x, upper, lower) > tolerance);
    const lipGaps = samples.filter(({ x }) => {
      const [up, down] = lipEdges.map(line => line.at(x));
      return geometryDistance(upperLip.uuid, lowerLip.uuid, x, (up.upper + up.lower) / 2, (down.upper + down.lower) / 2) > tolerance;
    });
    if (opening.length > samples.length * 0.25 || lipGaps.length > samples.length * 0.25) {
      issues.push({ severity: 'error', code: 'MOUTH_CLOSED_RESIDUAL', objectId: interior.uuid,
        message: `嘴形 ${form} 的闭口仍留有开口或唇线分离。请检查口腔蒙版和上下唇的接触线。` });
    }
  }
  return issues;
}

function checkBrowAngle(rig: Rig, plans: readonly FacialBindingPlan[], ids: ReadonlySet<string>): FacialDiagnostic[] {
  const issues: FacialDiagnostic[] = [];
  for (const plan of plans.filter(item => item.id.endsWith('-angle'))) {
    const parameter = plan.axes[0].parameterId;
    const down = rigGeometry(rig.snapshot, { [parameter]: -1 });
    const up = rigGeometry(rig.snapshot, { [parameter]: 1 });
    const targets = resolveGroup(rig.snapshot.forms, plan.source).poses[plan.poses[0]];
    for (const layer of rig.snapshot.layers) {
      if (!ids.has(layer.uuid) || !layer.bbox || !targets?.[layer.uuid] || !layer.effectiveVisible) continue;
      const [left, top, right, bottom] = layer.bbox;
      const width = right - left;
      if (width <= 2 * (bottom - top)) continue;
      const x = plan.id === 'brow-r-angle' ? right - width / 4 : left + width / 4;
      const point: Vec2 = [x, (top + bottom) / 2];
      const travel = down.point(layer.uuid, point)[1] - up.point(layer.uuid, point)[1];
      const neutral = rigGeometry(rig.snapshot, {});
      for (const g of [down, up]) {
        const shifts = Array.from({ length: 9 }, (_, i) => {
          const p: Vec2 = [left + width * i / 8, (top + bottom) / 2];
          return g.point(layer.uuid, p)[1] - neutral.point(layer.uuid, p)[1];
        });
        if (shifts.slice(1, -1).some((v, i) => Math.abs(shifts[i] + shifts[i + 2] - 2 * v) > width * 0.04)) {
          issues.push({ severity: 'error', code: 'BROW_ANGLE_KINK', objectId: layer.uuid,
            message: layer.name + ' 眉角位移出现局部急折，请沿整条眉毛平滑分配倾斜量。' });
          break;
        }
      }
      if (travel < width * 0.16) issues.push({ severity: 'error', code: 'BROW_INNER_TRAVEL', objectId: layer.uuid,
        message: `${layer.name} 眉头内侧采样点 x=${x.toFixed(1)} 的 Y(inner-down) − Y(outer-down) 为 ${travel.toFixed(1)} px，目标至少 ${(width * 0.16).toFixed(1)} px。请在此处下压 inner-down、上抬 outer-down，并核对眼线间距。` });
    }
  }
  return issues;
}

function checkSmileGaze(snapshot: StepSnapshot, ids: ReadonlySet<string>): FacialDiagnostic[] {
  const issues: FacialDiagnostic[] = [];
  const samples = [0, -30, 30].map(turn => {
    const fixed = { ParamAngleX: turn, ParamEyeBallX: -turn / 40, ParamEyeBallY: turn / 60,
      ParamEyeLOpen: 1, ParamEyeROpen: 1 };
    return { turn, base: rigGeometry(snapshot, { ...fixed, ParamEyeLSmile: 0, ParamEyeRSmile: 0 }),
      smile: rigGeometry(snapshot, { ...fixed, ParamEyeLSmile: 1, ParamEyeRSmile: 1 }) };
  });
  for (const iris of snapshot.layers) {
    if (!iris.bbox || !/(?:^|\/)(?:iris|虹膜)$/i.test(iris.name)) continue;
    const mask = snapshot.deformers.layerOverrides?.[iris.uuid]?.clip?.by;
    const white = snapshot.layers.find(l => ids.has(l.uuid) && mask?.includes(l.uuid) &&
      openingLayers.sclera.test(l.name));
    if (!white?.bbox) continue;
    const [l, t, r, b] = iris.bbox, [left, top, right, bottom] = white.bbox;
    const relative = (g: ReturnType<typeof rigGeometry>) => {
      const [x, y] = g.point(iris.uuid, [(l + r) / 2, (t + b) / 2]);
      const [cx, cy] = g.point(white.uuid, [(left + right) / 2, (top + bottom) / 2]);
      return [x - cx, y - cy];
    };
    for (const { turn, base, smile } of samples) {
      const [x, y] = relative(base), [sx, sy] = relative(smile);
      const drift = Math.hypot(sx - x, sy - y);
      if (drift <= Math.max(1.5, (bottom - top) * 0.07)) continue;
      issues.push({ severity: 'error', code: 'SMILE_GAZE_DRIFT', objectId: iris.uuid,
        message: `${iris.name} 在转头 ${turn}° 固定视线时，睁眼笑使虹膜相对眼白偏移 ${drift.toFixed(1)} px。请收拢上下眼睑，避免整体平移眼白。` });
      break;
    }
  }
  return issues;
}

async function checkSmile(rig: Rig, ids: ReadonlySet<string>): Promise<FacialDiagnostic[]> {
  const issues = checkSmileGaze(rig.snapshot, ids);
  const closed = { ParamEyeLOpen: 0, ParamEyeROpen: 0 };
  const neutral = rigGeometry(rig.snapshot, closed);
  const stages = blinkSamples.map(open => rigGeometry(rig.snapshot,
    { ParamEyeLOpen: open, ParamEyeROpen: open, ParamEyeLSmile: 1, ParamEyeRSmile: 1 }));
  const smile = stages.at(-1)!;
  for (const layer of rig.snapshot.layers) {
    if (!ids.has(layer.uuid) || !layer.bbox || !/(?:^|\/)(upper[ _-]?eyelid|upper[ _-]?lash|上眼睑|上睫毛)$/i.test(layer.name)) continue;
    const [left, , right] = layer.bbox;
    const lash = await alphaEdge(rig, { ...layer, bbox: layer.bbox });
    // Individual poses can be valid while their additive combination folds the lash.
    const forms = stages.flatMap(g => g.terms(layer.uuid).map(([form]) => form));
    const cols = Math.max(2, ...forms.map(form => form.cols ?? 0));
    const rows = Math.max(2, ...forms.map(form => form.rows ?? 0));
    const rest = buildRestLattice(layer.bbox, cols, rows);
    const points = pairs(rest);
    const folded = stages.findIndex(g =>
      !(gridMinJacobian(rest, points.map(p => g.point(layer.uuid, p)), cols, rows, true) > 0));
    if (folded >= 0) issues.push({ severity: 'error', code: 'SMILE_LASH_FOLD', objectId: layer.uuid,
      message: `${layer.name} 在笑眼开度 ${blinkSamples[folded]} 叠加后网格翻折，请减小局部拉伸。` });
    const stroke = (fraction: number, geometry: typeof smile) => {
      const x = left + (right - left) * fraction;
      const { upper, lower } = lash.at(x);
      const a = geometry.point(layer.uuid, [x, upper]), b = geometry.point(layer.uuid, [x, lower]);
      return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, thickness: Math.hypot(a[0] - b[0], a[1] - b[1]) };
    };
    const arch = (geometry: typeof smile) => {
      const [a, m, b] = [0.26, 0.5, 0.74].map(f => stroke(f, geometry));
      return a.y + (b.y - a.y) * (m.x - a.x) / Math.max(1, b.x - a.x) - m.y;
    };
    const rise = arch(smile);
    const reverses = [0.4, 0.5, 0.6].some(f => {
      const trajectory = stages.map(g => stroke(f, g).y);
      const direction = Math.sign(trajectory.at(-1)! - trajectory[0]);
      return trajectory.some((y, i) => i > 0 && direction * (trajectory[i - 1] - y) > Math.max(1, (right - left) * 0.01));
    });
    if (reverses) {
      issues.push({ severity: 'warning', code: 'SMILE_LASH_REVERSAL', objectId: layer.uuid,
        message: layer.name + ' 笑眼合拢途中眼线中段反向移动，请核对中间档与眼角的运动。' });
    }
    if (rise < (right - left) * 0.015 || rise - arch(neutral) < (right - left) * 0.015) {
      issues.push({ severity: 'error', code: 'SMILE_ARCH_WEAK', objectId: layer.uuid,
        message: `${layer.name} 闭眼笑中段相对两侧连线上拱 ${rise.toFixed(1)} px，需要实际向上弯曲且与普通闭眼有区别。请修正开合与笑眼叠加形。` });
    }
    // Avoid counting the intentionally retracting spur as part of the central pen stroke.
    for (const f of [0.38, 0.5, 0.62]) {
      const base = stroke(f, neutral).thickness;
      if (base < 2) continue;
      const index = stages.findIndex(g => Math.abs(stroke(f, g).thickness / base - 1) > 0.35);
      if (index < 0) continue;
      issues.push({ severity: 'warning', code: 'SMILE_STROKE_WIDTH', objectId: layer.uuid,
        message: `${layer.name} 笑眼开度 ${blinkSamples[index]} 的眼线厚度与自然闭眼相差超过 35%，请检查局部拉伸。` });
      break;
    }
  }
  return issues;
}

function checkGaze(rig: Rig, ids: ReadonlySet<string>): FacialDiagnostic[] {
  const selected = rig.snapshot.layers.filter(layer => layer.bbox && ids.has(layer.uuid) && rig.textures.has(layer.uuid));
  const irises = selected.filter(layer => /(?:^|\/)(?:iris|虹膜)$/i.test(layer.name));
  const whites = selected.filter(layer => openingLayers.sclera.test(layer.name));
  if (irises.length !== 2 || whites.length !== 2) return [{ severity: 'warning', code: 'GAZE_MOTION_UNMEASURED',
    message: '双眼的独立虹膜或眼白未能唯一识别，需用视线预览核对。' }];
  const issues: FacialDiagnostic[] = [];
  for (const [axis, parameter, direction] of [[0, 'ParamEyeBallX', 1], [1, 'ParamEyeBallY', -1]] as const) {
    const negative = rigGeometry(rig.snapshot, { [parameter]: -1 }), positive = rigGeometry(rig.snapshot, { [parameter]: 1 });
    for (const [layers, isIris] of [[irises, true], [whites, false]] as const) {
      for (const layer of layers) {
        const [left, top, right, bottom] = layer.bbox!;
        const center: Vec2 = [(left + right) / 2, (top + bottom) / 2];
        const first = negative.point(layer.uuid, center), second = positive.point(layer.uuid, center);
        const span = axis === 0 ? right - left : bottom - top;
        const wrong = isIris ? (second[axis] - first[axis]) * direction < Math.max(1.5, span * 0.12)
          : Math.hypot(second[0] - first[0], second[1] - first[1]) > 1;
        if (wrong) issues.push({ severity: 'error', code: 'GAZE_WRONG_LAYER_MOTION', objectId: layer.uuid,
          message: `${parameter} 下 ${layer.name}${isIris ? '的虹膜行程过小或移动方向反了' : '的眼白随视线移动'}。` });
      }
    }
  }
  return issues;
}

async function defaultDifferences(authored: Buffer, baseline: Buffer): Promise<number> {
  const [current, original] = await Promise.all([authored, baseline].map(input => sharp(input).ensureAlpha().raw().toBuffer()));
  let changed = 0;
  for (let i = 0; i < current.length; i += 4) {
    const difference = Math.max(Math.abs(current[i] - original[i]), Math.abs(current[i + 1] - original[i + 1]),
      Math.abs(current[i + 2] - original[i + 2]), Math.abs(current[i + 3] - original[i + 3]));
    if (difference > 24) changed++;
  }
  return changed / (current.length / 4);
}

export async function facialMeasurements(rig: Rig, plans: readonly FacialBindingPlan[], ids: ReadonlySet<string>): Promise<FacialDiagnostic[]> {
  try {
    if (plans.length === 1 && /^eye-[lr]-open$/.test(plans[0].id)) return await checkEyeContact(rig, plans[0], ids);
    if (plans[0].stage === 'mouth') return await checkMouthContact(rig, ids);
    if (plans[0].stage === 'brows') return checkBrowAngle(rig, plans, ids);
    if (plans[0].stage === 'smile') return await checkSmile(rig, ids);
    return plans.some(plan => plan.id === 'eye-ball-x') ? checkGaze(rig, ids) : [];
  } catch (error) {
    if (!(error instanceof ApertureMaterialError)) throw error;
    return [{ severity: 'warning', code: 'APERTURE_UNMEASURED', message: error.message }];
  }
}

export async function rejectContactRegression(current: Rig, next: StepSnapshot, plans: readonly FacialBindingPlan[], ids: ReadonlySet<string>) {
  const before = await facialMeasurements(current, plans, ids);
  if (before.some(item => item.severity === 'error')) return;
  const regressions = (await facialMeasurements({ ...current, snapshot: next }, plans, ids)).filter(item => item.severity === 'error');
  if (regressions.length) throw Error(regressions.map(item => item.message).join('\n'));
}

export function createFacialReview(context: RigToolContext, plans: readonly FacialBindingPlan[], ids: ReadonlySet<string>, round: string,
  faceIds?: ReadonlySet<string>) {
  let cached: { revision: string; savedPath?: string; defaultDifference?: number; diagnostics: FacialDiagnostic[] } | undefined;
  async function review(signal: AbortSignal) {
    const rig = await readRig(context);
    if (cached?.revision === rig.revision) return cached;
    const blank = !plans.some(plan => hasFacialDraft(rig.snapshot, plan.id));
    if (blank) return { revision: rig.revision, diagnostics: [{ severity: 'warning' as const, code: 'FACIAL_FORMS_EMPTY',
      message: '当前轮次还没有关键形。先制作本轮关键形，再查看运动对照。' }] };
    const frames = framesFor(plans);
    const crop = cropFor(rig, faceIds ?? ids, frames);
    if (!crop) return { revision: rig.revision, diagnostics: [] };
    const size = previewSize(crop, 370);
    const baseline = context.upstream && !equalJson(context.upstream.deformers.layerOverrides ?? {},
      rig.snapshot.deformers.layerOverrides ?? {}) ? context.upstream : undefined;
    const [rendered, diagnostics] = await Promise.all([
      renderRigFrames(rig, frames, selectedLayers(rig.snapshot), crop, size, signal, await readShadowBindings(context.taskRoot), baseline),
      facialMeasurements(rig, plans, ids),
    ]);
    const labels = frames.map(frame => frame.label!);
    if (plans[0].id === 'eye-ball-x') diagnostics.push(...await checkHighlights(rig, ids, signal));
    const defaultDifference = baseline ? await defaultDifferences(rendered[0].png, rendered.at(-1)!.png) : undefined;
    if (baseline) labels.push('Before editing / default');
    if (defaultDifference !== undefined && defaultDifference > 0.008) {
      diagnostics.push({ severity: 'error', code: 'FACIAL_DEFAULT_CHANGED',
        message: `默认帧有 ${(defaultDifference * 100).toFixed(2)}% 的取景像素明显改变。请核对新增裁切及图层覆盖。` });
    }
    const sheet = await labeledSheet(rendered.map(frame => frame.png), labels, size);
    const output = posix.join(context.stepDir, 'observations', `${round}-facial-review-${rig.revision.slice(0, 12)}.png`);
    const savedPath = await savePreview(context, sheet, output, 'rig', signal);
    const evidence = { revision: rig.revision, savedPath, defaultDifference, diagnostics };
    await writeAtomic(savedPath.replace(/\.png$/, '.json'), JSON.stringify(evidence, null, 2) + '\n');
    cached = evidence;
    return cached;
  }
  const tool = rigTool<Record<string, never>>('review_facial_pose', (_args, signal) => review(signal),
    fileURLToPath(new URL('./tools/', import.meta.url)));
  return { review, tool: { ...tool, async execute(args: unknown, signal: AbortSignal) {
    const result = await tool.execute(args, signal);
    const metadata = result.contentItems[0];
    const savedPath = metadata?.type === 'inputText' ? (JSON.parse(metadata.text) as { savedPath?: string }).savedPath : undefined;
    if (savedPath) {
      const img = await sharp(savedPath).resize(1450, 1450, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
      result.contentItems.push({ type: 'inputImage', imageUrl: `data:image/png;base64,${img.toString('base64')}` });
    }
    return result;
  } } };
}
