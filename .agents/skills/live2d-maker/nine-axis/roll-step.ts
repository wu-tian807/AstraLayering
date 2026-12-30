import { HEAD_Z_PARAMETER_LIMIT as limit } from '../shared/deformer/parameter-defaults.ts';
import { appendParameters, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { createFormGroup, validateSnapshot } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { Bbox, KeyformGrid, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { layerSemanticSegments } from '../shared/layer-names.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { headModels, headRollStep } from '../shared/nine-axis.ts';
import { headAngleDrivenTargets, isNeckSegments, layerPaths } from '../shared/tools/rig-context.ts';

const HEAD_SEGMENTS = new Set(['face', 'head', 'hair', 'head_accessories']);
const FACE_SEGMENTS = new Set(['face', 'head']);
const FACE_BASE_SEGMENTS = new Set(['face_base', 'head_base', 'face']);
const HEAD_XY_PARAMS = new Set<string>([POSE_AXES.head.X.id, POSE_AXES.head.Y.id]);

function unionBox(layers: readonly KraLayerSnapshot[]): Bbox | undefined {
  const boxes = layers.map(layer => layer.bbox).filter((bbox): bbox is Bbox => !!bbox);
  if (!boxes.length) return undefined;
  return [
    Math.min(...boxes.map(b => b[0])),
    Math.min(...boxes.map(b => b[1])),
    Math.max(...boxes.map(b => b[2])),
    Math.max(...boxes.map(b => b[3])),
  ];
}

export function withHeadRoll(base: StepSnapshot): StepSnapshot {
  const id = 'HeadRoll', source = 'head-z', parameterId = POSE_AXES.head.Z.id;
  const { deformers: tree, parameters } = base;
  if (parameters.version === 1 ? parameters.bindings.some(b => b.id === 'headZ') :
      parameters.objects[id]?.grid?.axes.some(a => a.parameterId === parameterId)) return base;
  const paths = layerPaths(base);
  const paint = base.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.bbox);
  const segmentsByUuid = new Map(paint.map(layer => [layer.uuid, layerSemanticSegments(paths.get(layer.uuid)!, { characterOnly: true })]));
  const neckLayers = paint.filter(layer => isNeckSegments(segmentsByUuid.get(layer.uuid)!));

  const parents = { ...tree.parents };
  const driven = headAngleDrivenTargets(base, HEAD_XY_PARAMS);
  const roots = new Set(driven.roots);
  const headLayers: KraLayerSnapshot[] = [];

  // Follow both semantic head layers and any deformer chains already driven by
  // ParamAngleX/ParamAngleY (supporting non-standard or non-human layer names).
  // Free-standing neck and body deformers stay in their original space.
  for (const layer of paint) {
    if (driven.neckUuids.has(layer.uuid)) continue;
    const segments = segmentsByUuid.get(layer.uuid)!;
    const root = driven.rootOf(parents[layer.uuid]);
    const isSemanticHead = segments.some(seg => HEAD_SEGMENTS.has(seg));
    if (!isSemanticHead && !driven.layerUuids.has(layer.uuid)) continue;
    headLayers.push(layer);
    if (!root) parents[layer.uuid] = id;
    else if (!driven.neckRoots.has(root)) roots.add(root);
  }
  if (!roots.size && !Object.values(parents).includes(id)) throw Error('头部 Z 轴缺少可旋转的头部图层');

  let pivot: [number, number];
  const neckBaseLayers = neckLayers.filter(layer => segmentsByUuid.get(layer.uuid)!.at(-1) === 'neck_base');
  const neckBox = unionBox(neckBaseLayers) ?? unionBox(neckLayers);
  if (neckBox) {
    pivot = [(neckBox[0] + neckBox[2]) / 2, neckBox[1]];
  } else {
    // Neckless characters (e.g. chibi, plushie, penguin, slime): pivot at the
    // natural bottom-center of face_base (or face / head union bbox).
    const faceBaseLayers = headLayers.filter(layer => FACE_BASE_SEGMENTS.has(segmentsByUuid.get(layer.uuid)!.at(-1) ?? ''));
    const faceLayers = headLayers.filter(layer => segmentsByUuid.get(layer.uuid)!.some(seg => FACE_SEGMENTS.has(seg)));
    const fallbackBox = unionBox(faceBaseLayers) ?? unionBox(faceLayers) ?? unionBox(headLayers);
    if (!fallbackBox) throw Error('头部 Z 轴缺少可旋转的头部图层');
    const [left, , right, bottom] = fallbackBox;
    const axis = typeof tree.axis === 'number' && Number.isFinite(tree.axis) && tree.axis >= left && tree.axis <= right
      ? tree.axis : (left + right) / 2;
    pivot = [axis, bottom];
  }

  const deformers = tree.deformers.map(node => roots.has(node.id) ? { ...node, parent: id } : node);
  deformers.unshift({ id, kind: 'rotation', parent: null, pivot });
  const forms = new Map(base.forms);
  forms.set(source, createFormGroup(source, {
    negative: { [id]: { rotation: { angle: -HEAD_ROLL_LIMIT } } },
    positive: { [id]: { rotation: { angle: HEAD_ROLL_LIMIT } } },
  }));
  const grid: KeyformGrid = { source,
    axes: [{ parameterId, keys: [-limit, 0, limit], interpolation: 'linear', outOfRange: 'clamp' }],
    keyforms: { '0': 'negative', '1': 'rest', '2': 'positive' } };
  const doc = appendParameters(parameters, [{ id: parameterId, min: -limit, max: limit, default: 0 }]);
  return validateSnapshot({
    ...base, forms, deformers: { ...tree, deformers, parents },
    parameters: doc.version === 2
      ? { ...doc, objects: { ...doc.objects, [id]: { grid } } }
      : { ...doc, bindings: [...doc.bindings, { id: 'headZ', mode: 'primary', ...grid }] },
  });
}

export async function writeHeadRoll(task: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headRollStep);
  const materials = await loadRigMaterials(task, '.', options);
  const { base, seed } = await openSnapshotStage(task, stage, materials, undefined, withHeadRoll);
  return seed(base);
}
