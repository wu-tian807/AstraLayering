import { open, readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { launchPreviewBrowser } from '../../chromium.ts';
import type { FitFeature } from '../../deformer/fit.js';
import type { StepSnapshot, Vec2 } from '../../deformer/types.js';
import { fromTaskPath } from '../../task-paths.ts';
import { stepPath, type RigToolContext } from '../rig-context.ts';
import { loadReference, readCrop, type Crop, type Reference } from '../rig-preview.ts';

type Sample = FitFeature['samples'][number];
type Feature = Omit<FitFeature, 'samples'>;
type Curve = Feature & { source: string; target: string };
type Landmark = Feature & { source: Vec2; target: Vec2 };
type Anchor = Omit<Feature, 'part'> & { part?: string; source: Vec2; target: Vec2 };
type Completion = { part: string; source?: string; target?: string; sourceSvg?: string; targetSvg?: string };
type ResolvedCompletion = Pick<Curve, 'part' | 'source' | 'target'>;
type Trace = {
  space?: 'canvas' | 'view';
  features?: FitFeature[];
  curves?: Curve[];
  landmarks?: Landmark[];
  anchors?: Anchor[];
  completion?: Completion;
};
export type TraceArgs = Trace & { traceFile?: string; featureIds?: string[]; reference?: Reference; crop?: Crop };
export type TraceFeature = { feature: FitFeature; markers?: Sample[]; closed?: boolean };
export type TraceCompletion = { part: string; samples: Sample[] };

const traceBytes = 1_000_000;
const markerPositions = [0, 0.25, 0.5, 0.75, 1];

async function readTrace(context: RigToolContext, path: string): Promise<Trace> {
  if (typeof path !== 'string' || !path.trim()) throw Error('traceFile must be a JSON file path');
  const file = await open(fromTaskPath(context.previewDir ? fromTaskPath(context.taskRoot, context.previewDir) : context.taskRoot, path), 'r').catch(error => {
    if (error.code !== 'ENOENT' || isAbsolute(path)) throw error;
    return open(fromTaskPath(context.previewDir ? context.taskRoot : stepPath(context), path), 'r');
  });
  let text: string;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw Error('traceFile must be a JSON file');
    if (info.size > traceBytes) throw Error('traceFile exceeds 1,000,000 bytes');
    const buffer = Buffer.alloc(traceBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > traceBytes) throw Error('traceFile exceeds 1,000,000 bytes');
    text = buffer.toString('utf8', 0, length);
  } finally {
    await file.close();
  }
  let trace: Trace & { version?: number };
  try { trace = JSON.parse(text); }
  catch (error) { throw Error('traceFile must contain valid JSON', { cause: error }); }
  if (!trace || typeof trace !== 'object' || Array.isArray(trace) || (trace.version !== undefined && trace.version !== 1)) {
    throw Error('traceFile requires a JSON object with version 1 or no version');
  }
  return trace;
}

function list<T>(value: T[] | undefined, label: string): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw Error(label + ' must be an array');
  return value;
}

function checkSpace(space: Trace['space']) {
  if (space !== undefined && space !== 'canvas' && space !== 'view') throw Error('Unknown trace space');
}

function checkPoint(point: Vec2 | undefined, label: string) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) throw Error(label + ' requires two finite coordinates');
}

function checkPaths({ source, target }: Pick<Curve, 'source' | 'target'>, label: string, closed = false) {
  if (![source, target].every(d => typeof d === 'string' && d.trim() && d.length < 32_000)) {
    throw Error(label + ' requires source and target SVG paths under 32,000 characters');
  }
  if (closed && ![source, target].every(d => /z\s*$/i.test(d))) {
    throw Error(label + ' requires closed source and target paths ending in Z or z');
  }
}

async function readSvgPath(context: RigToolContext, path: string, label: string): Promise<string> {
  if (typeof path !== 'string' || !path.trim()) throw Error(label + ' must be an SVG file path');
  const text = await readFile(fromTaskPath(context.previewDir ? fromTaskPath(context.taskRoot, context.previewDir) : context.taskRoot, path), 'utf8').catch(error => {
    if (error.code !== 'ENOENT' || isAbsolute(path)) throw error;
    return readFile(fromTaskPath(context.previewDir ? context.taskRoot : stepPath(context), path), 'utf8');
  });
  const match = text.match(/\sd="([^"]+)"/);
  if (!match) throw Error(label + ' does not contain an SVG path');
  return match[1];
}

