import { rm } from 'node:fs/promises';
import { readShadowBindings } from '../../deformer/materials.ts';
import sharp from 'sharp';
import { escapeXml } from '../../preview-layout.ts';
import { rigGeometry } from '../../deformer/mutate.js';
import { buildRestLattice, resolveRenderDensity } from '../../deformer/uv-grid.js';
import type { Bbox, StepSnapshot, Vec2 } from '../../deformer/types.js';
import { readRig, type RigToolContext } from '../rig-context.ts';
import { latticeTarget, pairs } from '../rig-form-state.ts';
import { alignedReference, edgeOverlay, labeledSheet, loadReference, previewSize, project, readCrop, renderSequence,
  savePreview, selectedLayers, svgOverlay, type Crop, type Reference } from '../rig-preview.ts';

import { toolDefinition } from '../../harness/tool-config.ts';
import { textResult, type FunctionTool } from '../../harness/function-tools.ts';
import { planPreview, type Key, type PreviewOptions, type PreviewScope } from './motion.ts';
import { writeVideo } from './video.ts';

type Args = PreviewOptions & {
  frames: Key[];
  only?: string[];
  hidden?: string[];
  mode?: 'color' | 'edge' | 'wireframe';
  reference?: Reference;
  overlayNodes?: string[];
  crop?: Crop;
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
  const omitParameters = scope.bodyMapping ? [] : ['candidate'];
  if (!scope.editablePhysics) omitParameters.push('isolate');
  return {
    ...toolDefinition('view_rig', undefined, omitParameters), omitParameters,
    async execute(value, signal) {
      const args = value as Args;
      const { mode = 'color' } = args;
      if (!['color', 'edge', 'wireframe'].includes(mode)) throw Error('Unknown preview mode: ' + mode);
      const rig = await readRig(context), crop = readCrop(rig.snapshot, args.crop), size = previewSize(crop, args.size);
      const { frames, sheet, timed, tailTruncated, physics } = planPreview(rig.snapshot, args.frames, scope, args);
      const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
      const selection = selectedLayers(rig.snapshot, args.only, args.hidden, shadows);
      const reference = mode === 'edge' && args.reference ? await loadReference(context, rig.snapshot, args.reference) : undefined;
      const refImage = reference && await alignedReference(reference, crop, size);
      const ids = args.overlayNodes ?? selection.slice(0, 8);
      if (mode === 'wireframe' && (!Array.isArray(ids) || ids.length > 16 || ids.some(id => typeof id !== 'string' || !id))) {
        throw Error('overlayNodes accepts up to 16 Warp, Rotation, or paint layer IDs');
      }
      const images: Buffer[] = [], labels: string[] = [];
      // The timeline already includes the solver outputs. Never re-stabilize a moving frame.
      const posed = timed || args.isolate ? { ...rig, snapshot: { ...rig.snapshot, physics: undefined } } : rig;
      async function* draw() {
        let i = 0;
        for await (const frame of renderSequence(posed, frames, selection, crop, size, signal, shadows)) {
          let image: Buffer = frame.png;
          if (mode === 'edge') image = await edgeOverlay(image, refImage);
          if (mode === 'wireframe') {
            const grid = wireframe(rig.snapshot, frame.parameters, ids, crop, size);
            image = await sharp(image).composite([{ input: grid }]).png().toBuffer();
          }
          // Video has no alpha. Keep the same neutral backing in its contact sheet.
          if (timed) image = await sharp(image).flatten({ background: '#8791a3' }).png().toBuffer();
          if (sheet.includes(i)) {
            images.push(image);
            labels.push(frames[i].label ?? String(i + 1));
          }
          i++;
          yield image;
        }
      }
      const videoPath = timed ? await writeVideo(context, draw(), signal) : undefined;
      try {
        if (!timed) for await (const _ of draw()) { /* collect independent poses */ }
        const png = images.length > 1 || frames[0].label !== undefined ? await labeledSheet(images, labels, size) : images[0];
        const thumbnail = await sharp(png).resize(2048, 2048, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        const savedPath = await savePreview(context, png, args.output, 'rig', signal);
        const result = textResult({ revision: rig.revision, savedPath, videoPath, physics,
          ...(args.isolate && { note: '独立关键形，未运行物理' }),
          ...(tailTruncated && { note: rig.snapshot.motions?.motions.some(m => m.role === 'idle' && m.loop !== false)
            ? '循环待机仍在播放，末键后已跟拍两秒' : '尾段已达录制上限，物理或平滑仍未收稳' }) });
        result.contentItems.push({ type: 'inputImage', imageUrl: 'data:image/png;base64,' + thumbnail.toString('base64') });
        return result;
      } catch (error) {
        if (videoPath) await rm(videoPath, { force: true });
        throw error;
      }
    },
  };
}
