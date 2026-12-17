import { stepKnowledge } from '../shared/knowledge.ts';
import { companionPngPath, kraFileNames } from '../shared/kra-paths.ts';
import type { StepDefinition } from '../shared/raster/steps.ts';
import type { ShadowMode } from '../shared/shadow.ts';
import type { ShadowInput } from './input.ts';

export const maskSteps = [{ id: 'step01_mask', title: '投影分析、阴影补全与原生裁切',
  sources: ['character-assembly/step01'],
  modelStep: 'shadow_mask', knowledge: { section: 'shadow', step: 'step01_mask' },
  inputFiles: [kraFileNames.characterAssembled],
  requiredFiles: [kraFileNames.characterShadowed, companionPngPath(kraFileNames.characterShadowed), 'shadows.json', 'face-review.png'],
}] as const satisfies readonly StepDefinition[];
export const mapSteps = [{ id: 'step01_normal-depth', title: '生成配准的整图法线与深度',
  sources: ['character-assembly/step01'],
  modelStep: 'shadow_maps', knowledge: { section: 'shadow', step: 'step01_normal-depth' },
  requiredFiles: ['lighting/normal.png', 'lighting/depth.png'], krita: false,
}] as const satisfies readonly StepDefinition[];
export const stepsFor = (mode: ShadowMode): readonly StepDefinition[] => mode === 'mask' ? maskSteps : mapSteps;
export async function buildPrompt(step: StepDefinition, input: ShadowInput, output: string): Promise<string> {
  // The step's own knowledge names its fixed paths under the task root.
  return stepKnowledge(step.knowledge.section, step.knowledge.step).render('main', {}, { taskRoot: output, versions: input.assemblyCommit ? {
    'character.kra': { path: input.characterKra, commit: input.assemblyCommit },
    'character.png': { path: input.characterColor, commit: input.assemblyCommit },
  } : undefined });
}
