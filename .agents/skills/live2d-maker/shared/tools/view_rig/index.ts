import { readShadowBindings } from '../../deformer/materials.ts';
import sharp from 'sharp';
import { escapeXml } from '../../preview-layout.ts';
import { rigGeometry } from '../../deformer/mutate.js';
import { buildRestLattice, resolveRenderDensity } from '../../deformer/uv-grid.js';
import type { Bbox, StepSnapshot, Vec2 } from '../../deformer/types.js';
import { readRig, type RigToolContext } from '../rig-context.ts';
import { latticeTarget, pairs } from '../rig-form-state.ts';
import { alignedReference, edgeOverlay, labeledSheet, loadReference, previewImage, previewSize, project, readCrop, renderSequence,
  savePreview, selectedLayers, svgOverlay, type Crop, type Reference } from '../rig-preview.ts';

import { toolDefinition } from '../../harness/tool-config.ts';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { fps, planPreview, type Key, type PreviewOptions, type PreviewScope } from './motion.ts';
import { writeVideo } from './video.ts';

type Args = PreviewOptions & {
  frames: Key[];
  only?: string[];
  hidden?: string[];
  mode?: 'color' | 'edge' | 'wireframe';
  reference?: Reference;
  overlayNodes?: string[];
  crop?: Exclude<Crop, 'head'>;
  zoom?: number;
  center?: Vec2;
  size?: number | Vec2;
  output?: string;
};

function wireframe(snapshot: StepSnapshot, params: Record<string, number>, ids: string[], crop: Bbox, size: Vec2) {
  const geometry = rigGeometry(snapshot, params);
  const controls = ids.map(id => {
    const node = snapshot.deformers.deformers.find(d => d.id === id);
    if (node?.kind === 'rotation') {
      const [x, y] = node.pivot;
      const points = ([node.pivot, [x + 12, y], [x, y - 12]] as Vec2[]).map(p => geometry.point(id, p));
      return { id, points, cols: 0, rows: 0 };
    }
    const { bbox } = latticeTarget(snapshot, id);
    const forms = geometry.terms(id).filter(([form]) => form.points).map(([form]) => form);
    const { cols, rows } = resolveRenderDensity(forms, 2, 2);
    if ((cols + 1) * (rows + 1) > 1024) throw Error('Wireframe overlay has more than 1024 control points: ' + id);
    const points = pairs(buildRestLattice(bbox, cols, rows)).map(p => geometry.point(id, p));
    return { id, cols, rows, points };
  });
  const overlay = controls.map(({ id, points, cols, rows }, nodeIndex) => {
    const color = ['#62dcff', '#ffcb73', '#abf89a', '#eea9ff'][nodeIndex % 4];
    const projected = points.map(point => project(point, crop, size));
    const coords = (i: number) => projected[i].map(n => n.toFixed(2)).join(',');
    const lines: string[] = [];
    if (!cols) lines.push(`M${coords(1)} L${coords(0)} L${coords(2)}`);
    else for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
      const i = r * (cols + 1) + c;
      if (c < cols) lines.push(`M${coords(i)} L${coords(i + 1)}`);
      if (r < rows) lines.push(`M${coords(i)} L${coords(i + cols + 1)}`);
    }
    const handles = projected.map(([x, y], i) => {
      const label = i === 0 ? id : points.length <= 81 && cols ? `${Math.floor(i / (cols + 1))},${i % (cols + 1)}` : '';
      return `<circle cx="${x}" cy="${y}" r="2.6" fill="${color}" stroke="#172430"/>` +
        (label ? `<text x="${x + 4}" y="${y - 4}" fill="${color}" stroke="#172430" stroke-width="2" paint-order="stroke" font-size="10" font-family="monospace">${escapeXml(label)}</text>` : '');
    });
    return `<path d="${lines.join(' ')}" fill="none" stroke="${color}" stroke-opacity=".75"/>${handles.join('')}`;
  });
  return svgOverlay(size, overlay.join(''));
}

