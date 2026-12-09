import { companionPng, kraStepDirs } from '../shared/kra/workflow.ts';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import sharp from 'sharp';
import { headRollStep, nineAxisArtifacts } from '../shared/nine-axis.ts';
import {
  evaluateHeadCoupledPose,
  HEAD_COUPLING_LIMITS,
  headRollLimit,
  nineAxisCapabilities,
  settleHeadZ,
  validateHeadCouplingDocument,
  validateHeadSecondaryCoupling,
  type HeadNineAxis,
  type ResolvedHeadSecondaryCoupling,
} from '../shared/nine-axis-model.js';
import { PhysicsSimulation, validatePhysics, type PhysicsDocument } from '../shared/physics.js';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { bitmapPreview } from '../shared/part/bitmap-tool.ts';
import { writeAtomic } from '../shared/part/groups.ts';
import { fromTaskPath, toAgentPath } from '../shared/task-paths.ts';
import { kraContents } from '../shadow/delivery.ts';
import { headCouplingFile, readHeadCoupling } from './head-coupling.ts';
import { headPhysicsFile, readHeadPhysics } from './head-physics.ts';
import type { MaterialBuilt } from './kra-materials.ts';
import { contactSheet, contactSheetLayout, escapeXml, poseParams } from './preview-layout.ts';
import { modelDocument } from './source.ts';
import { renderPhysicsFrames, type PhysicsPose, type PhysicsPreviewFrame } from './view-tool.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

