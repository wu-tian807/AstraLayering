import { nineAxisModelRounds, nineAxisHairRounds } from './nine-axis.ts';
import { bodyNineAxisRounds } from './body-nine-axis.ts';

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
  { section: 'shadow', step: 'step01_mask' },
  { section: 'shadow', step: 'step01_normal-depth' },
  { section: 'nine-axis', step: 'step01_video', references: ['angles.json'] },
  { section: 'nine-axis', step: 'step02_frames', required: ['extract_video_frame'] },
  { section: 'nine-axis', step: 'step03_angles', mainContinuation: nineAxisModelRounds.slice(1),
    required: ['inspect_rig', 'edit_deformer', 'edit_form', 'fit_form', 'view_rig',
      'trace_alpha_contour', 'edit_contour_svg', 'edit_angle_keyforms'] },
  { section: 'nine-axis', step: 'step05_hair', mainContinuation: nineAxisHairRounds.slice(1),
    required: ['krita', 'view_bitmap', 'inspect_rig', 'edit_deformer', 'edit_form', 'fit_form', 'view_rig',
      'trace_alpha_contour', 'edit_contour_svg', 'preview_svg'] },
  { section: 'nine-axis', step: 'step06_head-accessories', required: ['krita'] },
  { section: 'nine-axis', step: 'step08_jaw-line', required: ['krita'] },
  { section: 'nine-axis', step: 'step09_head-physics' },
  { section: 'body-nine-axis', step: 'step01_body-y', mainContinuation: ['self_check'], required: ['edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: 'step02_body-x', mainContinuation: ['self_check'], required: ['edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: 'step03_body-z', mainContinuation: ['self_check'], required: ['edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: 'step06_body-shading', required: ['krita', 'view_rig', 'edit_form'] },
  { section: 'body-nine-axis', step: 'step07_body-physics', mainContinuation: ['x', 'z', 'translation', 'distance', 'combined'], required: ['edit_physics', 'view_bitmap'] },
  { section: 'body-nine-axis', step: 'step05_body-translation', mainContinuation: ['self_check'], required: ['edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: 'step08_body-vtube', required: ['edit_physics', 'view_bitmap'] },
  { section: 'body-nine-axis', step: 'step04_body-distance', mainContinuation: ['self_check'], required: ['edit_form', 'view_rig'] },
  { section: 'body-nine-axis', step: 'step02_body-y', mainContinuation: bodyNineAxisRounds.slice(1), required: ['solve_body_rig', 'solve_body_y'] },
  { section: 'body-nine-axis', step: 'step03_body-plan', required: ['plan_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step04_body-x', required: ['solve_body_x', 'view_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step05_body-z', required: ['solve_body_z', 'view_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step06_body-lean', required: ['solve_body_lean'] },
  { section: 'facial-rig', step: 'step01_artwork', required: ['krita', 'view_bitmap'] },
  { section: 'facial-rig', step: 'step02_clean-overlays', required: ['krita', 'view_bitmap'] },
  { section: 'facial-rig', step: 'step03_mouth', required: ['inspect_rig', 'edit_deformer', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step04_mouth-extra', required: ['inspect_rig', 'edit_deformer', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step92_legacy-eyes', mainContinuation: ['right', 'gaze'],
    required: ['inspect_rig', 'edit_deformer', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step93_legacy-brows', required: ['inspect_rig', 'edit_deformer', 'edit_form', 'view_rig'] },
  { section: 'facial-rig', step: 'step94_legacy-smile', required: ['inspect_rig', 'edit_deformer', 'edit_form', 'view_rig'] },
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
  'raster-repair-resume',
  'visual-context-summary',
  'check-repair',
  'checks/missing-submit', 'checks/invalid-output', 'checks/missing-file', 'checks/bad-result',
] as const;
