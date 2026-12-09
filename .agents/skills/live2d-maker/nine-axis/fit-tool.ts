import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import type { FunctionTool } from '../shared/harness/function-tools.ts';
import { fromTaskPath, toAgentPath } from '../shared/task-paths.ts';
import { fitWarpToTraces, type FitFeature } from '../shared/nine-axis-fit.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { initializeEditKeyform } from '../shared/nine-axis-edit.js';
import { nodes, descendants, evaluatePoints, keyValues, kraReferences } from '../shared/nine-axis-model.js';
import { compileHead, writeBuilt, type HeadInput, type FaceLeft, type Part } from './head.ts';
import { kraContents } from '../shadow/delivery.ts';
import { cropUpperBody, type Box } from './turn.ts';
import { angleScale, type AngleScale } from './angles.ts';
import { authorFile, compileContinuation, readUpstream, type AuthoredHead, type PitchStage } from './continuation.ts';
import { editableKra, modelDocument } from './source.ts';
import { ownsNode, partPath, type OwnershipScope } from './ownership.ts';
import type { MaterialLoader } from './kra-materials.ts';
import { headCornerControlIds, headCornerScope } from './head-corners.ts';
import { sha256 } from './internal.ts';

import { headPitchScope, isHeadPitchStage } from './head-pitch.ts';

type Curve = { id: string; part: string; source: string; target: string; visibility?: 'visible' | 'occluded'; weight?: number };
type Landmark = Omit<Curve, 'source' | 'target'> & { source: [number, number]; target: [number, number] };
type Trace = { version: 1; space: 'view' | 'canvas'; completion?: { part: string; source: string; target: string }; curves?: Curve[]; landmarks?: Landmark[] };
export type HeadFitStage = 'hair' | 'accessories' | 'head-up' | 'head-down' | 'head-xy';
type FitContinuation = { stage: PitchStage | 'xy' | HeadFitStage; upstreamDirectory: string; ownership?: OwnershipScope; materialize?: MaterialLoader };
type FitArgs = { action?: string; trace?: string; id?: string; features?: string[]; revision?: string; smoothness?: number;
  corner?: string; side?: 'left' | 'right'; x?: number; y?: number; reference?: string };
const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const corners = ['left-up', 'left-down', 'right-up', 'right-down'];

function headFitPose(stage: HeadFitStage, args: FitArgs, scale: AngleScale): [number, number] {
  const horizontal = stage === 'hair' || stage === 'accessories';
  const side = args.side ?? 'left';
  const corner = stage === 'head-xy' ? args.corner : undefined;
  if (horizontal && side !== 'left' && side !== 'right') throw Error('side 须为 left 或 right');
  if (corner !== undefined && !corners.includes(corner)) throw Error('corner 须为四角之一');
  const [cornerSide, pitch] = corner?.split('-') ?? [];
  const heading = horizontal ? side : cornerSide;
  const x = args.x ?? (heading ? scale.x[heading === 'right' ? 1 : 0] : 0);
  const y = args.y ?? (stage === 'head-up' || pitch === 'up' ? scale.y[1]
    : stage === 'head-down' || pitch === 'down' ? scale.y[0] : 0);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < scale.x[0] || x > scale.x[1] || y < scale.y[0] || y > scale.y[1])
    throw Error('拟合角度超出工程范围');
  if (horizontal && (!x || y !== 0)) throw Error('左右拟合要求非零 X、Y=0');
  if ((stage === 'head-up' && (x !== 0 || y <= 0)) || (stage === 'head-down' && (x !== 0 || y >= 0)))
    throw Error('头部上下只拟合 X=0 的本方向 Y 关键形');
  if (stage === 'head-xy' && (!x || !y)) throw Error('斜角拟合需要非零 X 和 Y，请指定 x/y 或 corner');
  return [x, y];
}

