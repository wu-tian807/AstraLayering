import { readShadowBindings } from '../../deformer/materials.ts';
import sharp from 'sharp';
import { fitFormToTraces, projectTraces, type FitOptions } from '../../deformer/fit.js';
import { rigGeometry } from '../../deformer/mutate.js';
import type { Vec2 } from '../../deformer/types.js';
import { editRig, readRig, rigTool, type RigToolContext } from '../rig-context.ts';
import { poseAt, putPose } from '../rig-form-state.ts';
import { alignedReference, labeledSheet, previewSize, project, renderRigFrames, savePreview, selectedLayers } from '../rig-preview.ts';
import { alphaOutlines, traceOverlays } from './overlay.ts';
import { traceInput, type TraceArgs } from './trace.ts';

type FitTarget = Pick<FitOptions, 'source' | 'pose' | 'targetId'>;
type Args = TraceArgs & Partial<FitTarget> & Pick<FitOptions, 'params' | 'cols' | 'rows' | 'smoothness'> & {
  action: 'inspect' | 'fit';
  revision?: string;
  size?: number | Vec2;
  output?: string;
};

export function createFitFormTool(context: RigToolContext) {
  return rigTool<Args>('fit_form', async (args, signal) => {
    if (args.action !== 'inspect' && args.action !== 'fit') throw Error('fit_form action must be inspect or fit');
    const { source, pose, targetId, revision } = args;
    if (args.action === 'fit' && (typeof revision !== 'string' || !revision)) {
      throw Error('Fitting requires the inspected rig revision');
    }
    const rig = await readRig(context);
    if (revision !== undefined && revision !== rig.revision) throw Error('Stale rig revision; call inspect_rig and retry');
    // Resolve and check trace coordinates before taking the step write lock.
    const { selected, crop, reference, completion, completionMismatch } = await traceInput(context, rig.snapshot, args, signal);
    const features = selected.map(({ feature }) => feature);
    if (args.action === 'fit') {
      if (typeof source !== 'string' || !source.trim() || typeof pose !== 'string' || !pose.trim() ||
          typeof targetId !== 'string' || !targetId.trim()) {
        throw Error('Fitting requires source, pose and targetId');
      }
      if (completionMismatch.length) throw Error('completionMismatch: contours differ by more than 2 canvas pixels: ' +
        JSON.stringify(completionMismatch));
      return editRig(context, rig.revision, signal, ({ snapshot }) => {
        const structuralMesh = Object.hasOwn(snapshot.deformers.layerOverrides ?? {}, targetId)
          ? snapshot.deformers.layerOverrides![targetId]?.mesh : undefined;
        const fitCols = args.cols ?? structuralMesh?.[0];
        const fitRows = args.rows ?? structuralMesh?.[1];
        const fit = fitFormToTraces(snapshot, { ...args, ...(fitCols !== undefined && { cols: fitCols }), ...(fitRows !== undefined && { rows: fitRows }), source, pose, targetId, features });
        const { points, ...summary } = fit;
        const previous = poseAt(snapshot, source, pose, targetId);
        const next = putPose(snapshot, source, pose, targetId, { ...previous, points, cols: summary.cols, rows: summary.rows });
        return { snapshot: next, result: { source, pose, targetId, ...summary, pointCount: points.length / 2 } };
      });
    }
    if (!reference) throw Error('Trace inspection requires a reference PNG');
    const size = previewSize(crop, args.size);
    const traces = projectTraces(rig.snapshot, { features, params: args.params });
    const geometry = rigGeometry(rig.snapshot, args.params);
    const place = (point: Vec2) => project(point, crop, size);
    const parts = new Set(features.map(feature => feature.part));
    if (args.targetId) parts.add(args.targetId);
    if (completion) parts.add(completion.part);
    const { alpha, alphaParts } = await alphaOutlines(rig, parts, geometry, place, signal);
    const overlays = traceOverlays(selected, traces, completion, geometry, place, size, alpha);
    const shadows = await readShadowBindings(context.taskRoot, context.stepDir);
    const [model] = await renderRigFrames(rig, [{ params: args.params ?? {} }], selectedLayers(rig.snapshot), crop, size, signal, shadows);
    const images = await Promise.all([model.png, await alignedReference(reference, crop, size)]
      .map((input, i) => sharp(input).composite([{ input: overlays[i] }]).png().toBuffer()));
    const png = await labeledSheet(images, ['Current rig', 'Reference'], size);
    const savedPath = await savePreview(context, png, args.output, 'traces', signal);
    return { savedPath, revision: rig.revision, crop, size, alphaParts, completionMismatch,
      features: features.map(({ id, samples }) => ({ id, sampleCount: samples.length })) };
  });
}
