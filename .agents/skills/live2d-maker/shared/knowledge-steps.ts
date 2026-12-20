import { bodyVtubeStep, bodyTurnStep, bodyVerticalStep, bodyTiltStep, bodyZposStep, bodyXposStep, bodyPhysicsStep, bodyShadingStep } from './body-nine-axis.ts';
import { headAngleModelStep, headHairStep, headAccessoriesStep, headPhysicsStep, headJawStep, nineAxisModelRounds, nineAxisHairRounds } from './nine-axis.ts';

// Steps whose prompts and tools come from knowledge/<section>/<step>/agent.json.
// The code decides whether a step has a review; `required` names the tools a
// role cannot deliver without, `references` the files the program itself reads
// from the step's references/.
export type KnowledgeStep = {
  section: string; step: string;
  required?: readonly string[];
  references?: readonly string[];
  /** Exhaustive groups selected by the workflow when resolving prompts. */
  promptGroups?: readonly string[];
  mainContinuation?: readonly string[];
  review?: { required?: readonly string[] };
};

const part = (section: string): KnowledgeStep[] => [
  { section, step: 'step08_initial', required: ['write_groups'] },
  { section, step: 'step09_outline', mainContinuation: ['layer'], required: ['imagegen', 'trace_part_alpha', 'edit_part_svg', 'submit_part_svg'] },
  { section, step: 'step12_children', mainContinuation: ['layer'], required: ['submit_layer_groups'] },
  { section, step: 'step14_occlusion', required: ['submit_occlusion'] },
];

export const knowledgeSteps: readonly KnowledgeStep[] = [
  { section: 'raster-layering', step: 'step01', review: {} },
  { section: 'raster-layering', step: 'step02' },
  { section: 'raster-layering', step: 'step03' },
  { section: 'clothing-raster-layering', step: 'step01', review: {} },
  { section: 'clothing-raster-layering', step: 'step02' },
  { section: 'character-assembly', step: 'step01' },
  { section: 'shadow', step: 'step01_mask', references: ['skirt.png', 'hair.png'], required: ['inspect_rig', 'krita', 'edit_shadows'] },
  { section: 'shadow', step: 'step01_normal-depth' },
  { section: 'nine-axis', step: 'step01_video', references: ['angles.json'] },
  { section: 'nine-axis', step: headAngleModelStep, mainContinuation: nineAxisModelRounds.slice(1),
    required: ['inspect_rig', 'edit_deformer', 'inspect_paramaters', 'edit_parameter', 'edit_form', 'fit_form', 'view_rig',
      'extract_video_frame', 'trace_alpha_contour', 'edit_contour_svg'] },
  { section: 'nine-axis', step: headHairStep, mainContinuation: nineAxisHairRounds.slice(1),
    required: ['krita', 'view_bitmap', 'inspect_rig', 'edit_deformer', 'inspect_paramaters', 'edit_parameter', 'edit_form', 'fit_form', 'view_rig',
      'extract_video_frame', 'trace_alpha_contour', 'edit_contour_svg', 'preview_svg'] },
  { section: 'nine-axis', step: headAccessoriesStep, mainContinuation: ['depth'], required: ['krita', 'inspect_paramaters', 'edit_parameter', 'extract_video_frame'] },
  { section: 'nine-axis', step: headPhysicsStep, mainContinuation: ['ears', 'accessories'], required: ['inspect_physics', 'edit_physics', 'edit_deformer', 'view_rig'] },
  { section: 'nine-axis', step: headJawStep, mainContinuation: ['jaw'], required: ['krita', 'edit_shadows', 'edit_deformer', 'inspect_physics', 'edit_form', 'view_rig', 'inspect_paramaters', 'edit_parameter'] },
  { section: 'body-nine-axis', step: bodyTurnStep, mainContinuation: ['self_check'], required: ['inspect_paramaters', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyVerticalStep, mainContinuation: ['self_check'], required: ['inspect_paramaters', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyTiltStep, mainContinuation: ['self_check'], required: ['inspect_paramaters', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyZposStep, mainContinuation: ['self_check'], required: ['inspect_paramaters', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyXposStep, mainContinuation: ['self_check'], required: ['inspect_paramaters', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyPhysicsStep, mainContinuation: ['garments', 'soft-tissue', 'combined'], required: ['inspect_physics', 'edit_physics', 'edit_deformer', 'view_rig'] },
  { section: 'body-nine-axis', step: bodyShadingStep, mainContinuation: ['shading'], required: ['krita', 'edit_shadows', 'edit_deformer', 'inspect_physics', 'view_rig', 'edit_form'] },
  { section: 'body-nine-axis', step: bodyVtubeStep, required: ['inspect_paramaters', 'inspect_physics', 'edit_vtube', 'view_rig'] },
  { section: 'facial-rig', step: 'step01_artwork', required: ['krita', 'edit_shadows', 'view_bitmap', 'inspect_rig', 'edit_deformer', 'view_rig'] },
  { section: 'facial-rig', step: 'step02_clean-overlays', required: ['krita', 'view_bitmap'] },
  { section: 'facial-rig', step: 'step03_mouth', required: ['inspect_rig', 'edit_deformer', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step04_brows', required: ['inspect_rig', 'edit_deformer', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step05_eye-detail', required: ['krita', 'edit_shadows', 'imagegen', 'upscale_image', 'inspect_rig', 'edit_deformer', 'view_rig'] },
  { section: 'facial-rig', step: 'step06_eyes', mainContinuation: ['smile', 'gaze'],
    required: ['inspect_rig', 'edit_deformer', 'edit_parameter', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step07_eye-physics', mainContinuation: ['inner'],
    required: ['inspect_physics', 'edit_physics', 'edit_parameter', 'edit_form', 'inspect_rig', 'inspect_paramaters', 'view_rig'] },
  { section: 'facial-rig', step: 'step08_facial-vtube',
    required: ['edit_vtube', 'inspect_rig', 'inspect_paramaters', 'view_rig'] },
  { section: 'facial-rig', step: 'step09_expressions',
    required: ['edit_expression', 'inspect_rig', 'inspect_paramaters', 'view_rig'] },
  { section: 'default-motion', step: 'step01_plan',
    required: ['inspect_rig', 'inspect_paramaters', 'inspect_physics', 'view_rig', 'submit_default_motion_plan'] },
  { section: 'default-motion', step: 'step02_active-idle', mainContinuation: ['motions'],
    required: [
      'inspect_rig', 'inspect_paramaters', 'inspect_physics',
      'edit_deformer', 'edit_parameter', 'edit_form', 'edit_physics', 'edit_motion',
      'view_rig',
    ] },
  { section: 'part-layering', step: 'step03_subject', required: ['reuse_reference', 'imagegen'] },
  { section: 'part-layering', step: 'step04_standard' },
  { section: 'part-layering', step: 'step04_cutout' },
  { section: 'part-layering', step: 'step05_simplified' },
  { section: 'part-layering', step: 'step06_base' },
  { section: 'clothing-part-layering', step: 'step01_preparation' },
  ...part('part-layering'),
  ...part('clothing-part-layering'),
];

// Fixed runtime texts in knowledge/shared/prompts/runtime/<name>.md.
export const runtimePrompts = [
  'agent-turn', 'interrupted-task',
  'visual-context-summary',
  'check-repair',
  'checks/missing-submit', 'checks/invalid-output', 'checks/missing-file',
] as const;
