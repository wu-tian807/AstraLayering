import { kraFileNames } from '../shared/kra-paths.ts';
import type { StepDefinition } from '../shared/raster/steps.ts';
export type { StepDefinition } from '../shared/raster/steps.ts';
export { buildPrompt } from '../shared/raster/steps.ts';

export const steps = [{
  id: 'step01', title: '衣服分件、补全与 Krita 拼装', modelStep: 'clothing_raster_step01',
  knowledge: { section: 'clothing-raster-layering', step: 'step01' },
  optionalOutputs: ['clothing-occlusion.json', 'clothing-groups.json', 'clothing-occlusion.svg'],
  requiredFiles: [kraFileNames.clothingDepth],
  review: {
    modelStep: 'clothing_raster_step01_review', repairModelStep: 'clothing_raster_step01_repair',
  },
}, {
  id: 'step02', title: '衣服边缘与衔接修画', modelStep: 'clothing_raster_step02',
  knowledge: { section: 'clothing-raster-layering', step: 'step02' },
  inputFiles: [kraFileNames.clothingDepth],
  optionalOutputs: ['clothing-occlusion.json', 'clothing-groups.json', 'clothing-occlusion.svg'],
  requiredFiles: [kraFileNames.clothingSoftEdges],
}] as const satisfies readonly StepDefinition[];