async function previewImage(root: string, doc: HeadNineAxis): Promise<Buffer> {
  const document = modelDocument(root, doc);
  if (document) {
    try {
      const { merged } = kraContents(await readFile(document));
      if (merged?.length) return Buffer.from(merged);
    } catch {
      // Minimal test fixtures may use non-zip placeholder KRA files; fall back to companion PNG below.
    }
  }
  const candidates = [
    ...(document ? [companionPng(document)] : []),
    ...kraStepDirs('nine-axis').toReversed().map(directory => join(root, directory, 'character-nine-axis.png')),
    fromTaskPath(root, nineAxisArtifacts.preparationPreview),
  ];
  for (const path of candidates) {
    try {
      const bytes = await readFile(path);
      if (bytes.length) return bytes;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw Error(`无法找到 ${headRollStep} 对应的角色合成 PNG 预览图`);
}

async function physicsSummary(physicsDirectory: string) {
  try {
    const raw = JSON.parse(await readFile(headPhysicsFile(physicsDirectory), 'utf8'));
    if (!Array.isArray(raw?.groups)) return [];
    return raw.groups.map((group: any) => ({
      id: group.id,
      name: group.name ?? group.id,
      primitives: (group.primitives ?? []).map((p: any) => ({
        partId: p.partId,
        type: p.type,
        maxAngle: p.maxAngle,
        ...(p.squash !== undefined ? { squash: p.squash } : {}),
        ...(p.verticalAmplitude !== undefined ? { verticalAmplitude: p.verticalAmplitude } : {}),
      })),
    }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

type PreviewMode = 'overview' | 'keyframes' | 'diagonal' | 'horizontal' | 'trajectory';
type KeyframeSpec = { x: number; y: number; label?: string };
type WaypointSpec = { x: number; y: number; durationMs?: number; holdMs?: number; label?: string };
type PreviewArgs = {
  mode?: PreviewMode;
  frames?: KeyframeSpec[];
  trajectory?: WaypointSpec[];
  sampleCount?: number;
  crop?: number[];
  scale?: number;
};

type SampleTelemetry = {
  label: string;
  kind: 'continuous' | 'keyframe';
  timeMs?: number;
  x: number;
  y: number;
  z: number;
  targetZ: number;
  lagDeg: number;
};

function angleRanges(doc: HeadNineAxis) {
  const { x, y } = nineAxisCapabilities(doc);
  const zMax = headRollLimit(doc);
  return {
    x: x.min < x.max ? { min: x.min, max: x.max } : { min: -30, max: 30 },
    y: y.min < y.max ? { min: y.min, max: y.max } : { min: -25, max: 25 },
    z: { min: -zMax, max: zMax },
  };
}

function checkAngle(value: unknown, axis: 'x' | 'y', range: { min: number; max: number }) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < range.min || value > range.max) {
    throw Error(`${axis} 须为 ${range.min} 至 ${range.max} 之间的数字`);
  }
  return value;
}

function checkOptionalLabel(value: unknown, fallback: string) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !value.trim()) throw Error('label 须为非空字符串');
  return value.trim().slice(0, 24);
}

function buildSettledTicks(
  sim: PhysicsSimulation,
  from: PhysicsPose,
  target: PhysicsPose,
  maxSettleTicks: number,
  rampTicks = 10,
): PhysicsPose[] {
  const ticks: PhysicsPose[] = [];
  const step = (pose: PhysicsPose) => {
    ticks.push(pose);
    sim.step(sim.stepDt, poseParams(pose));
  };
  const changed = Math.abs(target.x - from.x) > 1e-4 || Math.abs(target.y - from.y) > 1e-4 || Math.abs(target.z - from.z) > 1e-4;
  if (changed && sim.document.groups.length > 0) {
    for (let i = 1; i <= rampTicks; i++) {
      const t = i / rampTicks;
      step({
        x: from.x + (target.x - from.x) * t,
        y: from.y + (target.y - from.y) * t,
        z: from.z + (target.z - from.z) * t,
      });
    }
  } else {
    step(target);
  }
  for (let i = 0; i < maxSettleTicks && sim.active; i++) step(target);
  return ticks;
}

type TimelinePoint = { timeMs: number; pose: PhysicsPose; targetZ: number; label?: string };
type PreviewPlan = { frames: PhysicsPreviewFrame[]; telemetry: SampleTelemetry[] };
type PreviewExtents = { leftX: number; rightX: number; downY: number; upY: number };
const neutral: PhysicsPose = { x: 0, y: 0, z: 0 };

function summarizeFrame(label: string, kind: SampleTelemetry['kind'], pose: PhysicsPose, targetZ: number, timeMs?: number): SampleTelemetry {
  return {
    label, kind, ...(timeMs === undefined ? {} : { timeMs: Math.round(timeMs) }),
    x: round1(pose.x), y: round1(pose.y), z: round2(pose.z), targetZ: round2(targetZ),
    lagDeg: kind === 'keyframe' ? 0 : round2(targetZ - pose.z),
  };
}

function startContinuousSimulation(doc: HeadNineAxis, physics: PhysicsDocument, coupling: ResolvedHeadSecondaryCoupling,
  signal: AbortSignal, start: PhysicsPose, settle: boolean, label?: string) {
  const sim = new PhysicsSimulation(physics, doc), fps = sim.document.fps, dtMs = 1000 / fps;
  const preTicks = settle ? buildSettledTicks(sim, neutral, start, 3 * fps) : [start];
  if (!settle) sim.step(sim.stepDt, poseParams(start));
  const timeline: TimelinePoint[] = [{ timeMs: 0, pose: start, targetZ: start.z, label }];
  const advance = (x: number, y: number, label?: string) => {
    signal.throwIfAborted();
    const previous = timeline.at(-1)!;
    const target = evaluateHeadCoupledPose(doc, { x, y, z: 0 }, { coupling });
    const pose = { x: target.x, y: target.y, z: settleHeadZ(previous.pose.z, target.z, dtMs, coupling.lagMs) };
    sim.step(sim.stepDt, poseParams(pose));
    timeline.push({ timeMs: previous.timeMs + dtMs, pose, targetZ: target.z, label });
  };
  return { sim, dtMs, preTicks, timeline, advance };
}

function sampleTimeline(timeline: TimelinePoint[], preTicks: PhysicsPose[], indices: number[], labels?: string[]): PreviewPlan {
  const frames: PhysicsPreviewFrame[] = [], telemetry: SampleTelemetry[] = [];
  for (const [i, index] of indices.entries()) {
    const { pose, targetZ, timeMs, label } = timeline[index];
    const ticks = timeline.slice(i === 0 ? 1 : indices[i - 1] + 1, index + 1).map(item => item.pose);
    frames.push({ pose, ticks: i === 0 ? [...preTicks, ...ticks] : ticks });
    telemetry.push(summarizeFrame(labels?.[i] ?? label ?? `F${i + 1}`, 'continuous', pose, targetZ, timeMs));
  }
  return { frames, telemetry };
}

function simulateTrajectory(doc: HeadNineAxis, physics: PhysicsDocument, coupling: ResolvedHeadSecondaryCoupling,
  waypoints: WaypointSpec[], sampleCount: number, signal: AbortSignal): PreviewPlan {
  const first = waypoints[0];
  const startsFromNeutral = waypoints.length === 1 || (first.durationMs !== undefined && first.durationMs > 0);
  const x = startsFromNeutral ? 0 : first.x, y = startsFromNeutral ? 0 : first.y;
  const { z } = evaluateHeadCoupledPose(doc, { x, y, z: 0 }, { coupling });
  const { dtMs, preTicks, timeline, advance } = startContinuousSimulation(
    doc, physics, coupling, signal, { x, y, z }, !startsFromNeutral, startsFromNeutral ? '起点' : first.label,
  );
  let requestedMs = 0;

  for (const [i, wp] of waypoints.entries()) {
    const defaultDuration = i === 0 ? (startsFromNeutral ? 300 : 0) : 250;
    const durationMs = wp.durationMs ?? defaultDuration;
    const holdMs = wp.holdMs ?? (waypoints.length === 1 ? 150 : 0);
    requestedMs += durationMs + holdMs;
    if (requestedMs > 8000) throw Error('轨迹总时长不能超过 8000ms');

    if (durationMs > 0) {
      const { x: startX, y: startY } = timeline.at(-1)!.pose;
      const steps = Math.max(1, Math.round(durationMs / dtMs));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        advance(startX + (wp.x - startX) * t, startY + (wp.y - startY) * t, s === steps ? wp.label : undefined);
      }
    } else if (i > 0 || (startsFromNeutral && holdMs === 0)) {
      advance(wp.x, wp.y, wp.label);
    }

    if (holdMs > 0) {
      const holdSteps = Math.max(1, Math.round(holdMs / dtMs));
      for (let s = 1; s <= holdSteps; s++) advance(wp.x, wp.y, s === holdSteps ? wp.label : undefined);
    }
  }

  if (timeline.length < 2) advance(x, y, waypoints.at(-1)?.label);
  const count = Math.min(sampleCount, timeline.length), indices: number[] = [];
  for (let i = 0; i < count; i++) {
    const idx = count === 1 ? 0 : Math.round((i * (timeline.length - 1)) / (count - 1));
    if (indices.at(-1) !== idx) indices.push(idx);
  }
  return sampleTimeline(timeline, preTicks, indices);
}

function simulateKeyframes(doc: HeadNineAxis, sim: PhysicsSimulation, coupling: ResolvedHeadSecondaryCoupling,
  specs: KeyframeSpec[], signal: AbortSignal, current = neutral, plan: PreviewPlan = { frames: [], telemetry: [] }): PreviewPlan {
  const maxSettleTicks = 3 * sim.document.fps;
  for (const [i, spec] of specs.entries()) {
    signal.throwIfAborted();
    const { x, y, z } = evaluateHeadCoupledPose(doc, { x: spec.x, y: spec.y, z: 0 }, { coupling });
    const pose = { x, y, z }, ticks = buildSettledTicks(sim, current, pose, maxSettleTicks);
    current = pose;
    plan.frames.push({ pose, ticks });
    plan.telemetry.push(summarizeFrame(spec.label ?? `K${i + 1}`, 'keyframe', pose, z));
  }
  return plan;
}

function simulateOverview(doc: HeadNineAxis, physics: PhysicsDocument, coupling: ResolvedHeadSecondaryCoupling,
  { leftX, rightX, downY, upY }: PreviewExtents, signal: AbortSignal): PreviewPlan {
  const { x, y, z } = evaluateHeadCoupledPose(doc, { x: leftX, y: upY, z: 0 }, { coupling });
  const { sim, dtMs, preTicks, timeline, advance } = startContinuousSimulation(doc, physics, coupling, signal, { x, y, z }, true);
  const sweepSteps = Math.max(4, Math.round(420 / dtMs)), holdSteps = Math.max(2, Math.round(180 / dtMs));
  for (let s = 1; s <= sweepSteps; s++) {
    const t = s / sweepSteps;
    advance(leftX, upY + (downY - upY) * t);
  }
  for (let s = 1; s <= holdSteps; s++) advance(leftX, downY);

  // Row 1 samples the same sweep around the midline; row 2 continues from its physics state.
  const preCross = Math.max(1, Math.round(sweepSteps * 0.4)), postCross = Math.min(sweepSteps - 1, Math.round(sweepSteps * 0.6));
  const row1 = sampleTimeline(timeline, preTicks, [0, preCross, postCross, timeline.length - 1],
    ['连续·左上', '连续·过中线前', '连续·过中线后', '连续·左下收尾']);
  return simulateKeyframes(doc, sim, coupling, [
    { x: leftX, y: 0, label: '关键帧·纯左' },
    { x: 0, y: 0, label: '关键帧·正面' },
    { x: rightX, y: 0, label: '关键帧·纯右' },
    { x: rightX, y: upY, label: '关键帧·右上' },
  ], signal, timeline.at(-1)!.pose, row1);
}

function defaultPreviewCrop(doc: HeadNineAxis, view: { x: number; y: number; width: number; height: number }): number[] {
  let minX = view.x, minY = view.y, maxX = view.x + view.width, maxY = view.y + view.height;
  for (const part of doc.parts) {
    if (part.context || part.role === 'mask' || part.material === 'transparent') continue;
    const [bx0, by0, bx1, by1] = part.bbox;
    if (bx0 < minX) minX = bx0;
    if (by0 < minY) minY = by0;
    if (bx1 > maxX) maxX = bx1;
    if (by1 > maxY) maxY = by1;
  }
  const padX = Math.round((maxX - minX) * 0.04);
  const padY = Math.round((maxY - minY) * 0.04);
  const canvasW = doc.canvas?.[0] ?? Math.ceil(maxX + padX);
  const canvasH = doc.canvas?.[1] ?? Math.ceil(maxY + padY);
  const x0 = Math.max(0, Math.floor(minX - padX));
  const y0 = Math.max(0, Math.floor(minY - padY));
  const x1 = Math.min(canvasW, Math.ceil(maxX + padX));
  const y1 = Math.min(canvasH, Math.ceil(maxY + padY));
  return [x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)];
}

