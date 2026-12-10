import { nineAxisGroups, nineAxisHairRounds } from './nine-axis.ts';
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
  { section, step: 'step09_outline', required: ['write_outline_svg'], review: { required: ['submit_review'] } },
  { section, step: 'step10_reduce', required: ['list_reduction_groups', 'write_reduction_svg', 'submit_reduction'] },
  { section, step: 'step11_completion', required: ['set_completion_paths', 'submit_completion'] },
  { section, step: 'step11_completion/boundary-review', required: ['submit_completion_boundary_review'] },
  { section, step: 'step12_children', required: ['submit_children'] },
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
  { section: 'nine-axis', step: 'step02_video', references: ['angles.json'] },
  { section: 'nine-axis', step: 'step03_frames', required: ['extract_video_frame'] },
  { section: 'nine-axis', step: 'step04_outline', required: ['preview_svg'] },
  { section: 'nine-axis', step: 'step04_angles', promptGroups: nineAxisGroups, required: ['preview_svg', 'fit_nine_axis'] },
  { section: 'nine-axis', step: 'step04_angles/video', promptGroups: ['left-up', 'left-down'] },
  { section: 'nine-axis', step: 'step05_frames', required: ['extract_video_frame'] },
  { section: 'nine-axis', step: 'step06_angle-xy', required: ['preview_svg', 'fit_nine_axis'] },
  { section: 'nine-axis', step: 'step07_jaw-line', required: ['krita'] },
  { section: 'nine-axis', step: 'step08_hair', mainContinuation: nineAxisHairRounds.slice(1), required: ['krita', 'edit_nine_axis', 'view_nine_axis'] },
  { section: 'nine-axis', step: 'step09_head-accessories', required: ['krita', 'edit_nine_axis', 'view_nine_axis'] },
  { section: 'nine-axis', step: 'step10_head-pitch', required: ['edit_nine_axis', 'view_nine_axis'] },
  { section: 'nine-axis', step: 'step11_head-angle-xy', required: ['edit_nine_axis', 'view_nine_axis'] },
  { section: 'nine-axis', step: 'step13_head-physics', required: ['edit_head_physics', 'view_head_physics'] },
  { section: 'nine-axis', step: 'step14_head-coupling', required: ['edit_head_coupling'] },
  { section: 'body-nine-axis', step: 'step02_body-y', mainContinuation: bodyNineAxisRounds.slice(1), required: ['solve_body_rig', 'solve_body_y'] },
  { section: 'body-nine-axis', step: 'step03_body-plan', required: ['plan_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step04_body-x', required: ['solve_body_x', 'view_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step05_body-z', required: ['solve_body_z', 'view_body_nine_axis'] },
  { section: 'body-nine-axis', step: 'step06_body-lean', required: ['solve_body_lean'] },
  { section: 'part-layering', step: 'step03_subject', required: ['reuse_reference', 'imagegen'] },
  { section: 'part-layering', step: 'step04_standard' },
  { section: 'part-layering', step: 'step04_cutout' },
  { section: 'part-layering', step: 'step05_simplified' },
  { section: 'part-layering', step: 'step06_base' },
  { section: 'clothing-part-layering', step: 'step01_preparation' },
  ...part('part-layering'),
  { section: 'part-layering', step: 'step08_layer_groups', required: ['submit_layer_groups'] },
  { section: 'part-layering', step: 'step09_svg_layer', required: ['imagegen', 'trace_part_alpha', 'edit_part_svg', 'submit_part_svg'] },
  ...part('clothing-part-layering'),
];

// Fixed runtime texts in knowledge/shared/prompts/runtime/<name>.md.
export const runtimePrompts = [
  'agent-turn', 'interrupted-task',
  'image-blocked-multiple', 'image-blocked-placeholder', 'image-blocked-single', 'image-blocked-stop',
  'outline-repair-resume', 'raster-repair-resume',
  'visual-context-summary',
  'check-repair',
  'checks/missing-submit', 'checks/invalid-output', 'checks/missing-file', 'checks/bad-result',
] as const;