function sliceAnchors(
  anchors: (Omit<Anchor, 'part'> & { part: string })[],
  source: { points: Vec2[]; length: number },
  target: { points: Vec2[]; length: number },
): TraceFeature[] {
  const nearest = (points: Vec2[], [x, y]: Vec2) => {
    let best = 0, bestSq = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dx = points[i][0] - x, dy = points[i][1] - y, sq = dx * dx + dy * dy;
      if (sq < bestSq) { bestSq = sq; best = i; }
    }
    return best;
  };
  const direction = (indices: number[], n: number) => {
    let forward = 0, backward = 0;
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i], b = indices[(i + 1) % indices.length];
      forward += (b - a + n) % n;
      backward += (a - b + n) % n;
    }
    return forward <= backward ? 1 : -1;
  };
  const srcIdx = anchors.map(a => nearest(source.points, a.source));
  const dstIdx = anchors.map(a => nearest(target.points, a.target));
  const srcDir = direction(srcIdx, source.points.length);
  const dstDir = direction(dstIdx, target.points.length);
  const pointAlong = (points: Vec2[], start: number, steps: number, dir: number, t: number): Vec2 => {
    const n = points.length;
    const pos = steps * t;
    const i0 = Math.floor(pos), frac = pos - i0;
    const a = points[((start + dir * i0) % n + n) % n];
    const b = points[((start + dir * (i0 + 1)) % n + n) % n];
    return [a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac];
  };
  return anchors.map(({ source: _s, target: _t, ...metadata }, i) => {
    const next = (i + 1) % anchors.length;
    const sn = source.points.length, dn = target.points.length;
    const srcSteps = srcDir > 0 ? (srcIdx[next] - srcIdx[i] + sn) % sn : (srcIdx[i] - srcIdx[next] + sn) % sn;
    const dstSteps = dstDir > 0 ? (dstIdx[next] - dstIdx[i] + dn) % dn : (dstIdx[i] - dstIdx[next] + dn) % dn;
    if (srcSteps === 0 || dstSteps === 0) throw Error(metadata.id + ': adjacent anchors collapse onto the same contour point');
    const arc = Math.max(source.length * srcSteps / sn, target.length * dstSteps / dn);
    const count = Math.max(16, Math.min(128, Math.ceil(arc / 2)));
    const pair = (t: number): Sample => ({
      from: pointAlong(source.points, srcIdx[i], srcSteps, srcDir, t),
      to: pointAlong(target.points, dstIdx[i], dstSteps, dstDir, t),
    });
    const samples = Array.from({ length: count }, (_, k) => pair(k / (count - 1)));
    return { feature: { ...metadata, samples }, markers: markerPositions.map(pair), closed: false };
  });
}

async function samplePaths(curves: Curve[], completion: ResolvedCompletion | undefined, canvasScale: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const browser = await launchPreviewBrowser({ signal });
  const abort = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const tab = await browser.newPage();
    return await tab.evaluate(({ curves, completion, markerPositions, canvasScale }) => {
      function path(d: string, label: string) {
        const element = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        element.setAttribute('d', d);
        const length = element.getTotalLength();
        if (!(length > 0) || !Number.isFinite(length) || !CSS.supports('d', 'path(' + JSON.stringify(d.replace(/\s/g, ' ')) + ')')) {
          throw Error(label + ': invalid SVG path or zero length');
        }
        return { length, point(t: number): Vec2 {
          const { x, y } = element.getPointAtLength(length * t);
          return [x, y];
        } };
      }
      const sampled = curves.map(({ source, target, ...metadata }): TraceFeature => {
        const from = path(source, metadata.id + '.source'), to = path(target, metadata.id + '.target');
        const count = Math.max(16, Math.min(128, Math.ceil(Math.max(from.length, to.length) / 2)));
        const closed = /z\s*$/i.test(source) && /z\s*$/i.test(target);
        const pair = (t: number) => ({ from: from.point(t), to: to.point(t) });
        const samples = Array.from({ length: count }, (_, i) => pair(i / (closed ? count : count - 1)));
        return { feature: { ...metadata, samples }, markers: markerPositions.map(pair), closed };
      });
      if (!completion) return { sampled };
      const contour = (d: string, side: string) => {
        const line = path(d, 'completion.' + side);
        const count = Math.max(16, Math.min(8192, Math.ceil(line.length * canvasScale * 4)));
        return { points: Array.from({ length: count }, (_, i) => line.point(i / count)),
          length: line.length,
          maxStep: line.length / count * canvasScale };
      };
      return { sampled, contour: { source: contour(completion.source, 'source'), target: contour(completion.target, 'target') } };
    }, { curves, completion, markerPositions, canvasScale });
  } finally {
    signal.removeEventListener('abort', abort);
    await browser.close();
  }
}

