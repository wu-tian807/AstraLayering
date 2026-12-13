import { readShadowBindings } from '../../deformer/materials.ts';
import sharp from 'sharp';
import { escapeXml } from '../../preview-layout.ts';
import { rigGeometry } from '../../deformer/mutate.js';
import { buildRestLattice, resolveRenderDensity } from '../../deformer/uv-grid.js';
import type { Bbox, StepSnapshot, Vec2 } from '../../deformer/types.js';
import { readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { latticeTarget, pairs } from '../rig-form-state.ts';
import { alignedReference, edgeOverlay, labeledSheet, loadReference, previewSize, project, readCrop, renderRigFrames,
  savePreview, selectedLayers, svgOverlay, type Crop, type Reference, type RenderFrame } from '../rig-preview.ts';

type Args = {
  frames: RenderFrame[];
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
  return { svg: svgOverlay(size, overlay.join('')), controls };
}

export function createViewRigTool(context: RigToolContext) {
  const tool = rigTool<Args>('view_rig', async (args, signal) => {
    const { frames, mode = 'color' } = args;
    if (!Array.isArray(frames) || frames.length < 1 || frames.length > 16 ||
      frames.some(frame => !frame || !frame.params || typeof frame.params !== 'object' || Array.isArray(frame.params) ||
        Object.values(frame.params).some(n => !Number.isFinite(n)) || (frame.label !== undefined && typeof frame.label !== 'string'))) {
      throw Error('Expected 1–16 frames with finite parameter values');
    }
    if (!['color', 'edge', 'wireframe'].includes(mode)) throw Error('Unknown preview mode: ' + mode);
    const rig = await readRig(context), crop = readCrop(rig.snapshot, args.crop), size = previewSize(crop, args.size);
    const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
    const selection = selectedLayers(rig.snapshot, args.only, args.hidden, shadows);
    const reference = mode === 'edge' && args.reference ? await loadReference(context, rig.snapshot, args.reference) : undefined;
    const refImage = reference && await alignedReference(reference, crop, size);
    const ids = args.overlayNodes ?? selection.slice(0, 8);
    if (mode === 'wireframe' && (!Array.isArray(ids) || ids.length > 16 || ids.some(id => typeof id !== 'string' || !id))) {
      throw Error('overlayNodes accepts up to 16 Warp, Rotation, or paint layer IDs');
    }
    const rendered = await renderRigFrames(rig, frames, selection, crop, size, signal, shadows);
    const images: Buffer[] = [], metadata = [];
    for (const [i, frame] of rendered.entries()) {
      signal.throwIfAborted();
      const label = frames[i].label ?? (Object.entries(frames[i].params).map(([id, value]) => id + ' ' + value).join(' · ') || 'Default');
      const { png, ...details } = frame;
      const grid = mode === 'wireframe' ? wireframe(rig.snapshot, frame.parameters, ids, crop, size) : undefined;
      if (mode === 'edge') images.push(await edgeOverlay(png, refImage));
      else if (grid) images.push(await sharp(png).composite([{ input: grid.svg }]).png().toBuffer());
      else images.push(png);
      metadata.push({ ...details, label, ...(grid && { controls: grid.controls }) });
    }
    const sheet = frames.length > 1 || frames[0].label !== undefined
      ? await labeledSheet(images, metadata.map(frame => frame.label), size) : images[0];
    const savedPath = await savePreview(context, sheet, args.output, 'rig', signal);
    return { revision: rig.revision, savedPath, crop, size, mode, selection, frames: metadata, reference: reference?.path };
  });
  if (!context.inlinePreview) return tool;
  return {
    ...tool,
    async execute(value: unknown, signal: AbortSignal) {
      const result = await tool.execute(value, signal);
      const metadata = result.contentItems[0];
      if (metadata?.type === 'inputText') {
        const { savedPath } = JSON.parse(metadata.text) as { savedPath: string };
        const preview = await sharp(savedPath).resize(1536, 1536, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
        signal.throwIfAborted();
        result.contentItems.push({ type: 'inputImage', imageUrl: `data:image/png;base64,${preview.toString('base64')}` });
      }
      return result;
    },
  };
}
