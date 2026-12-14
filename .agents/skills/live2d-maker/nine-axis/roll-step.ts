import { loadRigMaterials, type RigMaterialOptions } from '../shared/deformer/materials.ts';
import { createFormGroup, validateSnapshot } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { HEAD_ROLL_LIMIT } from '../shared/nine-axis-model.js';
import { headModels, headRollStep } from '../shared/nine-axis.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';

// Cubism's standard parameter range is independent of the artwork's tilt in degrees.
const limit = 30;

export function withHeadRoll(base: StepSnapshot): StepSnapshot {
  const paths = layerPaths(base);
  const paint = base.layers.filter(layer => layer.nodeType === 'paintlayer' && layer.bbox);
  const upper = paint.find(layer => /(?:^|\/)neck\/upper$/.test(paths.get(layer.uuid)!));
  const neck = upper ?? paint.find(layer => /(?:^|\/)neck$/.test(paths.get(layer.uuid)!));
  if (!neck) throw Error('头部 Z 轴缺少颈部接点，请检查 Step07 的 neck 或 neck/upper 图层');
  const [left, top, right, bottom] = neck.bbox!;
  const id = 'HeadRoll', source = 'head-z', parameterId = 'ParamAngleZ';
  const { deformers: tree, parameters, vtube } = base;
  const parents = { ...tree.parents };
  const byId = new Map(tree.deformers.map(node => [node.id, node]));
  const roots = new Set<string>();
  // Follow the existing head chains, including attached casts and masks.
  // Free-standing neck and body deformers stay in their original space.
  for (const layer of paint) {
    if (!/(?:^|\/)(face|hair|head_accessories)(?:\/|$)/.test(paths.get(layer.uuid)!)) continue;
    let node = byId.get(parents[layer.uuid]);
    if (!node) parents[layer.uuid] = id;
    else {
      while (node.parent) node = byId.get(node.parent)!;
      roots.add(node.id);
    }
  }
  if (!roots.size && !Object.values(parents).includes(id)) throw Error('头部 Z 轴缺少可旋转的头部图层');
  const deformers = tree.deformers.map(node => roots.has(node.id) ? { ...node, parent: id } : node);
  deformers.unshift({ id, kind: 'rotation', parent: null, pivot: [(left + right) / 2, upper ? bottom : top] });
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
    vtube: { ...vtube, ParameterSettings: [...(vtube?.ParameterSettings ?? []), {
      Input: 'FaceAngleZ', OutputLive2D: parameterId, InputRangeLower: -limit, InputRangeUpper: limit,
      OutputRangeLower: -limit, OutputRangeUpper: limit, ClampOutput: true, Smoothing: 30,
    }] },
  });
}

export async function writeHeadRoll(task: string, options: RigMaterialOptions) {
  const stage = headModels.stage(headRollStep), parent = stage.previous!;
  const materials = await loadRigMaterials(task, parent.path, options);
  const { base, seed } = await openSnapshotStage(task, stage, materials, undefined, withHeadRoll);
  return seed(base);
}