function parsePreviewArgs(raw: unknown, doc: HeadNineAxis): {
  mode: PreviewMode;
  frames?: KeyframeSpec[];
  trajectory?: WaypointSpec[];
  sampleCount: number;
  crop: number[];
  scale: number;
} {
  if (!isRecord(raw)) throw Error('preview 须为对象');
  const allowed = ['mode', 'frames', 'trajectory', 'sampleCount', 'crop', 'scale'];
  if (Object.keys(raw).some(key => !allowed.includes(key))) throw Error('preview 包含未知参数');

  const ranges = angleRanges(doc);
  const mode: PreviewMode = (raw.mode as PreviewMode | undefined)
    ?? (raw.trajectory !== undefined ? 'trajectory' : raw.frames !== undefined ? 'keyframes' : 'overview');
  if (!['overview', 'keyframes', 'diagonal', 'horizontal', 'trajectory'].includes(mode)) {
    throw Error('preview.mode 须为 overview、keyframes、diagonal、horizontal 或 trajectory');
  }
  if (raw.frames !== undefined && raw.trajectory !== undefined) {
    throw Error('preview.frames 与 preview.trajectory 不能同时使用');
  }
  if (mode === 'keyframes' && raw.frames === undefined) {
    throw Error('preview.mode 为 keyframes 时须提供 frames');
  }
  if (mode === 'trajectory' && raw.trajectory === undefined) {
    throw Error('preview.mode 为 trajectory 时须提供 trajectory');
  }
  if (mode !== 'keyframes' && raw.frames !== undefined) {
    throw Error('仅 mode=keyframes 接受 frames');
  }
  if (mode !== 'trajectory' && raw.trajectory !== undefined) {
    throw Error('仅 mode=trajectory 接受 trajectory');
  }

  let frames: KeyframeSpec[] | undefined;
  if (raw.frames !== undefined) {
    if (!Array.isArray(raw.frames) || !raw.frames.length || raw.frames.length > 12) {
      throw Error('preview.frames 须为 1 至 12 个 { x, y, label? }');
    }
    frames = raw.frames.map((item, i) => {
      if (!isRecord(item) || Object.keys(item).some(k => !['x', 'y', 'label'].includes(k))) {
        throw Error(`preview.frames[${i}] 仅接受 x、y、label`);
      }
      return {
        x: checkAngle(item.x, 'x', ranges.x),
        y: checkAngle(item.y, 'y', ranges.y),
        label: checkOptionalLabel(item.label, `K${i + 1}`),
      };
    });
  }

  let trajectory: WaypointSpec[] | undefined;
  if (raw.trajectory !== undefined) {
    if (!Array.isArray(raw.trajectory) || !raw.trajectory.length || raw.trajectory.length > 16) {
      throw Error('preview.trajectory 须为 1 至 16 个航点');
    }
    trajectory = raw.trajectory.map((item, i) => {
      if (!isRecord(item) || Object.keys(item).some(k => !['x', 'y', 'durationMs', 'holdMs', 'label'].includes(k))) {
        throw Error(`preview.trajectory[${i}] 仅接受 x、y、durationMs、holdMs、label`);
      }
      const durationMs = item.durationMs;
      if (durationMs !== undefined && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 2000)) {
        throw Error(`preview.trajectory[${i}].durationMs 须为 0 至 2000`);
      }
      const holdMs = item.holdMs;
      if (holdMs !== undefined && (typeof holdMs !== 'number' || !Number.isFinite(holdMs) || holdMs < 0 || holdMs > 2000)) {
        throw Error(`preview.trajectory[${i}].holdMs 须为 0 至 2000`);
      }
      return {
        x: checkAngle(item.x, 'x', ranges.x),
        y: checkAngle(item.y, 'y', ranges.y),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(holdMs !== undefined ? { holdMs } : {}),
        ...(item.label !== undefined ? { label: checkOptionalLabel(item.label, `W${i + 1}`) } : {}),
      };
    });
  }

  const sampleCount = raw.sampleCount ?? 8;
  if (typeof sampleCount !== 'number' || !Number.isInteger(sampleCount) || sampleCount < 2 || sampleCount > 12) {
    throw Error('preview.sampleCount 须为 2 至 12 的整数');
  }

  const view = doc.view ?? { x: 0, y: 0, width: doc.canvas?.[0] ?? 512, height: doc.canvas?.[1] ?? 512 };
  const crop = (raw.crop as number[] | undefined) ?? defaultPreviewCrop(doc, view);
  if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(n => typeof n === 'number' && Number.isFinite(n)) || crop[2] <= 0 || crop[3] <= 0) {
    throw Error('preview.crop 须为 [x,y,width,height]，宽高须为正');
  }
  const defaultScale = Math.max(0.25, Math.min(1, Math.round((320 / crop[2]) * 100) / 100));
  const scale = raw.scale ?? defaultScale;
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < 0.25 || scale > 4) {
    throw Error('preview.scale 须为 0.25 至 4');
  }
  return { mode, frames, trajectory, sampleCount, crop, scale };
}

