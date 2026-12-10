import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { createFormGroup, equalJson, resolveGroup, rigGeometry, validateSnapshot } from '../shared/deformer/mutate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { BindingAxis, Color, FormGroupDocument, KraLayerSnapshot, NodePoseForm, ParameterBinding, RotationDeformerDef, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { buildRestLattice, checkGridSafety, resampleGrid, resolveRenderDensity } from '../shared/deformer/uv-grid.js';
import { CheckFailure } from '../shared/harness/checked-turn.ts';
import { hasFile } from '../shared/step-section.ts';
import { latticeTarget, pairs } from '../shared/tools/rig-form-state.ts';
import { readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { angleRoundLabel, type AngleRound } from './angle-progress.ts';
import { angleScale } from './angles.ts';
import { readOptionalJson } from './internal.ts';

export const angleModelStep = 'step03_angles/model';
export const headAngleSource = 'head-xy';
const xId = 'ParamAngleX', yId = 'ParamAngleY';
const bindingId = 'headXY';
const named = {
  '0,0': 'left-down', '1,0': 'down', '2,0': 'right-down',
  '0,1': 'left', '1,1': 'rest', '2,1': 'right',
  '0,2': 'left-up', '1,2': 'up', '2,2': 'right-up',
};
const axes = (scale = angleScale()): BindingAxis[] => [scale.x, scale.y].map(([min, max], i) =>
  ({ parameterId: i === 0 ? xId : yId, keys: [min, 0, max], interpolation: 'linear', outOfRange: 'clamp' }));

export function headBinding(snapshot: StepSnapshot): ParameterBinding {
  const [binding] = snapshot.parameters.bindings;
  if (snapshot.parameters.bindings.length !== 1 || binding.id !== bindingId || binding.source !== headAngleSource ||
      binding.mode !== 'primary' || binding.axes.length !== 2 ||
      binding.axes[0].parameterId !== xId || binding.axes[1].parameterId !== yId) {
    throw Error('POLICY: Step 03 requires one 2D primary headXY binding');
  }
  return binding;
}

export function initialAngleSnapshot(canvas: Vec2, layers: KraLayerSnapshot[], axis = canvas[0] / 2): StepSnapshot {
  const dimensions = axes();
  return validateSnapshot({
    canvas, layers, deformers: { version: 3, kind: 'deformer-tree', axis, deformers: [], parents: {}, layerOverrides: {} },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: dimensions.map(({ parameterId: id, keys: [min, , max] }) => ({ id, min, max, default: 0 })),
      bindings: [{ id: bindingId, source: headAngleSource, mode: 'primary', axes: dimensions, keyforms: { ...named } }],
    },
    forms: new Map([[headAngleSource, createFormGroup(headAngleSource,
      Object.fromEntries(Object.values(named).filter(name => name !== 'rest').map(name => [name, {}])))]]),
  });
}

export async function seedAngleModel(context: RigToolContext, cropFile: string) {
  const { taskRoot, stepDir } = context;
  const [tree, parameters] = await Promise.all(['deformers.json', 'parameters.json'].map(file => hasFile(join(stepDir, file))));
  if (parameters) {
    // The shared writer publishes the tree last. Its absence with an otherwise valid
    // initial snapshot is recoverable without touching any authored poses.
    const rig = await readRig(context);
    if (tree) return rig.snapshot;
    const crop = await readOptionalJson(cropFile);
    const seeded = initialAngleSnapshot(rig.canvas, rig.layers, crop?.axis);
    const recovered = { ...rig.snapshot, deformers: seeded.deformers };
    await saveStepSnapshot(taskRoot, stepDir, recovered, context);
    return recovered;
  }
  if (tree) throw Error('Step 03 is missing parameters.json. Restore the Cubism snapshot or retry the model branch.');
  const [{ canvas, layers }, crop] = await Promise.all([readRig(context), readOptionalJson(cropFile)]);
  const snapshot = initialAngleSnapshot(canvas, layers, crop?.axis);
  await saveStepSnapshot(taskRoot, stepDir, snapshot, context);
  return snapshot;
}

const belongs = (round: AngleRound, x: number, y: number) => round === 'left' ? y === 0 && x !== 0
  : x === 0 && (round === 'up' ? y > 0 : y < 0);

function axisSlots(snapshot: StepSnapshot, round: AngleRound) {
  const { axes: [x, y], keyforms } = headBinding(snapshot);
  return y.keys.flatMap((pitch, j) => x.keys.flatMap((side, i) =>
    belongs(round, side, pitch) ? [{ side, pitch, pose: keyforms[`${i},${j}`] }] : []));
}

