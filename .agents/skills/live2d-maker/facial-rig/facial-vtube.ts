import { FACE_PARAM_IDS, physicsOutputIds } from '../shared/deformer/parameter-catalog.js';
import { loadStepSnapshot } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import type { RigToolContext } from '../shared/tools/rig-context.ts';
import { readFacialModel } from './preparation.ts';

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
  const kraPath = 'character.kra';
  const base = await readFacialModel(taskRoot, options);

  const physOutputs = physicsOutputIds(base.physics);
  const allowedOutputs = new Set(
    base.parameters.parameters
      .map(spec => spec.id)
      .filter(id => !physOutputs.has(id) && (FACE_PARAM_IDS.has(id) || EXTRA_FACIAL_PARAM_RE.test(id))),
  );

  function assertEdit(next: StepSnapshot, final = false) {
    const outputs = physicsOutputIds(next.physics);
    const settings = next.vtube?.ParameterSettings ?? [];
    for (const setting of settings) {
      if (outputs.has(setting.OutputLive2D)) {
        throw Error('不能将面捕信号直接绑定到物理输出参数：' + setting.OutputLive2D);
      }
    }
    if (!final) return;
    if (!next.vtube) throw Error('尚未写入五官面捕映射 vtube.json');
    const facialSettings = settings.filter(setting => allowedOutputs.has(setting.OutputLive2D));
    if (allowedOutputs.size && !facialSettings.length) {
      throw Error('vtube.json 中尚未配置任何五官面捕映射');
    }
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
    allowedOutputs,
    async verify() {
      assertEdit(await loadCurrent(), true);
    },
  };
}