async function renderCouplingContactSheet(
  taskRoot: string,
  directory: string,
  physicsDirectory: string,
  coupling: ResolvedHeadSecondaryCoupling,
  rawPreview: PreviewArgs,
  build: (signal: AbortSignal) => Promise<MaterialBuilt>,
  signal: AbortSignal,
  context?: { root: string; workspace: string },
  browser?: Browser,
) {
  const built = await build(signal);
  const doc = built.doc;
  const physics = validatePhysics(await readHeadPhysics(physicsDirectory, true), doc);
  const parsed = parsePreviewArgs(rawPreview, doc);
  const ranges = angleRanges(doc);
  const leftX = round1(ranges.x.min * 0.9), rightX = round1(ranges.x.max * 0.9);
  const downY = round1(ranges.y.min * 0.9), upY = round1(ranges.y.max * 0.9);

  let planned: PreviewPlan;
  if (parsed.mode === 'overview') {
    planned = simulateOverview(doc, physics, coupling, { leftX, rightX, downY, upY }, signal);
  } else if (parsed.mode === 'keyframes') {
    planned = simulateKeyframes(doc, new PhysicsSimulation(physics, doc), coupling, parsed.frames!, signal);
  } else {
    const waypoints = parsed.trajectory ?? (parsed.mode === 'diagonal' ? [
      { x: leftX, y: upY, durationMs: 280, holdMs: 80, label: '左上' },
      { x: rightX, y: downY, durationMs: 480, holdMs: 220, label: '右下' },
    ] : [
      { x: leftX, y: 0, durationMs: 240, holdMs: 80, label: '纯左' },
      { x: rightX, y: 0, durationMs: 440, holdMs: 80, label: '纯右' },
      { x: 0, y: 0, durationMs: 240, holdMs: 180, label: '回中' },
    ]);
    planned = simulateTrajectory(doc, physics, coupling, waypoints, parsed.sampleCount, signal);
  }

  const cellWidth = Math.round(parsed.crop[2] * parsed.scale);
  const cellHeight = Math.round(parsed.crop[3] * parsed.scale);
  const count = planned.frames.length;
  const columns = count <= 4 ? count : count <= 6 ? 3 : 4;
  const layout = contactSheetLayout(cellWidth, cellHeight, count, columns, 38);
  if (cellWidth < 1 || cellHeight < 1 || layout.width * layout.height > 16_000_000) {
    throw Error('联动预览尺寸过大或过小，请调整 preview.crop、preview.scale 或帧数');
  }

  const images = await renderPhysicsFrames(
    built,
    parsed.crop,
    parsed.scale,
    { x: 0, y: 0, z: 0 },
    '',
    { physics, frames: planned.frames },
    signal,
    browser,
  );

  const sheet = await contactSheet(images, layout, ({ width, height, headerHeight, position }) =>
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${planned.telemetry.map((item, i) => {
      const { left, top } = position(i);
      const line1 = item.timeMs !== undefined ? `${item.label} · ${item.timeMs}ms` : item.label;
      const lagText = Math.abs(item.lagDeg) >= 0.15 ? `→${item.targetZ.toFixed(1)}°` : '';
      const line2 = `X ${item.x}°  Y ${item.y}°  Z ${item.z.toFixed(1)}°${lagText}`;
      return `<rect x="${left}" y="${top}" width="${cellWidth}" height="${headerHeight}" fill="#20242b"/>`
        + `<text x="${left + 8}" y="${top + 15}" fill="#f3f5f8" font-family="sans-serif" font-size="12" font-weight="600">${escapeXml(line1)}</text>`
        + `<text x="${left + 8}" y="${top + 31}" fill="#9ecbff" font-family="sans-serif" font-size="11">${escapeXml(line2)}</text>`;
    }).join('')}</svg>`, '#171a20');

  signal.throwIfAborted();
  const root = context?.root ?? taskRoot;
  const outputDirectory = context ? join(context.workspace, 'bitmaps') : join(directory, 'observations');
  const savedPath = join(outputDirectory, `${randomUUID()}-coupling-${parsed.mode}.png`);
  await writeAtomic(savedPath, sheet);

  return {
    summary: {
      mode: parsed.mode,
      fps: physics.fps,
      crop: parsed.crop,
      scale: parsed.scale,
      savedPath: await toAgentPath(root, savedPath),
      frames: planned.telemetry,
    },
    image: sheet,
  };
}

export function createEditHeadCouplingTool(
  taskRoot: string,
  directory: string,
  physicsDirectory: string,
  doc: HeadNineAxis,
  build?: (signal: AbortSignal) => Promise<MaterialBuilt>,
  browser?: Browser,
): FunctionTool {
  const outputPath = headCouplingFile(directory);
  return {
    ...toolDefinition('edit_head_coupling', fileURLToPath(new URL('./tools/', import.meta.url))),
    async execute(args, signal, context) {
      if (!isRecord(args)) throw Error('参数须为对象');
      const viewFields = ['crop', 'scale'];
      const paramFields = ['headXYToZ', 'curve', 'headXToZ', 'lagMs'];
      const allowedFields = [...viewFields, ...paramFields, 'reason', 'preview'];
      if (Object.keys(args).some(key => !allowedFields.includes(key))) {
        throw Error('未知的头部联动参数');
      }
      signal.throwIfAborted();

      const hasReason = Object.hasOwn(args, 'reason');
      const hasPreview = Object.hasOwn(args, 'preview');
      const hasParams = paramFields.some(key => Object.hasOwn(args, key));
      const hasView = viewFields.some(key => Object.hasOwn(args, key));

      if (hasReason) {
        if (hasView) throw Error('顶层 crop、scale 仅用于静图查看，提交时请改用 preview.crop / preview.scale');
        const coupling = validateHeadCouplingDocument({
          version: 1,
          kind: 'head-coupling',
          secondaryCoupling: {
            headXYToZ: args.headXYToZ,
            curve: args.curve,
            headXToZ: args.headXToZ,
            lagMs: args.lagMs,
          },
          reason: args.reason,
        });
        if (!build) {
          if (hasPreview) throw Error('当前运行环境未挂载联动渲染器');
          await writeAtomic(outputPath, JSON.stringify(coupling, null, 2) + '\n');
          return textResult({ saved: true, coupling });
        }
        const rendered = await renderCouplingContactSheet(
          taskRoot,
          directory,
          physicsDirectory,
          coupling.secondaryCoupling,
          (args.preview as PreviewArgs | undefined) ?? { mode: 'overview' },
          build,
          signal,
          context,
          browser,
        );
        await writeAtomic(outputPath, JSON.stringify(coupling, null, 2) + '\n');
        return {
          success: true,
          contentItems: [
            { type: 'inputText', text: JSON.stringify({ saved: true, coupling, preview: rendered.summary }) },
            { type: 'inputImage', imageUrl: `data:image/png;base64,${rendered.image.toString('base64')}` },
          ],
        };
      }

      if (hasPreview) {
        if (hasView) throw Error('顶层 crop、scale 不可与 preview 混用，请直接写在 preview.crop / preview.scale');
        if (!build) throw Error('当前运行环境未挂载联动渲染器');
        const saved = await readHeadCoupling(directory);
        const merged = {
          headXYToZ: args.headXYToZ ?? saved?.secondaryCoupling.headXYToZ,
          curve: args.curve ?? saved?.secondaryCoupling.curve,
          headXToZ: args.headXToZ ?? saved?.secondaryCoupling.headXToZ,
          lagMs: args.lagMs ?? saved?.secondaryCoupling.lagMs,
        };
        if (Object.values(merged).some(v => v === undefined)) {
          throw Error('尚未保存 coupling.json，预览须同时提供 headXYToZ、curve、headXToZ、lagMs');
        }
        const candidate = validateHeadSecondaryCoupling(merged) as ResolvedHeadSecondaryCoupling;
        const rendered = await renderCouplingContactSheet(
          taskRoot,
          directory,
          physicsDirectory,
          candidate,
          args.preview as PreviewArgs,
          build,
          signal,
          context,
          browser,
        );
        return {
          success: true,
          contentItems: [
            { type: 'inputText', text: JSON.stringify({ saved: false, candidate, preview: rendered.summary }) },
            { type: 'inputImage', imageUrl: `data:image/png;base64,${rendered.image.toString('base64')}` },
          ],
        };
      }

      if (hasParams) {
        if (hasView) throw Error('查看参数 crop、scale 与提交参数不可混用');
        throw Error('提交保存 coupling.json 须同时提供 reason；若仅试看效果请提供 preview');
      }

      const [bytes, physics, coupling] = await Promise.all([
        previewImage(taskRoot, doc),
        physicsSummary(physicsDirectory),
        readHeadCoupling(directory),
      ]);
      const requestedScale = args.scale;
      let scale: number;
      if (requestedScale === undefined) {
        const meta = await sharp(bytes).metadata();
        const region = Array.isArray(args.crop) && args.crop.length === 4 ? args.crop as number[] : undefined;
        const rw = region ? Math.max(1, region[2]) : (meta.width ?? 1);
        const rh = region ? Math.max(1, region[3]) : (meta.height ?? 1);
        const area = rw * rh;
        scale = area > 12_000_000 ? Math.max(0.25, Math.min(1, Math.floor(Math.sqrt(12_000_000 / area) * 100) / 100)) : 1;
      } else {
        if (typeof requestedScale !== 'number' || !Number.isFinite(requestedScale) || requestedScale < 0.25 || requestedScale > 8) {
          throw Error('scale 须为 0.25 至 8');
        }
        scale = requestedScale;
      }
      const { data, width, height, crop } = await bitmapPreview(bytes, args.crop as number[] | undefined, scale, signal, 'png');
      return {
        success: true,
        contentItems: [
          {
            type: 'inputText',
            text: JSON.stringify({
              image: { width, height, crop, scale },
              limits: HEAD_COUPLING_LIMITS,
              angleLimits: angleRanges(doc),
              physicsGroups: physics,
              coupling: coupling ?? null,
            }),
          },
          { type: 'inputImage', imageUrl: `data:image/png;base64,${data.toString('base64')}` },
        ],
      };
    },
  };
}