export function verifyAngleProtection(snapshot: StepSnapshot, round: AngleRound, accepted: AcceptedAngles) {
  const binding = headBinding(snapshot), expected = axes();
  if (!equalJson(snapshot.parameters.parameters, expected.map(({ parameterId: id, keys: [min, , max] }) => ({ id, min, max, default: 0 })))) {
    throw Error('POLICY: Step 03 parameter definitions are fixed');
  }
  for (const [i, axis] of binding.axes.entries()) {
    const fixed = expected[i];
    if (axis.interpolation !== fixed.interpolation || axis.outOfRange !== fixed.outOfRange ||
        axis.keys[0] !== fixed.keys[0] || axis.keys.at(-1) !== fixed.keys[2] || !axis.keys.includes(0)) {
      throw Error('POLICY: Step 03 axis endpoints, zero and interpolation are fixed');
    }
  }
  const [x, y] = binding.axes.map(axis => axis.keys);
  const fixed = Object.entries(named);
  if (fixed.some(([slot, pose]) => {
    const [i, j] = slot.split(',').map(Number);
    return binding.keyforms[`${x.indexOf(expected[0].keys[i])},${y.indexOf(expected[1].keys[j])}`] !== pose;
  }) || new Set(Object.values(binding.keyforms)).size !== x.length * y.length) {
    throw Error('POLICY: Step 03 requires distinct poses and its named axis endpoints');
  }
  const group = resolveGroup(snapshot.forms, headAngleSource);
  for (const [prior, poses] of Object.entries(accepted)) {
    if (!equalJson(poses, captureAxis(snapshot, prior as AngleRound))) throw Error(`POLICY: ${angleRoundLabel(prior as AngleRound)}已验收的姿势被修改`);
  }
  if (snapshot.forms.size !== 1 || snapshot.physics || snapshot.vtube ||
      Object.keys(group.poses).some(name => name === 'rest' || !Object.values(binding.keyforms).includes(name))) {
    throw Error('POLICY: Step 03 authors only poses within headXY');
  }
  const future: AngleRound[] = round === 'left' ? ['up', 'down'] : round === 'up' ? ['down'] : [];
  for (const later of future) {
    const slots = axisSlots(snapshot, later);
    if (slots.length !== 1 || slots.some(({ pose }) => Object.keys(group.poses[pose] ?? {}).length)) {
      throw Error(`POLICY: ${angleRoundLabel(later)}尚未开始`);
    }
  }
}

type AcceptedAngles = Partial<Record<AngleRound, ReturnType<typeof captureAxis>>>;

function captureAxis(snapshot: StepSnapshot, round: AngleRound) {
  const { poses } = resolveGroup(snapshot.forms, headAngleSource);
  return axisSlots(snapshot, round).map(slot => ({ ...slot, forms: poses[slot.pose] ?? {} }));
}

const protectionPath = (context: RigToolContext, round: AngleRound) => join(context.stepDir, 'checks', `protected-${round}.json`);

export async function readAcceptedAngles(context: RigToolContext, round: AngleRound): Promise<AcceptedAngles> {
  if (round === 'left') return {};
  const accepted = await readOptionalJson(protectionPath(context, round));
  if (!accepted?.left || (round === 'down' && !accepted.up)) throw Error('缺少前轮验收记录，请恢复记录或重试模型分支。');
  return accepted;
}

export async function protectNextAngleRound(context: RigToolContext, snapshot: StepSnapshot, next: 'up' | 'down') {
  const accepted = { left: captureAxis(snapshot, 'left'), ...(next === 'down' && { up: captureAxis(snapshot, 'up') }) };
  await writeAtomic(protectionPath(context, next), JSON.stringify(accepted) + '\n');
}

function changesGeometry(snapshot: StepSnapshot, id: string, form: NodePoseForm) {
  const epsilon = 1e-4;
  if (form.points) {
    const { bbox } = latticeTarget(snapshot, id);
    const rest = buildRestLattice(bbox, form.cols!, form.rows!);
    return form.points.flat().some((value, i) => Math.abs(value - rest[i]) > epsilon);
  }
  if (!form.rotation) return false;
  const def = snapshot.deformers.deformers.find(node => node.id === id) as RotationDeformerDef;
  const { rotation } = form;
  const offset = rotation.origin?.map((value, i) => value - def.pivot[i]) ?? rotation.translate ?? [];
  return [...offset, rotation.angle ?? 0, (rotation.scale ?? 1) - 1].some(value => Math.abs(value) > epsilon)
    || rotation.reflectX || rotation.reflectY;
}

