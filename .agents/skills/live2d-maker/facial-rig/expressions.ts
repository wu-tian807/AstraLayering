import { join, posix } from 'node:path';
import { FACE_PARAM_IDS, physicsOutputIds } from '../shared/deformer/parameter-catalog.js';
import { loadRigMaterials, resolveStepKraPath } from '../shared/deformer/materials.ts';
import { equalJson, equalMotions } from '../shared/deformer/mutate.js';
import { inheritStepSnapshot, loadStepSnapshot, readStepTable, saveStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { hasFile } from '../shared/step-section.ts';
import { toTaskPath } from '../shared/task-paths.ts';
import type { RigToolContext } from '../shared/tools/rig-context.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { readInheritance } from './inheritance.ts';
import {
  facialArtworkSource, facialCleanOverlaysSource, facialDocument, facialSource, readFacialSnapshot, stepContentVersion,
} from './preparation.ts';

export type FacialExpressionsOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
};

const EXTRA_FACIAL_PARAM_RE = /^Param(?:Cheek|Mouth|Brow|Eye|Facial|Tongue)/;

export async function prepareFacialExpressions(
  taskRoot: string,
  stepDir: string,
  previousStep: string,
  options: FacialExpressionsOptions = {},
) {
  const stepId = posix.basename(stepDir);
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

  const physOutputs = physicsOutputIds(base.physics);
  const allowedParameters = new Set(
    base.parameters.parameters
      .map(spec => spec.id)
      .filter(id => !physOutputs.has(id) && (FACE_PARAM_IDS.has(id) || EXTRA_FACIAL_PARAM_RE.test(id))),
  );
  const upstreamById = new Map((base.expressions?.expressions ?? []).map(ref => [ref.id, ref]));

  function assertEdit(next: StepSnapshot, final = false) {
    if (!equalJson(next.deformers, base.deformers)) throw Error('基础表情预设步骤不能修改模型结构');
    if (!equalJson(next.parameters, base.parameters)) throw Error('基础表情预设步骤不能修改参数定义与绑定');
    if (!equalJson(next.physics, base.physics)) throw Error('基础表情预设步骤不能修改物理配置');
    if (!equalJson(next.vtube, base.vtube)) throw Error('基础表情预设步骤不能修改面捕映射配置');
    if (!equalMotions(base, next)) throw Error('基础表情预设步骤不能修改动画配置');

    const refs = next.expressions?.expressions ?? [];
    for (const ref of refs) {
      const upstream = upstreamById.get(ref.id);
      const doc = next.expressionDocs?.get(ref.source);
      if (!doc) throw Error('缺少表情文档：' + ref.source);
      if (upstream && upstream.source === ref.source && equalJson(doc, base.expressionDocs?.get(upstream.source))) {
        continue;
      }
      for (const param of doc.Parameters) {
        if (physOutputs.has(param.Id)) {
          throw Error('表情预设不能写入物理输出参数：' + param.Id);
        }
        if (!allowedParameters.has(param.Id)) {
          throw Error('基础表情预设只允许驱动可控五官参数：' + param.Id);
        }
      }
    }
    if (!final) return;
    if (!refs.length) throw Error('尚未写入任何基础表情预设（expressions.json）');
  }

  const context: RigToolContext = {
    taskRoot,
    stepDir,
    kraPath,
    krita: options.krita,
    writableForms: [],
    writableAnimations: [],
    assertEdit,
  };

  const version = await stepContentVersion(taskRoot, previousStep);
  const receipt = await readInheritance(taskRoot, stepDir);
  const artworkSource = await facialSource(taskRoot, stepId)
    ?? await facialCleanOverlaysSource(taskRoot)
    ?? await facialArtworkSource(taskRoot);
  const artwork = artworkSource?.document ?? kraPath;
  const artworkVersion = artworkSource?.artworkVersion;
  const writeMotions = await readStepTable(taskRoot, previousStep, 'motions') !== undefined;

  const canResume = receipt?.version === version
    && receipt.artwork === artwork
    && (!receipt.artworkVersion || receipt.artworkVersion === artworkVersion)
    && await hasFile(join(taskRoot, stepDir, 'deformers.json'));

  const loadCurrent = () => loadStepSnapshot(taskRoot, stepDir, base.layers, { canvas: base.canvas, includeLocalForms: true });

  if (!canResume) {
    await saveStepSnapshot(taskRoot, stepDir, base, {
      writableForms: [],
      writeMotions,
      writableAnimations: [],
      writeExpressions: true,
    });
    await writeAtomic(join(taskRoot, stepDir, 'inheritance.json'),
      JSON.stringify({ version, artwork, artworkVersion }) + '\n');
  } else {
    const missingMotions = writeMotions && await readStepTable(taskRoot, stepDir, 'motions') === undefined;
    const missingExpressions = await readStepTable(taskRoot, stepDir, 'expressions') === undefined;
    if (missingMotions || missingExpressions) {
      const current = await loadCurrent();
      await saveStepSnapshot(taskRoot, stepDir, {
        ...current,
        ...(missingMotions ? { motions: base.motions, animations: base.animations } : {}),
        ...(missingExpressions ? { expressions: base.expressions, expressionDocs: base.expressionDocs } : {}),
      }, {
        writableForms: [],
        writeMotions,
        writableAnimations: [],
        writeExpressions: true,
      });
    }
  }

  assertEdit(await loadCurrent());

  return {
    context,
    allowedParameters,
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
