import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STEP_FILES } from '../shared/deformer/snapshot.js';
import { validateParameters, validateVTube } from '../shared/deformer/validate.js';
import { headMouseMappingStep } from '../shared/nine-axis.ts';
import { readStep } from '../shared/step-chain.ts';
import { writeAtomic } from '../shared/write-atomic.ts';
import { angleModelStep } from './angles-step.ts';

export async function writeHeadMouseMapping(directory: string) {
  const model = join(directory, angleModelStep);
  if ((await readStep(model)).status !== 'completed') {
    throw Error(`${headMouseMappingStep} 需要已完成的 ${angleModelStep}`);
  }
  const parameters = validateParameters(JSON.parse(await readFile(join(model, STEP_FILES.parameters), 'utf8')));
  const mapping = validateVTube({
    ParameterSettings: [['ParamAngleX', 'MousePositionX'], ['ParamAngleY', 'MousePositionY']].map(([id, input]) => {
      const parameter = parameters.parameters.find(item => item.id === id);
      if (!parameter) throw Error('鼠标映射缺少模型参数：' + id);
      return {
        Input: input,
        OutputLive2D: id,
        InputRangeLower: -1,
        InputRangeUpper: 1,
        OutputRangeLower: parameter.min,
        OutputRangeUpper: parameter.max,
        Smoothing: 0,
      };
    }),
  }, parameters);
  await writeAtomic(join(directory, headMouseMappingStep, STEP_FILES.vtube), JSON.stringify(mapping, null, 2) + '\n');
}
