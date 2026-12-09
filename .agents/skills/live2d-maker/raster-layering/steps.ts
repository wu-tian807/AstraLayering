import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import type { StepDefinition } from '../shared/raster/steps.ts';
export type { StepDefinition } from '../shared/raster/steps.ts';
export { buildPrompt } from '../shared/raster/steps.ts';

export const steps = [{
  id: 'step01',
  title: '分层、补全与 Krita 交付',
  modelStep: 'raster_step01',
  knowledge: { section: 'raster-layering', step: 'step01' },
  requiredFiles: [kraFileNames.characterDepth, 'report.md'],
  review: {
    modelStep: 'raster_step01_review', repairModelStep: 'raster_step01_repair',
  },
}, {
  id: 'step02',
  title: '边缘柔化与去锯齿',
  modelStep: 'raster_step02',
  knowledge: { section: 'raster-layering', step: 'step02' },
  inputFiles: [`step01/${kraFileNames.characterDepth}`, 'step01/report.md'],
  requiredFiles: [kraFileNames.characterSoftEdges, companionPngPath(kraFileNames.characterSoftEdges), 'report.md'],
}, {
  id: 'step03',
  title: '优化素体内衬与防穿帮',
  modelStep: 'raster_step03',
  knowledge: { section: 'raster-layering', step: 'step03' },
  inputFiles: [`step02/${kraFileNames.characterSoftEdges}`, 'step02/report.md'],
  requiredFiles: [kraFileNames.characterDressupBase, companionPngPath(kraFileNames.characterDressupBase), 'report.md'],
}] as const satisfies readonly StepDefinition[];
