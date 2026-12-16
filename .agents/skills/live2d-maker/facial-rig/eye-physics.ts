import { join, posix } from 'node:path';
import { FACE_PARAM_GROUPS, POSE_AXES } from '../shared/deformer/parameter-catalog.js';
import { loadRigMaterials, readShadowBindings, resolveStepKraPath } from '../shared/deformer/materials.ts';
import { equalExpressions, equalJson, equalMotions } from '../shared/deformer/mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, readStepTable, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { facialFormGroups } from '../shared/facial-rig.ts';
import { hasFile } from '../shared/step-section.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import { physicsScope, seedPhysics, type PhysicsContext } from '../shared/tools/edit_physics/author.ts';
import { projectPhysicsShadows } from '../shared/tools/edit_physics/projection.ts';
import { layerPaths } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readInheritance } from './inheritance.ts';
import {
  facialArtworkSource, facialCleanOverlaysSource, facialDocument, facialSource, readFacialSnapshot,
  stepContentVersion, type FacialPartsManifest,
} from './preparation.ts';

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
  const stepId = posix.basename(stepDir);
  const source = posix.join('forms', `${facialFormGroups.eyePhysics}.json`);
  const kraPath = await facialDocument(taskRoot, stepId)
    ?? toTaskPath(taskRoot, await resolveStepKraPath(taskRoot, previousStep));
  const materials = options.injectedAgents && !options.materialBounds
    ? undefined
    : await loadRigMaterials(taskRoot, join(taskRoot, stepDir), { kraPath, krita: options.krita });
  const { snapshot: rawUpstream } = await readFacialSnapshot(taskRoot, previousStep, kraPath);
  const inherited = await inheritStepSnapshot(taskRoot, previousStep, rawUpstream);
  const base: StepSnapshot = {
    ...inherited,
    ...(materials ? { layers: materials.layers, canvas: materials.canvas } : {}),
  };

  const paths = layerPaths(base);
  const manifestEyeIds = new Set((options.manifest?.groups.eye ?? []).map(item => item.uuid));
  const targets = new Set(base.layers.filter(layer =>
    layer.nodeType === 'paintlayer' && layer.effectiveVisible
    && (manifestEyeIds.has(layer.uuid) || /(?:^|\/)eyes?\//.test(paths.get(layer.uuid) ?? '')),
  ).map(layer => layer.uuid));

  const shadows = await readShadowBindings(taskRoot, stepDir);
  const inheritedGroups = base.physics?.groups ?? [];
  const eyeInputIds = [
    ...faceGroupIds('eyes'),
    ...faceGroupIds('gaze'),
    ...Object.values(POSE_AXES.head).map(axis => axis.id),
  ];

  function assertEdit(next: StepSnapshot, final = false) {
    if (!equalMotions(base, next)) throw Error('眼部物理步骤不能修改上游动画');
    if (!equalExpressions(base, next)) throw Error('眼部物理步骤不能修改上游表情');
    if (!equalJson(next.vtube, base.vtube)) throw Error('眼部物理步骤不能修改面捕映射表');
    if (!equalJson(next.deformers, base.deformers)) throw Error('眼部物理步骤不能修改模型结构');
    checkLocal(next, final);
    const groups = next.physics!.groups;
    if (!equalJson(groups.slice(0, inheritedGroups.length), inheritedGroups)) throw Error('上游物理已改变');
    const available = new Set<string>([
      ...eyeInputIds,
      ...inheritedGroups.flatMap(g => g.outputs.map(o => o.param)),
    ]);
    for (const g of groups.slice(inheritedGroups.length)) {
      for (const input of g.inputs) {
        if (!available.has(input.param)) throw Error('输入须来自眼部/头部参数或前序摆链：' + input.param);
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
    stepDir,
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

  const version = await stepContentVersion(taskRoot, previousStep);
  const receipt = await readInheritance(taskRoot, stepDir);
  const artworkSource = await facialSource(taskRoot, stepId)
    ?? await facialCleanOverlaysSource(taskRoot)
    ?? await facialArtworkSource(taskRoot);
  const artwork = artworkSource?.document ?? kraPath;
  const artworkVersion = artworkSource?.artworkVersion;
  const writeMotions = await readStepTable(taskRoot, previousStep, 'motions') !== undefined;
  const writeExpressions = await readStepTable(taskRoot, previousStep, 'expressions') !== undefined;

  const canResume = receipt?.version === version
    && receipt.artwork === artwork
    && (!receipt.artworkVersion || receipt.artworkVersion === artworkVersion)
    && await hasFile(join(taskRoot, stepDir, 'deformers.json'));

  const loadCurrent = () => loadStepSnapshot(taskRoot, stepDir, base.layers, { canvas: base.canvas, includeLocalForms: true });

  if (!canResume) {
    const seeded = seedPhysics(context);
    await saveStepSnapshot(taskRoot, stepDir, seeded, {
      writableForms: [source],
      writeMotions,
      writableAnimations: [],
      writeExpressions,
      writableExpressions: [],
    });
    await writeAtomic(join(taskRoot, stepDir, 'inheritance.json'),
      JSON.stringify({ version, artwork, artworkVersion }) + '\n');
  } else {
    const missingMotions = writeMotions && await readStepTable(taskRoot, stepDir, 'motions') === undefined;
    const missingExpressions = writeExpressions && await readStepTable(taskRoot, stepDir, 'expressions') === undefined;
    if (missingMotions || missingExpressions) {
      const current = await loadCurrent();
      await saveStepSnapshot(taskRoot, stepDir, {
        ...current,
        ...(missingMotions ? { motions: base.motions, animations: base.animations } : {}),
        ...(missingExpressions ? { expressions: base.expressions, expressionDocs: base.expressionDocs } : {}),
      }, {
        writableForms: [source],
        writeMotions,
        writableAnimations: [],
        writeExpressions,
        writableExpressions: [],
      });
    }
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
