import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { angleArtwork } from './angle-artwork.ts';
import { createRigEvaluator } from '../shared/deformer/evaluate.js';
import { createFormGroup, resolveGroup, rigGeometry, validateSnapshot } from '../shared/deformer/mutate.js';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { NodePoseForm, KraLayerSnapshot, StepSnapshot, Vec2 } from '../shared/deformer/types.js';
import { buildRestLattice, checkGridSafety, resolveRenderDensity } from '../shared/deformer/uv-grid.js';
import { headAngleModelStep, headAngleSource } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { latticeTarget, pairs } from '../shared/tools/rig-form-state.ts';
import { readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { type AxisRound } from './angle-progress.ts';
import { angleScale } from './angles.ts';
import { readOptionalJson } from './internal.ts';

export const angleModelStep = headAngleModelStep;
export { headAngleSource };
const xId = POSE_AXES.head.X.id, yId = POSE_AXES.head.Y.id;
export const headParameters = [xId, yId];

export function checkHeadParameters(snapshot: StepSnapshot) {
  const specs = snapshot.parameters.parameters;
  if (specs.length !== headParameters.length || !headParameters.every(id => specs.some(spec => spec.id === id)) ||
      snapshot.parameters.bindings.some(b => b.source !== headAngleSource) || snapshot.vtube ||
      [...snapshot.forms.keys()].some(source => source !== headAngleSource)) {
    throw Error('POLICY: Step03 只负责头部 X/Y 参数和 head-xy 姿势组');
  }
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
  checkHeadParameters(snapshot);
  return snapshot;
}

export function initialAngleSnapshot(canvas: Vec2, layers: KraLayerSnapshot[], axis = canvas[0] / 2): StepSnapshot {
  const scale = angleScale();
  const parameters = [scale.x, scale.y].map(([min, max], i) => ({ id: headParameters[i], min, max, default: 0 }));
  return validateSnapshot({
    canvas, layers, deformers: { version: 3, kind: 'deformer-tree', axis, deformers: [], parents: {}, layerOverrides: {} },
    parameters: { version: 1, kind: 'parameters', parameters, bindings: [] },
    forms: new Map([[headAngleSource, createFormGroup(headAngleSource)]]),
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

export async function verifyAngleRound(context: RigToolContext, round: AxisRound | 'xy') {
  const snapshot = await readAngleDelivery(context);
  checkHeadParameters(snapshot);
  const { poses } = resolveGroup(snapshot.forms, headAngleSource);
  const spec = (id: string) => snapshot.parameters.parameters.find(p => p.id === id)!;
  const x = spec(xId), y = spec(yId);
  const check = angleGeometryCheck(snapshot);
  for (const id of round === 'xy' ? headParameters : [round === 'left' ? xId : yId]) {
    const tracks = snapshot.parameters.bindings.filter(b => b.axes.some(a => a.parameterId === id));
    if (!tracks.some(b => Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).length))) {
      throw Error(id + ' 缺少已绑定的关键形');
    }
    const keys = new Set(tracks.flatMap(b => b.axes.filter(a => a.parameterId === id).flatMap(a => a.keys)));
    const values = [...keys.add(spec(id).default)].sort((a,b) => a-b);
    for (const value of [...values, ...values.slice(1).map((v,i) => (values[i] + v) / 2)]) {
      check(id === xId ? value : x.default, id === yId ? value : y.default);
    }
  }
  if (!(await readFile(join(context.stepDir, 'notes.md'), 'utf8')).trim()) throw Error('notes.md 缺少制作记录');
}
