import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { angleArtwork } from './angle-artwork.ts';
import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { createFormGroup, equalJson, resolveGroup, rigGeometry, validateSnapshot } from '../shared/deformer/mutate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { BindingAxis, KraLayerSnapshot, NodePoseForm, ParameterBinding, RotationDeformerDef, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { buildRestLattice, checkGridSafety, resolveRenderDensity } from '../shared/deformer/uv-grid.js';
import { CheckFailure } from '../shared/harness/checked-turn.ts';
import { headAngleModelStep, headAngleSource } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { latticeTarget, pairs } from '../shared/tools/rig-form-state.ts';
import { readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { angleRoundLabel, type AxisRound } from './angle-progress.ts';
import { angleScale } from './angles.ts';
import { readOptionalJson } from './internal.ts';

export const angleModelStep = headAngleModelStep;
export { headAngleSource };
const xId = POSE_AXES.head.X.id, yId = POSE_AXES.head.Y.id;
const bindingId = 'headXY';
export const headPoseNames = {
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

// Validate a saved model without launching Krita or materializing textures.
export async function angleCatalog(task: string) {
  const artwork = await safeTaskPath(task, await angleArtwork(task));
  const { canvas, layers } = parseKraCatalog(await readFile(artwork));
  return { canvas, layers, artwork };
}

export async function readAngleSnapshot(task: string) {
  const { canvas, layers } = await angleCatalog(task);
  const snapshot = await loadStepSnapshot(task, join(task, 'nine-axis', angleModelStep), layers, { canvas });
  headBinding(snapshot);
  return snapshot;
}

export function initialAngleSnapshot(canvas: Vec2, layers: KraLayerSnapshot[], axis = canvas[0] / 2): StepSnapshot {
  const dimensions = axes();
  return validateSnapshot({
    canvas, layers, deformers: { version: 3, kind: 'deformer-tree', axis, deformers: [], parents: {}, layerOverrides: {} },
    parameters: {
      version: 1, kind: 'parameters',
      parameters: dimensions.map(({ parameterId: id, keys: [min, , max] }) => ({ id, min, max, default: 0 })),
      bindings: [{ id: bindingId, source: headAngleSource, mode: 'primary', axes: dimensions, keyforms: { ...headPoseNames } }],
    },
    forms: new Map([[headAngleSource, createFormGroup(headAngleSource,
      Object.fromEntries(Object.values(headPoseNames).filter(name => name !== 'rest').map(name => [name, {}])))]]),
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

const belongs = (round: AxisRound, x: number, y: number) => round === 'left' ? y === 0 && x !== 0
  : x === 0 && (round === 'up' ? y > 0 : y < 0);

function axisSlots(snapshot: StepSnapshot, round: AxisRound) {
  const { axes: [x, y], keyforms } = headBinding(snapshot);
  return y.keys.flatMap((pitch, j) => x.keys.flatMap((side, i) =>
    belongs(round, side, pitch) ? [{ side, pitch, pose: keyforms[`${i},${j}`] }] : []));
}

function verifyHeadTable(snapshot: StepSnapshot) {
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
  const fixed = Object.entries(headPoseNames);
  if (fixed.some(([slot, pose]) => {
    const [i, j] = slot.split(',').map(Number);
    return binding.keyforms[`${x.indexOf(expected[0].keys[i])},${y.indexOf(expected[1].keys[j])}`] !== pose;
  }) || new Set(Object.values(binding.keyforms)).size !== x.length * y.length) {
    throw Error('POLICY: Step 03 requires distinct poses and its named axis endpoints');
  }
  const group = resolveGroup(snapshot.forms, headAngleSource);
  if (snapshot.forms.size !== 1 || snapshot.physics || snapshot.vtube ||
      Object.keys(group.poses).some(name => name === 'rest' || !Object.values(binding.keyforms).includes(name))) {
    throw Error('POLICY: Step 03 authors only poses within headXY');
  }
  return { binding, poses: group.poses };
}

export function verifyAngleProtection(snapshot: StepSnapshot, round: AxisRound, accepted: AcceptedAngles) {
  const { poses } = verifyHeadTable(snapshot);
  for (const [prior, forms] of Object.entries(accepted)) {
    if (!equalJson(forms, captureAxis(snapshot, prior as AxisRound))) throw Error(`POLICY: ${angleRoundLabel(prior as AxisRound)}已验收的姿势被修改`);
  }
  const future: AxisRound[] = round === 'left' ? ['up', 'down'] : round === 'up' ? ['down'] : [];
  for (const later of future) {
    const slots = axisSlots(snapshot, later);
    if (slots.length !== 1 || slots.some(({ pose }) => Object.keys(poses[pose] ?? {}).length)) {
      throw Error(`POLICY: ${angleRoundLabel(later)}尚未开始`);
    }
  }
}

type AcceptedAngles = Partial<Record<AxisRound, ReturnType<typeof captureAxis>>>;

function captureAxis(snapshot: StepSnapshot, round: AxisRound) {
  const { poses } = resolveGroup(snapshot.forms, headAngleSource);
  return axisSlots(snapshot, round).map(slot => ({ ...slot, forms: poses[slot.pose] ?? {} }));
}

const protectionPath = (context: RigToolContext, round: AxisRound) => join(context.stepDir, 'checks', `protected-${round}.json`);

export async function readAcceptedAngles(context: RigToolContext, round: AxisRound): Promise<AcceptedAngles> {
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

async function readAngleDelivery(context: RigToolContext) {
  const { canvas, layers } = await readRig(context);
  return validateSnapshot(await loadStepSnapshot(context.taskRoot, context.stepDir, layers, { canvas, includeLocalForms: true }));
}

export async function verifyAngleRound(context: RigToolContext, round: AxisRound, accepted: AcceptedAngles) {
  const snapshot = await readAngleDelivery(context);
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

export async function verifyAngleTable(context: RigToolContext) {
  const snapshot = await readAngleDelivery(context);
  const { binding: { axes: [x, y], keyforms }, poses } = verifyHeadTable(snapshot);
  const missing: string[] = [];
  for (const [j, pitch] of y.keys.entries()) {
    for (const [i, side] of x.keys.entries()) {
      if (side === 0 && pitch === 0) continue;
      const pose = keyforms[`${i},${j}`];
      if (!Object.values(poses[pose] ?? {}).some(form => form.points || form.rotation)) {
        missing.push(`${pose} (X=${side}, Y=${pitch})`);
      }
    }
  }
  if (missing.length) throw Error(`headXY 以下关键形缺少形变绑定：${missing.join('、')}`);
}
