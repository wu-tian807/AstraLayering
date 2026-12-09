import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import {
  BODY_AXIS_LIMIT,
  bodyCapabilities,
  bodyCouplingHeadRanges,
  evaluateBodyCoupledPose,
  evaluateBodyYSquatKneeInward,
  resolveBodyHeadCoupling,
  resolveBodyYDynamics,
  settleBodyYSpring,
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

export type BodyYPreviewMode = 'ruler' | 'keyframes' | 'knee_inward' | 'sequence' | 'coupled' | 'custom';
export type BodyYPreviewView = 'both' | 'full' | 'lower';
export type BodyYCustomFrame = {
  y?: number;
  kneeInward?: number;
  coupleKneeInward?: boolean;
  coupleHead?: boolean;
  head?: { x?: number; y?: number; z?: number };
};
export type BodyYPreviewRequest = {
  mode?: BodyYPreviewMode;
  view?: BodyYPreviewView;
  frames?: BodyYCustomFrame[];
};

export type BodyYLandmarks = {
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

export function validateBodyYPreviewRequest(input: unknown): BodyYPreviewRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('preview 须为对象');
  const req = input as Record<string, unknown>;
  const allowed = new Set(['mode', 'view', 'frames']);
  for (const key of Object.keys(req)) {
    if (!allowed.has(key)) throw Error('preview 不支持字段：' + key);
  }
  const mode = (req.mode ?? 'keyframes') as BodyYPreviewMode;
  if (!['ruler', 'keyframes', 'knee_inward', 'sequence', 'coupled', 'custom'].includes(mode)) {
    throw Error('preview.mode 须为 ruler、keyframes、knee_inward、sequence、coupled 或 custom');
  }
  if (req.view !== undefined && !['both', 'full', 'lower'].includes(String(req.view))) {
    throw Error('preview.view 须为 both、full 或 lower');
  }
  if (mode === 'custom') {
    if (!Array.isArray(req.frames) || !req.frames.length || req.frames.length > 8) {
      throw Error('preview.mode="custom" 需要 1 至 8 个 frames');
    }
    for (const frame of req.frames) {
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error('preview.frames 每项须为对象');
      const f = frame as Record<string, unknown>;
      for (const key of Object.keys(f)) {
        if (!['y', 'kneeInward', 'coupleKneeInward', 'coupleHead', 'head'].includes(key)) {
          throw Error('preview.frames 不支持字段：' + key);
        }
      }
      if (f.y !== undefined && (typeof f.y !== 'number' || !Number.isFinite(f.y) || f.y < -BODY_AXIS_LIMIT || f.y > BODY_AXIS_LIMIT)) {
        throw Error(`preview.frames.y 须在 -${BODY_AXIS_LIMIT} 至 ${BODY_AXIS_LIMIT} 之间`);
      }
      if (f.kneeInward !== undefined && (typeof f.kneeInward !== 'number' || !Number.isFinite(f.kneeInward) || f.kneeInward < 0 || f.kneeInward > BODY_AXIS_LIMIT)) {
        throw Error(`preview.frames.kneeInward 须在 0 至 ${BODY_AXIS_LIMIT} 之间`);
      }
      for (const boolKey of ['coupleKneeInward', 'coupleHead'] as const) {
        if (f[boolKey] !== undefined && typeof f[boolKey] !== 'boolean') {
          throw Error(`preview.frames.${boolKey} 须为布尔值`);
        }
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
    view: req.view as BodyYPreviewView | undefined,
    frames: req.frames as BodyYCustomFrame[] | undefined,
  };
}

function lowerCropFor(
  fullCrop: [number, number, number, number],
  landmarks: BodyYLandmarks,
): [number, number, number, number] {
  const [fx, fy, fw, fh] = fullCrop;
  const torsoSpan = Math.max(80, landmarks.pelvisY - landmarks.neckBaseY);
  const top = Math.max(fy, Math.round(landmarks.chestY - torsoSpan * 0.15));
  const bottom = Math.min(fy + fh, Math.round((landmarks.footContactY ?? (fy + fh)) + torsoSpan * 0.18));
  return [fx, top, fw, Math.max(120, bottom - top)];
}

function drawRulerOverlay(
  width: number,
  height: number,
  crop: [number, number, number, number],
  scale: number,
  landmarks: BodyYLandmarks,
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
    ['crown', landmarks.crownTopY, '#22d3ee'],
    ['chest', landmarks.chestY, '#fbbf24'],
    ['pelvis', landmarks.pelvisY, '#f97316'],
    ['hip', landmarks.hipY, '#34d399'],
    ['knee', landmarks.kneeY, '#f87171'],
    ['ankle', landmarks.ankleY, '#a78bfa'],
    ['foot', landmarks.footContactY, '#4ade80'],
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
  return `<svg width="${width}" height="${height}">${lines.join('')}</svg>`;
}

function drawReferenceLinesOverlay(
  width: number,
  height: number,
  crop: [number, number, number, number],
  scale: number,
  landmarks: BodyYLandmarks,
): string {
  const [, y0] = crop;
  const sy = (y: number) => (y - y0) * scale;
  const guides: [number | undefined, string, string][] = [
    [landmarks.crownTopY, '#22d3ee', '5 4'],
    [landmarks.pelvisY, '#fbbf24', '5 4'],
    [landmarks.kneeY, '#f87171', '5 4'],
    [landmarks.footContactY, '#4ade80', ''],
  ];
  const lines: string[] = [];
  for (const [y, color, dash] of guides) {
    if (y === undefined || !Number.isFinite(y)) continue;
    const py = sy(y);
    if (py < 4 || py > height - 4) continue;
    lines.push(`<line x1="0" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="${color}" stroke-opacity="0.72" stroke-width="1.3"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`);
  }
  return lines.length ? `<svg width="${width}" height="${height}">${lines.join('')}</svg>` : '';
}

function simulateHeadYResponse(doc: BodyNineAxis, headDoc: BodyBuilt['headDoc']): { tMs: number; headY: number; bodyY: number; kneeInward: number }[] {
  const ranges = bodyCouplingHeadRanges(headDoc);
  const { lagMs } = resolveBodyHeadCoupling(doc);
  const dyn = resolveBodyYDynamics(doc);
  const caps = bodyCapabilities(doc);
  const yRange = caps.y;
  const dtMs = 1000 / 60;
  // Step response: neutral -> full look-down (head.y = min) -> hold to inspect overshoot/settle.
  let y = 0, vel = 0;
  const sampleMs = [0, 90, 180, 300, 480, 720];
  const out: { tMs: number; headY: number; bodyY: number; kneeInward: number }[] = [];
  let nextIdx = 0;
  for (let step = 0; step <= 48 && nextIdx < sampleMs.length; step++) {
    const tMs = step * dtMs;
    const headY = tMs < 40 ? 0 : ranges.y.min;
    const coupled = evaluateBodyCoupledPose(doc, headDoc, { head: { y: headY } }, { coupleHead: true, yDynamics: dyn });
    if (step > 0) {
      const next = settleBodyYSpring(y, vel, coupled.y, dtMs, lagMs, yRange, dyn.yDamping);
      y = next.value;
      vel = next.velocity;
    }
    if (tMs + dtMs * 0.5 >= sampleMs[nextIdx]) {
      const kneeInward = evaluateBodyYSquatKneeInward(doc, y, { dynamics: dyn });
      out.push({ tMs: Math.round(tMs), headY: round1(headY), bodyY: round1(y), kneeInward: round1(kneeInward) });
      nextIdx++;
    }
  }
  return out;
}

export async function renderBodyYPreview(options: {
  built: BodyBuilt;
  landmarks: BodyYLandmarks;
  framing: string;
  request: BodyYPreviewRequest;
  destination: string;
  signal?: AbortSignal;
}): Promise<{ png: Buffer; savedPath: string; mode: BodyYPreviewMode; labels: string[] }> {
  const { built, landmarks, framing, request, destination, signal } = options;
  const doc: BodyNineAxis = validateBodyNineAxis(structuredClone(built.doc));
  const staticHead = built.studioLayers?.filter(layer => layer.headMounted && !layer.groupMask) ?? [];
  const showHead = !!built.headDoc || !!staticHead.length;
  const full = framing === 'full-body';
  const dyn = resolveBodyYDynamics(doc);
  const caps = bodyCapabilities(doc);
  const hasKneeInward = full && caps.kneeInward.max > 0;
  const mode = request.mode ?? 'keyframes';
  const fullCrop = defaultBodyCrop(doc, built, showHead);
  const lowerCrop = lowerCropFor(fullCrop, landmarks);

  await mkdir(destination, { recursive: true });
  const browser = await chromium.launch({ args: BODY_BROWSER_ARGS });
  try {
    if (mode === 'ruler') {
      const scale = clampScale(780 / fullCrop[3]);
      const width = Math.round(fullCrop[2] * scale);
      const height = Math.round(fullCrop[3] * scale);
      const overlay = drawRulerOverlay(width, height, fullCrop, scale, landmarks);
      const { png } = await renderBodyFrame({
        doc, built, crop: fullCrop, scale, showHead, overlay, session: browser, signal,
      });
      const savedPath = join(destination, `${randomUUID()}-body-y-ruler.png`);
      await writeFile(savedPath, png);
      return { png, savedPath, mode, labels: ['Neutral + Y Ruler'] };
    }

    type Spec = {
      label: string;
      y: number;
      kneeInward: number;
      head?: { x?: number; y?: number; z?: number };
      crop: [number, number, number, number];
      scale: number;
      guides?: boolean;
    };

    const specs: Spec[] = [];
    let columns = 4;

    if (mode === 'keyframes') {
      const view = full ? (request.view ?? 'both') : 'full';
      const baseFrames = [
        { tag: 'Up BY=+10', y: 10, kneeInward: 0 },
        { tag: 'Neutral BY=0', y: 0, kneeInward: 0 },
        { tag: 'Straight BY=-10 KI=0', y: -10, kneeInward: 0 },
        hasKneeInward
          ? (dyn.squatKneeInward > 0
            ? { tag: `Default BY=${fmt(dyn.downMax)} KI=${fmt(dyn.squatKneeInward)}`, y: dyn.downMax, kneeInward: dyn.squatKneeInward }
            : { tag: 'Inward Limit BY=-10 KI=10', y: -10, kneeInward: 10 })
          : { tag: `Default BY=${fmt(dyn.downMax)}`, y: dyn.downMax, kneeInward: 0 },
      ];
      if (view === 'both' || view === 'full') {
        const s = clampScale((view === 'both' ? 420 : 560) / fullCrop[3]);
        for (const f of baseFrames) specs.push({ label: f.tag, y: f.y, kneeInward: f.kneeInward, crop: fullCrop, scale: s, guides: true });
      }
      if (full && (view === 'both' || view === 'lower')) {
        const s = clampScale((view === 'both' ? 420 : 540) / lowerCrop[3]);
        for (const f of baseFrames) {
          specs.push({
            label: view === 'both' ? `Lower: ${f.tag}` : f.tag,
            y: f.y, kneeInward: f.kneeInward, crop: lowerCrop, scale: s, guides: true,
          });
        }
      }
      columns = 4;
    } else if (mode === 'knee_inward') {
      const crop = request.view === 'full' ? fullCrop : lowerCrop;
      const s = clampScale(520 / crop[3]);
      const kiFrames = [
        { tag: 'Neutral BY=0 KI=0', y: 0, kneeInward: 0 },
        { tag: 'Squat BY=-10 KI=0', y: -10, kneeInward: 0 },
        { tag: 'Squat BY=-10 KI=5', y: -10, kneeInward: hasKneeInward ? 5 : 0 },
        { tag: 'Squat BY=-10 KI=10', y: -10, kneeInward: hasKneeInward ? 10 : 0 },
      ];
      for (const f of kiFrames) specs.push({ label: f.tag, y: f.y, kneeInward: f.kneeInward, crop, scale: s, guides: true });
      columns = 4;
    } else if (mode === 'sequence') {
      const crop = request.view === 'lower' && full ? lowerCrop : fullCrop;
      const s = clampScale(440 / crop[3]);
      const values = [dyn.downMax, round1(dyn.downMax * 0.5), 0, round1(dyn.upMax * 0.5), dyn.upMax];
      for (const yVal of values) {
        const ki = evaluateBodyYSquatKneeInward(doc, yVal, { dynamics: dyn });
        specs.push({
          label: ki > 0 ? `BY=${fmt(yVal)} KI=${fmt(ki)}` : `BY=${fmt(yVal)}`,
          y: yVal, kneeInward: ki, crop, scale: s, guides: true,
        });
      }
      columns = 5;
    } else if (mode === 'coupled') {
      const crop = request.view === 'lower' && full ? lowerCrop : fullCrop;
      const s = clampScale(440 / crop[3]);
      const trajectory = simulateHeadYResponse(doc, built.headDoc);
      for (const pt of trajectory) {
        specs.push({
          label: `${pt.tMs}ms HY=${fmt(pt.headY)} BY=${fmt(pt.bodyY)}${pt.kneeInward > 0 ? ` KI=${fmt(pt.kneeInward)}` : ''}`,
          y: pt.bodyY, kneeInward: pt.kneeInward, head: { y: pt.headY }, crop, scale: s, guides: true,
        });
      }
      columns = 3;
    } else {
      const crop = request.view === 'lower' && full ? lowerCrop : fullCrop;
      const s = clampScale(460 / crop[3]);
      for (const f of request.frames ?? []) {
        let yVal = f.y ?? 0;
        let head = f.head;
        let ki = f.kneeInward;
        if (f.coupleHead) {
          const coupled = evaluateBodyCoupledPose(doc, built.headDoc, { y: f.y, kneeInward: f.kneeInward, head: f.head }, { coupleHead: true, yDynamics: dyn });
          yVal = coupled.y;
          head = coupled.head;
          if (ki === undefined && f.coupleKneeInward !== false) ki = coupled.kneeInward;
        }
        if (ki === undefined) {
          ki = f.coupleKneeInward !== false ? evaluateBodyYSquatKneeInward(doc, yVal, { dynamics: dyn }) : 0;
        }
        const parts = [`BY=${fmt(yVal)}`];
        if (ki > 0 || f.kneeInward !== undefined) parts.push(`KI=${fmt(ki)}`);
        if (head?.y) parts.push(`HY=${fmt(head.y)}`);
        specs.push({ label: parts.join(' '), y: yVal, kneeInward: ki, head, crop, scale: s, guides: true });
      }
      columns = Math.min(4, Math.max(1, specs.length));
    }

    const tiles: ContactTile[] = [];
    for (const spec of specs) {
      const width = Math.round(spec.crop[2] * spec.scale);
      const height = Math.round(spec.crop[3] * spec.scale);
      const overlay = spec.guides ? drawReferenceLinesOverlay(width, height, spec.crop, spec.scale, landmarks) : '';
      const rendered = await renderBodyFrame({
        doc, built, y: spec.y, kneeInward: spec.kneeInward, head: spec.head,
        showHead, crop: spec.crop, scale: spec.scale, overlay, session: browser, signal,
      });
      tiles.push({ label: spec.label, png: rendered.png, width: rendered.width, height: rendered.height });
    }
    const sheet = await stitchContactSheet(tiles, columns);
    const savedPath = join(destination, `${randomUUID()}-body-y-${mode}.png`);
    await writeFile(savedPath, sheet);
    return { png: sheet, savedPath, mode, labels: specs.map(s => s.label) };
  } finally {
    await browser.close();
  }
}
