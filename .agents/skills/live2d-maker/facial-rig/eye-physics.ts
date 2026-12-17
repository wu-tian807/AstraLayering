import { FACE_PARAM_GROUPS, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { readShadowBindings } from '../shared/deformer/materials.ts';
import { loadStepSnapshot, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { facialFormGroups } from '../shared/facial-rig.ts';
import { physicsScope, seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';
import { classifyPhysicsGroups } from '../shared/tools/rig-scope.ts';
import { readFacialModel, type FacialPartsManifest } from './preparation.ts';

export type EyePhysicsOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
  manifest?: FacialPartsManifest;
};

const faceGroupIds = (groupId: string) => FACE_PARAM_GROUPS.find(group => group.id === groupId)?.ids ?? [];

export async function prepareEyePhysics(
  taskRoot: string,
  stepDir: string,
  previousStep: string,
  options: EyePhysicsOptions = {},
) {
  const kraPath = 'character.kra';
  const base = await readFacialModel(taskRoot, options);
  const source = facialFormGroups.eyePhysics;

  const paths = layerPaths(base);
  const manifestEyeIds = new Set((options.manifest?.groups.eye ?? []).map(item => item.uuid));
  const targets = new Set(base.layers.filter(layer =>
    layer.nodeType === 'paintlayer' && layer.effectiveVisible
    && (manifestEyeIds.has(layer.uuid) || /(?:^|\/)eyes?\//.test(paths.get(layer.uuid) ?? '')),
  ).map(layer => layer.uuid));

  const shadows = await readShadowBindings(taskRoot, stepDir);
  const eyeInputIds = [
    ...faceGroupIds('eyes'),
    ...faceGroupIds('gaze'),
    ...Object.values(POSE_AXES.head).map(axis => axis.id),
  ];

  function assertEdit(next: StepSnapshot, final = false) {
    checkLocal(next, final);
    const groups = next.physics?.groups ?? [];
    const localIds = new Set(classifyPhysicsGroups(next, source).localGroupIds);
    const available = new Set<string>(eyeInputIds);
    for (const g of groups) {
      if (localIds.has(g.id)) {
        for (const input of g.inputs) {
          if (!available.has(input.param)) throw Error('输入须来自眼部/头部参数或前序摆链：' + input.param);
        }
      }
      for (const { param } of g.outputs) available.add(param);
    }
    if (!final) return;
    const bindings = next.parameters.bindings.filter(b => b.source === source);
    const poses = next.forms.get(source)?.poses ?? {};
    if (parts.candidates.length && !bindings.some(b =>
      Object.values(b.keyforms).some(name => Object.keys(poses[name] ?? {}).some(id => targets.has(id))))) {
      throw Error('尚未绑定眼部物理关键形');
    }
  }

  const context: PhysicsContext = {
    taskRoot,
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    base,
    source,
    targets,
    allowOpacity: true,
    writableForms: [source],
    assertEdit,
    drivers: {
      x: ['ParamEyeBallX', POSE_AXES.head.X.id],
      y: ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamEyeLSmile', 'ParamEyeRSmile', 'ParamEyeBallY', POSE_AXES.head.Y.id],
      angle: POSE_AXES.head.Z.id,
    },
  };
  const { parts, checkLocal } = physicsScope(context, shadows);

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });
  if (!base.forms.has(source)) {
    await saveStepSnapshot(taskRoot, '.', seedPhysics(context), { writableForms: [source], writableAnimations: [], writableExpressions: [] });
  }

  assertEdit(await loadCurrent());

  return {
    context,
    project: projectPhysicsShadows(source, parts),
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