export function createViewRigTool(context: RigToolContext, scope: PreviewScope = {}): FunctionTool {
  return {
    ...toolDefinition('view_rig'),
    async execute(value, signal) {
      const args = value as Args;
      const { mode = 'color' } = args;
      if (!['color', 'edge', 'wireframe'].includes(mode)) throw Error('Unknown preview mode: ' + mode);
      const { crop: preset = 'full', zoom = 1, center } = args;
      if (!Array.isArray(preset) && preset !== 'full' && preset !== 'half') throw Error('Use full, half or canvas bounds');
      if (!Number.isFinite(zoom) || zoom < 0.25 || zoom > 40) throw Error('Expected zoom between 0.25 and 40');
      if (center !== undefined && (!Array.isArray(center) || center.length !== 2 || !center.every(Number.isFinite))) {
        throw Error('Expected center [x, y] in canvas pixels');
      }
      if (Array.isArray(preset) && (args.zoom !== undefined || center)) throw Error('Use zoom and center with full or half');
      const rig = await readRig(context), crop = readCrop(rig.snapshot, preset), size = previewSize(crop, args.size);
      const { frames, timed, tailTruncated, physics, positionMovement } = planPreview(rig.snapshot, args.frames, scope, args);
      const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
      const selection = selectedLayers(rig.snapshot, args.only, args.hidden, shadows);
      const reference = mode === 'edge' && args.reference ? await loadReference(context, rig.snapshot, args.reference) : undefined;
      const framing = Array.isArray(preset) ? undefined : preset;
      const ids = args.overlayNodes ?? selection.slice(0, 8);
      if (mode === 'wireframe' && (!Array.isArray(ids) || ids.length > 16 || ids.some(id => typeof id !== 'string' || !id))) {
        throw Error('overlayNodes accepts up to 16 Warp, Rotation, or paint layer IDs');
      }
      // The timeline already includes the solver outputs. Never re-stabilize a moving frame.
      const pausePhysics = args.physics === false;
      const posed = timed || pausePhysics ? { ...rig, snapshot: { ...rig.snapshot, physics: undefined } } : rig;
      const directVideo = timed && mode === 'color';
      async function* draw() {
        const renderOptions = { framing, zoom, center, ...(directVideo && { background: '#8791a3', format: 'jpeg' as const, jpegQuality: 0.92 }) };
        let refImage: Buffer | undefined, refCrop: Bbox | undefined;
        for await (const frame of renderSequence(posed, frames, selection, crop, size, signal, shadows, undefined, renderOptions)) {
          if (directVideo) {
            yield frame.png;
            continue;
          }
          let image: Buffer = frame.png;
          if (mode === 'edge') {
            if (reference && (!refCrop || refCrop.some((v, i) => v !== frame.crop[i]))) {
              refImage = await alignedReference(reference, frame.crop, size);
              refCrop = frame.crop;
            }
            image = await edgeOverlay(image, refImage);
          }
          if (mode === 'wireframe') {
            const grid = wireframe(rig.snapshot, frame.parameters, ids, frame.crop, size);
            image = await sharp(image).composite([{ input: grid }]).png().toBuffer();
          }
          yield timed ? await sharp(image).flatten({ background: '#8791a3' }).png().toBuffer() : image;
        }
      }
      if (timed) {
        const videoPath = await writeVideo(context, draw(), signal, args.output, directVideo ? 'mjpeg' : 'png');
        const labels = args.frames.filter(key => key.label).map(key => ({ time: Math.round(key.time! * fps) / fps, label: key.label }));
        return textResult({ revision: rig.revision, videoPath, fps, frameCount: frames.length, duration: frames.length / fps, physics,
          ...(positionMovement && { positionMovement }),
          ...(labels.length && { labels }),
          ...(tailTruncated && { note: rig.snapshot.motions?.motions.some(m => m.role === 'idle' && m.loop !== false)
            ? '循环待机仍在播放，末键后已跟拍两秒' : '尾段已达录制上限，物理或平滑仍未收稳' }) });
      }
      const images: Buffer[] = [];
      for await (const frame of draw()) images.push(frame);
      const labels = frames.map((frame, i) => frame.label ?? String(i + 1));
      const png = images.length > 1 || frames[0].label !== undefined ? await labeledSheet(images, labels, size) : images[0];
      const image = await previewImage(png);
      const savedPath = await savePreview(context, png, args.output, 'rig', signal);
      const result = textResult({ revision: rig.revision, savedPath,
        ...(positionMovement && { positionMovement }),
        ...(pausePhysics && { note: '已关闭物理求解，按静态参数直接渲染' }) });
      result.contentItems.push(image);
      return result;
    },
  };
}
