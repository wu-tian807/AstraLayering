import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Browser } from 'playwright';
import { textResult, type FunctionTool } from '../shared/harness/function-tools.ts';
import { toolDefinition } from '../shared/harness/tool-config.ts';
import { createPointDeformer, headRollLimit, nineAxisCapabilities, rollEvaluatedPoints, type HeadNineAxis } from '../shared/nine-axis-model.js';
import { createPhysicsEvaluator, PhysicsSimulation, validatePhysics, type PhysicsDocument, type PhysicsSnapshot } from '../shared/physics.js';
import { writeAtomic } from '../shared/part/groups.ts';
import { toAgentPath } from '../shared/task-paths.ts';
import { headPhysicsBindings, headPhysicsFile, readHeadPhysics, validateHeadPhysics } from './head-physics.ts';
import type { MaterialBuilt } from './kra-materials.ts';
import { renderPhysicsFrames, type PhysicsPose } from './view-tool.ts';

function toolArgs(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('参数须为对象');
  return value as Record<string, unknown>;
}

function headHeightOf(doc: HeadNineAxis): number {
  const face = doc.parts.find(part => part.id === 'face/face_base' && part.bbox);
  const span = face && face.bbox[3] > face.bbox[1] ? face.bbox[3] - face.bbox[1] : (doc.view?.height ?? doc.canvas?.[1] ?? 1);
  return Number(span.toFixed(1));
}

export function createEditHeadPhysicsTool(root: string, directory: string, doc: HeadNineAxis): FunctionTool {
  let writes = Promise.resolve();
  return {
    ...toolDefinition('edit_head_physics'),
    async execute(value, signal) {
      const { action, document, group, groupId } = toolArgs(value);
      const operation = writes.then(async () => {
        signal.throwIfAborted();
        const parts = await headPhysicsBindings(root, doc);
        if (action === 'inspect') return textResult({ document: await readHeadPhysics(directory, true), headHeight: headHeightOf(doc), parts });

        let candidate = document;
        if (action === 'upsert_group' || action === 'remove_group') {
          const current = await readHeadPhysics(directory, true) as PhysicsDocument;
          validatePhysics(current, doc);
          if (action === 'upsert_group') {
            const { id } = toolArgs(group);
            const exists = current.groups.some(saved => saved.id === id);
            candidate = { ...current, groups: exists ? current.groups.map(saved => saved.id === id ? group : saved) : [...current.groups, group] };
          } else {
            if (typeof groupId !== 'string' || !groupId.trim()) throw Error('remove_group 需要 groupId');
            candidate = { ...current, groups: current.groups.filter(saved => saved.id !== groupId) };
          }
        } else if (action !== 'replace') throw Error('无效的物理编辑 action');
        const validated = validateHeadPhysics(candidate, doc);
        signal.throwIfAborted();
        await writeAtomic(headPhysicsFile(directory), JSON.stringify(candidate, null, 2) + '\n');
        const byId = new Map(parts.map(part => [part.partId, part]));
        return textResult({
          path: await toAgentPath(root, headPhysicsFile(directory)),
          groups: validated.groups.map(({ id, name, enabled, primitives }) => ({ id, name, enabled,
            primitives: primitives.map(({ partId, type, anchor, followShadows }) => ({
              partId, type, anchor, followShadows: followShadows ? byId.get(partId)!.followShadows : [],
            })),
          })),
        });
      });
      writes = operation.then(() => {}, () => {});
      return operation;
    },
  };
}

const escapeXml = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!);
const neutral: PhysicsPose = { x: 0, y: 0, z: 0 };
const poseParams = ({ x, y, z }: PhysicsPose) => ({ ParamAngleX: x, ParamAngleY: y, ParamAngleZ: z });
const frameSize = ([, , width, height]: number[], scale: number) => [Math.round(width * scale), Math.round(height * scale)];
type AnchorGuide = ReturnType<ReturnType<typeof createPhysicsEvaluator>['anchors']>[number];

