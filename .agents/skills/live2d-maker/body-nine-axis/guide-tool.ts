import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { readShadowBindings } from '../shared/deformer/materials.ts';
import { rigGeometry } from '../shared/deformer/mutate.js';
import type { Vec2 } from '../shared/deformer/types.js';
import { textResult } from '../shared/harness/function-tools.ts';
import { readRig, rigResultTool, type RigToolContext } from '../shared/tools/rig-context.ts';
import { labeledSheet, previewImage, previewSize, project, readCrop, renderRigFrames, savePreview, selectedLayers,
  svgOverlay, type Crop, type RenderFrame } from '../shared/tools/rig-preview.ts';

type Landmark = { id: string; point: Vec2 };
type Args = {
  frames: RenderFrame[];
  crop?: Crop;
  size?: number | Vec2;
  axis?: Landmark[];
  support?: Landmark[];
  hipY?: number;
};

function valid(mark: Landmark) {
  return typeof mark?.id === 'string' && mark.id.length > 0 && Array.isArray(mark.point) &&
    mark.point.length === 2 && mark.point.every(Number.isFinite);
}

function trace(points: Vec2[], color: string, dashed = false) {
  const path = points.map(p => p.join(',')).join(' ');
  const line = (stroke: string, width: number) =>
    `<polyline points="${path}" stroke="${stroke}" stroke-width="${width}" fill="none" stroke-linejoin="round" ${dashed ? 'stroke-dasharray="5 4"' : ''}/>`;
  return line('#101824', 3.5) + line(color, 1.8);
}

export function createBodyGuideTool(context: RigToolContext, name: 'draw_body_axis' | 'draw_hip_line') {
  return rigResultTool<Args>(name, async ({ axis, support = [], hipY, frames, crop: cropArg, size: sizeArg }, signal) => {
    if (!Array.isArray(frames) || !frames.length || frames.length > 15 ||
      frames.some(f => !f?.params || typeof f.params !== 'object' || Array.isArray(f.params) ||
        !Object.values(f.params).every(Number.isFinite) || (f.label !== undefined && typeof f.label !== 'string'))) {
      throw Error('Expected 1–15 frames with finite parameter values');
    }
    const rig = await readRig(context);
    const crop = readCrop(rig.snapshot, cropArg), size = previewSize(crop, sizeArg ?? 960);
    const isAxis = name === 'draw_body_axis';
    if (isAxis) {
      if (!Array.isArray(axis) || axis.length < 2 || !axis.every(valid) ||
        !Array.isArray(support) || support.length > 2 || !support.every(valid)) throw Error('Expected canvas landmarks with target IDs');
    } else if (typeof hipY !== 'number' || !Number.isFinite(hipY) || hipY < 0 || hipY > rig.snapshot.canvas[1]) {
      throw Error('Expected hipY in original canvas pixels');
    }

    // Evaluate the same cumulative pose as the renderer, including the
    // stabilized parameters. Only the guide is projected into preview space.
    const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
    const sequence: RenderFrame[] = [{ params: {}, label: 'Rest' }, ...frames];
    const rendered = await renderRigFrames(rig, sequence, selectedLayers(rig.snapshot, undefined, undefined, shadows),
      crop, size, signal, shadows);
    const images: Buffer[] = [];
    let reference = '';
    for (const [i, frame] of rendered.entries()) {
      signal.throwIfAborted();
      const screen = (point: Vec2) => project(point, crop, size);
      let overlay: string;
      if (isAxis) {
        const geometry = rigGeometry(rig.snapshot, frame.parameters);
        const locate = ({ id, point }: Landmark) => screen(geometry.point(id, point));
        const points = axis!.map(locate), feet = support.map(locate);
        if (feet.length) {
          const [a, b = a] = feet;
          points.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
        }
        if (!i) reference = trace(points, '#ffd655', true);
        const markers = [...points, ...feet].map(([x, y]) =>
          `<circle cx="${x}" cy="${y}" r="3" fill="#fffcfb" stroke="#172430"/>`).join('');
        overlay = reference + (feet.length === 2 ? trace(feet, '#ffffff', true) : '') + trace(points, '#30e8ff') + markers;
      } else {
        overlay = trace([screen([crop[0], hipY!]), screen([crop[2], hipY!])], '#ffd655', true);
      }
      images.push(await sharp(frame.png).composite([{ input: svgOverlay(size, overlay) }]).png().toBuffer());
    }
    const labels = sequence.map(f => f.label ?? Object.entries(f.params).map(([k, v]) => k + ' ' + v).join(' · '));
    const sheet = await labeledSheet(images, labels, size);
    const image = await previewImage(sheet);
    const savedPath = await savePreview(context, sheet, undefined, name, signal);
    const result = textResult({ revision: rig.revision, savedPath, crop, size });
    result.contentItems.push(image);
    return result;
  }, fileURLToPath(new URL('./tools/', import.meta.url)));
}
