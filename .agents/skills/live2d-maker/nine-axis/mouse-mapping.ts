import { dirname } from 'node:path';
import { equalJson } from '../shared/deformer/mutate.js';
import { openSnapshotStage } from '../shared/deformer/snapshot-chain.ts';
import { STEP_FILES } from '../shared/deformer/snapshot.js';
import type { StepSnapshot } from '../shared/deformer/types.js';
import { validateVTube } from '../shared/deformer/validate.js';
import { headModels, headMouseMappingStep } from '../shared/nine-axis.ts';
import { angleCatalog, headBinding } from './angles-step.ts';

const tables = ['parameters', 'deformers', 'physics', 'vtube'] as const;

function withMouseMapping(snapshot: StepSnapshot): StepSnapshot {
  const { parameters, vtube } = snapshot;
  const mouse = [['ParamAngleX', 'MousePositionX'], ['ParamAngleY', 'MousePositionY']].map(([id, input]) => {
    const parameter = parameters.parameters.find(item => item.id === id);
    if (!parameter) throw Error('鼠标映射缺少模型参数：' + id);
    return {
      Input: input, OutputLive2D: id, InputRangeLower: -1, InputRangeUpper: 1,
      OutputRangeLower: parameter.min, OutputRangeUpper: parameter.max, Smoothing: 0,
    };
  });
  const other = vtube?.ParameterSettings.filter(setting => !mouse.some(m => m.OutputLive2D === setting.OutputLive2D)) ?? [];
  return { ...snapshot, vtube: validateVTube({ ...vtube, ParameterSettings: [...other, ...mouse] }, parameters) };
}

// A completed mapping-only step and a partially published snapshot can both be
// filled from the authoring step, but no existing, divergent table is replaced.
export async function writeHeadMouseMapping(directory: string) {
  const task = dirname(directory), stage = headModels.stage(headMouseMappingStep);
  const catalog = await angleCatalog(task);
  const { base, seed } = await openSnapshotStage(task, stage, catalog, headBinding);
  const expected = withMouseMapping(base);
  const snapshot = await seed(expected);
  verifyHeadMouseMapping(snapshot, expected);
  return { snapshot, artwork: catalog.artwork };
}

export function verifyHeadMouseMapping(snapshot: StepSnapshot, expected: StepSnapshot) {
  for (const key of tables) {
    if (!equalJson(snapshot[key], expected[key])) throw Error('Step04 快照已变化：' + STEP_FILES[key]);
  }
  for (const [source, form] of expected.forms) {
    if (!equalJson(snapshot.forms.get(source), form)) throw Error('Step04 引用的关键形已变化：' + source);
  }
}
