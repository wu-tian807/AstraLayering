import type { SectionId } from '../paths.ts';
import { isPartLayeringInput, partReferenceFile, resolvePartInput, type PartLayeringInput } from './input.ts';
import { buildPrompt, type StepDefinition } from './steps.ts';
import type { KritaSection } from './workflow.ts';
import { dirname, join } from 'node:path';
import { taskRootOf } from '../task-paths.ts';
import { createReviewAnnotationTool } from './review-annotation.ts';
import { createStructureTools, validateRasterStructure } from './structure-tools.ts';
import { readDressupDecision } from '../part/dressup.ts';
import { companionPngPath, kraFileNames } from '../kra-paths.ts';
import { copyDelivery } from './passthrough.ts';
import { partSteps } from '../step-paths.js';
import { createPartReferenceTool } from '../tools/prepare_part_reference/index.ts';
import { createUpscaleImageTool } from '../tools/upscale_image/index.ts';
import { seedReusedPartImages } from './reused-parts.ts';

type PartRasterDefinition = {
  id: Extract<SectionId, 'raster-layering' | 'clothing-raster-layering'>;
  inputSection: Extract<SectionId, 'part-layering' | 'clothing-part-layering'>;
  steps: readonly StepDefinition[];
};

// Keep part-specific prompts and occlusion editing out of downstream assembly.
export function partRasterSection<T extends PartRasterDefinition>(definition: T): T & KritaSection<PartLayeringInput> {
  const sourceImage = (input: PartLayeringInput) => join(input.directory, partReferenceFile(definition.inputSection));
  return {
    ...definition,
    resolveInput: (name, root) => resolvePartInput(name, definition.inputSection, root),
    validateInput: isPartLayeringInput,
    inputDirectories: input => [input.directory],
    // occlusion is the last part step.
    upstreamStep: input => ({ id: `${definition.inputSection}/${partSteps.occlusion}`, directory: join(input.directory, partSteps.occlusion) }),
    prepareStepWorkspace: async (output, input, step, status) => {
      if (step.id === 'step01') await seedReusedPartImages(output, input, sourceImage(input), status);
    },
    tools: (output, input, step, phase) => step.id === 'step01' && phase.startsWith('review-')
      ? [createReviewAnnotationTool(dirname(output), dirname(dirname(output)), join(output, 'review-evidence'))]
      : step.id === 'step01' && (phase === 'draw' || phase.startsWith('repair-'))
        ? [...createStructureTools(input), createPartReferenceTool(input, sourceImage(input)),
          createUpscaleImageTool()]
        : step.id === 'step02' && (phase === 'draw' || phase.startsWith('repair-'))
          ? createStructureTools(input).filter(tool => tool.name === 'edit_occlusion')
          : [],
    deliveryWarnings: async (input, step) => {
      if (step.id !== 'step01' && step.id !== 'step02') return [];
      try { await validateRasterStructure(input); return []; }
      catch (error) { return [error instanceof Error ? error.message : String(error)]; }
    },
    // Without a dress-up base body there is no base innerwear to trim: step03
    // delivers the soft-edged character as it is.
    passthrough: async (output, input, step) => {
      if (definition.id !== 'raster-layering' || step.id !== 'step03') return;
      const decision = await readDressupDecision(taskRootOf(input.directory));
      if (decision?.dressed !== false) return;
      const previous = join(dirname(output), 'step02');
      return copyDelivery(output, decision.reason || '素体换装沿用了简化参考，无需优化素体内衬', [
        [join(previous, kraFileNames.characterSoftEdges), kraFileNames.characterDressupBase],
        [join(previous, companionPngPath(kraFileNames.characterSoftEdges)), companionPngPath(kraFileNames.characterDressupBase)],
      ]);
    },
    buildPrompt,
  };
}