async function headReference(task: string, directory: string, explicit: string | undefined, x: number, y: number) {
  const direction = y > 0 ? 'up' : 'down', suffix = y ? '-' + direction : '';
  const frame = x ? (x > 0 ? 'right' : 'left') + suffix : direction;
  const path = explicit === undefined ? join(directory, frame + '.png') : fromTaskPath(task, explicit);
  const image = await readFile(path).catch(error => {
    if (error.code === 'ENOENT') throw Error(`缺少目标参考图 ${path}，请传入真实的 reference PNG 路径`, { cause: error });
    throw error;
  });
  const format = (await sharp(image).metadata().catch(() => undefined))?.format;
  if (format !== 'png') throw Error(`目标参考图不是有效的 PNG：${path}，请传入真实的 reference PNG 路径`);
  return { path, image, source: explicit === undefined ? 'frame' : 'explicit' };
}

function nearbyKeys(keys: number[], angle: number) {
  const before = keys.findLast(key => key < angle), after = keys.find(key => key > angle);
  return [angle, ...[before, after].flatMap(key => key === undefined ? [] : [key, (key + angle) / 2])];
}

// This tool only derives geometry from the pipeline agent's trace. It never
// supplies an anatomical rig or silently imports a previous character fit.
export function createNineAxisFitTool(directory: string, input: HeadInput, box: Box, scale: AngleScale = angleScale(), continuation?: FitContinuation, paths?: { taskRoot: string; referenceDirectory: string; materialize?: MaterialLoader }): FunctionTool {
  const task = paths?.taskRoot ?? dirname(dirname(directory)), author = join(directory, continuation ? authorFile(continuation.stage) : 'face-left.json');
  return { ...toolDefinition('fit_nine_axis'), async execute(value, signal, context) {
    const args = value as FitArgs;
    if (!args || !['inspect', 'fit'].includes(args.action ?? '') || typeof args.trace !== 'string') throw Error('action 须为 inspect 或 fit，并提供 trace JSON 路径');
    const stage = continuation?.stage, xy = stage === 'xy';
    const headStage = stage && stage !== 'up' && stage !== 'down' && stage !== 'xy' ? stage : undefined;
    if (xy && !['left-up', 'left-down'].includes(args.corner ?? '')) throw Error('xy 阶段 corner 必须为 left-up 或 left-down；右侧由组合形变镜像');
    const frameDirectory = paths?.referenceDirectory ?? join(task, headStage === 'head-xy' ? 'nine-axis/step05_frames' : 'nine-axis/step03_frames');
    const reference = xy ? join(paths?.referenceDirectory ?? directory, `${args.corner}.png`)
      : join(frameDirectory, `${stage ?? 'left'}.png`);
    const [x, y] = headStage ? headFitPose(headStage, args, scale) : [
      !continuation || xy ? scale.x[0] : 0,
      xy ? scale.y[args.corner === 'left-up' ? 1 : 0] : continuation ? scale.y[stage === 'up' ? 1 : 0] : 0,
    ];
    if (!headStage && (args.x !== undefined && args.x !== x || args.y !== undefined && args.y !== y)) throw Error('脸部拟合角度由当前方向决定');
    const side = headStage && !y ? x < 0 ? 'left' : 'right' : undefined;
    const tracePath = fromTaskPath(task, args.trace), text = await readFile(tracePath, 'utf8');
    if (text.length > 1_000_000) throw Error('trace 文件过大');
    const trace = JSON.parse(text) as Trace;
    const curves = trace.curves ?? [], landmarks = trace.landmarks ?? [], completion = trace.completion;
    if (trace.version !== 1 || !['view', 'canvas'].includes(trace.space) || !Array.isArray(curves) || curves.length > 128 ||
        !Array.isArray(landmarks) || !(curves.length || landmarks.length))
      throw Error('trace 需要 version:1、space:view/canvas，及曲线或参考点，curves 最多 128 条');
    const ids = new Set<string>(), partIds = new Set<string>();
    const weight = (f: Curve | Landmark) => f.weight ?? (f.visibility === 'occluded' ? 0.03 : 1);
    const check = (f: Curve | Landmark) => {
      if (typeof f.id !== 'string' || !f.id || ids.has(f.id) || typeof f.part !== 'string') throw Error('描线/参考点 id 重复或缺少原画 part');
      if (f.visibility !== undefined && !['visible', 'occluded'].includes(f.visibility)) throw Error(f.id + '：visibility 须为 visible/occluded');
      if (!Number.isFinite(weight(f)) || weight(f) <= 0 || weight(f) > 1000) throw Error(f.id + '：weight 无效');
      ids.add(f.id); partIds.add(f.part);
    };
    for (const f of curves) { check(f); if (![f.source, f.target].every(s => typeof s === 'string' && s.length > 0 && s.length < 32000)) throw Error(f.id + '：source/target 须为 SVG path d'); }
    for (const f of landmarks) { check(f); if (![f.source, f.target].every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) throw Error(f.id + '：参考点须为 [x,y]'); }
    const original = await readFile(author, 'utf8'), raw = JSON.parse(original) as FaceLeft | AuthoredHead;
    const sourceDocument = (continuation && modelDocument(task, raw as AuthoredHead)) ||
      (headStage ? await editableKra(directory) : input.document);
    const readSource = () => readFile(sourceDocument).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const sourceBytes = await readSource(), kraRevision = sourceBytes && sha256(sourceBytes);
    const targetImage = headStage ? undefined : await readFile(reference).catch(error => {
      if (xy && (error as NodeJS.ErrnoException).code === 'ENOENT') throw Error(`xy 阶段缺少 ${args.corner} 的所选参考帧：${reference}；先从对应视频选帧并保存为 ${args.corner}.png`);
      throw error;
    });
    const revisionFor = (authorText: string) => sha256(JSON.stringify({ authorSha256: sha256(authorText), kraRevision,
      ...(xy && targetImage ? { corner: args.corner, referenceSha256: sha256(targetImage), traceSha256: sha256(text) } : {}) }));
    if (args.revision !== undefined && args.revision !== revisionFor(original)) throw Error(xy ? 'corner、所选参考帧、描线、作者数据或 KRA 已变化，请重新 inspect 读取最新 revision' : '作者数据或 KRA 已变化，请读取最新 revision');
    const doc = continuation ? raw as AuthoredHead : { version: 2 as const, kind: 'head-nine-axis' as const, levels: [{ id: 'face', includes: ['face' as const] }], deformers: raw.deformers, parts: raw.parts.toReversed().map(p => ({ level: 'face' as const, ...p })) };
    for (const id of partIds) if (!doc.parts.some(p => p.id === id)) throw Error('描线 part 不存在：' + id);
    if (args.action === 'fit' && typeof args.id !== 'string') throw Error('fit 需要你选择的变形器或部件 id');
    const selected = args.id !== undefined ? nodes(doc).find(n => n.id === args.id) : undefined;
    if (args.id !== undefined && !selected) throw Error('拟合节点不存在：' + args.id);
    const faceBaseIds = new Set(headStage ? [] : doc.parts.filter(p => partPath(p.partId ?? p.id) === 'face/face_base').map(p => p.id));
    const fitsFaceBase = !headStage && selected !== undefined && [...descendants(doc, selected.id)].some(id => faceBaseIds.has(id));
    const needsCompletion = fitsFaceBase || [...partIds].some(id => faceBaseIds.has(id));
    if ((needsCompletion || completion !== undefined) && (!completion || typeof completion.part !== 'string' ||
        ![completion.source, completion.target].every(d => typeof d === 'string' && d.length < 32000 && /z\s*$/i.test(d)))) throw Error(needsCompletion
      ? '先补全完整脸型：completion 需要 part、source 和 target 两条闭合 SVG path；不能仅凭露出的皮肤边界拟合'
      : 'completion 需要 part、source 和 target 两条闭合 SVG path');
    if (completion && !doc.parts.some(p => p.id === completion.part)) throw Error('completion.part 不存在');
    if (needsCompletion && !faceBaseIds.has(completion!.part)) throw Error('完整脸型的 completion.part 须为脸底部件');
    const ownership = stage === 'head-xy' ? headCornerScope : stage && isHeadPitchStage(stage) ? headPitchScope : continuation?.ownership;
    if (selected && ownership && !ownsNode(doc, selected, ownership))
      throw Error(`${ownership.label}：不能拟合范围外的部件或承载 Warp：${selected.id}`);
    if (selected && continuation?.stage === 'head-xy' &&
        !headCornerControlIds((await readUpstream(continuation.upstreamDirectory)).doc, doc as AuthoredHead).has(selected.id))
      throw Error('请拟合程序准备的斜角修正承载');
    const selectedIds = args.features ?? [...ids];
    if (!Array.isArray(selectedIds) || !selectedIds.length || selectedIds.some(id => !ids.has(id))) throw Error('features 须为 trace 中的 id');
    signal.throwIfAborted();
    const preview = !headStage ? { path: reference, image: targetImage!, source: undefined }
      : args.action === 'inspect' || args.reference !== undefined
        ? await headReference(task, frameDirectory, args.reference, x, y) : undefined;
    let sampled: { id: string; points: { from: [number, number]; to: [number, number] }[] }[] = [];
    let traceBounds: number[][] = [], correspondence: { id: string; source: number[][]; target: number[][] }[] = [];
    let completionMismatch: { id: string; sourcePixels: number; targetPixels: number }[] = [];
    const browser = curves.length || completion ? await chromium.launch() : undefined;
    if (browser) try {
      const tab = await browser.newPage();
      const geometry = await tab.evaluate(({ curves, completion }) => {
        const bounds: number[][] = [], markers: { id: string; source: number[][]; target: number[][] }[] = [];
        for (const f of [...curves, ...(completion ? [{ id: 'completion', ...completion }] : [])]) {
          const row = { id: f.id, source: [] as number[][], target: [] as number[][] };
          for (const side of ['source', 'target'] as const) {
            const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', f[side]);
            const length = p.getTotalLength();
            if (!(length > 0)) throw Error('描线路径无效');
            for (let i = 0; i <= 512; i++) { const q = p.getPointAtLength(length * i / 512); bounds.push([q.x, q.y]); }
            row[side] = [0, .25, .5, .75, 1].map(t => { const q = p.getPointAtLength(length * t); return [q.x, q.y]; });
          }
          if (curves.some(curve => curve === f)) markers.push(row);
        }
        return { bounds, markers };
      }, { curves, completion });
      traceBounds = geometry.bounds; correspondence = geometry.markers;
      sampled = await tab.evaluate(curves => curves.map(f => {
        const path = (d: string) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); return p; };
        const from = path(f.source), to = path(f.target), a = from.getTotalLength(), b = to.getTotalLength();
        if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) throw Error(f.id + '：描线路径无效或长度为零');
        const count = Math.max(16, Math.min(128, Math.ceil(Math.max(a, b) / 2)));
        const closed = /z\s*$/i.test(f.source) && /z\s*$/i.test(f.target);
        return { id: f.id, points: Array.from({ length: count }, (_, i) => { const t = i / (closed ? count : count - 1), p = from.getPointAtLength(a * t), q = to.getPointAtLength(b * t); return { from: [p.x, p.y] as [number, number], to: [q.x, q.y] as [number, number] }; }) };
      }), curves);
      if (completion && (headStage || needsCompletion)) {
        const contours = headStage ? sampled : [
          ...sampled.filter((_, i) => faceBaseIds.has(curves[i].part)),
          ...landmarks.filter(f => faceBaseIds.has(f.part)).map(f => ({ id: f.id, points: [{ from: f.source, to: f.target }] })),
        ];
        completionMismatch = await tab.evaluate(({ completion, contours }) => {
          const contour = (d: string) => {
            const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); const length = p.getTotalLength();
            if (!(length > 0)) throw Error('完整脸型闭合路径无效');
            const count = Math.min(8192, Math.ceil(length * 4)); return Array.from({ length: count }, (_, i) => { const q = p.getPointAtLength(length * i / count); return [q.x, q.y]; });
          };
          const source = contour(completion.source), target = contour(completion.target);
          const distance = (p: number[], line: number[][]) => Math.sqrt(Math.min(...line.map(q => (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2)));
          return contours.map(f => ({ id: f.id, sourcePixels: Math.max(...f.points.map(p => distance(p.from, source))), targetPixels: Math.max(...f.points.map(p => distance(p.to, target))) })).filter(f => f.sourcePixels > 2 || f.targetPixels > 2);
        }, { completion, contours });
      }
    } finally { await browser.close(); }
    const toCanvas = (p: [number, number]): [number, number] => trace.space === 'view' ? [p[0] + box.x, p[1] + box.y] : p;
    const features: FitFeature[] = [
      ...curves.map(f => ({ id: f.id, part: f.part, visibility: f.visibility, weight: weight(f), samples: sampled.find(s => s.id === f.id)!.points.map(p => ({ from: toCanvas(p.from), to: toCanvas(p.to) })) })),
      ...landmarks.map(f => ({ id: f.id, part: f.part, visibility: f.visibility, weight: weight(f), samples: [{ from: toCanvas(f.source), to: toCanvas(f.target) }] })),
    ].filter(f => selectedIds.includes(f.id));
    const images: { type: 'inputImage'; imageUrl: string }[] = [];
    let inspection: { traceCheck: string; crop: number[]; panelSize: number[]; alphaParts: string[]; correspondence: typeof correspondence; completionCheck?: string; reference: string; referenceSource?: string } | undefined;
    if (preview) {
      const destination = context ? join(context.workspace, 'bitmaps') : join(directory, 'observations');
      await mkdir(destination, { recursive: true });
      if (!sourceBytes && headStage) throw Error('缺少当前 KRA：' + sourceDocument);
      const sourcePixels = sourceBytes ? kraContents(sourceBytes).merged : await readFile(input.color);
      const sourceImage = await cropUpperBody(Buffer.from(sourcePixels), box);
      const origin = trace.space === 'view' ? [0, 0] : [box.x, box.y];
      const points = [...traceBounds, ...landmarks.flatMap(f => [f.source, f.target])];
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
      const margin = Math.max(8, Math.max(right - left, bottom - top) * .225);
      const cropLeft = Math.max(0, Math.floor(left - origin[0] - margin)), cropTop = Math.max(0, Math.floor(top - origin[1] - margin));
      const cropRight = Math.min(box.size, Math.ceil(right - origin[0] + margin)), cropBottom = Math.min(box.size, Math.ceil(bottom - origin[1] + margin));
      if (cropRight <= cropLeft || cropBottom <= cropTop) throw Error('描线范围位于视框之外');
      const crop = { left: cropLeft, top: cropTop, width: cropRight - cropLeft, height: cropBottom - cropTop };
      const size = Math.max(512, Math.min(1024, Math.max(crop.width, crop.height) * 2));
      const width = Math.max(1, Math.round(size * crop.width / Math.max(crop.width, crop.height)));
      const height = Math.max(1, Math.round(size * crop.height / Math.max(crop.width, crop.height)));
      const viewBox = `${origin[0] + crop.left} ${origin[1] + crop.top} ${crop.width} ${crop.height}`;
      const unit = crop.width / width;
      const markerColors = ['#ffffff', '#ffb000', '#00e5ff', '#b48aff', '#70ff70'];
      const overlay = (side: 'source' | 'target') => Buffer.from(`<svg width="${width}" height="${height}" viewBox="${viewBox}">${curves.map(f => `<path d="${esc(f[side])}" fill="none" stroke="${f.visibility === 'occluded' ? '#54c9ff' : '#ff315d'}" stroke-width="${unit * 1.4}"${f.visibility === 'occluded' ? ` stroke-dasharray="${unit * 4} ${unit * 3}"` : ''}/>`).join('')}${landmarks.map(f => `<circle cx="${f[side][0]}" cy="${f[side][1]}" r="${unit * 3}" fill="#ffeb55" stroke="#20242b" stroke-width="${unit}"/>`).join('')}${correspondence.flatMap(f => f[side].map((p, i) => `<circle cx="${p[0]}" cy="${p[1]}" r="${unit * 3}" fill="${markerColors[i]}" stroke="#20242b" stroke-width="${unit}"/>`)).join('')}</svg>`);
      // Materialized neutral textures retain occluded alpha, unlike merged KRA.
      const loadMaterial = paths?.materialize ?? continuation?.materialize;
      const material = loadMaterial
        ? await loadMaterial(directory, continuation ? { doc: doc as AuthoredHead, textures: new Map() }
          : await compileHead(directory, input, box, raw as FaceLeft, scale, task), signal, false) : undefined;
      const alphaOutlines: string[] = [], alphaParts: string[] = [];
      const outlineIds = new Set([...partIds, ...(completion ? [completion.part] : []), ...(selected ? [...descendants(doc, selected.id)] : [])]);
      for (const part of (material?.doc ?? doc).parts.filter(p => outlineIds.has(p.id) && p.material !== 'transparent' && (partIds.has(p.id) || (!('shadow' in p && p.shadow) && !('role' in p && p.role === 'mask'))))) {
        if (!part.texture) continue;
        const texture = material?.textures.get(part.texture) ?? join(directory, part.texture);
        const bytes = await readFile(texture).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (!bytes) continue;
        const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const [bx, by, bw, bh] = part.textureBounds;
        const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < info.width && y < info.height && data[(y * info.width + x) * info.channels + info.channels - 1] >= 128;
        const segments: string[] = [];
        for (let py = 0; py < info.height; py++) for (let px = 0; px < info.width; px++) if (opaque(px, py)) {
          const x = bx + px * bw / info.width - (trace.space === 'view' ? box.x : 0), y = by + py * bh / info.height - (trace.space === 'view' ? box.y : 0);
          const dx = bw / info.width, dy = bh / info.height;
          if (!opaque(px - 1, py)) segments.push(`M${x} ${y}v${dy}`);
          if (!opaque(px + 1, py)) segments.push(`M${x + dx} ${y}v${dy}`);
          if (!opaque(px, py - 1)) segments.push(`M${x} ${y}h${dx}`);
          if (!opaque(px, py + 1)) segments.push(`M${x} ${y + dy}h${dx}`);
        }
        alphaOutlines.push(`<path d="${segments.join('')}" fill="none" stroke="#00ffc8" stroke-width="${unit}"/>`); alphaParts.push(part.id);
      }
      const alphaOverlay = Buffer.from(`<svg width="${width}" height="${height}" viewBox="${viewBox}">${alphaOutlines.join('')}</svg>`);
      const panels = await Promise.all([sourceImage, preview.image].map(async (image, i) => {
        const meta = await sharp(image).metadata();
        const iw = meta.width ?? box.size, ih = meta.height ?? box.size;
        const sx = iw / box.size, sy = ih / box.size;
        const rx = Math.max(0, Math.min(iw - 1, Math.round(crop.left * sx)));
        const ry = Math.max(0, Math.min(ih - 1, Math.round(crop.top * sy)));
        const rw = Math.max(1, Math.min(iw - rx, Math.round(crop.width * sx)));
        const rh = Math.max(1, Math.min(ih - ry, Math.round(crop.height * sy)));
        const zoom = await sharp(image).extract({ left: rx, top: ry, width: rw, height: rh }).resize(width, height, { fit: 'fill' }).png().toBuffer();
        return sharp(zoom).composite([...(i === 0 ? [{ input: alphaOverlay }] : []),
          { input: overlay(i ? 'target' : 'source') }]).png().toBuffer();
      }));
      const joinPanels = (panels: Buffer[], background: string) => sharp({ create: { width: width * panels.length, height, channels: 4, background } })
        .composite(panels.map((input, i) => ({ input, left: width * i, top: 0 }))).png().toBuffer();
      const save = async (name: string, image: Buffer) => {
        const path = join(destination, `${randomUUID()}-${name}.png`);
        await writeFile(path, image);
        return toAgentPath(task, path);
      };
      let completionImage: Buffer | undefined, completionCheck: string | undefined;
      if (completion) {
        const completed = await Promise.all((['source', 'target'] as const).map(side => {
          const contour = Buffer.from(`<svg width="${width}" height="${height}" viewBox="${viewBox}"><path d="${esc(completion[side])}" fill="#ffe6d7" stroke="#cf9d91" stroke-width="${unit * 1.4}"/></svg>`);
          return sharp({ create: { width, height, channels: 4, background: '#2b2e35' } })
            .composite([{ input: contour }, { input: overlay(side) }]).png().toBuffer();
        }));
        panels.push(completed[1]);
        completionImage = await joinPanels(completed, '#2b2e35');
        completionCheck = await save('completion', completionImage);
      }
      const traceImage = await joinPanels(panels, '#20242b');
      inspection = { crop: [origin[0] + crop.left, origin[1] + crop.top, crop.width, crop.height], panelSize: [width, height], alphaParts, correspondence, traceCheck: await save('trace', traceImage), completionCheck, reference: await toAgentPath(task, preview.path),
        referenceSource: preview.source };
      images.push({ type: 'inputImage', imageUrl: `data:image/png;base64,${traceImage.toString('base64')}` });
      if (completionImage) images.push({ type: 'inputImage', imageUrl: `data:image/png;base64,${completionImage.toString('base64')}` });
    }
    let revision = revisionFor(original), report: unknown, reportPath: string | undefined;
    if (args.action === 'fit' && typeof args.id === 'string') {
      if (completionMismatch.length) throw Error(headStage ? '描线与补全轮廓不一致，未拟合：' + JSON.stringify(completionMismatch)
        : '描线与完整脸型不一致，未拟合：' + JSON.stringify(completionMismatch) + '。先修正完整脸缘；皮肤与头发的交界不能作为脸外轮廓。');
      if (selected && (headStage || !fitsFaceBase)) initializeEditKeyform(doc, selected, x, y);
      const fitted = fitWarpToTraces(doc, { id: args.id, x, y, features, smoothness: args.smoothness });
      const edited = continuation ? { ...raw, deformers: fitted.doc.deformers, parts: fitted.doc.parts } as AuthoredHead : { ...raw, deformers: fitted.doc.deformers, parts: fitted.doc.parts.toReversed() as Part[] } as FaceLeft;
      const built = continuation
        ? await compileContinuation(directory, continuation.upstreamDirectory, edited as AuthoredHead, continuation.stage, scale,
          headStage ? continuation.materialize : undefined, headStage ? signal : undefined)
        : await compileHead(directory, input, box, edited as FaceLeft, scale, task);
      // Endpoint validity alone cannot prove composed parent/child meshes safe.
      const xs = [scale.x[0], scale.x[0] / 2, 0, scale.x[1] / 2, scale.x[1]];
      // Only this corner and its mirror change. The opposite Y corner may
      // still be an unfitted initial form and must not block independent fitting.
      const pitchPoses = continuation && !headStage
        ? (continuation.stage === 'up' ? [scale.y[1] / 2, scale.y[1]] : [scale.y[0], scale.y[0] / 2, scale.y[1] / 2, scale.y[1]]).map(a => [0, a])
        : [];
      const affected = headStage ? descendants(built.doc, args.id) : undefined;
      const gridNodes = nodes(built.doc).filter(n => !affected || affected.has(n.id));
      const fittedNode = headStage && selected && gridNodes.find(n => n.id === selected.id)!;
      const poses = fittedNode
        ? (x ? nearbyKeys(keyValues(fittedNode), x) : [0]).flatMap(a => (y ? nearbyKeys(keyValues(fittedNode, 'y'), y) : [0]).map(b => [a, b]))
        : xy ? xs.flatMap(a => [0, y / 2, y].map(b => [a, b])) : [...xs.map(a => [a, 0]), ...pitchPoses];
      for (const [angleX, angleY] of poses) for (const n of gridNodes) {
        const p = evaluatePoints(built.doc, n, angleX, angleY, 4), cols = n.cols * 4, rows = n.rows * 4;
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          const a = r * (cols + 1) + c, b = a + 1, d = a + cols + 1, e = d + 1;
          for (const [i, j, k] of [[a, b, d], [b, e, d]]) if ((p[j * 2] - p[i * 2]) * (p[k * 2 + 1] - p[i * 2 + 1]) - (p[j * 2 + 1] - p[i * 2 + 1]) * (p[k * 2] - p[i * 2]) <= 1e-6) throw Error(`拟合未保存：${n.id} 在 X=${angleX},Y=${angleY} 的组合网格翻折；检查对应关系或增加局部控制`);
        }
      }
      signal.throwIfAborted();
      if (await readFile(author, 'utf8') !== original || await readFile(tracePath, 'utf8') !== text) throw Error('拟合期间作者数据或描线改变，未保存，请重试');
      const latestSource = await readSource();
      if ((latestSource && sha256(latestSource)) !== kraRevision) throw Error('拟合期间 KRA 已变化，未保存，请重新 inspect');
      if (xy && targetImage && !(await readFile(reference).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error('拟合期间所选参考帧被删除，未保存，请重新选帧并 inspect');
        throw error;
      })).equals(targetImage)) throw Error('拟合期间所选参考帧改变，未保存，请重新 inspect');
      const next = JSON.stringify(kraReferences(edited)) + '\n';
      await writeAtomic(author, next, { createParent: false, cleanupTemporary: false });
      revision = revisionFor(next);
      await writeBuilt(directory, built);
      report = { ...fitted.report, ...((xy || stage === 'head-xy') && args.corner ? { corner: args.corner } : {}), ...(side ? { side } : {}),
        trace: args.trace, visibility: curves.map(f => ({ id: f.id, visibility: f.visibility ?? 'visible' })) };
      const reportPrefix = headStage ? `x${x}-y${y}-${sha256(args.id).slice(0, 16)}-`
        : (xy ? `${args.corner}-` : '') + (fitsFaceBase ? '' : `${sha256(args.id).slice(0, 12)}-`);
      reportPath = join(directory, reportPrefix + 'fit-report.json');
      await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
    }
    return { success: true, contentItems: [
      { type: 'inputText', text: JSON.stringify({ revision, kraRevision, x, y, ...((xy || stage === 'head-xy') && args.corner ? { corner: args.corner } : {}),
        ...(side ? { side } : {}), ...inspection, completionMismatch, space: trace.space,
        features: features.map(f => ({ id: f.id, samples: f.samples.length, weight: f.weight })), ...(report ? { report } : {}),
        ...(reportPath ? { reportPath: await toAgentPath(task, reportPath) } : {}) }) },
      ...images,
    ] };
  } };
}