function contourDistance([x, y]: Vec2, contour: Vec2[], maxStep: number) {
  // A move between subpaths can jump farther than the sampled arc length.
  const maxStepSquared = (maxStep + 0.001) ** 2;
  let squared = Infinity;
  for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
    const [ax, ay] = contour[j], [bx, by] = contour[i];
    const dx = bx - ax, dy = by - ay, lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared && lengthSquared <= maxStepSquared
      ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared)) : 0;
    squared = Math.min(squared, (x - (ax + dx * t)) ** 2 + (y - (ay + dy * t)) ** 2);
  }
  return Math.sqrt(squared);
}

export async function traceInput(context: RigToolContext, snapshot: StepSnapshot, args: TraceArgs, signal: AbortSignal) {
  const file = args.traceFile === undefined ? {} : await readTrace(context, args.traceFile);
  checkSpace(args.space);
  checkSpace(file.space);
  const space = args.space ?? file.space ?? 'canvas';
  const crop = readCrop(snapshot, args.crop);
  const reference = args.reference ? await loadReference(context, snapshot, args.reference,
    space === 'view' && args.crop !== undefined ? crop : undefined) : undefined;
  if (space === 'view' && !reference) throw Error('View coordinates require a reference PNG and its canvas bounds');
  const scale: Vec2 = space === 'view' && reference
    ? [(reference.bounds[2] - reference.bounds[0]) / reference.width, (reference.bounds[3] - reference.bounds[1]) / reference.height]
    : [1, 1];
  const origin: Vec2 = space === 'view' && reference ? [reference.bounds[0], reference.bounds[1]] : [0, 0];
  const toCanvas = ([x, y]: Vec2): Vec2 => [origin[0] + x * scale[0], origin[1] + y * scale[1]];
  const convert = ({ from, to }: Sample): Sample => ({ from: toCanvas(from), to: toCanvas(to) });

  const rawCompletion = args.completion === undefined ? file.completion : args.completion;
  let completion: ResolvedCompletion | undefined;
  if (rawCompletion !== undefined) {
    if (typeof rawCompletion?.part !== 'string' || !rawCompletion.part.trim()) throw Error('completion.part is required');
    const sourcePath = rawCompletion.source ?? (rawCompletion.sourceSvg ? await readSvgPath(context, rawCompletion.sourceSvg, 'completion.sourceSvg') : '');
    const targetPath = rawCompletion.target ?? (rawCompletion.targetSvg ? await readSvgPath(context, rawCompletion.targetSvg, 'completion.targetSvg') : '');
    completion = { part: rawCompletion.part, source: sourcePath, target: targetPath };
    checkPaths(completion, 'completion', true);
  }
  const ids = new Set<string>();
  function check(feature: Feature) {
    if (typeof feature?.id !== 'string' || !feature.id.trim() || ids.has(feature.id)) {
      throw Error('Feature IDs must be nonempty and unique across features, curves, anchors and landmarks: ' + (feature?.id ?? ''));
    }
    if (typeof feature.part !== 'string' || !feature.part.trim()) throw Error(feature.id + ': part is required');
    if (feature.visibility !== undefined && feature.visibility !== 'visible' && feature.visibility !== 'occluded') {
      throw Error(feature.id + ': unknown visibility');
    }
    if (feature.weight !== undefined && (!Number.isFinite(feature.weight) || feature.weight <= 0 || feature.weight > 1000)) {
      throw Error(feature.id + ': weight must be in (0, 1000]');
    }
    ids.add(feature.id);
  }
  function inputs(trace: Trace) {
    const curves = list(trace.curves, 'curves'), landmarks = list(trace.landmarks, 'landmarks'), features = list(trace.features, 'features');
    const anchors = list(trace.anchors, 'anchors').map(anchor => ({ ...anchor, part: anchor.part ?? completion?.part ?? '' }));
    if (anchors.length) {
      if (!completion) throw Error('anchors require completion closed contours');
      if (anchors.length < 3) throw Error('anchors require at least 3 ordered contour points');
      for (const anchor of anchors) {
        check(anchor);
        checkPoint(anchor.source, anchor.id + '.source');
        checkPoint(anchor.target, anchor.id + '.target');
      }
    }
    for (const curve of curves) {
      check(curve);
      checkPaths(curve, curve.id);
    }
    for (const landmark of landmarks) {
      check(landmark);
      checkPoint(landmark.source, landmark.id + '.source');
      checkPoint(landmark.target, landmark.id + '.target');
    }
    for (const feature of features) {
      check(feature);
      if (!Array.isArray(feature.samples) || !feature.samples.length || feature.samples.length > 512) {
        throw Error(feature.id + ': expected 1–512 samples');
      }
      for (const sample of feature.samples) {
        checkPoint(sample?.from, feature.id + '.from');
        checkPoint(sample?.to, feature.id + '.to');
      }
    }
    return { curves, landmarks, features, anchors };
  }
  const document = inputs(file);
  const fileIds = new Set(ids);
  const inline = inputs(args);
  const curves = [...document.curves, ...inline.curves];
  const anchorList = inline.anchors.length ? inline.anchors : document.anchors;
  if (curves.length + anchorList.length > 128) throw Error('At most 128 curves and anchors are supported');
  const selection = args.featureIds;
  if (selection !== undefined && (!Array.isArray(selection) || !selection.length || selection.some(id => !fileIds.has(id)))) {
    throw Error('featureIds must select IDs from traceFile');
  }
  const selectedIds = new Set(selection);
  const raw: TraceFeature[] = [...document.features, ...inline.features].map(feature => ({
    feature,
    markers: feature.samples.length > 1
      ? markerPositions.map(t => feature.samples[Math.round(t * (feature.samples.length - 1))]) : undefined,
  }));
  const landmarks: TraceFeature[] = [...document.landmarks, ...inline.landmarks].map(({ source, target, ...metadata }) => ({
    feature: { ...metadata, samples: [{ from: source, to: target }] },
  }));
  const svg = curves.length || completion
    ? await samplePaths(curves, completion, Math.max(...scale), signal) : undefined;
  const anchored = anchorList.length && svg?.contour
    ? sliceAnchors(anchorList, svg.contour.source, svg.contour.target) : [];
  const all = [...raw, ...(svg?.sampled ?? []), ...anchored, ...landmarks].map(({ feature, markers, closed }) => ({
    feature: { ...feature, samples: feature.samples.map(convert) },
    markers: markers?.map(convert),
    closed,
  }));
  const selected = all.filter(({ feature: { id } }) => selection === undefined || !fileIds.has(id) || selectedIds.has(id));
  if (!selected.length) throw Error('At least one feature, curve or landmark is required');
  if (selected.reduce((count, { feature }) => count + feature.samples.length, 0) > 8192) {
    throw Error('At most 8192 trace samples are supported');
  }
  const completionMismatch: { id: string; sourcePixels: number; targetPixels: number }[] = [];
  let completionPreview: TraceCompletion | undefined;
  if (completion && svg?.contour) {
    const { source: from, target: to } = svg.contour;
    const source = from.points.map(toCanvas), target = to.points.map(toCanvas);
    for (const { feature } of all) {
      if (feature.part !== completion.part) continue;
      const sourcePixels = Math.max(...feature.samples.map(sample => contourDistance(sample.from, source, from.maxStep)));
      const targetPixels = Math.max(...feature.samples.map(sample => contourDistance(sample.to, target, to.maxStep)));
      if (sourcePixels > 2 || targetPixels > 2) completionMismatch.push({ id: feature.id, sourcePixels, targetPixels });
    }
    // Retain the dense contour for validation and use a smaller one for display.
    const samples = Array.from({ length: 256 }, (_, i) => ({
      from: source[Math.floor(i * source.length / 256)],
      to: target[Math.floor(i * target.length / 256)],
    }));
    completionPreview = { part: completion.part, samples };
  }
  return { selected, crop: args.crop === undefined ? reference?.bounds ?? crop : crop, reference,
    completion: completionPreview, completionMismatch };
}
