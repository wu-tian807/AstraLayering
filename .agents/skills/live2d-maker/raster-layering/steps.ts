import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import type { StepDefinition } from '../shared/raster/steps.ts';
export type { StepDefinition } from '../shared/raster/steps.ts';
export { buildPrompt } from '../shared/raster/steps.ts';

export const steps = [{
  id: 'step01',
  title: '分层、补全与 Krita 交付',
  modelStep: 'raster_step01',
  knowledge: { section: 'raster-layering', step: 'step01' },
  optionalOutputs: ['occlusion.json', 'groups.json', 'occlusion.svg'],
  requiredFiles: [kraFileNames.characterDepth],
  review: {
    modelStep: 'raster_step01_review', repairModelStep: 'raster_step01_repair',
  },
}, {
  id: 'step02',
  title: '边缘柔化与去锯齿',
  modelStep: 'raster_step02',
  knowledge: { section: 'raster-layering', step: 'step02' },
  inputFiles: [kraFileNames.characterDepth],
  optionalOutputs: ['occlusion.json', 'groups.json', 'occlusion.svg'],
  requiredFiles: [kraFileNames.characterSoftEdges, companionPngPath(kraFileNames.characterSoftEdges)],
}, {
  id: 'step03',
  title: '优化素体内衬与防穿帮',
  modelStep: 'raster_step03',
  knowledge: { section: 'raster-layering', step: 'step03' },
  inputFiles: [kraFileNames.characterSoftEdges],
  requiredFiles: [kraFileNames.characterDressupBase, companionPngPath(kraFileNames.characterDressupBase)],
}] as const satisfies readonly StepDefinition[];
