import { FACE_PARAM_IDS, physicsOutputIds } from '../shared/deformer/parameter-catalog.js';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import type { RigToolContext } from '../shared/tools/rig-context.ts';
import { readFacialModel } from './preparation.ts';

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
  const kraPath = 'character.kra';
  const base = await readFacialModel(taskRoot, options);

  const physOutputs = physicsOutputIds(base.physics);
  const allowedParameters = new Set(
    base.parameters.parameters
      .map(spec => spec.id)
      .filter(id => !physOutputs.has(id) && (FACE_PARAM_IDS.has(id) || EXTRA_FACIAL_PARAM_RE.test(id))),
  );

  function assertEdit(next: StepSnapshot, final = false) {
    const outputs = physicsOutputIds(next.physics);
    const refs = next.expressions?.expressions ?? [];
    for (const ref of refs) {
      const doc = next.expressionDocs?.get(ref.source);
      if (!doc) throw Error('缺少表情文档：' + ref.source);
      for (const param of doc.Parameters) {
        if (outputs.has(param.Id)) {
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
    stepDir: taskRoot,
    kraPath,
    krita: options.krita,
    writableForms: [],
    writableAnimations: [],
    assertEdit,
  };

  const loadCurrent = () => loadStepSnapshot(taskRoot, '.', base.layers, { canvas: base.canvas, includeLocalForms: true });

  assertEdit(await loadCurrent());

  return {
    context,
    allowedParameters,
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
