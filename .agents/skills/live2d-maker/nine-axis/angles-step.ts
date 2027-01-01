import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseKraCatalog } from '../shared/deformer/materials.ts';
import { safeTaskPath } from '../shared/task-paths.ts';
import { kraTaskPaths } from '../shared/kra-paths.ts';
import { validateSnapshot } from '../shared/deformer/validate.js';
import { loadAuthoringSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { KraLayerSnapshot, ObjectSnapshot, Vec2 } from '../shared/deformer/types.js';
import { headAngleModelStep } from '../shared/nine-axis.ts';
import { hasFile } from '../shared/step-section.ts';
import { readRig, type RigToolContext } from '../shared/tools/rig-context.ts';
import { angleScale } from './angles.ts';
import { readOptionalJson } from './internal.ts';

export const angleModelStep = headAngleModelStep;
const xId = POSE_AXES.head.X.id, yId = POSE_AXES.head.Y.id;
export const headParameters = [xId, yId];

export function checkHeadParameters(snapshot: ObjectSnapshot) {
  const specs = snapshot.parameters.parameters;
  if (!headParameters.every(id => specs.some(spec => spec.id === id))) {
    throw Error('缺少头部 X/Y 参数（ParamAngleX / ParamAngleY）');
  }
}

// Validate a saved model without launching Krita or materializing textures.
export async function angleCatalog(task: string) {
  const artwork = await safeTaskPath(task, kraTaskPaths.characterAssembled);
  const { canvas, layers } = parseKraCatalog(await readFile(artwork));
  return { canvas, layers, artwork };
}

export async function readAngleSnapshot(task: string) {
  const { canvas, layers } = await angleCatalog(task);
  const snapshot = await loadAuthoringSnapshot(task, '.', layers, { canvas });
  checkHeadParameters(snapshot);
  return snapshot;
}

export function initialAngleSnapshot(canvas: Vec2, layers: KraLayerSnapshot[], axis = canvas[0] / 2): ObjectSnapshot {
  const scale = angleScale();
  const parameters = [scale.x, scale.y].map(([min, max], i) =>
    ({ id: headParameters[i], kind: 'ordinary' as const, min, max, default: 0 }));
  return validateSnapshot({
    canvas, layers, deformers: { version: 3, kind: 'deformer-tree', axis, deformers: [], parents: {}, layerOverrides: {} },
    parameters: { version: 2, kind: 'parameters', parameters, objects: {} },
    forms: new Map(),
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
    await saveStepSnapshot(taskRoot, stepDir, recovered);
    return recovered;
  }
  if (tree) throw Error(angleModelStep + ' is missing parameters.json. Restore the model snapshot or retry this step.');
  const [{ canvas, layers }, crop] = await Promise.all([readRig(context), readOptionalJson(cropFile)]);
  const snapshot = initialAngleSnapshot(canvas, layers, crop?.axis);
  await saveStepSnapshot(taskRoot, stepDir, snapshot);
  return snapshot;
}
