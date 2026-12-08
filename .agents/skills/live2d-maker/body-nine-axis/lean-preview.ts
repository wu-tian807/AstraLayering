import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import {
  BODY_AXIS_LIMIT,
  evaluateBodyCoupledPose,
  evaluateBodyLeanCoupledY,
  evaluateBodyYSquatKneeInward,
  evaluateHeadMountPose,
  resolveBodyLeanDynamics,
  validateBodyNineAxis,
  type BodyNineAxis,
} from '../shared/body-nine-axis-model.js';
import type { BodyBuilt } from './kra-materials.ts';
import {
  BODY_BROWSER_ARGS,
  defaultBodyCrop,
  renderBodyFrame,
  stitchContactSheet,
  type ContactTile,
} from './render-frames.ts';

export type LeanPreviewMode = 'ruler' | 'keyframes' | 'sequence' | 'coupled' | 'custom';
export type LeanPreviewView = 'both' | 'full' | 'upper';
export type LeanCustomFrame = {
  lean?: number;
  y?: number;
  x?: number;
  z?: number;
  head?: { x?: number; y?: number; z?: number };
  coupleHead?: boolean;
};
export type LeanPreviewRequest = {
  mode?: LeanPreviewMode;
  coupleY?: boolean;
  view?: LeanPreviewView;
  frames?: LeanCustomFrame[];
};

export type LeanLandmarks = {
  crownTopY: number;
  headPivotY: number;
  neckBaseY: number;
  chestY: number;
  pelvisY: number;
  hipY?: number;
  kneeY?: number;
  ankleY?: number;
  footContactY?: number;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const clampScale = (value: number) => Math.min(2, Math.max(0.25, value));
const fmt = (value: number) => String(round1(value));

export function validateLeanPreviewRequest(input: unknown): LeanPreviewRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('preview 须为对象');
  const req = input as Record<string, unknown>;
  const allowed = new Set(['mode', 'coupleY', 'view', 'frames']);
  for (const key of Object.keys(req)) {
    if (!allowed.has(key)) throw Error('preview 不支持字段：' + key);
  }
  const mode = (req.mode ?? 'keyframes') as LeanPreviewMode;
  if (!['ruler', 'keyframes', 'sequence', 'coupled', 'custom'].includes(mode)) {
    throw Error('preview.mode 须为 ruler、keyframes、sequence、coupled 或 custom');
  }
  if (req.coupleY !== undefined && typeof req.coupleY !== 'boolean') throw Error('preview.coupleY 须为布尔值');
  if (req.view !== undefined && !['both', 'full', 'upper'].includes(String(req.view))) {
    throw Error('preview.view 须为 both、full 或 upper');
  }
  if (mode === 'custom') {
    if (!Array.isArray(req.frames) || !req.frames.length || req.frames.length > 8) {
      throw Error('preview.mode="custom" 需要 1 至 8 个 frames');
    }
    for (const frame of req.frames) {
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error('preview.frames 每项须为对象');
      const f = frame as Record<string, unknown>;
      for (const key of Object.keys(f)) {
        if (!['lean', 'y', 'x', 'z', 'head', 'coupleHead'].includes(key)) {
          throw Error('preview.frames 不支持字段：' + key);
        }
      }
      for (const axis of ['lean', 'y', 'x', 'z'] as const) {
        if (f[axis] !== undefined && (typeof f[axis] !== 'number' || !Number.isFinite(f[axis]) ||
            (f[axis] as number) < -BODY_AXIS_LIMIT || (f[axis] as number) > BODY_AXIS_LIMIT)) {
          throw Error(`preview.frames.${axis} 须在 -${BODY_AXIS_LIMIT} 至 ${BODY_AXIS_LIMIT} 之间`);
        }
      }
      if (f.coupleHead !== undefined && typeof f.coupleHead !== 'boolean') {
        throw Error('preview.frames.coupleHead 须为布尔值');
      }
      if (f.head !== undefined) {
        if (!f.head || typeof f.head !== 'object' || Array.isArray(f.head)) throw Error('preview.frames.head 须为对象');
        const h = f.head as Record<string, unknown>;
        for (const k of ['x', 'y', 'z']) {
          if (h[k] !== undefined && (typeof h[k] !== 'number' || !Number.isFinite(h[k]))) {
            throw Error(`preview.frames.head.${k} 须为有限数字`);
          }
        }
      }
    }
  } else if (req.frames !== undefined) {
    throw Error('preview.frames 仅在 preview.mode="custom" 时使用');
  }
  return {
    mode,
    coupleY: req.coupleY as boolean | undefined,
    view: req.view as LeanPreviewView | undefined,
    frames: req.frames as LeanCustomFrame[] | undefined,
  };
}