function angleGeometryCheck(snapshot: StepSnapshot) {
  const evaluator = createRigEvaluator(snapshot), { poses } = resolveGroup(snapshot.forms, headAngleSource);
  const forms = new Map<string, NodePoseForm[]>();
  for (const pose of Object.values(poses)) for (const [id, form] of Object.entries(pose)) {
    if (!form.points) continue;
    const list = forms.get(id) ?? [];
    list.push(form);
    forms.set(id, list);
  }
  const grid = (id: string) => {
    const { bbox, quad } = latticeTarget(snapshot, id);
    const { cols, rows } = resolveRenderDensity(forms.get(id) ?? []);
    return { id, cols, rows, quad, rest: buildRestLattice(bbox, cols, rows) };
  };
  const warps = snapshot.deformers.deformers.filter(node => node.kind === 'warp').map(({ id }) => grid(id));
  const paint = new Map(snapshot.layers.flatMap(({ uuid, nodeType, bbox }) =>
    nodeType === 'paintlayer' && bbox && bbox[2] > bbox[0] && bbox[3] > bbox[1] ? [[uuid, grid(uuid)] as const] : []));
  return (x: number, y: number) => {
    const params = { [xId]: x, [yId]: y }, geometry = rigGeometry(snapshot, params);
    const check = ({ id, cols, rows, quad, rest }: ReturnType<typeof grid>, points: Float32Array | Vec2[]) => {
      // Composed motion can shrink more than any individual Warp.
      if (!checkGridSafety(rest, points, cols, rows, 1e-5, quad)) {
        throw Error(`Inverted, folded or degenerate lattice for ${id} at X=${x}, Y=${y}`);
      }
    };
    for (const warp of warps) check(warp, pairs(warp.rest).map(point => geometry.point(warp.id, point)));
    for (const drawable of evaluator.evaluate(params, { includeHiddenGeometry: true, readonlyBuffers: true }).drawables) {
      check(paint.get(drawable.id)!, drawable.positions);
    }
  };
}

export async function verifyAngleRound(context: RigToolContext, round: AngleRound, accepted: AcceptedAngles) {
  const { canvas, layers } = await readRig(context);
  const snapshot = validateSnapshot(await loadStepSnapshot(context.taskRoot, context.stepDir, layers, { canvas, includeLocalForms: true }));
  const { poses } = resolveGroup(snapshot.forms, headAngleSource);
  verifyAngleProtection(snapshot, round, accepted);
  const targets = round === 'left' ? ['left', 'right'] : [round];
  for (const target of targets) {
    if (!Object.entries(poses[target] ?? {}).some(([id, form]) => changesGeometry(snapshot, id, form))) {
      throw new CheckFailure('invalid-output', `姿势 ${target} 缺少有效形变`, { detail: `姿势 ${target} 缺少有效形变` });
    }
  }
  const { axes: [x, y] } = headBinding(snapshot);
  const keys = round === 'left' ? x.keys : y.keys.filter(value => round === 'up' ? value >= 0 : value <= 0);
  const min = keys[0], max = keys.at(-1)!;
  // Check authored intermediate keys and the middle of every interpolation span.
  const samples = new Set([...keys, min / 2, max / 2, ...keys.slice(1).map((value, i) => (value + keys[i]) / 2)]);
  const check = angleGeometryCheck(snapshot);
  for (const value of samples) check(round === 'left' ? value : 0, round === 'left' ? 0 : value);
  const notes = await readFile(join(context.stepDir, 'notes.md'), 'utf8');
  if (!notes.trim()) throw Error('notes.md 缺少制作记录');
  return snapshot;
}

function addLattices(snapshot: StepSnapshot, id: string, side: NodePoseForm, pitch: NodePoseForm): NodePoseForm {
  const { cols, rows } = resolveRenderDensity([side, pitch], 1, 1);
  const { bbox, quad } = latticeTarget(snapshot, id);
  const rest = buildRestLattice(bbox, cols, rows);
  const delta = (form: NodePoseForm) => (form.points
    ? resampleGrid(form.points, form.cols!, form.rows!, cols, rows, quad)
    : rest).map((value, index) => value - rest[index]);
  const a = delta(side), b = delta(pitch);
  const energy = (points: Float32Array) => points.reduce((sum, value) => sum + value * value, 0);
  const [larger, smaller] = energy(a) >= energy(b) ? [a, b] : [b, a];
  const blend = (strength: number) => rest.map((value, i) => value + larger[i] + smaller[i] * strength);
  const safe = (points: Float32Array) => checkGridSafety(rest, points, cols, rows, undefined, quad);
  let points = blend(1);
  if (!safe(points)) {
    points = blend(0);
    // Keep a safe lower bound even if the resampling of an axis introduced a fold.
    if (!safe(points)) points = rest.map((value, i) => value + smaller[i]);
    if (!safe(points)) points = rest.slice();
    const base = points;
    let low = 0, high = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      const candidate = base.map((value, j) => value + (larger[j] + smaller[j] + rest[j] - value) * mid);
      if (safe(candidate)) { low = mid; points = candidate; }
      else high = mid;
    }
  }
  return { cols, rows, points: Array.from(points) };
}