function anchorOverlay(guides: AnchorGuide[], crop: number[], scale: number) {
  const [width, height] = frameSize(crop, scale);
  const at = (points: number[], i: number) => [((points[i] - crop[0]) * scale).toFixed(1), ((points[i + 1] - crop[1]) * scale).toFixed(1)];
  const line = (points: number[], color: string, style = '') =>
    `<path d="M${at(points, 0)} L${at(points, 2)}" stroke="${color}" ${style}/>`;
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><defs><marker id="direction" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M1 1 L6 4 L1 7" fill="none" stroke="#ffe183"/></marker></defs>${guides.map(({ partId, type, points, fixed, direction, radius, fixedRadius }) => {
    const [x, y] = at(points, 0);
    const label = partId.split('/').slice(-2).join('/');
    const lx = Math.max(4, Math.min(width - Math.min(width - 12, label.length * 7 + 8) - 4, +x + 7)).toFixed(1);
    const ly = Math.max(14, Math.min(height - 6, +y - 7)).toFixed(1);
    const jellyCircles = type === 'jelly'
      ? `${radius ? `<circle cx="${x}" cy="${y}" r="${(radius * scale).toFixed(1)}" fill="none" stroke="#ffe183" stroke-opacity="0.55" stroke-dasharray="3 3"/>` : ''}`
        + `${fixedRadius ? `<circle cx="${x}" cy="${y}" r="${(fixedRadius * scale).toFixed(1)}" fill="none" stroke="#83e5ff" stroke-dasharray="4 3"/>` : ''}`
      : '';
    return `${fixed ? line(fixed, '#83e5ff', 'stroke-dasharray="4 3"') : ''}${direction ? line(direction, '#ffe183', 'marker-end="url(#direction)"') : ''}${jellyCircles}`
      + (points.length === 4 ? line(points, '#ffad66') : '')
      + Array.from({ length: points.length / 2 }, (_, i) => {
        const [cx, cy] = at(points, 2 * i);
        return `<circle cx="${cx}" cy="${cy}" r="${type === 'rigid' || type === 'jelly' ? 5 : 3}" fill="#26242b" stroke="${type === 'jelly' ? '#83e5ff' : '#ffad66'}" stroke-width="2"/>`;
      }).join('')
      + `<text x="${lx}" y="${ly}" fill="white" stroke="#25252b" stroke-width="3" paint-order="stroke" font-family="sans-serif" font-size="12">${escapeXml(label)}</text>`;
  }).join('')}</svg>`;
}

const presets = { yaw: ['x', 25], pitch: ['y', 20], roll: ['z', 15] } as const;
type Preset = keyof typeof presets;

function poseLimits(doc: HeadNineAxis) {
  const { x, y } = nineAxisCapabilities(doc), z = headRollLimit(doc);
  return { x, y, z: { min: -z, max: z } };
}

type MotionSample = { label: string; tick: number; pose: PhysicsPose; state: PhysicsSnapshot; primitives: ReturnType<NonNullable<ReturnType<PhysicsSimulation['evaluator']>>['states']> };

function packSamples(doc: HeadNineAxis, picked: Set<string>, samples: MotionSample[], ticks: PhysicsPose[]) {
  const round = (n: number) => Number(n.toFixed(2));
  return {
    headHeight: headHeightOf(doc),
    frames: samples.map(({ tick, pose }, i) => ({ pose, ticks: ticks.slice(i ? samples[i - 1].tick + 1 : 0, tick + 1) })),
    telemetry: samples.map(({ label, tick, pose, state, primitives }) => {
      const byGroup = Map.groupBy(primitives, item => item.groupId);
      return {
        label, timeSeconds: round(tick / state.fps), ...pose, settled: state.settled,
        groups: state.groups.filter(group => picked.has(group.id)).map(({ id, angles, outputs, maxOutputPercent }) => ({
          id, angles, outputs, maxOutputPercent,
          primitives: (byGroup.get(id) ?? []).map(({ partId, angles, lift, squash }) => ({
            partId, angles: angles.map(round), lift: round(lift), ...(squash !== undefined ? { squash: round(squash) } : {}),
          })),
        })),
      };
    }),
  };
}

function pathSamples(doc: HeadNineAxis, physics: PhysicsDocument, rawPath: unknown, frameCount: number, picked: Set<string>, signal: AbortSignal) {
  if (!Array.isArray(rawPath) || rawPath.length < 2 || rawPath.length > 12) throw Error('path 须包含 2 至 12 个关键姿态');
  const limits = poseLimits(doc);
  const check = (axis: keyof PhysicsPose, value: unknown, fallback: number) => {
    if (value === undefined) return fallback;
    const { min, max } = limits[axis];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw Error(`path.${axis} 须为 ${min} 至 ${max}`);
    return value;
  };
  let prev: PhysicsPose = neutral;
  const keyframes = rawPath.map((item, i) => {
    const obj = toolArgs(item) as { x?: number; y?: number; z?: number; durationMs?: number };
    prev = { x: check('x', obj.x, prev.x), y: check('y', obj.y, prev.y), z: check('z', obj.z, prev.z) };
    const durationMs = i ? (obj.durationMs ?? 300) : 0;
    if (i && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 16 || durationMs > 4000)) throw Error('path.durationMs 须为 16 至 4000');
    return { pose: prev, durationMs };
  });
  const simulation = new PhysicsSimulation(physics, doc), fps = simulation.document.fps;
  simulation.reset(poseParams(keyframes[0].pose));
  const ticks: PhysicsPose[] = [keyframes[0].pose], recorded: Omit<MotionSample, 'label'>[] = [];
  const capture = (pose: PhysicsPose) => recorded.push({ tick: ticks.length - 1, pose, state: simulation.snapshot(), primitives: simulation.evaluator()?.states() ?? [] });
  capture(keyframes[0].pose);
  for (let s = 1; s < keyframes.length; s++) {
    const from = keyframes[s - 1].pose, to = keyframes[s].pose, steps = Math.max(1, Math.round(keyframes[s].durationMs * fps / 1000));
    for (let n = 1; n <= steps; n++) {
      signal.throwIfAborted();
      const t = n / steps, pose: PhysicsPose = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, z: from.z + (to.z - from.z) * t };
      ticks.push(pose); simulation.step(simulation.stepDt, poseParams(pose)); capture(pose);
    }
  }
  const samples = Array.from({ length: frameCount }, (_, i) => {
    const item = recorded[Math.round((i + 1) * (recorded.length - 1) / frameCount)]!;
    return { ...item, label: `t ${(item.tick / fps).toFixed(2)}s` };
  });
  return packSamples(doc, picked, samples, ticks);
}

function motionSamples(doc: HeadNineAxis, physics: PhysicsDocument, preset: Preset, picked: Set<string>, signal: AbortSignal) {
  const [axis, amplitude] = presets[preset], limit = poseLimits(doc)[axis];
  const simulation = new PhysicsSimulation(physics, doc);
  const ticks = [neutral];
  const measure = (state: PhysicsSnapshot) => Math.max(0, ...state.groups.filter(group => picked.has(group.id))
    .flatMap(group => {
      const outputs = Object.values(group.outputs).map(Math.abs);
      const springs = [Math.abs(group.vertical ?? 0), Math.abs(group.squash ?? 0)];
      return [...(outputs.length ? outputs : group.angles.map(angle => Math.abs(angle) / 90)), ...springs];
    }));
  let pose = neutral;
  const save = () => ({ tick: ticks.length - 1, pose, state: simulation.snapshot(), primitives: simulation.evaluator()?.states() ?? [] });
  const advance = (value: number) => {
    signal.throwIfAborted();
    pose = { ...neutral, [axis]: value };
    ticks.push(pose);
    simulation.step(simulation.stepDt, poseParams(pose));
  };
  const ramp = (target: number, frames: number, sampleFrom = 1) => {
    const start = pose[axis];
    let peak: ReturnType<typeof save> | undefined, score = -1;
    for (let n = 1; n <= frames; n++) {
      advance(start + (target - start) * n / frames);
      if (n < sampleFrom) continue;
      const sample = save(), strength = measure(sample.state);
      if (strength >= score) { score = strength; peak = sample; }
    }
    return peak!;
  };
  const start = save();
  const left = Math.max(limit.min, -amplitude), right = Math.min(limit.max, amplitude);
  const peak = ramp(left, 15);
  if (preset === 'roll') ramp(left, 24);
  const startOfReversal = Math.max(1, Math.ceil(26 * -left / (right - left || 1)));
  const reverse = ramp(right, 26, startOfReversal);
  if (preset !== 'roll') ramp(0, 15);
  for (let i = 0; i < 8 * simulation.document.fps && simulation.active; i++) advance(pose[axis]);
  const end = save();
  const labels = ['Rest', 'Peak', 'Reverse', end.state.settled ? 'Settled' : 'Tail'];
  return packSamples(doc, picked, [start, peak, reverse, end].map((item, i) => ({ ...item, label: labels[i]! })), ticks);
}

function selection(value: unknown, allowed: Set<string>, field: string): Set<string> {
  if (value === undefined) return allowed;
  if (!Array.isArray(value) || !value.length || value.some(id => !allowed.has(id))) throw Error(`${field} 须为有效 ID 列表`);
  return new Set(value);
}

export function createViewHeadPhysicsTool(root: string, directory: string, build: (signal: AbortSignal) => Promise<MaterialBuilt>, browser?: Browser): FunctionTool {
  return {
    ...toolDefinition('view_head_physics'),
    async execute(value, signal, context) {
      const args = toolArgs(value), mode = args.mode;
      if (mode !== 'anchors' && mode !== 'motion') throw Error('mode 须为 anchors 或 motion');
      const preset = args.preset as Preset | undefined;
      const hasPath = args.path !== undefined;
      if (mode === 'motion') {
        if (hasPath && preset !== undefined) throw Error('motion 请二选一传入 preset 或 path');
        if (!hasPath && (!preset || !Object.hasOwn(presets, preset))) throw Error('motion 需要 preset（yaw、pitch 或 roll）或 path');
      }
      if (mode === 'motion' && [args.x, args.y, args.z, args.partIds].some(v => v !== undefined)
        || mode === 'anchors' && (args.preset !== undefined || hasPath || args.frames !== undefined)) {
        throw Error('x/y/z 和 partIds 用于 anchors，preset/path/frames 用于 motion');
      }
      const rawFrames = args.frames ?? 6;
      if (hasPath && (typeof rawFrames !== 'number' || !Number.isInteger(rawFrames) || rawFrames < 2 || rawFrames > 9)) throw Error('frames 须为 2 至 9 的整数');
      const frameCount = hasPath ? (rawFrames as number) : 4;
      const built = await build(signal), { doc } = built;
      const physics = validatePhysics(await readHeadPhysics(directory, true), doc);
      const groups = selection(args.groups, new Set(physics.groups.map(group => group.id)), 'groups');
      const parts = selection(args.partIds, new Set(physics.groups.flatMap(group => group.primitives.map(p => p.partId))), 'partIds');
      const view = doc.view ?? { x: 0, y: 0, width: doc.canvas?.[0] ?? 512, height: doc.canvas?.[1] ?? 512 };
      const crop = args.crop ?? [view.x, view.y, view.width, view.height], scale = args.scale ?? 1;
      if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(Number.isFinite) || crop[2] <= 0 || crop[3] <= 0) throw Error('crop 须为 [x,y,width,height]，宽高须为正');
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale < .25 || scale > 8) throw Error('scale 须为 0.25 至 8');
      const [width, height] = frameSize(crop, scale);
      if (width < 1 || height < 1 || width * height * (mode === 'motion' ? frameCount : 1) > 16_000_000) throw Error('预览尺寸无效，请调整 crop 或 scale');

      const limits = poseLimits(doc);
      const angle = (axis: keyof PhysicsPose) => {
        const v = args[axis] ?? 0;
        const { min, max } = limits[axis];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error(`${axis} 须为 ${min} 至 ${max}`);
        return v;
      };
      const pose = mode === 'anchors' ? { x: angle('x'), y: angle('y'), z: angle('z') } : neutral;
      const config = { ...physics, groups: physics.groups.map(group => ({ ...group,
        primitives: groups.has(group.id) ? group.primitives.filter(p => parts.has(p.partId)) : [],
      })) };
      let png: Buffer, details: Record<string, unknown>;
      if (mode === 'anchors') {
        const guideConfig = { ...config, groups: config.groups.map(group => ({ ...group, enabled: true })) };
        const deform = createPointDeformer(doc, pose.x, pose.y);
        const byId = new Map(doc.parts.map(part => [part.id, part]));
        const guides = createPhysicsEvaluator(doc, guideConfig, {}).anchors(deform, true).map(guide => {
          const roll = (points?: number[]) => points && Array.from(rollEvaluatedPoints(doc, byId.get(guide.partId)!, new Float32Array(points), pose.z));
          return { ...guide, points: roll(guide.points)!, direction: roll(guide.direction), fixed: roll(guide.fixed) };
        });
        [png] = await renderPhysicsFrames(built, crop, scale, pose, anchorOverlay(guides, crop, scale), undefined, signal, browser);
        details = { ...pose, anchors: guides };
      } else {
        const { headHeight, frames, telemetry } = hasPath
          ? pathSamples(doc, config, args.path, frameCount as number, groups, signal)
          : motionSamples(doc, config, preset!, groups, signal);
        const images = await renderPhysicsFrames(built, crop, scale, pose, '', { physics: config, frames }, signal, browser);
        const cols = images.length <= 4 ? 2 : 3, rows = Math.ceil(images.length / cols);
        const cellH = height + 28, gridW = width * cols, gridH = cellH * rows;
        const cellPos = (i: number) => ({ left: (i % cols) * width, top: Math.floor(i / cols) * cellH });
        const titleFor = ({ label, x, y, z }: { label: string; x: number; y: number; z: number }) => hasPath
          ? `${label} · X ${x.toFixed(0)}° Y ${y.toFixed(0)}°${z ? ` Z ${z.toFixed(0)}°` : ''}`
          : `${label} · ${presets[preset!][0].toUpperCase()} ${({ x, y, z })[presets[preset!][0]].toFixed(1)}°`;
        const titles = Buffer.from(`<svg width="${gridW}" height="${gridH}" xmlns="http://www.w3.org/2000/svg"><g fill="white" font-family="sans-serif" font-size="13">${telemetry.map((frame, i) => {
          const { left, top } = cellPos(i);
          return `<text x="${left + 6}" y="${top + 19}">${escapeXml(titleFor(frame))}</text>`;
        }).join('')}</g></svg>`);
        png = await sharp({ create: { width: gridW, height: gridH, channels: 4, background: '#20242b' } }).composite([
          ...images.map((input, i) => {
            const { left, top } = cellPos(i);
            return { input, left, top: top + 28 };
          }),
          { input: titles, left: 0, top: 0 },
        ]).png().toBuffer();
        details = { ...(hasPath ? { path: args.path } : { preset }), fps: physics.fps, headHeight, frames: telemetry,
          maxOutputPercent: telemetry.at(-1)!.groups.map(({ id, maxOutputPercent }) => ({ id, outputs: maxOutputPercent })) };
      }
      signal.throwIfAborted();
      const path = join(context ? join(context.workspace, 'bitmaps') : join(directory, 'observations'), `${randomUUID()}-${mode}.png`);
      await writeAtomic(path, png);
      return { success: true, contentItems: [
        { type: 'inputText', text: JSON.stringify({ mode, savedPath: await toAgentPath(root, path), crop, scale, ...details }) },
        { type: 'inputImage', imageUrl: `data:image/png;base64,${png.toString('base64')}` },
      ] };
    },
  };
}