function posedHeadBox(doc: BodyNineAxis, built: BodyBuilt, fullCrop: [number, number, number, number], landmarks: LeanLandmarks, lean: number): [number, number, number, number] {
  const [fx, fy, fw] = fullCrop;
  const headParts = built.headDoc?.parts ?? [];
  const staticHead = built.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask) ?? [];
  let minX = fx, minY = landmarks.crownTopY, maxX = fx + fw, maxY = landmarks.neckBaseY;
  if (headParts.length) {
    minX = Math.min(...headParts.map(p => p.bbox[0]));
    minY = Math.min(...headParts.map(p => p.bbox[1]));
    maxX = Math.max(...headParts.map(p => p.bbox[2]));
    maxY = Math.max(...headParts.map(p => p.bbox[3]));
  } else if (staticHead.length) {
    minX = Math.min(...staticHead.map(l => l.bounds[0]));
    minY = Math.min(...staticHead.map(l => l.bounds[1]));
    maxX = Math.max(...staticHead.map(l => l.bounds[0] + l.bounds[2]));
    maxY = Math.max(...staticHead.map(l => l.bounds[1] + l.bounds[3]));
  }
  const mount = lean ? evaluateHeadMountPose(doc, 0, 0, 0, lean) : null;
  if (!mount) return [minX, minY, maxX, maxY];
  const corners = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]]
    .map(([x, y]) => mount.transformPoint(x, y));
  return [
    Math.min(minX, ...corners.map(c => c[0])),
    Math.min(minY, ...corners.map(c => c[1])),
    Math.max(maxX, ...corners.map(c => c[0])),
    Math.max(maxY, ...corners.map(c => c[1])),
  ];
}

function fullCropWithPosedBounds(
  fullCrop: [number, number, number, number],
  headBox: [number, number, number, number],
  landmarks: LeanLandmarks,
): [number, number, number, number] {
  const [fx, fy, fw, fh] = fullCrop;
  const torsoSpan = Math.max(80, landmarks.pelvisY - landmarks.neckBaseY);
  const padX = Math.round(torsoSpan * 0.14);
  const padTop = Math.round(torsoSpan * 0.24);
  const left = Math.min(fx, Math.floor(headBox[0] - padX));
  const right = Math.max(fx + fw, Math.ceil(headBox[2] + padX));
  const top = Math.min(fy, Math.floor(Math.min(landmarks.crownTopY, headBox[1]) - padTop));
  const bottom = fy + fh;
  return [left, top, Math.max(1, right - left), Math.max(1, bottom - top)];
}

function upperCropFor(
  fullCrop: [number, number, number, number],
  headBox: [number, number, number, number],
  landmarks: LeanLandmarks,
  splitY?: number | null,
): [number, number, number, number] {
  const [fx, fy, fw, fh] = fullCrop;
  const refSplit = Number.isFinite(splitY) ? (splitY as number) : landmarks.pelvisY;
  const torsoSpan = Math.max(80, refSplit - landmarks.neckBaseY);
  const padX = Math.round(torsoSpan * 0.16);
  const top = Math.min(fy, Math.floor(Math.min(landmarks.crownTopY, headBox[1]) - torsoSpan * 0.28));
  const bottom = Math.min(fy + fh, Math.round(refSplit + torsoSpan * 0.72));
  const ch = Math.max(120, bottom - top);
  const minW = Math.max(Math.round(ch * 0.92), Math.round(fw * 0.72));
  const cx = fx + fw / 2;
  let left = Math.min(Math.round(cx - minW / 2), Math.floor(headBox[0] - padX));
  let right = Math.max(Math.round(cx + minW / 2), Math.ceil(headBox[2] + padX));
  const halfSpan = Math.max(cx - left, right - cx);
  left = Math.round(cx - halfSpan);
  right = Math.round(cx + halfSpan);
  return [left, top, Math.max(1, right - left), ch];
}

