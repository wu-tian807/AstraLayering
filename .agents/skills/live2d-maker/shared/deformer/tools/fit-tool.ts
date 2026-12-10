import sharp from 'sharp';
import { escapeXml } from '../../preview-layout.ts';
import { fitFormToTraces, projectTraces, type FitOptions } from '../fit.js';
import type { Bbox, Vec2 } from '../types.js';
import { editRig, readRig, rigTool, type RigToolContext } from './context.ts';
import { poseAt, putPose } from './form-state.ts';
import { alignedReference, labeledSheet, loadReference, previewSize, project, readCrop, renderRigFrames, savePreview,
  selectedLayers, svgOverlay, type Crop, type Reference, type Rig } from './preview.ts';

type Args = FitOptions & {
  action: 'inspect' | 'fit';
  revision?: string;
  space?: 'canvas' | 'view';
  reference?: Reference;
  crop?: Crop;
  size?: number | Vec2;
  output?: string;
};

async function traceInput(context: RigToolContext, rig: Rig, args: Args) {
  const crop = readCrop(rig.snapshot, args.crop);
  const reference = args.reference ? await loadReference(context, rig.snapshot, args.reference,
    args.space === 'view' && args.crop !== undefined ? crop : undefined) : undefined;
  if (args.space !== undefined && args.space !== 'canvas' && args.space !== 'view') throw Error('Unknown trace space');
  if (args.space !== 'view') return { features: args.features, crop: args.crop === undefined ? reference?.bounds ?? crop : crop, reference };
  if (!reference) throw Error('View coordinates require a reference PNG and its canvas bounds');
  const [left, top, right, bottom] = reference.bounds;
  const convert = ([x, y]: Vec2): Vec2 => [
    left + x / reference.width * (right - left), top + y / reference.height * (bottom - top),
  ];
  return {
    features: args.features.map(feature => ({
      ...feature, samples: feature.samples.map(sample => ({ from: convert(sample.from), to: convert(sample.to) })),
    })),
    crop: args.crop === undefined ? reference.bounds : crop,
    reference,
  };
}

function traceOverlay(traces: ReturnType<typeof projectTraces>, crop: Bbox, size: Vec2) {
  const last = new Map<string, { from: Vec2; to: Vec2 }>();
  return svgOverlay(size, traces.map(trace => {
    const from = project(trace.from, crop, size), to = project(trace.to, crop, size);
    const previous = last.get(trace.id);
    last.set(trace.id, { from, to });
    const dash = trace.occluded ? 'stroke-dasharray="3 3"' : '';
    return `<path d="M${from} L${to}" stroke="#fff" opacity=".6" ${dash}/>` +
      (previous ? `<path d="M${previous.from} L${from}" stroke="#36d6ff" ${dash}/><path d="M${previous.to} L${to}" stroke="#ffac63" ${dash}/>` :
        `<text x="${to[0] + 5}" y="${to[1] - 5}" font-family="sans-serif" font-size="11" fill="#ffac63" stroke="#181c24" paint-order="stroke" stroke-width="2">${escapeXml(trace.id)}</text>`) +
      `<circle cx="${from[0]}" cy="${from[1]}" r="2.5" fill="#36d6ff"/><circle cx="${to[0]}" cy="${to[1]}" r="2.5" fill="#ffac63"/>`;
  }).join(''));
}

export function createFitFormTool(context: RigToolContext) {
  return rigTool<Args>('fit_form', async (args, signal) => {
    if (args.action === 'fit') {
      if (typeof args.revision !== 'string') throw Error('Fitting requires the inspected rig revision');
      // Resolve reference coordinates before taking the step write lock.
      const rig = await readRig(context);
      if (args.revision !== rig.revision) throw Error('Stale rig revision; call inspect_rig and retry');
      const { features } = await traceInput(context, rig, args);
      return editRig(context, args.revision, signal, ({ snapshot }) => {
        const fit = fitFormToTraces(snapshot, { ...args, features });
        const { points, cols, rows } = fit;
        const previous = poseAt(snapshot, args.source, args.pose, args.targetId);
        const next = putPose(snapshot, args.source, args.pose, args.targetId, { ...previous, points, cols, rows });
        return { snapshot: next, result: { source: args.source, pose: args.pose, targetId: args.targetId, ...fit } };
      });
    }
    if (args.action !== 'inspect') throw Error('fit_form action must be inspect or fit');
    const rig = await readRig(context);
    if (args.revision !== undefined && args.revision !== rig.revision) throw Error('Stale rig revision; call inspect_rig and retry');
    const { crop, reference, features } = await traceInput(context, rig, args);
    if (!reference) throw Error('Trace inspection requires a reference PNG');
    const size = previewSize(crop, args.size);
    const traces = projectTraces(rig.snapshot, { ...args, features });
    const [model] = await renderRigFrames(rig, [{ params: args.params ?? {} }], selectedLayers(rig.snapshot), crop, size, signal);
    const overlay = traceOverlay(traces, crop, size);
    const images = await Promise.all([model.png, await alignedReference(reference, crop, size)]
      .map(input => sharp(input).composite([{ input: overlay }]).png().toBuffer()));
    const png = await labeledSheet(images, ['Current rig', 'Reference'], size);
    const savedPath = await savePreview(context, png, args.output, 'traces', signal);
    return { savedPath, revision: rig.revision, crop, size, traces, webglVersion: model.webglVersion };
  });
}
