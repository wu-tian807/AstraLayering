import { join, posix } from 'node:path';
import { FACE_PARAM_IDS, physicsOutputIds } from '../shared/deformer/parameter-catalog.js';
import { loadRigMaterials, resolveStepKraPath } from '../shared/deformer/materials.ts';
import { equalExpressions, equalJson, equalMotions } from '../shared/deformer/mutate.js';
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

export type FacialVtubeOptions = {
  krita?: string;
  materialBounds?: boolean;
  injectedAgents?: boolean;
};

const EXTRA_FACIAL_PARAM_RE = /^Param(?:Cheek|Mouth|Brow|Eye|Facial|Tongue)/;

export async function prepareFacialVtube(
  taskRoot: string,
  stepDir: string,
  previousStep: string,
  options: FacialVtubeOptions = {},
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
  const allowedOutputs = new Set(
    base.parameters.parameters
      .map(spec => spec.id)
      .filter(id => !physOutputs.has(id) && (FACE_PARAM_IDS.has(id) || EXTRA_FACIAL_PARAM_RE.test(id))),
  );
  const protectedUpstream = (base.vtube?.ParameterSettings ?? [])
    .filter(setting => !allowedOutputs.has(setting.OutputLive2D));

  function assertEdit(next: StepSnapshot, final = false) {
    if (!equalJson(next.deformers, base.deformers)) throw Error('五官面捕映射步骤不能修改模型结构');
    if (!equalJson(next.parameters, base.parameters)) throw Error('五官面捕映射步骤不能修改参数定义与绑定');
    if (!equalJson(next.physics, base.physics)) throw Error('五官面捕映射步骤不能修改物理配置');
    if (!equalMotions(base, next)) throw Error('五官面捕映射步骤不能修改动画配置');
    if (!equalExpressions(base, next)) throw Error('五官面捕映射步骤不能修改表情配置');

    const settings = next.vtube?.ParameterSettings ?? [];
    const nonFacial = settings.filter(setting => !allowedOutputs.has(setting.OutputLive2D));
    if (!equalJson(nonFacial, protectedUpstream)) {
      throw Error('五官面捕映射步骤不能修改或删除上游非五官映射');
    }
    const facialSettings = settings.filter(setting => allowedOutputs.has(setting.OutputLive2D));
    for (const setting of facialSettings) {
      if (physOutputs.has(setting.OutputLive2D)) {
        throw Error('不能将面捕信号直接绑定到物理输出参数：' + setting.OutputLive2D);
      }
    }
    if (!final) return;
    if (!next.vtube) throw Error('尚未写入五官面捕映射 vtube.json');
    if (allowedOutputs.size && !facialSettings.length) {
      throw Error('vtube.json 中尚未配置任何五官面捕映射');
    }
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
  const writeExpressions = await readStepTable(taskRoot, previousStep, 'expressions') !== undefined;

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
        writableForms: [],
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
    allowedOutputs,
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