function drawRulerOverlay(
  width: number,
  height: number,
  crop: [number, number, number, number],
  scale: number,
  landmarks: LeanLandmarks,
  splitY?: number | null,
): string {
  const [, y0, , ch] = crop;
  const sy = (y: number) => (y - y0) * scale;
  const step = ch > 1500 ? 100 : 50;
  const startY = Math.ceil(y0 / step) * step;
  const lines: string[] = [];
  for (let y = startY; y <= y0 + ch; y += step) {
    const py = sy(y);
    if (py < 12 || py > height - 8) continue;
    const major = y % (step * 2) === 0;
    lines.push(
      `<line x1="0" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="#ffffff" stroke-opacity="${major ? 0.34 : 0.18}" stroke-width="1" stroke-dasharray="${major ? '6 4' : '2 4'}"/>`,
      `<rect x="4" y="${(py - 9).toFixed(1)}" width="44" height="16" rx="3" fill="#0f172a" fill-opacity="0.78"/>`,
      `<text x="8" y="${(py + 3).toFixed(1)}" fill="#e2e8f0" font-family="monospace" font-size="11">${y}</text>`,
    );
  }
  const markers: [string, number | undefined, string][] = [
    ['chest', landmarks.chestY, '#fbbf24'],
    ['pelvis', landmarks.pelvisY, '#f97316'],
    ['hip', landmarks.hipY, '#34d399'],
    ['knee', landmarks.kneeY, '#60a5fa'],
    ['ankle', landmarks.ankleY, '#a78bfa'],
  ];
  for (const [name, y, color] of markers) {
    if (y === undefined || !Number.isFinite(y)) continue;
    const py = sy(y);
    if (py < 8 || py > height - 8) continue;
    const tag = `${name} ${Math.round(y)}`;
    const boxW = tag.length * 6.8 + 10;
    lines.push(
      `<line x1="${(width - boxW - 22).toFixed(1)}" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="${color}" stroke-width="1.6"/>`,
      `<rect x="${(width - boxW - 4).toFixed(1)}" y="${(py - 9).toFixed(1)}" width="${boxW.toFixed(1)}" height="16" rx="3" fill="#0f172a" fill-opacity="0.86" stroke="${color}" stroke-width="1"/>`,
      `<text x="${(width - boxW + 1).toFixed(1)}" y="${(py + 3).toFixed(1)}" fill="${color}" font-family="monospace" font-size="11">${tag}</text>`,
    );
  }
  if (typeof splitY === 'number' && Number.isFinite(splitY)) {
    const py = sy(splitY);
    if (py >= 8 && py <= height - 8) {
      const tag = `splitY=${Math.round(splitY)}`;
      const boxW = tag.length * 7 + 12;
      lines.push(
        `<line x1="0" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="#22d3ee" stroke-width="2" stroke-dasharray="8 4"/>`,
        `<rect x="${Math.round((width - boxW) / 2)}" y="${(py - 10).toFixed(1)}" width="${boxW}" height="18" rx="4" fill="#083344" fill-opacity="0.9" stroke="#22d3ee" stroke-width="1.2"/>`,
        `<text x="${Math.round((width - boxW) / 2) + 6}" y="${(py + 3).toFixed(1)}" fill="#67e8f9" font-family="monospace" font-size="11.5">${tag}</text>`,
      );
    }
  }
  return `<svg width="${width}" height="${height}">${lines.join('')}</svg>`;
}

function drawSplitLineOverlay(
  width: number,
  height: number,
  crop: [number, number, number, number],
  scale: number,
  splitY?: number | null,
): string {
  if (typeof splitY !== 'number' || !Number.isFinite(splitY)) return '';
  const py = (splitY - crop[1]) * scale;
  if (py < 4 || py > height - 4) return '';
  return `<svg width="${width}" height="${height}"><line x1="0" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="#22d3ee" stroke-opacity="0.85" stroke-width="1.6" stroke-dasharray="6 4"/></svg>`;
}

