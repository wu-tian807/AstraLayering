import { HEAD_Z_PARAMETER_LIMIT as limit } from '../shared/deformer/parameter-defaults.ts';
import { POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { createFormGroup, validateSnapshot } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { Bbox, KraLayerSnapshot, StepSnapshot } from '../shared/deformer/types.js';
import { layerSemanticSegments } from '../shared/layer-names.ts';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { headModels, headRollStep } from '../shared/nine-axis.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';

const HEAD_SEGMENTS = new Set(['face', 'head', 'hair', 'head_accessories', '头部', '脸', '脸部', '头发', '头饰']);
const FACE_SEGMENTS = new Set(['face', 'head', '头部', '脸', '脸部']);
const FACE_BASE_SEGMENTS = new Set(['face_base', 'head_base', 'face', '脸底']);
const NECK_SEGMENTS = new Set(['neck', '脖子', '颈', '颈部']);
const HEAD_XY_PARAMS = new Set<string>([POSE_AXES.head.X.id, POSE_AXES.head.Y.id]);

function isUpperNeck(segments: readonly string[]): boolean {
  const last = segments.at(-1);
  if (!last) return false;
  if (last === 'neck_upper' || last === 'upper_neck') return true;
  return last === 'upper' && segments.length >= 2 && NECK_SEGMENTS.has(segments[segments.length - 2]);
}

function isNeck(segments: readonly string[]): boolean {
  if (isUpperNeck(segments)) return true;
  if (segments.some(seg => NECK_SEGMENTS.has(seg))) return true;
  const last = segments.at(-1) ?? '';
  return last.startsWith('neck_') || last.endsWith('_neck');
}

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

function headXYDrivenTargets(base: StepSnapshot): Set<string> {
  const targets = new Set<string>();
  const sources = new Set(
    base.parameters.bindings
      .filter(b => b.axes.some(a => HEAD_XY_PARAMS.has(a.parameterId)))
      .map(b => b.source),
  );
  for (const source of sources) {
    const group = base.forms.get(source);
    if (!group) continue;
    for (const pose of Object.values(group.poses)) {
      for (const targetId of Object.keys(pose)) targets.add(targetId);
    }
  }
  return targets;
}

export function withHeadRoll(base: StepSnapshot): StepSnapshot {
  if (base.parameters.bindings.some(b => b.id === 'headZ')) return base;
  const paths = layerPaths(base);
  const paint = base.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.bbox);
  const segmentsByUuid = new Map(paint.map(layer => [layer.uuid, layerSemanticSegments(paths.get(layer.uuid)!, { characterOnly: true })]));
  const upperLayers = paint.filter(layer => isUpperNeck(segmentsByUuid.get(layer.uuid)!));
  const neckLayers = paint.filter(layer => isNeck(segmentsByUuid.get(layer.uuid)!));
  const neckUuids = new Set(neckLayers.map(layer => layer.uuid));

  const id = 'HeadRoll', source = 'head-z', parameterId = POSE_AXES.head.Z.id;
  const { deformers: tree, parameters } = base;
  const parents = { ...tree.parents };
  const byId = new Map(tree.deformers.map(node => [node.id, node]));
  const rootOf = (deformerId: string | undefined) => {
    let node = deformerId ? byId.get(deformerId) : undefined;
    if (!node) return undefined;
    while (node.parent && byId.has(node.parent)) node = byId.get(node.parent)!;
    return node.id;
  };
  const neckRoots = new Set<string>();
  for (const uuid of neckUuids) {
    const root = rootOf(parents[uuid]);
    if (root) neckRoots.add(root);
  }

  const xyTargets = headXYDrivenTargets(base);
  const roots = new Set<string>();
  const headLayers: KraLayerSnapshot[] = [];

  // Follow both semantic head layers and any deformer chains already driven by
  // ParamAngleX/ParamAngleY (supporting non-standard or non-human layer names).
  // Free-standing neck and body deformers stay in their original space.
  for (const targetId of xyTargets) {
    const root = rootOf(targetId);
    if (root && !neckRoots.has(root)) roots.add(root);
  }
  for (const layer of paint) {
    if (neckUuids.has(layer.uuid)) continue;
    const segments = segmentsByUuid.get(layer.uuid)!;
    const root = rootOf(parents[layer.uuid]);
    const isSemanticHead = segments.some(seg => HEAD_SEGMENTS.has(seg));
    const isDrivenHead = xyTargets.has(layer.uuid) || (root !== undefined && roots.has(root));
    if (!isSemanticHead && !isDrivenHead) continue;
    headLayers.push(layer);
    if (!root) parents[layer.uuid] = id;
    else if (!neckRoots.has(root)) roots.add(root);
  }
  if (!roots.size && !Object.values(parents).includes(id)) throw Error('头部 Z 轴缺少可旋转的头部图层');

  let pivot: [number, number];
  const upperBox = unionBox(upperLayers);
  const neckBox = unionBox(neckLayers);
  if (upperBox) {
    pivot = [(upperBox[0] + upperBox[2]) / 2, upperBox[3]];
  } else if (neckBox) {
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
  return validateSnapshot({
    ...base, forms, deformers: { ...tree, deformers, parents },
    parameters: { ...parameters,
      parameters: [...parameters.parameters, { id: parameterId, min: -limit, max: limit, default: 0 }],
      bindings: [...parameters.bindings, { id: 'headZ', mode: 'primary', source,
        axes: [{ parameterId, keys: [-limit, 0, limit], interpolation: 'linear', outOfRange: 'clamp' }],
        keyforms: { '0': 'negative', '1': 'rest', '2': 'positive' } }],
    },
  });
}

export async function writeHeadRoll(task: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headRollStep);
  const materials = await loadRigMaterials(task, '.', options);
  const { base, seed } = await openSnapshotStage(task, stage, materials, undefined, withHeadRoll);
  return seed(base);
}