const clamp = (value: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));
const add = (a: number | undefined, b: number | undefined, rest: number) => (a ?? rest) + (b ?? rest) - rest;

function cornerForm(snapshot: StepSnapshot, id: string, side: NodePoseForm = {}, pitch: NodePoseForm = {}): NodePoseForm {
  const result = side.points || pitch.points ? addLattices(snapshot, id, side, pitch) : {};
  const a = side.rotation, b = pitch.rotation;
  if (a || b) {
    const { pivot } = snapshot.deformers.deformers.find(node => node.id === id) as RotationDeformerDef;
    const translation = pivot.map((value, i) => (a?.origin?.[i] ?? (value + (a?.translate?.[i] ?? 0))) +
      (b?.origin?.[i] ?? (value + (b?.translate?.[i] ?? 0))) - 2 * value) as Vec2;
    result.rotation = {
      ...(a?.origin || b?.origin ? { origin: [pivot[0] + translation[0], pivot[1] + translation[1]] } : { translate: translation }),
      angle: clamp(add(a?.angle, b?.angle, 0), -3600, 3600), scale: clamp(add(a?.scale, b?.scale, 1), 1e-4, 100),
      reflectX: Boolean(a?.reflectX) !== Boolean(b?.reflectX), reflectY: Boolean(a?.reflectY) !== Boolean(b?.reflectY),
    };
  }
  const layer = snapshot.layers.find(layer => layer.uuid === id);
  if (side.opacity !== undefined || pitch.opacity !== undefined) result.opacity = clamp(add(side.opacity, pitch.opacity, layer?.effectiveOpacity ?? 1));
  if (side.drawOrder !== undefined || pitch.drawOrder !== undefined) result.drawOrder = add(side.drawOrder, pitch.drawOrder, (layer?.order ?? 0) * 100);
  if (side.visible !== undefined || pitch.visible !== undefined) result.visible = side.visible !== false && pitch.visible !== false;
  for (const channel of ['multiplyColor', 'screenColor'] as const) {
    if (side[channel] || pitch[channel]) result[channel] = [0, 1, 2].map(i =>
      clamp(add(side[channel]?.[i], pitch[channel]?.[i], channel === 'multiplyColor' ? 1 : 0))) as Color;
  }
  if (side.glueIntensity !== undefined || pitch.glueIntensity !== undefined) {
    const rest = snapshot.deformers.glues?.find(glue => glue.id === id)?.intensity ?? 1;
    result.glueIntensity = clamp(add(side.glueIntensity, pitch.glueIntensity, rest));
  }
  return result;
}

export function synthesizeHeadCorners(snapshot: StepSnapshot): StepSnapshot {
  const { axes: [x, y], keyforms } = headBinding(snapshot);
  const group = resolveGroup(snapshot.forms, headAngleSource);
  const poses: FormGroupDocument['poses'] = { ...group.poses };
  const x0 = x.keys.indexOf(0), y0 = y.keys.indexOf(0);
  for (const [j, pitch] of y.keys.entries()) for (const [i, side] of x.keys.entries()) {
    if (!side || !pitch) continue;
    const sideForms = group.poses[keyforms[`${i},${y0}`]] ?? {};
    const pitchForms = group.poses[keyforms[`${x0},${j}`]] ?? {};
    const ids = new Set([...Object.keys(sideForms), ...Object.keys(pitchForms)]);
    poses[keyforms[`${i},${j}`]] = Object.fromEntries([...ids].map(id => [id, cornerForm(snapshot, id, sideForms[id], pitchForms[id])]));
  }
  const forms = new Map(snapshot.forms).set(headAngleSource, { ...group, poses });
  const checked = validateSnapshot({ ...snapshot, forms });
  const check = angleGeometryCheck(checked);
  for (const side of x.keys) for (const pitch of y.keys) if (side && pitch) check(side, pitch);
  return checked;
}