export async function renderLeanPreview(options: {
  built: BodyBuilt;
  landmarks: LeanLandmarks;
  framing: string;
  splitY?: number | null;
  request: LeanPreviewRequest;
  destination: string;
  signal?: AbortSignal;
}): Promise<{ png: Buffer; savedPath: string; mode: LeanPreviewMode; labels: string[] }> {
  const { built, landmarks, framing, splitY, request, destination, signal } = options;
  const doc: BodyNineAxis = validateBodyNineAxis(structuredClone(built.doc));
  const staticHead = built.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask) ?? [];
  const showHead = !!built.headDoc || !!staticHead.length;
  const full = framing === 'full-body';
  const dyn = resolveBodyLeanDynamics(doc);
  const mode = request.mode ?? 'keyframes';
  const coupleY = request.coupleY ?? true;
  const baseFullCrop = defaultBodyCrop(doc, built, showHead);
  const hasLean = doc.parameters?.some(p => p.id === 'ParamBodyDistance');
  const maxPoseLean = hasLean ? Math.max(dyn.forwardMax, ...(request.frames?.map(f => f.lean ?? 0) ?? [])) : 0;
  const headBox = posedHeadBox(doc, built, baseFullCrop, landmarks, maxPoseLean);
  const fullCrop = mode === 'ruler' ? baseFullCrop : fullCropWithPosedBounds(baseFullCrop, headBox, landmarks);
  const upperCrop = upperCropFor(baseFullCrop, headBox, landmarks, splitY);

  await mkdir(destination, { recursive: true });
  const browser = await chromium.launch({ args: BODY_BROWSER_ARGS });
  try {
    if (mode === 'ruler') {
      const scale = clampScale(780 / fullCrop[3]);
      const width = Math.round(fullCrop[2] * scale);
      const height = Math.round(fullCrop[3] * scale);
      const overlay = drawRulerOverlay(width, height, fullCrop, scale, landmarks, splitY);
      const { png } = await renderBodyFrame({
        doc, built, crop: fullCrop, scale, showHead, overlay, session: browser, signal,
      });
      const savedPath = join(destination, `${randomUUID()}-lean-ruler.png`);
      await writeFile(savedPath, png);
      return { png, savedPath, mode, labels: ['Neutral + Y Ruler'] };
    }

    type Spec = {
      label: string;
      x?: number; y?: number; z?: number; lean?: number;
      head?: { x?: number; y?: number; z?: number };
      coupleHead?: boolean;
      applyLeanY?: boolean;
      crop: [number, number, number, number];
      scale: number;
      showSplitLine?: boolean;
    };

    const specs: Spec[] = [];
    let columns = 4;

    if (mode === 'keyframes') {
      const view = request.view ?? (full ? 'both' : 'full');
      const fwd = dyn.forwardMax;
      const fwdY = dyn.forwardBodyYMax;
      const bwd = dyn.backwardMax;
      const baseFrames = [
        { tag: `Back BD=${fmt(bwd)} BY=0`, lean: bwd, y: 0 },
        { tag: `Neutral BD=0${splitY ? ` splitY=${Math.round(splitY)}` : ''}`, lean: 0, y: 0, showSplitLine: true },
        { tag: `Stand BD=${fmt(fwd)} BY=0`, lean: fwd, y: 0 },
        { tag: fwdY < 0 ? `Coupled BD=${fmt(fwd)} BY=${fmt(fwdY)}` : `Default BD=${fmt(fwd)} BY=0`, lean: fwd, y: fwdY },
      ];
      if (view === 'both' || view === 'full') {
        const s = clampScale((view === 'both' ? 420 : 540) / fullCrop[3]);
        for (const f of baseFrames) {
          specs.push({ label: f.tag, lean: f.lean, y: f.y, crop: fullCrop, scale: s, showSplitLine: f.showSplitLine });
        }
      }
      if (view === 'both' || view === 'upper') {
        const s = clampScale((view === 'both' ? 420 : 520) / upperCrop[3]);
        for (const f of baseFrames) {
          specs.push({
            label: view === 'both' ? `Upper: ${f.tag}` : f.tag,
            lean: f.lean, y: f.y, crop: upperCrop, scale: s, showSplitLine: f.showSplitLine,
          });
        }
      }
      columns = 4;
    } else if (mode === 'sequence') {
      const crop = request.view === 'upper' ? upperCrop : fullCrop;
      const s = clampScale(440 / crop[3]);
      const values = [
        dyn.backwardMax,
        round1(dyn.backwardMax * 0.5),
        0,
        round1(dyn.forwardMax * 0.35),
        round1(dyn.forwardMax * 0.7),
        dyn.forwardMax,
      ];
      for (const lean of values) {
        const y = coupleY ? round1(evaluateBodyLeanCoupledY(doc, 0, lean, { secondaryCoupling: true })) : 0;
        specs.push({ label: `BD=${fmt(lean)} BY=${fmt(y)}`, lean, y, crop, scale: s, showSplitLine: lean === 0 });
      }
      columns = 3;
    } else if (mode === 'coupled') {
      const crop = request.view === 'full' ? fullCrop : (full ? upperCrop : fullCrop);
      const s = clampScale(440 / crop[3]);
      const fwd = dyn.forwardMax;
      const bwd = dyn.backwardMax;
      const poses: [string, number, { x?: number; y?: number; z?: number }][] = [
        ['Fwd+HX-30', fwd, { x: -30 }],
        ['Fwd+HX+30', fwd, { x: 30 }],
        ['Fwd+HZ-15', fwd, { z: -15 }],
        ['Fwd+HZ+15', fwd, { z: 15 }],
        ['Fwd+HY-20', fwd, { y: -20 }],
        [`Back+HZ+15 (BD=${fmt(bwd)})`, bwd, { z: 15 }],
      ];
      for (const [label, lean, head] of poses) {
        specs.push({ label, lean, head, coupleHead: true, applyLeanY: coupleY, crop, scale: s });
      }
      columns = 3;
    } else {
      const crop = request.view === 'upper' ? upperCrop : fullCrop;
      const s = clampScale(460 / crop[3]);
      for (const frame of request.frames ?? []) {
        const lean = frame.lean ?? 0;
        const parts = [`BD=${fmt(lean)}`];
        if (frame.y !== undefined) parts.push(`BY=${fmt(frame.y)}`);
        else if (!frame.coupleHead) parts.push('BY=0');
        if (frame.x !== undefined) parts.push(`BX=${fmt(frame.x)}`);
        if (frame.z !== undefined) parts.push(`BZ=${fmt(frame.z)}`);
        if (frame.head) parts.push(`H(${[frame.head.x ?? 0, frame.head.y ?? 0, frame.head.z ?? 0].map(fmt).join(',')})`);
        specs.push({
          label: parts.join(' '),
          x: frame.x, y: frame.y, z: frame.z, lean,
          head: frame.head, coupleHead: frame.coupleHead,
          applyLeanY: frame.coupleHead && frame.y === undefined && request.coupleY === true,
          crop, scale: s, showSplitLine: lean === 0 && !frame.y && !frame.x && !frame.z,
        });
      }
      columns = Math.min(4, Math.max(1, specs.length));
    }

    const tiles: ContactTile[] = [];
    for (const spec of specs) {
      signal?.throwIfAborted();
      const evaluated = spec.coupleHead
        ? evaluateBodyCoupledPose(doc, built.headDoc, {
            ...(spec.x !== undefined ? { x: spec.x } : {}),
            ...(spec.y !== undefined ? { y: spec.y } : {}),
            ...(spec.z !== undefined ? { z: spec.z } : {}),
            ...(spec.head !== undefined ? { head: spec.head } : {}),
          }, { coupleHead: true, secondaryCoupling: true })
        : { x: spec.x ?? 0, y: spec.y ?? 0, z: spec.z ?? 0, head: spec.head };
      const finalY = spec.applyLeanY
        ? evaluateBodyLeanCoupledY(doc, evaluated.y, spec.lean ?? 0, { secondaryCoupling: true })
        : evaluated.y;
      const finalKneeInward = evaluateBodyYSquatKneeInward(doc, finalY, { secondaryCoupling: true });
      const width = Math.round(spec.crop[2] * spec.scale);
      const height = Math.round(spec.crop[3] * spec.scale);
      const overlay = spec.showSplitLine ? drawSplitLineOverlay(width, height, spec.crop, spec.scale, splitY) : '';
      const frame = await renderBodyFrame({
        doc, built,
        x: evaluated.x, y: finalY, z: evaluated.z, lean: spec.lean ?? 0, kneeInward: finalKneeInward,
        head: evaluated.head, showHead,
        crop: spec.crop, scale: spec.scale, overlay,
        session: browser, signal,
      });
      const tileLabel = mode === 'coupled' ? `${spec.label} BY=${fmt(finalY)}` : spec.label;
      tiles.push({ ...frame, label: tileLabel });
    }
    const png = await stitchContactSheet(tiles, columns);
    const savedPath = join(destination, `${randomUUID()}-lean-${mode}.png`);
    await writeFile(savedPath, png);
    return { png, savedPath, mode, labels: tiles.map(t => t.label) };
  } finally {
    await browser.close();
  }
}
