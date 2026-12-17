import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readShadowBindings } from '../shared/deformer/materials.ts';
import { rigGeometry } from '../shared/deformer/mutate.js';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import type { Bbox, Vec2 } from '../shared/deformer/types.js';
import { textResult } from '../shared/harness/function-tools.ts';
import { readRig, rigResultTool, type RigToolContext } from '../shared/tools/rig-context.ts';
import { labeledSheet, previewImage, previewSize, project, readCrop, renderSequence, savePreview, selectedLayers,
  svgOverlay, type Crop, type RenderFrame, type Rig } from '../shared/tools/rig-preview.ts';

const tools = fileURLToPath(new URL('./tools/', import.meta.url));
type Landmark = { id: string; point: Vec2 };
type Pair = [Landmark, Landmark];
type View = { crop?: Crop; size?: number | Vec2; only?: string[]; hidden?: string[] };
type Args = View & { frames: RenderFrame[]; axis?: Landmark[]; support?: Landmark[]; hipY?: number };
type StepArgs = View & { hips: Pair; knees?: Pair; feet: Pair; frames?: RenderFrame[] };
type Locate = (mark: Landmark) => Vec2;

function valid(mark: Landmark) {
  return typeof mark?.id === 'string' && mark.id.length > 0 && Array.isArray(mark.point) &&
    mark.point.length === 2 && mark.point.every(Number.isFinite);
}

function checkFrames(frames: RenderFrame[]) {
  if (!Array.isArray(frames) || !frames.length || frames.length > 15 ||
    frames.some(f => !f?.params || typeof f.params !== 'object' || Array.isArray(f.params) ||
      !Object.values(f.params).every(Number.isFinite) || (f.label !== undefined && typeof f.label !== 'string'))) {
    throw Error('Expected 1–15 frames with finite parameter values');
  }
}

function trace(points: Vec2[], color: string, dashed = false) {
  const path = points.map(p => p.join(',')).join(' ');
  const line = (stroke: string, width: number) =>
    `<polyline points="${path}" stroke="${stroke}" stroke-width="${width}" fill="none" stroke-linejoin="round" ${dashed ? 'stroke-dasharray="5 4"' : ''}/>`;
  return line('#101824', 3.5) + line(color, 1.8);
}

function dots(points: Vec2[]) {
  return points.map(([x, y]) =>
    `<circle cx="${x}" cy="${y}" r="3" fill="#fffcfb" stroke="#172430"/>`).join('');
}

function midpoint(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

async function guideSheet(context: RigToolContext, name: string, rig: Rig, view: View, frames: RenderFrame[],
  overlay: (locate: Locate, crop: Bbox, size: Vec2, index: number) => string, signal: AbortSignal, columns?: number) {
  const crop = readCrop(rig.snapshot, view.crop), size = previewSize(crop, view.size ?? 960);
  const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
  const selection = selectedLayers(rig.snapshot, view.only, view.hidden, shadows);
  const images: Buffer[] = [];
  // The renderer already stabilized the snapshot. Project marks with its exact parameters.
  const posed = { ...rig.snapshot, physics: undefined };
  for await (const frame of renderSequence(rig, frames, selection, crop, size, signal, shadows)) {
    signal.throwIfAborted();
    const geometry = rigGeometry(posed, frame.parameters);
    const locate = ({ id, point }: Landmark) => project(geometry.point(id, point), crop, size);
    const drawing = overlay(locate, crop, size, images.length);
    images.push(await sharp(frame.png).composite([{ input: svgOverlay(size, drawing) }]).png().toBuffer());
  }
  const labels = frames.map(f => f.label ?? Object.entries(f.params).map(([k, v]) => k + ' ' + v).join(' · '));
  const sheet = await labeledSheet(images, labels, size, columns);
  const image = await previewImage(sheet);
  const savedPath = await savePreview(context, sheet, undefined, name, signal);
  const result = textResult({ revision: rig.revision, savedPath, crop, size });
  result.contentItems.push(image);
  return result;
}

export function createBodyGuideTool(context: RigToolContext, name: 'draw_body_axis' | 'draw_hip_line') {
  return rigResultTool<Args>(name, async (args, signal) => {
    const { axis, support = [], hipY, frames } = args;
    checkFrames(frames);
    const rig = await readRig(context);
    const sequence = [{ params: {}, label: 'Rest' }, ...frames];
    if (name === 'draw_hip_line') {
      if (typeof hipY !== 'number' || !Number.isFinite(hipY) || hipY < 0 || hipY > rig.snapshot.canvas[1]) {
        throw Error('Expected hipY in original canvas pixels');
      }
      return guideSheet(context, name, rig, args, sequence, (_, crop, size) =>
        trace([project([crop[0], hipY], crop, size), project([crop[2], hipY], crop, size)], '#ffd655', true), signal);
    }
    if (!Array.isArray(axis) || axis.length < 2 || !axis.every(valid) ||
      !Array.isArray(support) || support.length > 2 || !support.every(valid)) throw Error('Expected canvas landmarks with target IDs');
    let reference = '';
    return guideSheet(context, name, rig, args, sequence, (locate, _crop, _size, i) => {
      const points = axis.map(locate), feet = support.map(locate);
      if (feet.length) points.push(midpoint(feet[0], feet[1] ?? feet[0]));
      if (!i) reference = trace(points, '#ffd655', true);
      return reference + (feet.length === 2 ? trace(feet, '#ffffff', true) : '') + trace(points, '#30e8ff') + dots([...points, ...feet]);
    }, signal);
  }, tools);
}

export function createStepGuideTool(context: RigToolContext) {
  return rigResultTool<StepArgs>('draw_step_guide', async (args, signal) => {
    const { hips, knees, feet } = args;
    for (const pair of [hips, feet, ...(knees === undefined ? [] : [knees])]) {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(valid)) throw Error('Expected a left/right pair of canvas landmarks');
    }
    const rig = await readRig(context);
    const param = POSE_AXES.position.PosX.id;
    const spec = rig.snapshot.parameters.parameters.find(p => p.id === param);
    if (!spec) throw Error('缺少横移参数 ' + param);
    const { min, max, default: center } = spec;
    const frames = args.frames ?? [min, (min + center) / 2, center, (center + max) / 2, max]
      .map(x => ({ label: param + ' ' + x, params: { [param]: x } }));
    checkFrames(frames);
    const rest = rigGeometry(rig.snapshot);
    return guideSheet(context, 'draw_step_guide', rig, args, frames, (locate, crop, size) => {
      const neutral = ({ id, point }: Landmark) => project(rest.point(id, point), crop, size);
      const hip = hips.map(locate), foot = feet.map(locate), knee = knees?.map(locate);
      const center = midpoint(hip[0], hip[1]);
      const ground = feet.map(neutral);
      const reference = trace(hips.map(neutral), '#ffd655', true) + trace(ground, '#ffd655', true) +
        ground.map(([x, y]) => trace([[x, y - 7], [x, y + 7]], '#ffd655')).join('');
      const stance = trace(hip, '#30e8ff') + trace(foot, '#ffffff') +
        trace([center, [center[0], midpoint(ground[0], ground[1])[1]]], '#30e8ff', true);
      const legs = foot.map((p, i) => trace(knee ? [hip[i], knee[i], p] : [hip[i], p], '#30e8ff')).join('');
      return reference + stance + legs + dots([...hip, center, ...(knee ?? []), ...foot]);
    }, signal, Math.min(5, frames.length));
  }, tools);
}
